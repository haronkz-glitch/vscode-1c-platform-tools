import type { FormCallArgumentFact, FormCallFilter, FormCallProjection } from '../../contracts/form';
import { localFormRoute, unresolvedRoute } from '../bsl/callRouting';
import type { CallSite, Side } from '../bsl/callFacts';
import { globalTargets, memberTargets, platformTarget, type PlatformTarget } from '../bsl/platformCalls';
import { accepts, type CallingSide, type FormCallIndex, type Scope } from './formCallIndex';
import { compatibilityPatch, dynamicBareNamesPossible } from './platformFormContext';

type Transfer = FormCallArgumentFact['transfer'];
export type Destination = Pick<FormCallArgumentFact, 'calleeKind' | 'transfer'> & { readonly cannotCross?: readonly Transfer[] };
export type Route = Destination & { side: Side };
export const serverTransfers: readonly Transfer[] = ['client-to-server-context', 'client-to-server-no-context'];
export const match = (values: readonly string[] | undefined, name?: string) =>
	!values || !!name && values.some(v => v.toLowerCase() === name.toLowerCase());

export function selectRoutes(routes: readonly Route[], f?: FormCallFilter) {
	const first = routes[0];
	const side = routes.every(r => r.side === first.side) ? first.side :
		routes.some(r => r.side === 'unknown') ? 'unknown' : 'both';
	const calleeKind = routes.every(r => r.calleeKind === first.calleeKind) ? first.calleeKind : 'unknown';
	const transfer = routes.every(r => r.transfer === first.transfer) ? first.transfer : 'unknown';
	let accepted = 0;
	for (const r of routes) {
		if (r.side !== 'unknown' && r.side !== 'both' && !match(f?.callerSides, r.side) && !match(f?.callerSides, side)) { continue; }
		if (r.calleeKind !== 'unknown' && !match(f?.calleeKinds, r.calleeKind) &&
			!(calleeKind === 'unknown' && f?.calleeKinds?.includes('unknown'))) { continue; }
		if (r.transfer === 'unknown') {
			if (r.cannotCross && f?.transfers?.every(t => r.cannotCross!.includes(t))) { continue; }
		} else if (!match(f?.transfers, r.transfer) && !(transfer === 'unknown' && f?.transfers?.includes('unknown'))) { continue; }
		accepted++;
	}
	if (!accepted) { return; }
	const partial = accepted !== routes.length || transfer === 'unknown' || side === 'unknown' ||
		!!f?.calleeKinds && calleeKind === 'unknown' && routes.some(r => r.calleeKind === 'unknown');
	return { side, calleeKind, transfer, partial };
}

export function platformDestination(target: PlatformTarget): Destination {
	return target.indirect ? { calleeKind: 'other', transfer: 'unknown', cannotCross: ['client-to-server-no-context'] }
		: { calleeKind: 'other', transfer: 'same-side' };
}

export function callerSides(side: Side): readonly Side[] {
	return side === 'both' ? ['client', 'server'] : [side];
}

/** Intersect visibility at the call with availability on the target side for the same flags. */
export function localTargets(index: FormCallIndex, site: CallSite, side: CallingSide, worlds = index.guards.all) {
	const defs = index.byName.get(site.callee.toLowerCase());
	if (!defs) { return [undefined]; }
	const position = site.calleeToken.codeIndex, { context } = index.source.caller.index;
	const active = index.guards.at(position) & index.guards.side(side) & worlds;
	if (!active) { return [undefined]; }
	let seen = 0, overlap = 0, declared = 0, uncertain = 0;
	const masks = defs.map(target => {
		const head = index.body(target).headerStart.codeIndex, to = target.method.side;
		const possible = index.guard(target);
		// Within one preprocessor branch a same-side declaration exists whenever the call does,
		// even if the condition itself cannot be represented by all the flag bits.
		const sameBranch = (to === side || to === 'both') && context[head] === context[position];
		const certain = sameBranch ? possible : index.guards.guaranteed(head);
		declared |= active & (certain | (side === 'client' ? certain >>> 1 : certain << 1));
		const visible = (mask: number) => {
			if (side === 'client' && to === 'server') { return active & mask & (mask >>> 1); }
			return side === 'server' && to === 'client' ? 0 : active & mask;
		};
		const mask = visible(possible), proven = visible(certain);
		uncertain |= mask & ~proven;
		overlap |= seen & mask;
		seen |= mask;
		return proven;
	});
	const result: (Scope | 'missing' | undefined)[] = [];
	if (declared !== active) { result.push('missing'); }
	if (seen !== declared || overlap || uncertain) { result.push(undefined); }
	for (const [i, target] of defs.entries()) {
		if (!(masks[i] & ~overlap)) { continue; }
		result.push(target.method.side === 'unknown' || index.damaged.has(target) ||
			defs.length > 1 && !accepts(target.method, site) ? undefined : target);
	}
	return result;
}

