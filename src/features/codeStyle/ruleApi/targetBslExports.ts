import type { CallMethod, CommonMethodIndex } from '../analysis/bsl/callFacts';
import { bslContextMasks, type prospectiveCallScope } from '../analysis/bsl/prospectiveCallScope';
import { commonDescriptor, providerIdentity, providerModuleUri, type ProviderIdentity } from '../analysis/bsl/callRouting';
import type { CommonModuleFlags } from '../analysis/bsl/types';
import { dynamicBareNamesPossible } from '../analysis/forms/platformFormContext';
import type { BslExportAvailability, BslExportContext, BslExportSiteFact, BslExportsResult, BslExportsSelection, BslExportState } from '../contracts/bslExports';
import { objectContext, providerFlags, type BslCallRouteServices } from './targetBslCalls';
import { freezeSnapshot } from '../core/freezeSnapshot';

type Services = Pick<BslCallRouteServices, 'metadata' | 'readCommonFlags' | 'readFormContext' | 'check'> & {
	readonly module: import('../analysis/bsl/types').BslModuleInfo;
	readonly readIndex: (uri: string, provider: ProviderIdentity) => Promise<CommonMethodIndex | undefined>;
};
type Site = ReturnType<ReturnType<typeof prospectiveCallScope>>;
const contexts = Object.keys(bslContextMasks) as BslExportContext[];
const flagFor = {
	managedClient:'clientManagedApplication', ordinaryClient:'clientOrdinaryApplication', server:'server', externalConnection:'externalConnection',
} as const satisfies Record<BslExportContext, keyof CommonModuleFlags>;
const clients = bslContextMasks.managedClient | bslContextMasks.ordinaryClient;
function sideMask(method?: CallMethod) {
	switch (method?.prospectiveSide) {
		case 'client': return clients;
		case 'server': return bslContextMasks.server;
		case 'both': return clients | bslContextMasks.server;
		case 'unknown': return 0;
		default: return 15;
	}
}
function callerContexts(module: Services['module'], site: Site, flags: CommonModuleFlags | undefined, owner: boolean) {
	const { method } = site;
	const annotation = sideMask(method);
	let mask: number;
	switch (module.kind) {
		case 'common': {
			const possible = contexts.filter(c => bslContextMasks[c] & site.mask & annotation);
			if (!flags || possible.some(c => flags[flagFor[c]] === undefined)) { return []; }
			mask = possible.reduce((sum,c) => sum | (flags[flagFor[c]] ? bslContextMasks[c] : 0), 0);
			break;
		}
		case 'managedApplication': mask = bslContextMasks.managedClient; break;
		case 'ordinaryApplication': mask = bslContextMasks.ordinaryClient; break;
		// Managed forms/commands can also be used from an ordinary application.
		case 'command': case 'form': mask = clients | bslContextMasks.server; break;
		case 'session': case 'service': mask = bslContextMasks.server; break;
		// An object/manager/record-set owner proves identity, not execution side.
		// Thick-client and external-connection invocations are possible as well.
		case 'other': mask = owner ? clients | bslContextMasks.server | bslContextMasks.externalConnection : 0; break;
	}
	const declared = module.kind === 'command' || module.kind === 'form' ?
		(method?.prospectiveSide === undefined ? bslContextMasks.server : annotation) : annotation;
	return contexts.filter(c => bslContextMasks[c] & mask & declared & site.mask);
}

