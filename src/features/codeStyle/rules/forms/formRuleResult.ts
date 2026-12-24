import type { IssueLocation, RuleCheckResult, RuleIssue, UncheckedReason } from '../../contracts/diagnostics';
import type { FormCoverage, FormFactState } from '../../contracts/form';

export type FormOutcome = { key: string; state: FormFactState; reason?: string; message?: string; location?: IssueLocation };
export function formRuleResult(
	uri: string,
	coverage: FormCoverage,
	outcomes: readonly FormOutcome[],
): RuleCheckResult {
	const issues: RuleIssue[] = [],
		checkedPropertyKeys: string[] = [],
		unverifiedPropertyKeys: string[] = [];
	const reasons = new Map<string, string[]>();
	const formLocation = { uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } };
	for (const { key, state, reason, message, location = formLocation } of outcomes) {
		if (state === 'ignored') {
			continue;
		}
		if (state === 'unknown') {
			unverifiedPropertyKeys.push(key);
			const why = reason ?? 'Недостаточно сведений о форме.';
			const group = reasons.get(why);
			if (group) {
				group.push(key);
			} else {
				reasons.set(why, [key]);
			}
			continue;
		}
		checkedPropertyKeys.push(key);
		if (state === 'missing' && message) {
			issues.push({ anchor: key, location, message, propertyFindings: [{ propertyKey: key, message }] });
		}
	}
	const unchecked: UncheckedReason[] = [];
	for (const [reason, propertyKeys] of reasons) {
		unchecked.push({ code: 'form-fact-unknown', reason, propertyKeys });
	}
	for (const reason of coverage.reasons) {
		if (!reasons.has(reason)) {
			unchecked.push({ code: 'form-source-partial', reason });
		}
	}
	return { issues, checkedPropertyKeys, unverifiedPropertyKeys, ...(unchecked.length > 0 && { unchecked }) };
}
