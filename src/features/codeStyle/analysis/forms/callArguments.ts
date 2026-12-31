import { commonDescriptor, localFormRoute, providerIdentity, providerModuleUri, uniqueExport, unresolvedRoute as uncertain, type MethodReader } from '../bsl/callRouting';
import type { FormCallArgumentFact, FormCallFilter, FormCoverage, FormPartSelection, FormSelection } from '../../contracts/form';
import type { MetadataApi } from '../../contracts/metadata';
import type { CallFacts, CallSite } from '../bsl/callFacts';
import type { createFormTypeReads } from './dataPaths';
import { argumentType, type Projection } from './callTypes';
import { dynamicBareNamesPossible } from './platformFormContext';
import { partNeedsRead } from './selection';

type Transfer = FormCallArgumentFact['transfer'];
type Destination = Pick<FormCallArgumentFact, 'calleeKind' | 'transfer'> & { readonly cannotCross?: readonly Transfer[] };
const serverTransfers: readonly Transfer[] = ['client-to-server-context', 'client-to-server-no-context'];

function localDestination(site: CallSite, facts: CallFacts): Destination {
	if (site.platform?.kind === 'unaryFunction') { return { calleeKind: 'other', transfer: 'same-side' }; }
	const defs = facts.methods.get(site.callee.toLowerCase());
	const route = localFormRoute(site, defs);
	if (!facts.complete || route.calleeKind !== 'formMethod' || route.transfer !== 'unknown' ||
		(site.side !== 'both' && site.side !== 'unknown') || defs?.length !== 1 || defs[0].conditional) { return route; }
	const method = defs[0];
	if (method.side === 'client' || method.side === 'both') { return { ...route, cannotCross: serverTransfers }; }
	if (method.side === 'server') {
		return { ...route, cannotCross: [method.noContext ? 'client-to-server-context' : 'client-to-server-no-context'] };
	}
	return route;
}

const match = (values: readonly string[] | undefined, name?: string) =>
	!values || !!name && values.some(v => v.toLowerCase() === name.toLowerCase());
function matchesRoute(f: FormCallFilter | undefined, d: Destination) {
	const excluded = d.cannotCross;
	if (excluded && f?.transfers?.every(t => excluded.includes(t))) { return false; }
	return (d.calleeKind === 'unknown' || match(f?.calleeKinds, d.calleeKind)) &&
		(d.transfer === 'unknown' || match(f?.transfers, d.transfer));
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
				const destination = localDestination(site, facts);
				if (own && !matchesRoute(f, destination)) { continue; }
				const args = site.args.filter(a => a.expression.type !== 'value' || match(f?.typeNames, a.expression.name));
				if (!args.length) { continue; }
				for (const a of args) { if (a.expression.type === 'path') { names.add(a.expression.root); } }
				if (site.receiver && !site.computed && !site.receiverShadowed) { names.add(site.receiver); }
				candidates.push({ site, destination, args });
			}
		}
		selected.set(i, { filter: f, ownKnown: own, complete: !partNeedsRead(p) || (facts?.complete ?? true), candidates });
		needsContext ||= names.size > 0;
		// "names" is the internal Data projection only; public filters are validated before this transformation.
		// CFE may own this form. With inline values only, ask Data for ownership but zero attribute rows.
		if (!own && !names.size && candidates.some(c => c.destination.calleeKind === 'formMethod' || c.destination.calleeKind === 'other')) {
			return { section: 'callArguments' };
		}
		return { section: 'callArguments', filter: { names: [...names] } } as FormPartSelection;
	});
	return { selection: { select }, selected, needsContext };
}
export type CallPlan = Awaited<ReturnType<typeof planCalls>>;
/** Metadata and module reads are registered per consumer. No global export index or project walk. */
export function createCommonLookup(metadata: Readonly<MetadataApi>, readMethods: MethodReader) {
	const providers = new Map<string, ReturnType<typeof load>>();
	async function load(name: string) {
		const model = await commonDescriptor(metadata, name, ['commonModule.server', 'commonModule.serverCall',
			'commonModule.clientManagedApplication', 'commonModule.global']);
		const identity = model && providerIdentity(model);
		if (!model || !identity) { return { kind: 'unknown' } as const; }
		const f = model.flags;
		if (f.server === false && f.serverCall === true) { return { kind: 'unknown' } as const; }
		if (f.clientManagedApplication === true && f.server !== true) {
			return { kind: f.server === false && f.serverCall === false ? 'client' : 'unknown' } as const;
		}
		if (f.serverCall === false || f.server === false) { return { kind: 'local' } as const; }
		if (f.server !== true || f.serverCall !== true || f.clientManagedApplication !== false) { return { kind: 'unknown' } as const; }
		const uri = providerModuleUri(model.object.uri);
		return { kind: 'server', methods: await readMethods(uri, identity) } as const;
	}
	return async (site: CallSite): Promise<Destination> => {
		const name = site.receiver!;
		let p = providers.get(name.toLowerCase());
		if (!p) { p = load(name); providers.set(name.toLowerCase(), p); }
		const resolved = await p;
		if (resolved.kind === 'unknown') { return uncertain; }
		const calleeKind = 'commonModule';
		if (resolved.kind === 'client' && site.side === 'client') { return { calleeKind, transfer: 'same-side' }; }
		if (resolved.kind !== 'server') { return { calleeKind, transfer: 'unknown', cannotCross: serverTransfers }; }
		if (!uniqueExport(resolved.methods, site.callee, 'server')) {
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
		const knownReceiver = site.receiver && !site.computed && !site.receiverShadowed && projection?.own && projection.rootsComplete &&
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
