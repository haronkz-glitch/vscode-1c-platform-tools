import type { BslCallFilter, BslCallsSelection, BslCallSitesSelection } from '../contracts/bslCalls';
import { names, object } from './bslSelection';
import { normalizeCallsFlow } from './bslFlowSelection';

export type NormalizedCallsSelection<T extends BslCallsSelection = BslCallsSelection> = {
	[K in keyof T]: K extends 'argumentIndexes' ? ReadonlySet<number> | 'all' : T[K];
};

const enums: Partial<Record<keyof BslCallFilter, readonly string[]>> = {
	callerSides: ['client', 'server', 'both', 'unknown'], loopKinds: ['for', 'while'],
	transfers: ['client-to-server-context', 'client-to-server-no-context', 'same-side', 'unknown'],
	calleeKinds: ['formMethod', 'commonModule', 'other', 'unknown'],
};
const bad = (): never => { throw new TypeError('Недопустимый отбор сведений о вызовах BSL.'); };
const nonempty = (x: unknown): x is string => typeof x === 'string' && x.trim().length > 0;
export function normalizeBslCallSitesSelection(value: unknown = {}): BslCallSitesSelection {
	const x = object(value, ['filter']);
	if (!('filter' in x)) { return {}; }
	const filter = object(x.filter, ['calleeNames'], true);
	return { filter: { calleeNames: names(filter.calleeNames) } };
}

export function normalizeBslCallsSelection(value: unknown): NormalizedCallsSelection {
	const x = object(value, ['resolve', 'filter', 'argumentIndexes', 'providerExports', 'includeSimpleConditionalExports', 'flow']);
	if (!Object.hasOwn(x, 'resolve') || (x.resolve !== 'none' && x.resolve !== 'direct')) { return bad(); }
	const withGuard = Object.hasOwn(x, 'includeSimpleConditionalExports');
	if (withGuard && (x.resolve !== 'direct' || x.includeSimpleConditionalExports !== true)) { return bad(); }
	let filter: BslCallFilter | undefined;
	if (Object.hasOwn(x, 'filter')) {
		const f = object(x.filter, ['callerMethods', 'calleeNames', 'receiverNames', ...Object.keys(enums)], true);
		if (x.resolve === 'none' && (Object.hasOwn(f, 'transfers') || Object.hasOwn(f, 'calleeKinds'))) { return bad(); }
		filter = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, names(v, enums[k as keyof BslCallFilter])]));
	}
	let argumentIndexes: NormalizedCallsSelection['argumentIndexes'];
	if (x.argumentIndexes === 'all') { argumentIndexes = 'all'; }
	else if (Object.hasOwn(x, 'argumentIndexes')) {
		const input = x.argumentIndexes;
		if (!Array.isArray(input)) { return bad(); }
		const indexes = new Set<number>();
		for (let i = 0; i < input.length; i++) {
			const index = input[i];
			if (!Object.hasOwn(input, i) || !Number.isSafeInteger(index) || index < 0) { return bad(); }
			indexes.add(index);
		}
		argumentIndexes = indexes;
	}
	let providerExports: BslCallsSelection['providerExports'];
	if (Object.hasOwn(x, 'providerExports')) {
		if (x.resolve === 'none' || !Array.isArray(x.providerExports)) { return bad(); }
		const grouped = new Map<string, { receiverName: string; methods: Map<string, string> }>();
		for (const item of x.providerExports) {
			const p = object(item, ['receiverName', 'methodNames']);
			if (!Object.hasOwn(p, 'receiverName') || !Object.hasOwn(p, 'methodNames') || !nonempty(p.receiverName)) { return bad(); }
			const key = p.receiverName.toLowerCase(), entry = grouped.get(key) ?? { receiverName: p.receiverName, methods: new Map<string, string>() };
			for (const n of names(p.methodNames)) { if (!entry.methods.has(n.toLowerCase())) { entry.methods.set(n.toLowerCase(), n); } }
			grouped.set(key, entry);
		}
		providerExports = [...grouped.values()].map(p => ({ receiverName: p.receiverName, methodNames: [...p.methods.values()] }));
	}
	if ('flow' in x && x.resolve !== 'direct') { return bad(); }
	return { resolve: x.resolve, ...(withGuard && { includeSimpleConditionalExports: true }),
		...(filter && { filter }), ...(argumentIndexes && { argumentIndexes }), ...(providerExports && { providerExports }),
		...('flow' in x && { flow: normalizeCallsFlow(x.flow, argumentIndexes) }) } as NormalizedCallsSelection;
}
// Only the AND filters limit sites; empty optional projections suppress fields, not the call itself.
export function emptyBslCallsSelection(selection: NormalizedCallsSelection): boolean {
	return Object.values(selection.filter ?? {}).some((values: readonly string[]) => values.length === 0);
}
