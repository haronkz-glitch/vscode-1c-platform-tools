import { fileURLToPath, pathToFileURL } from 'node:url';
import { moduleFileOf } from '../../../../shared/objectPaths';
import type { FormCallArgumentFact, FormCallFilter, FormCoverage, FormPartSelection, FormSelection } from '../../contracts/form';
import type { MetadataApi } from '../../contracts/metadata';
import type { CallFacts, CallMethod, CallSite } from '../bsl/callFacts';
import type { createFormTypeReads } from './dataPaths';
import { argumentType, type Projection } from './callTypes';
import { dynamicBareNamesPossible } from './platformFormContext';
import { partNeedsRead } from './selection';

type Destination = Pick<FormCallArgumentFact, 'calleeKind' | 'transfer'> & { readonly cannotCross?: boolean };
const uncertain: Destination = { calleeKind: 'unknown', transfer: 'unknown' };
const match = (values: readonly string[] | undefined, name?: string) =>
	!values || !!name && values.some(v => v.toLowerCase() === name.toLowerCase());
function matchesRoute(f: FormCallFilter | undefined, d: Destination) {
	if (d.cannotCross && f?.transfers && f.transfers.every(t => t.startsWith('client-to-server-'))) { return false; }
	return (d.calleeKind === 'unknown' || match(f?.calleeKinds, d.calleeKind)) &&
		(d.transfer === 'unknown' || match(f?.transfers, d.transfer));
}
function local(c: CallSite, defs: readonly CallMethod[] | undefined): Destination {
	if (!defs?.length || c.receiver || c.computed) {
		return c.platform?.kind === 'queryBox' ? { calleeKind: 'other', transfer: 'same-side' } : uncertain;
	}
	const calleeKind = 'formMethod';
	if (defs.length !== 1 || defs[0].conditional) { return { calleeKind, transfer: 'unknown' }; }
	const method = defs[0];
	if (c.side === 'client' && method.side === 'server') {
		return { calleeKind, transfer: method.noContext ? 'client-to-server-no-context' : 'client-to-server-context' };
	}
	const same = c.side === method.side && c.side !== 'unknown' || method.side === 'both' && c.side !== 'unknown';
	return { calleeKind, transfer: same ? 'same-side' : 'unknown' };
}
interface CallCandidate { site: CallSite; destination: Destination; args: CallSite['args'] }
interface Group { filter?: FormCallFilter; complete: boolean; ownKnown: boolean; candidates: CallCandidate[] }
export async function planCalls(selection: FormSelection, load: () => Promise<CallFacts>, check: () => void, own = true) {
	const selected = new Map<number, Group>();
	const facts = selection.select.some(p => p.section === 'callArguments' && partNeedsRead(p)) ? await load() : undefined;
	let needsContext = false;
	const select = selection.select.map((p, i): FormPartSelection => {
		if (p.section !== 'callArguments') { return p; }
		const f = p.filter, candidates: CallCandidate[] = [], names = new Set<string>();
		if (facts && partNeedsRead(p)) {
			for (const site of facts.calls) {
				check();
				if (!match(f?.callerMethods, site.method) || !match(f?.calleeNames, site.callee) ||
					!match(f?.receiverNames, site.receiver) || site.side !== 'unknown' && site.side !== 'both' && !match(f?.callerSides, site.side)) { continue; }
				const destination = local(site, facts.methods.get(site.callee.toLowerCase()));
				if (own && !matchesRoute(f, destination)) { continue; }
				const args = site.args.filter(a => a.expression.type !== 'value' || match(f?.typeNames, a.expression.name));
				if (!args.length) { continue; }
				for (const a of args) { if (a.expression.type === 'path') { names.add(a.expression.root); } }
				if (site.receiver && !site.computed && !site.shadowed) { names.add(site.receiver); }
				candidates.push({ site, destination, args });
			}
		}
		selected.set(i, { filter: f, ownKnown: own, complete: !partNeedsRead(p) || (facts?.complete ?? true), candidates });
		needsContext ||= names.size > 0;
		// "names" is the internal Data projection only; public filters are validated before this transformation.
		// CFE may own this form. With inline values only, ask Data for ownership but zero attribute rows.
		if (!own && !names.size && candidates.some(c => (c.destination.calleeKind === 'formMethod' || c.site.platform?.kind === 'queryBox'))) {
			return { section: 'callArguments' };
		}
		return { section: 'callArguments', filter: { names: [...names] } } as FormPartSelection;
	});
	return { selection: { select }, selected, needsContext };
}
export type CallPlan = Awaited<ReturnType<typeof planCalls>>;
type MethodReader = (uri: string) => Promise<CallFacts['methods'] | undefined>;
/** Metadata and module reads are registered per consumer. No global export index or project walk. */
export function createCommonLookup(metadata: Readonly<MetadataApi>, readMethods: MethodReader) {
	const providers = new Map<string, Promise<{ kind: 'client' | 'local' | 'server' | 'unknown'; methods?: CallFacts['methods'] }>>();
	async function load(name: string) {
		const r = await metadata.properties('CommonModule.' + name, { select: ['commonModule.server', 'commonModule.serverCall',
			'commonModule.clientManagedApplication', 'commonModule.global'] });
		const model = r.status === 'ready' ? r : undefined, f = model?.properties?.commonModule;
		const p = model?.provenance ?? model?.object.provenance;
		if (!model?.complete || !f || (p && (p.issues.length || p.sources.length !== 1)) ||
			model.object.kind.toLowerCase() !== 'commonmodule' || model.object.name.toLowerCase() !== name.toLowerCase() ||
			f.global !== false) { return { kind: 'unknown' } as const; }
		if (f.clientManagedApplication === true && f.server !== true) { return { kind: 'client' } as const; }
		if (f.serverCall === false || f.server === false) { return { kind: 'local' } as const; }
		if (f.server !== true || f.serverCall !== true || f.clientManagedApplication !== false) { return { kind: 'unknown' } as const; }
		const uri = pathToFileURL(moduleFileOf(fileURLToPath(model.object.uri), 'module')).href;
		return { kind: 'server', methods: await readMethods(uri) } as const;
	}
	return async (site: CallSite): Promise<Destination> => {
		const name = site.receiver!;
		let p = providers.get(name.toLowerCase());
		if (!p) { p = load(name); providers.set(name.toLowerCase(), p); }
		const resolved = await p;
		if (resolved.kind === 'unknown') { return uncertain; }
		const calleeKind = 'commonModule';
		if (resolved.kind === 'client' && site.side === 'client') { return { calleeKind, transfer: 'same-side' }; }
		if (resolved.kind === 'local') { return { calleeKind, transfer: 'unknown', cannotCross: true }; }
		const defs = resolved.methods?.get(site.callee.toLowerCase());
		if (resolved.kind !== 'server' || defs?.length !== 1 || !defs[0].exported || defs[0].conditional || defs[0].side !== 'server') {
			return { calleeKind, transfer: 'unknown' };
		}
		return { calleeKind, transfer: site.side === 'client' ? 'client-to-server-no-context' : site.side === 'server' ? 'same-side' : 'unknown' };
	};
}
type CommonLookup = ReturnType<typeof createCommonLookup>;
export async function callPart(group: Group, projection: Projection | undefined, moduleUri: string, dynamic: boolean,
	reads: ReturnType<typeof createFormTypeReads>, common: CommonLookup, check: () => void) {
	const reasons = new Set<string>(), unscopedReasons = group.complete ? [] : ['Неполная структура вызовов BSL.'];
	const f = group.filter;
	const groups = await Promise.all(group.candidates.map(async ({ site, args, destination }) => {
		check();
		const localRoute = group.ownKnown || projection?.own ? destination : uncertain;
		if (!matchesRoute(f,localRoute)) { return []; }
		// Resolve the argument first: scalar-only calls must not trigger a common-module lookup.
		const typed = (await Promise.all(args.map(async a => ({ a, t: await argumentType(a.expression, projection, dynamic, reads) }))))
			.filter(({t}) => !t.complete || !f?.typeNames || t.names.some(n => match(f.typeNames, n)));
		if (!typed.length) { return []; }
		const knownReceiver = site.receiver && !site.computed && !site.shadowed && projection?.own && projection.rootsComplete &&
			!(dynamic && dynamicBareNamesPossible(projection.compatibilityMode)) &&
			!projection.attributes.some(r => r.name.toLowerCase() === site.receiver!.toLowerCase());
		const d = knownReceiver ? await common(site) : localRoute;
		if (!matchesRoute(f, d)) { return []; }
		check();
		return typed.map(({a, t}): FormCallArgumentFact => {
			const reason = d.transfer === 'unknown' || site.side === 'unknown' || f?.callerSides && !match(f.callerSides, site.side)
				? 'Не подтверждена сторона или цель вызова.'
				: !t.complete ? 'Не подтверждён полный тип аргумента.'
				: f?.typeNames && !t.names.every(n => match(f.typeNames, n)) ? 'Не все варианты типа аргумента соответствуют отбору.' : undefined;
			if (reason) { reasons.add(reason); }
			return { key: site.key + ':arg:' + a.index, callKey: site.key, callerMethod: site.method, callerSide: site.side,
				calleeName: site.callee, ...(site.receiver && { receiverName: site.receiver }), calleeKind:d.calleeKind, transfer:d.transfer, argumentIndex: a.index,
				location: { uri: moduleUri, range: a.range }, typeNames: t.names, typesComplete: t.complete, ...(reason && { reason }) };
		});
	}));
	const complete = reasons.size === 0 && !unscopedReasons.length, status = complete ? 'ready' : 'partial';
	const coverage: FormCoverage = { complete, status, scope: f && Object.keys(f).length ? 'filtered' : 'full',
		reasons: [...unscopedReasons, ...reasons], unscopedReasons };
	return { section: 'callArguments' as const, status: coverage.status, coverage, records: groups.flat() };
}
