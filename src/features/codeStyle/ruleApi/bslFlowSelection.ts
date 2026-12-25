import type { BslFlowSelection } from '../contracts/bslFlow';
import { flowObject as object, flowNames as names, normalizeBslCallsSelection } from './bslCallsSelection';

const bad = (): never => { throw new TypeError('Недопустимый отбор сведений о потоке BSL.'); };
function integer(v: unknown, min:number) { return typeof v === 'number' && Number.isSafeInteger(v) && v >= min ? v : bad(); }
function flag(x:Record<string, unknown>, key:string) { if (Object.hasOwn(x,key) && x[key] !== true) { bad(); } return x[key] === true; }
export function normalizeBslFlowSelection(input:unknown): BslFlowSelection {
	const section = (input as {section?: unknown} | null)?.section;
	if (section === 'controlFlow') {
		const x = object(input,['section','kinds','topLevel']);
		const kinds = names(x.kinds,['if','for','while','try']) as ('if'|'for'|'while'|'try')[];
		return { section,kinds,...(flag(x,'topLevel') && {topLevel:true}) };
	}
	if (section === 'mutations') {
		const x = object(input,['section','methodNames','methodCalledNames','rowSourceMethodNames']);
		return {section, methodNames:names(x.methodNames), ...(Object.hasOwn(x,'methodCalledNames') && {methodCalledNames:names(x.methodCalledNames)}),
			...(Object.hasOwn(x,'rowSourceMethodNames') && {rowSourceMethodNames:names(x.rowSourceMethodNames)})};
	}
	if (section !== 'calls') { return bad(); }
	const x = object(input,['section','calls','assignmentRun','excludeLoops','excludeProtectedTryBody']);
	const calls = normalizeBslCallsSelection(x.calls);
	if (calls.resolve !== 'direct') { return bad(); }
	const flags = {...(flag(x,'excludeLoops') && {excludeLoops:true as const}),...(flag(x,'excludeProtectedTryBody') && {excludeProtectedTryBody:true as const})};
	if (!Object.hasOwn(x,'assignmentRun')) { return {section,calls,...flags}; }
	const a = object(x.assignmentRun,['minLength','literalStringArgumentIndex','referenceArgumentIndex','minDistinctLiteralValues']);
	function arg(k:string) { const index = integer(a[k],0); return calls.argumentIndexes?.includes(index) ? index : bad(); }
	if ('minDistinctLiteralValues' in a && !('literalStringArgumentIndex' in a)) { return bad(); }
	return {section,calls,...flags,assignmentRun:{minLength:integer(a.minLength,1),
		...('literalStringArgumentIndex' in a && {literalStringArgumentIndex:arg('literalStringArgumentIndex')}),
		...('referenceArgumentIndex' in a && {referenceArgumentIndex:arg('referenceArgumentIndex')}),
		...('minDistinctLiteralValues' in a && {minDistinctLiteralValues:integer(a.minDistinctLiteralValues,1)})}};
}
