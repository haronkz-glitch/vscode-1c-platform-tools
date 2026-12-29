import { commonDescriptor, localFormRoute, providerIdentity, providerModuleUri, uniqueExport, unresolvedRoute, type MethodReader } from '../analysis/bsl/callRouting';
import { createWeakCache } from '../cache/cache';
import { appendGroup, mergeGroups } from '../analysis/bsl/orderedGroups';
import type { callSyntax } from '../analysis/bsl/callSyntax';
import type { CallFacts, CallSite, Side } from '../analysis/bsl/callFacts';
import type { BslModuleInfo, CommonModuleFlags } from '../analysis/bsl/types';
import type { Projection } from '../analysis/forms/callTypes';
import { dynamicBareNamesPossible } from '../analysis/forms/platformFormContext';
import type { BslCallFact, BslCallsResult, BslCallSitesResult, BslCallSitesSelection, BslExportFact } from '../contracts/bslCalls';
import type { MetadataApi } from '../contracts/metadata';
import { freezeSnapshot } from '../core/freezeSnapshot';
import type { NormalizedCallsSelection } from './bslCallsSelection';

type Scope = { readonly kind: 'form'; readonly own: boolean } | { readonly kind: 'bsl'; readonly module: BslModuleInfo };
export interface BslCallRouteServices {
	readonly scope: Scope;
	readonly uri: string;
	readonly metadata: Readonly<MetadataApi>;
	readonly readCommonFlags: () => Promise<CommonModuleFlags | undefined>;
	readonly readMethods: MethodReader;
	readonly readFormContext: (names: readonly string[]) => Promise<{ projection?: Projection; dynamic: boolean }>;
	readonly check: () => void;
}
type Route = Pick<BslCallFact, 'calleeKind' | 'transfer' | 'providerName' | 'availabilityGuard'>;
const key = (s: string) => s.toLowerCase();
const accepts = <T>(values: readonly T[] | undefined, value: T) => !values || values.includes(value);
const names = (values?: readonly string[]) => values && new Set(values.map(key));
const allows = (set: Set<string> | undefined, name?: string) => !set || name !== undefined && set.has(key(name));

export function projectCallSyntax(selection: BslCallSitesSelection, index: ReturnType<typeof callSyntax>,
	check: () => void): BslCallSitesResult {
	const filter = selection.filter;
	const records = filter ? mergeGroups(index.byName, filter.calleeNames.map(key), (a, b) => a.index - b.index, check)
		: index.ordered;
	return freezeSnapshot({ status: 'ready', records });
}

const callsByName = createWeakCache<CallFacts, Map<string, CallSite[]>>();
const publicArgument = createWeakCache(({ index, range, literalString }: CallSite['args'][number]) =>
	({ index, range, ...(literalString !== undefined && { literalString }) }));

function namedSites(facts: CallFacts, names: readonly string[], check: () => void) {
	const groups = callsByName.getOrCompute(facts, () => {
		const byName = new Map<string, CallSite[]>();
		for (const site of facts.calls) {
			check();
			appendGroup(byName, key(site.callee), site);
		}
		return byName;
	});
	return mergeGroups(groups, names.map(key), (a, b) => a.calleeToken.codeIndex! - b.calleeToken.codeIndex!, check);
}

function syntaxSide(scope: Scope, s: CallSite, methods: CallFacts['methods'], opted: boolean): Side {
	const defs = methods.get(key(s.method));
	if (defs?.length !== 1) { return 'unknown'; }
	const method = defs[0];
	// An availability condition is not evidence of the caller's execution side.
	// Drop only that condition; a server-only caller must still be proven separately.
	const recognized = opted && (s.availabilityPath === 'server' || s.availabilityPath === 'non-mobile');
	const guard = recognized ? s.availabilityPath === 'server' ? 'server' : undefined : s.guardSide;
	if (method.conditional && !recognized) { return 'unknown'; }
	if (scope.kind === 'form') {
		if (!recognized) { return s.side; }
		return guard === 'server' ? (method.side === 'both' || method.side === 'server' ? 'server' : 'unknown') : method.side;
	}
	if (guard === 'unknown' || method.explicitSide === 'unknown' || guard && method.explicitSide &&
		method.explicitSide !== 'both' && guard !== method.explicitSide) { return 'unknown'; }
	switch (scope.module.kind) {
		case 'service': return guard === 'client' || method.explicitSide === 'client' ? 'unknown' : 'server';
		case 'common': case 'session': case 'other': return guard ?? 'unknown';
		default: return 'unknown';
	}
}