/** Both the route and the value of a chained call require the same visible owner and signature. */
export function directPlatform(index: FormCallIndex, site: CallSite, side: Side,
	projection?: FormCallProjection, dynamic = false, noLocalInBranch = false) {
	const scope = index.owner(site), name = site.callee.toLowerCase();
	if (side === 'unknown' || index.damaged.has(scope) || index.shadow(scope, name) || !noLocalInBranch && index.byName.has(name) ||
		index.byName.get(scope.method.name.toLowerCase())?.length !== 1) { return; }
	const targets = globalTargets(name);
	if (!targets) { return; }
	if (!scope.method.noContext && !site.platform &&
		(!projection?.own || !projection.rootsComplete || dynamic && dynamicBareNamesPossible(projection.compatibilityMode) ||
			projection.attributes.some(a => a.name.toLowerCase() === name))) { return; }
	const applicable = targets.filter(t => {
		if (t.owner === 'Global') { return true; }
		if (scope.method.noContext) { return false; }
		if (t.owner === 'ClientApplicationForm') { return true; }
		const desc = projection?.mainCertain && projection.main?.types;
		return desc && !desc.typeSets?.length && !desc.typeIds?.length && desc.types?.length === 1 &&
			t.owner === /^cfg:([A-Za-z]+Object)\.[^.\s]+$/u.exec(desc.types[0])?.[1];
	});
	const target = platformTarget(applicable, site, side, compatibilityPatch(projection?.compatibilityMode));
	if (!target) { return; }
	const next = (index.pairs.get(site.calleeToken.codeIndex + 1) ?? -2) + 1;
	if (index.ts[next]?.text === '.' && target.name !== 'Eval' &&
		(!target.result || !memberTargets(target.result, index.ts[next + 1]?.text ?? ''))) { return; }
	if (index.ts[next]?.text === '[' && !['Array', 'ValueList', 'FormDataCollection'].includes(target.result ?? '')) { return; }
	return target;
}

export function localRoutes(index: FormCallIndex, site: CallSite, projection?: FormCallProjection, dynamic = false): Route[] {
	const scope = index.owner(site), name = site.callee.toLowerCase();
	const side = index.side(scope, site.calleeToken.codeIndex);
	const defs = index.byName.get(name);
	const open = callerSides(side).map(s => ({ side: s, ...unresolvedRoute }));
	if (site.receiver || site.computed || site.neutralExcluded) { return open; }
	// In X = X(...) the call still binds to the declared method, even if X already holds a value.
	if (defs?.length) {
		const uncertain: Destination = { calleeKind: 'formMethod', transfer: 'unknown' };
		if (side === 'unknown') {
			const method = defs.length === 1 && !defs[0].method.conditional && defs[0].method;
			if (!method || method.side === 'unknown') { return [{ side, ...uncertain }]; }
			const cannotCross = method.side !== 'server' ? serverTransfers :
				[method.noContext ? 'client-to-server-context' : 'client-to-server-no-context'] as const;
			return [{ side, ...uncertain, cannotCross }];
		}
		const routes: Route[] = [];
		for (const s of callerSides(side) as readonly CallingSide[]) {
			for (const target of localTargets(index, site, s)) {
				if (target === 'missing') {
					const platform = directPlatform(index, site, s, projection, dynamic, true);
					routes.push({ side: s, ...(platform ? platformDestination(platform) : unresolvedRoute) });
					continue;
				}
				const resolved = target ? localFormRoute({ ...site, side: s }, [{ ...target.method, conditional: false }]) : uncertain;
				routes.push({ side: s, ...resolved });
			}
		}
		return routes;
	}
	if (index.shadow(scope, name)) { return open; }
	return callerSides(side).map(s => {
		if (site.platform?.kind === 'queryBox' && s === 'client') {
			return { side: s, calleeKind: 'other', transfer: 'same-side' };
		}
		const target = directPlatform(index, site, s, projection, dynamic);
		return { side: s, ...(target ? platformDestination(target) : unresolvedRoute) };
	});
}
