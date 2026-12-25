import * as assert from 'node:assert/strict';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import type { BslCallFact, BslCallsResult, BslCallsSelection } from '../../features/codeStyle/contracts/bslCalls';
import type { RuleContext, RuleDefinition } from '../../features/codeStyle/contracts/rule';

export const span = { start: { line: 3, character: 12 }, end: { line: 3, character: 16 } };
export const load = (id: string): RuleDefinition => require(fixturePath('..', '..', '..', 'user-rules', id + '.js'));
export const site = (extra: Partial<BslCallFact> = {}): BslCallFact => ({
	key: 'call:3:12', callerMethod: 'Click', callerSide: 'client', calleeName: 'Save', calleeKind: 'formMethod',
	transfer: 'client-to-server-context', argumentCount: 0,
	location: { uri: 'file:///cf/Forms/Form/Ext/Form/Module.bsl', range: span },
	loop: { id: 1, kind: 'for', phase: 'body', keywordRange: span }, ...extra,
});
export async function check(rule: RuleDefinition, answer: BslCallsResult) {
	const calls: BslCallsSelection[] = [];
	const output = await rule.check({ checkCancellation: () => {}, analyzeBslCalls: async (q: BslCallsSelection) => {
		calls.push(q); return answer;
	} } as RuleContext);
	assert.equal(calls.length, 1, 'каждое правило делает только одну адресную выборку');
	assert.ok(Array.isArray(output));
	return { issues: output, selection: calls[0] };
}