/** Owner/member reads are bounded by the candidate names, not by the number of sites. */
export async function objectContext(services: Pick<BslCallRouteServices, 'check' | 'metadata'>, receivers: readonly string[]) {
	const absent = new Set<string>();
	const owner = await services.metadata.owner();
	services.check();
	if (owner.status !== 'ready' || !owner.complete || !owner.moduleKind || !['object','manager','recordSet'].includes(owner.moduleKind)) { return; }
	const p = owner.object.provenance;
	if (p && (p.issues.length || p.sources.length !== 1 ||
		p.sources[0].sourceKey !== owner.object.sourceKey || p.sources[0].targetKey !== owner.object.targetKey)) { return; }
	if (receivers.length) {
		const r = await services.metadata.members(owner.object, { select: 'presence', names: receivers });
		services.check();
		if (r.status === 'ready') {
			for (const field of r.fields) {
				if (field.complete && field.alternatives.length && field.alternatives.every(a => a.state === 'absent')) {
					absent.add(key(field.name));
				}
			}
		}
	}
	return absent;
}

export const providerFlags = ['commonModule.server', 'commonModule.serverCall', 'commonModule.clientManagedApplication',
	'commonModule.clientOrdinaryApplication', 'commonModule.externalConnection', 'commonModule.global'] as const;

function providerLookup(services: BslCallRouteServices, opted: boolean, formals: boolean) {
	async function load(name: string) {
		const descriptor = await commonDescriptor(services.metadata, name, providerFlags);
		services.check();
		if (!descriptor) { return; }
		const origin = descriptor.provenance?.sources[0];
		if (origin && (origin.sourceKey !== descriptor.object.sourceKey || origin.targetKey !== descriptor.object.targetKey)) { return; }
		let index: ReturnType<MethodReader> | undefined;
		return { ...descriptor, methods: () => index ??= services.readMethods(providerModuleUri(descriptor.object.uri), providerIdentity(descriptor)) };
	}
	const cached = new Map<string, ReturnType<typeof load>>();
	return async (site: CallSite, side: Side, requests: Map<string, readonly string[]>) => {
		const name = site.receiver!, k = key(name);
		let p = cached.get(k);
		if (!p) { p = load(name); cached.set(k, p); }
		const provider = await p;
		if (!provider || provider.flags.server !== true) { return; }
		if (side !== 'server' && !(side === 'client' && services.scope.kind === 'form' &&
			provider.flags.serverCall === true && provider.flags.clientManagedApplication === false)) { return; }
		const index = await provider.methods();
		services.check();
		const allowed = opted && side === 'server' && site.availabilityPath !== 'other';
		const target = uniqueExport(index, site.callee, 'server', true, allowed);
		if (!target?.signature) { return; }
		const route: Route = { calleeKind: 'commonModule', transfer: side === 'server' ? 'same-side' : 'client-to-server-no-context',
			providerName: provider.name, ...(target.availabilityGuard && {availabilityGuard:target.availabilityGuard}) };
		return { route, exports: () => {
			const exports: BslExportFact[] = [];
			for (const name of requests.get(k) ?? []) {
				services.check();
				const def = uniqueExport(index, name, 'server', true, opted);
				if (def?.signature) { exports.push({ name: def.name, ...def.signature, ...(formals && {parameters:def.parameters?.()}), ...(def.availabilityGuard && {availabilityGuard:def.availabilityGuard}) }); }
			}
			return exports.sort((a, b) => compare(a.name,b.name));
		} };
	};
}
const compare = (a: string, b: string) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;

