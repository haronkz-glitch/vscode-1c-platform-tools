import { fileURLToPath, pathToFileURL } from 'node:url';
import { moduleFileOf } from '../../../../shared/objectPaths';
import type { FormCallArgumentFact } from '../../contracts/form';
import type { MetadataApi, MetadataPropertiesSelection } from '../../contracts/metadata';
import type { MetadataObjectIdentity } from '../../contracts/targets';
import type { CallFacts, CallMethod, CallSite, Side } from './callFacts';

type Route = Pick<FormCallArgumentFact, 'calleeKind' | 'transfer'>;
export const unresolvedRoute: Route = { calleeKind: 'unknown', transfer: 'unknown' };

export function localFormRoute(c: CallSite, defs: readonly CallMethod[] | undefined): Route {
	if (!defs?.length || c.receiver || c.computed) {
		return c.platform?.kind === 'queryBox' ? { calleeKind: 'other', transfer: 'same-side' } : unresolvedRoute;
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

/** Both projections resolve the same metadata identity, but select only the flags they use. */
export async function commonDescriptor(metadata: Readonly<MetadataApi>, name: string, select: MetadataPropertiesSelection['select']) {
	const r = await metadata.properties('CommonModule.' + name, { select });
	if (r.status !== 'ready' || !r.complete || !r.properties?.commonModule) { return; }
	const p = r.provenance ?? r.object.provenance;
	if (p && (p.issues.length || p.sources.length !== 1) ||
		r.object.kind.toLowerCase() !== 'commonmodule' || r.object.name.toLowerCase() !== name.toLowerCase() ||
		r.properties.commonModule.global !== false) { return; }
	return { name: r.object.name, flags: r.properties.commonModule, object: r.object, provenance:p };
}

export function providerModuleUri(uri: string) { return pathToFileURL(moduleFileOf(fileURLToPath(uri), 'module')).href; }

export type ProviderIdentity = Pick<MetadataObjectIdentity, 'sourceKey' | 'targetKey' | 'view'>;
export type MethodReader = (uri: string, identity?: ProviderIdentity) => Promise<CallFacts['methods'] | undefined>;
export function providerIdentity(descriptor: NonNullable<Awaited<ReturnType<typeof commonDescriptor>>>): ProviderIdentity | undefined {
	const { object, provenance } = descriptor, source = provenance?.sources[0];
	return source && (source.sourceKey !== object.sourceKey || source.targetKey !== object.targetKey) ?
		undefined : {sourceKey:object.sourceKey,targetKey:object.targetKey,...(object.view && {view:object.view})};
}

export function uniqueExport(methods: CallFacts['methods'] | undefined, name: string, side: Side, allowBoth = false, allowGuard = false) {
	const defs = methods?.get(name.toLowerCase()), method = defs?.length === 1 ? defs[0] : undefined;
	return method?.exported && (!method.conditional || allowGuard && !!method.availabilityGuard) && (method.side === side || allowBoth && method.side === 'both') ? method : undefined;
}
