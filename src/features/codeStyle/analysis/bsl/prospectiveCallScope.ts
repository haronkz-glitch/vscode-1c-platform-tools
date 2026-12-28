import { createCallScopeIndex, statementBoundary, type CallMethod, type CallScopeIndex } from './callFacts';
import { identifier, methodKey, type FlowIndex, type Method } from './flowIndex';
import { createBranchTracker } from './branchTracker';
import { codeTokenAt } from './tokenStructure';
import type { BslExportSite, BslExportSiteFact } from '../../contracts/bslExports';

export const bslContextMasks = {managedClient:1, ordinaryClient:2, server:4, externalConnection:8} as const;
const allContexts = 15;

/** Address potential names in the existing BSL token/body model, including names not used by any call. */
export function prospectiveCallScope(flow: FlowIndex, check: () => void, caller: CallScopeIndex = createCallScopeIndex(flow.model, check)) {
	const ix = caller.index, { ts } = ix, { bodyByToken, owners } = flow;
	const methods = new Set<string>(), writes = new Set<string>();
	const masks = new Uint8Array(ts.length);
	let mask = allContexts;
	const dynamic = new Set<Method | undefined>();
	const track = createBranchTracker(allContexts, flag => {
		// Client/Server/ThickClient cannot disambiguate execution sides in file mode.
		if (/^(?:thinclient|тонкийклиент|webclient|вебклиент|mobileclient|мобильныйклиент|mobileappclient|мобильноеприложениеклиент)$/u.test(flag)) { return [1, allContexts]; }
		if (/^(?:mobileappserver|мобильноеприложениесервер|mobilestandaloneserver|мобильныйавтономныйсервер)$/u.test(flag)) { return [4, allContexts]; }
		if (/^(?:externalconnection|внешнеесоединение)$/u.test(flag)) { return [8, 7]; }
	});
	for (const [i,t] of ts.entries()) {
		check();
		if (t.kind === 'preprocessor') { mask = track(t); }
		masks[i] = mask;
		if (t.kind === 'word' && ts[i-1]?.text !== '.' && (/^(?:выполнить|execute)$/iu.test(t.text) ||
			ts[i+1]?.text === '(' && /^(?:вычислить|eval)$/iu.test(t.text))) {
			dynamic.add(owners[bodyByToken[i]]);
		}
		if (!owners[bodyByToken[i]] && identifier(t) && ts[i+1]?.text === '=' &&
			(statementBoundary(ts[i-1]) || ts[i-1]?.keyword === 'endfunction' || ts[i-1]?.keyword === 'endprocedure' ||
				ts[i-1]?.text === ':' && identifier(ts[i-2]) && ts[i-3]?.text === '~')) { writes.add(t.text.toLowerCase()); }
		if (t.keyword === 'for' && !owners[bodyByToken[i]]) {
			const v = /^(?:each|каждого)$/iu.test(ts[i+1]?.text??'') ? ts[i+2] : ts[i+1];
			if (v && identifier(v)) { writes.add(v.text.toLowerCase()); }
		}
	}
	for (const body of flow.bodies) {
		check();
		if ('name' in body) { methods.add(body.name.text.toLowerCase()); }
	}
	return (site: BslExportSite, name: string): {
		visibility: BslExportSiteFact['visibility']; mask: number; method?: CallMethod;
	} => {
		check();
		const i = codeTokenAt(ts, site.position);
		if (i === undefined || !ix.complete || ts[i].kind === 'annotation' || ts[i].kind === 'preprocessor') {
			return {visibility:'unknown',mask:0};
		}
		const owner = owners[bodyByToken[i]];
		if (owner && (!flow.usable(owner,true) || i <= owner.headerEnd.codeIndex)) {
			return {visibility:'unknown',mask:0};
		}
		const scope = owner && caller.scope(owner);
		const k = name.toLowerCase(), binding = flow.binding(owner && methodKey(owner), {text:name});
		const shadowed = methods.has(k) || writes.has(k) || scope?.params.has(k) || scope?.declared.has(k) ||
			scope?.bareWrites.has(k) || owner && flow.assigned.get(methodKey(owner))?.has(k) ||
			binding !== 'none' && binding !== 'unknown';
		return {visibility:shadowed?'shadowed':dynamic.has(owner) || dynamic.has(undefined) || binding === 'unknown'?'unknown':'clear',
			mask:masks[i], method:scope?.method};
	};
}