export async function projectBslCalls(selection: NormalizedCallsSelection, facts: CallFacts, services: BslCallRouteServices,
	preparedFlowCandidates?: readonly CallSite[]): Promise<BslCallsResult> {
	const { scope, check } = services, { filter: f } = selection, direct = selection.resolve === 'direct';
	const opted = direct && selection.includeSimpleConditionalExports === true;
	const receiverNames = preparedFlowCandidates ? undefined : names(f?.receiverNames);
	const callerNames = preparedFlowCandidates ? undefined : names(f?.callerMethods);
	const methodInfo = scope.kind === 'bsl' ? scope.module : undefined;
	const candidates: { site: CallSite; side: Side; refinable: boolean; common: boolean }[] = [];
	const receiverSet = new Map<string,string>();
	let complete = facts.complete;
	const sites = preparedFlowCandidates ?? (f?.calleeNames ? namedSites(facts, f.calleeNames, check) : facts.calls);
	for (const site of sites) {
		check();
		if (!preparedFlowCandidates && (site.neutralExcluded || !allows(receiverNames, site.receiver) ||
			!allows(callerNames, site.method))) { continue; }
		if (f?.loopKinds && (!site.loop || !f.loopKinds.includes(site.loop.kind))) { continue; }
		const side = syntaxSide(scope, site, facts.methods, opted);
		const defs = facts.methods.get(key(site.method));
		const refinable = direct && methodInfo?.kind === 'common' && defs?.length === 1 &&
			(site.guardSide === undefined && !defs[0].conditional || opted && site.availabilityPath === 'non-mobile') && defs[0].explicitSide !== 'client' && defs[0].explicitSide !== 'unknown';
		if (!accepts(f?.callerSides, side) && !(refinable && accepts(f?.callerSides, 'server'))) {
			if (direct && side === 'unknown') { complete = false; }
			continue;
		}
		if (direct && f?.transfers && !f.transfers.includes('unknown') && side === 'server' && !f.transfers.includes('same-side')) { continue; }
		const common = direct && !!site.receiver && !site.computed && !site.receiverShadowed &&
			(accepts(f?.calleeKinds, 'commonModule') || accepts(f?.calleeKinds, 'unknown')) && (side === 'server' || side === 'client' && scope.kind === 'form' || refinable);
		if (common) { receiverSet.set(key(site.receiver!), site.receiver!); }
		candidates.push({ site, side, refinable, common });
	}
	if (!candidates.length) {
		check();
		return freezeSnapshot({ status: 'ready', complete, records: [], providers: [] });
	}
	const receivers = [...receiverSet.values()];
	const needsForm = direct && scope.kind === 'form' && (receivers.length > 0 ||
		!scope.own && candidates.some(({site}) => !site.receiver && !site.computed && facts.methods.has(key(site.callee))));
	const form = needsForm ? await services.readFormContext(receivers) : undefined;
	check();
	const formOwn = scope.kind === 'form' && (scope.own || form?.projection?.own);
	const roots = form?.projection;
	const formClean = !!roots?.own && roots.rootsComplete && !(form?.dynamic && dynamicBareNamesPossible(roots.compatibilityMode));
	const formNames = new Set(roots?.attributes.map(a => key(a.name)));
	const needsFlags = direct && methodInfo?.kind === 'common' && candidates.some(c => c.refinable || c.side === 'server');
	const flags = needsFlags ? await services.readCommonFlags() : undefined;
	check();
	const onlyServer = flags?.server === true && flags.clientManagedApplication === false &&
		flags.clientOrdinaryApplication === false && flags.externalConnection === false;
	const owner = direct && methodInfo?.kind === 'other' && candidates.some(c => c.side === 'server') ?
		await objectContext(services, receivers) : undefined;
	const lookup = providerLookup(services, opted, preparedFlowCandidates !== undefined);
	const exportRequests = new Map(selection.providerExports?.map(p => [key(p.receiverName), p.methodNames]));
	const selectedProviders = new Map<string,{ name: string; exports: BslExportFact[] }>();
	const records: BslCallFact[] = [];
	const indexes = selection.argumentIndexes;
	function projectArguments(site: CallSite) {
		if (!indexes) { return; }
		if (indexes !== 'all' && !indexes.size) { return []; }
		const args = [];
		for (let i = 0; i < site.args.length; i++) {
			if ((i + 1) % 256 === 0) { check(); }
			const arg = site.args[i];
			if (indexes === 'all' || indexes.has(arg.index)) { args.push(publicArgument.getOrCompute(arg)); }
		}
		return args;
	}
	for (const { site, side: syntax, refinable, common } of candidates) {
		check();
		let side = syntax;
		if (direct && methodInfo?.kind === 'common') {
			if (refinable && onlyServer) { side = 'server'; }
			else if (side === 'server' && flags?.server !== true) { side = 'unknown'; }
		}
		if (direct && methodInfo?.kind === 'other' && !owner) { side = 'unknown'; }
		if (!accepts(f?.callerSides, side)) {
			if (direct && side === 'unknown') { complete = false; }
			continue;
		}
		let route: Route = unresolvedRoute;
		if (direct && facts.complete && scope.kind === 'form' && formOwn && side !== 'unknown' && !site.receiver && !site.computed) {
			route = localFormRoute(site, facts.methods.get(key(site.callee)));
		} else if (direct && facts.complete && common && site.receiver && (side === 'server' || side === 'client') &&
			(scope.kind === 'form' ? formClean && !formNames.has(key(site.receiver)) :
				methodInfo?.kind !== 'other' || owner?.has(key(site.receiver)))) {
			const provider = await lookup(site,side,exportRequests);
			check();
			if (provider) {
				route = provider.route;
				const name = route.providerName!, k = key(name);
				if (exportRequests.has(k) && !selectedProviders.has(k) && accepts(f?.calleeKinds, route.calleeKind) && accepts(f?.transfers, route.transfer)) {
					selectedProviders.set(k, { name, exports: provider.exports() });
				}
			}
		}
		if (direct && (side === 'unknown' || route.transfer === 'unknown')) { complete = false; }
		if (!accepts(f?.calleeKinds, route.calleeKind) || !accepts(f?.transfers, route.transfer)) { continue; }
		const args = projectArguments(site);
		records.push({ key:site.key, callee:site.calleeToken, callerMethod:site.method, callerSide:side, calleeName:site.callee, ...route,
			...(site.receiver && { receiverName:site.receiver }), location:{ uri:services.uri, range:site.calleeRange },
			...(site.loop && {loop:site.loop}), argumentCount:site.argumentCount, ...(args && {arguments:args}) });
	}
	check();
	return freezeSnapshot({ status:'ready', complete, records, providers:[...selectedProviders.values()].sort((a,b) => compare(a.name,b.name)) });
}
