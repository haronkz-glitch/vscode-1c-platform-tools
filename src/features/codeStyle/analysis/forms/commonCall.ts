import type { MetadataApi } from '../../contracts/metadata';
import type { CallSite, CommonMethodIndex, Side } from '../bsl/callFacts';
import { commonDescriptor, providerIdentity, providerModuleUri, unresolvedRoute, type ProviderIdentity } from '../bsl/callRouting';
import { accepts } from './formCallIndex';
import { serverTransfers, type Destination } from './callRoutes';

type ReadIndex = (uri: string, identity?: ProviderIdentity) => Promise<CommonMethodIndex | undefined>;

/** Descriptor and provider index are independent lazy reads, scoped to this consumer. */
export function createCommonLookup(metadata: Readonly<MetadataApi>, readIndex: ReadIndex, check = () => {}) {
	const providers = new Map<string, ReturnType<typeof load>>();
	async function load(name: string) {
		const model = await commonDescriptor(metadata, name, ['commonModule.server', 'commonModule.serverCall',
			'commonModule.clientManagedApplication', 'commonModule.global']);
		const identity = model && providerIdentity(model);
		if (!model || !identity) { return; }
		const f = model.flags;
		if (f.server === false && f.serverCall === true) { return; }
		const client = f.clientManagedApplication === true && f.server === false && f.serverCall === false;
		if (f.clientManagedApplication === true && f.server !== true && !client) { return; }
		const local = f.serverCall === false || f.server === false;
		const server = f.server === true && f.serverCall === true && f.clientManagedApplication === false;
		if (!server && !local) { return; }
		let snapshot: ReturnType<ReadIndex> | undefined;
		async function method(site: CallSite, side: Side) {
			const index = await (snapshot ??= readIndex(providerModuleUri(model!.object.uri), identity));
			check();
			if (!index?.complete) { return; }
			const { methods } = index;
			const mask = side === 'client' ? 1 : 2;
			const defs = methods.get(site.callee.toLowerCase())?.filter(m => !m.conditional || !!((m.compileMask ?? 3) & mask));
			const def = defs?.length === 1 && defs[0];
			if (!def || !def.exported || def.conditional && !((def.guaranteedMask ?? 0) & mask) ||
				def.explicitSide && def.explicitSide !== side && def.explicitSide !== 'both' || !accepts(def, site)) { return; }
			return { def, index };
		}
		return { client, local, server, method, flags: f };
	}
	function provider(name: string) {
		const key = name.toLowerCase();
		let pending = providers.get(key);
		if (!pending) { providers.set(key, pending = load(name)); }
		return pending;
	}
	function visible(provider: NonNullable<Awaited<ReturnType<typeof load>>>, side?: Side) {
		if (!side) { return true; }
		return side === 'client' ? provider.flags.clientManagedApplication || provider.server : provider.flags.server;
	}
	async function route(name: string, site: CallSite, side: Side, origin?: Side): Promise<Destination> {
		const resolved = await provider(name);
		if (!resolved || !visible(resolved, origin)) { return unresolvedRoute; }
		const calleeKind = 'commonModule';
		if (resolved.client && side === 'client') { return { calleeKind, transfer: 'same-side' }; }
		if (resolved.local) { return { calleeKind, transfer: 'unknown', cannotCross: serverTransfers }; }
		if (!await resolved.method(site, 'server')) { return { calleeKind, transfer: 'unknown' }; }
		return { calleeKind, transfer: side === 'client' ? 'client-to-server-no-context' : side === 'server' ? 'same-side' : 'unknown' };
	}
	async function result(name: string, site: CallSite, side: Side, origin?: Side) {
		const resolved = await provider(name);
		if (!resolved || !visible(resolved, origin) || side === 'unknown' || side === 'both') { return; }
		const actual = resolved.server ? 'server' : side;
		if (!(actual === 'client' ? resolved.flags.clientManagedApplication : resolved.flags.server)) { return; }
		const target = await resolved.method(site, actual);
		const result = target?.index.readResult?.(site.callee.toLowerCase(), check);
		if (target && result) { return { method: target.def, result, side: actual } as const; }
	}
	return { route, result };
}
export type CommonLookup = ReturnType<typeof createCommonLookup>;