export async function projectBslExports(selection: BslExportsSelection, scope: ReturnType<typeof prospectiveCallScope>, s: Services): Promise<BslExportsResult> {
	const { check, module } = s;
	const requested = new Map<string,string>();
	const indexed = selection.requests.map(request => ({
		request, sites:request.sites.map(site => {
			const local = scope(site, request.receiverName);
			if (local.mask && local.visibility === 'clear') { requested.set(request.receiverName.toLowerCase(),request.receiverName); }
			return {site,local};
		})
	}));
	const hasSite = indexed.some(r => r.sites.some(x => x.local.mask !== 0));
	const flags = module.kind === 'common' && hasSite ? await s.readCommonFlags() : undefined;
	check();
	const receivers = [...requested.values()];
	const owner = module.kind === 'other' && hasSite ? await objectContext(s, receivers) : undefined;
	const form = module.kind === 'form' && receivers.length ? await s.readFormContext(receivers) : undefined;
	check();
	const projection = form?.projection;
	const formClean = projection?.own && projection.rootsComplete && !(form?.dynamic && dynamicBareNamesPossible(projection.compatibilityMode));
	const roots = new Set(projection?.attributes.map(a => a.name.toLowerCase()));
	async function load(name: string) {
		const descriptor = await commonDescriptor(s.metadata, name, providerFlags);
		check();
		const identity = descriptor && providerIdentity(descriptor);
		if (!descriptor || descriptor.provenance?.scope !== 'sources' || !identity || identity.view === 'local') { return; }
		const index = await s.readIndex(providerModuleUri(descriptor.object.uri), identity);
		check();
		return { flags:descriptor.flags,index };
	}
	const providers = new Map<string, ReturnType<typeof load>>();
	const records: Extract<BslExportsResult,{status:'ready'}>['records'][number][] = [];
	for (const {request,sites} of indexed) {
		check();
		const {receiverName} = request, key = receiverName.toLowerCase();
		const facts = sites.map(({site,local}): BslExportSiteFact => {
			check();
			let { visibility } = local;
			if (visibility === 'clear') {
				if (module.kind === 'other' && !owner?.has(key)) { visibility = 'unknown'; }
				if (module.kind === 'form') {
					visibility = roots.has(key) ? 'shadowed' : formClean ? 'clear' : 'unknown';
				}
			}
			const sides = callerContexts(module,local,flags,!!owner);
			return {...site,visibility,contexts:sides,contextComplete:sides.length > 0};
		});
		if (request.kind === 'visibility') { records.push({kind:request.kind,receiverName,sites:facts}); continue; }
		const {methodName} = request;
		// Invalid token positions cannot establish any useful export facts. A shadowed
		// site still gets the independent declaration fact if the position is valid.
		let provider: Awaited<ReturnType<typeof load>>;
		if (sites.some(({local}) => local.mask)) {
			let pending = providers.get(key);
			if (!pending) { providers.set(key,pending = load(receiverName)); }
			provider = await pending;
		}
		check();
		const defs = provider?.index?.methods.get(methodName.toLowerCase());
		const def = defs?.length === 1 ? defs[0] : undefined;
		const state: BslExportState = !provider?.index?.complete || defs && (!def || def.conditional || def.asynchronous ||
			def.prospectiveSide === 'unknown' || !def.signature) ? 'unknown' :
			def?.exported ? 'present' : 'missing';
		const declaration = state === 'present' && def?.signature ? {
			name:def.name, ...def.signature, parameters:def.parameters?.(),
		} : undefined;
		const self = module.kind === 'common' && module.name.toLowerCase() === key;
		records.push({kind:request.kind,receiverName,methodName,state,...(declaration && {declaration}),sites:facts.map((f,i) => ({
			...f,access:f.contexts.map(context => {
				check();
				const flag = provider?.flags[flagFor[context]];
				const recursive = self && sites[i].local.method?.name.toLowerCase() === methodName.toLowerCase();
				const availability: BslExportAvailability = f.visibility === 'shadowed' || recursive || state === 'missing' || flag === false ||
					def?.prospectiveSide !== 'unknown' && !(sideMask(def) & bslContextMasks[context]) ? 'unavailable' :
					f.visibility !== 'clear' || !f.contextComplete || state !== 'present' || flag !== true ||
					def?.prospectiveSide === 'unknown' ? 'unknown' : 'available';
				return {context,state:availability};
			}),
		}))});
	}
	return freezeSnapshot({status:'ready',records});
}
