import type { BslFlowSelection, BslMemberAccessesSelection, LocalObjectKind, LocalOperationKind, LocalPatternKind } from '../contracts/bslFlow';
import type { NormalizedCallsSelection } from './bslCallsSelection';
import { names, object } from './bslSelection';

const bad = (): never => { throw new TypeError('Недопустимый отбор сведений о потоке BSL.'); };
function choices<T extends string>(input: unknown, valid: readonly T[]): T[] {
	const canonical = new Map(valid.map(key => [key.toLowerCase(), key]));
	return names(input).map(key => canonical.get(key.toLowerCase()) ?? bad());
}
function integer(v: unknown, min:number) { return typeof v === 'number' && Number.isSafeInteger(v) && v >= min ? v : bad(); }
function flag(x:Record<string, unknown>, key:string) { if (Object.hasOwn(x,key) && x[key] !== true) { bad(); } return x[key] === true; }
export function normalizeBslFlowSelection(input: unknown): BslFlowSelection {
	const x = object(input, ['section', 'filter', 'rowSourceMethodNames', 'include']);
	const { section } = x;
	if ('rowSourceMethodNames' in x && section !== 'mutations') { return bad(); }
	if ('include' in x && section !== 'pathAssignments') { return bad(); }
	if (section === 'pathAssignments') {
		const f = 'filter' in x && object(x.filter, ['methodNames','memberNames'],true);
		const i = 'include' in x && object(x.include, ['context','prefixMembers'],true);
		if (i && !flag(i,'context')) { return bad(); }
		return { section, ...(f && {filter:{
			...('methodNames' in f && {methodNames:names(f.methodNames)}),
			...('memberNames' in f && {memberNames:names(f.memberNames)}),
		}}), ...(i && {include:{context:true as const,
			...('prefixMembers' in i && {prefixMembers:names(i.prefixMembers)}),
		}}) };
	}
	if (section === 'branchTails') {
		if ('filter' in x) { return bad(); }
		return { section };
	}
	if (section === 'mutations') {
		const f = 'filter' in x && object(x.filter, ['methodNames', 'methodCalledNames'], true);
		return { section, ...(f && { filter: {
			...('methodNames' in f && { methodNames: names(f.methodNames) }),
			...('methodCalledNames' in f && { methodCalledNames: names(f.methodCalledNames) }),
		} }), ...('rowSourceMethodNames' in x && { rowSourceMethodNames: names(x.rowSourceMethodNames) }) };
	}
	if (section === 'controlFlow') {
		if (!('filter' in x)) { return { section }; }
		const f = object(x.filter, ['kinds', 'topLevel'], true);
		return { section, filter: {
			...('kinds' in f && { kinds: names(f.kinds, ['if','for','while','try']) as ('if'|'for'|'while'|'try')[] }),
			...(flag(f, 'topLevel') && { topLevel: true }),
		} };
	}
	if (section !== 'localPatterns') { return bad(); }
	if (!('filter' in x)) { return { section }; }
	const f = object(x.filter, ['kinds', 'receiverKinds', 'methodNames', 'operationKinds'], true);
	const methodNames = 'methodNames' in f ? names(f.methodNames).map(name => name.toLowerCase()) : undefined;
	if (methodNames?.some(name => !/^[_\p{L}][\p{L}\p{M}\p{N}_]*$/u.test(name))) { return bad(); }
	return { section, filter: {
		...('kinds' in f && { kinds: choices<LocalPatternKind>(f.kinds, ['assignmentRun', 'foreach', 'if']) }),
		...('receiverKinds' in f && { receiverKinds: choices<LocalObjectKind>(f.receiverKinds, ['array', 'structure', 'valueTable', 'valueTableRow', 'map']) }),
		...(methodNames && { methodNames }),
		...('operationKinds' in f && { operationKinds: choices<LocalOperationKind>(f.operationKinds, ['assign', 'call', 'if']) }),
	} };
}

export function normalizeBslMemberAccessesSelection(input: unknown = {}): BslMemberAccessesSelection {
	const x = object(input, ['filter']);
	if (!('filter' in x)) { return {}; }
	const f = object(x.filter, ['access', 'names'], true);
	return { filter: {
		...('access' in f && { access: names(f.access, ['read', 'write']) as ('read' | 'write')[] }),
		...('names' in f && { names: names(f.names).map(name => name.toLowerCase()) }),
	} };
}

export function normalizeCallsFlow(input: unknown, argumentIndexes: NormalizedCallsSelection['argumentIndexes']) {
	const x = object(input, ['assignmentRun','excludeLoops','excludeProtectedTryBody']);
	const flags = {...(flag(x,'excludeLoops') && {excludeLoops:true as const}),...(flag(x,'excludeProtectedTryBody') && {excludeProtectedTryBody:true as const})};
	if (!Object.hasOwn(x,'assignmentRun')) { return flags; }
	const a = object(x.assignmentRun,['minLength','literalStringArgumentIndex','referenceArgumentIndex','minDistinctLiteralValues']);
	function arg(k:string) { const index = integer(a[k],0); return argumentIndexes === 'all' || argumentIndexes?.has(index) ? index : bad(); }
	if ('minDistinctLiteralValues' in a && !('literalStringArgumentIndex' in a)) { return bad(); }
	return {...flags,assignmentRun:{minLength:integer(a.minLength,1),
		...('literalStringArgumentIndex' in a && {literalStringArgumentIndex:arg('literalStringArgumentIndex')}),
		...('referenceArgumentIndex' in a && {referenceArgumentIndex:arg('referenceArgumentIndex')}),
		...('minDistinctLiteralValues' in a && {minDistinctLiteralValues:integer(a.minDistinctLiteralValues,1)})}};
}
