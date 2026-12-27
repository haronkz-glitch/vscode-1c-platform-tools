import type { BslCallFilter, BslCallsSelection, BslCallSyntaxSelection } from '../contracts/bslCalls';
import { objectMap } from '../analysis/forms/selection';

const enums: Partial<Record<keyof BslCallFilter, readonly string[]>> = {
	callerSides: ['client', 'server', 'both', 'unknown'], loopKinds: ['for', 'while'],
	transfers: ['client-to-server-context', 'client-to-server-no-context', 'same-side', 'unknown'],
	calleeKinds: ['formMethod', 'commonModule', 'other', 'unknown'],
};
const bad = (): never => { throw new TypeError('Недопустимый отбор сведений о вызовах BSL.'); };
const nonempty = (x: unknown): x is string => typeof x === 'string' && x.trim().length > 0;
function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
	if (!objectMap(value) || Reflect.ownKeys(value).some(k => typeof k !== 'string' || !keys.includes(k))) { return bad(); }
	return value;
}
function names(value: unknown, options?: readonly string[]): string[] {
	if (!Array.isArray(value)) { return bad(); }
	const result = new Map<string, string>();
	for (const s of value) {
		if (!nonempty(s) || (options && !options.includes(s))) { return bad(); }
		if (!result.has(s.toLowerCase())) { result.set(s.toLowerCase(), s); }
	}
	return [...result.values()];
}
export function normalizeBslCallsSelection(value: BslCallSyntaxSelection): BslCallSyntaxSelection;
export function normalizeBslCallsSelection(value: BslCallsSelection): BslCallsSelection;
export function normalizeBslCallsSelection(value: unknown): BslCallsSelection | BslCallSyntaxSelection;
export function normalizeBslCallsSelection(value: unknown): BslCallsSelection | BslCallSyntaxSelection {
	if (objectMap(value) && value.resolve === 'syntax') {
		const x = object(value, ['resolve', 'filter']);
		const filter = object(x.filter, ['calleeNames']);
		if (!Object.hasOwn(x, 'resolve') || !Object.hasOwn(x, 'filter') || !Object.hasOwn(filter, 'calleeNames')) { return bad(); }
		return { resolve: 'syntax', filter: { calleeNames: names(filter.calleeNames) } };
	}
	const x = object(value, ['resolve', 'filter', 'argumentIndexes', 'providerExports', 'includeSimpleConditionalExports']);
	if (!Object.hasOwn(x, 'resolve') || (x.resolve !== 'none' && x.resolve !== 'direct')) { return bad(); }
	const withGuard = Object.hasOwn(x, 'includeSimpleConditionalExports');
	if (withGuard && (x.resolve !== 'direct' || x.includeSimpleConditionalExports !== true)) { return bad(); }
	let filter: BslCallFilter | undefined;
	if (Object.hasOwn(x, 'filter')) {
		const f = object(x.filter, ['callerMethods', 'calleeNames', 'receiverNames', ...Object.keys(enums)]);
		if (x.resolve === 'none' && (Object.hasOwn(f, 'transfers') || Object.hasOwn(f, 'calleeKinds'))) { return bad(); }
		filter = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, names(v, enums[k as keyof BslCallFilter])]));
	}
	let argumentIndexes: number[] | undefined;
	if (Object.hasOwn(x, 'argumentIndexes')) {
		if (!Array.isArray(x.argumentIndexes) || [...x.argumentIndexes].some(i => !Number.isSafeInteger(i) || i < 0)) { return bad(); }
		argumentIndexes = [...new Set<number>(x.argumentIndexes)];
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
	return { resolve: x.resolve, ...(withGuard && { includeSimpleConditionalExports: true }), ...(filter && { filter }), ...(argumentIndexes && { argumentIndexes }), ...(providerExports && { providerExports }) };
}
// Only the AND filters limit sites; empty optional projections suppress fields, not the call itself.
export function emptyBslCallsSelection(selection: BslCallsSelection): boolean {
	return Object.values(selection.filter ?? {}).some((values: readonly string[]) => values.length === 0);
}

export { object as flowObject, names as flowNames };
