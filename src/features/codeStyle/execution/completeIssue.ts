import type { CompactIssue } from '../core/requests/targetData';
import type { EffectiveRuleSettings } from '../contracts/rule';
import type { Issue, IssueLocation } from '../contracts/diagnostics';
import type { TargetDescriptor } from '../contracts/targets';

export function validIssueLocation(location: IssueLocation): boolean {
	const first = location?.range?.start;
	const last = location?.range?.end;
	return typeof location?.uri === 'string' && location.uri.startsWith('file:') &&
		Number.isSafeInteger(first?.line) && first.line >= 0 && Number.isSafeInteger(first.character) && first.character >= 0 &&
		Number.isSafeInteger(last?.line) && last.line >= 0 && Number.isSafeInteger(last.character) && last.character >= 0 &&
		(last.line > first.line || (last.line === first.line && last.character >= first.character));
}

/** Append fields in public Issue order to an owned normalized object or its structured clone. */
export function completeIssue(issue: CompactIssue, target: TargetDescriptor, settings: EffectiveRuleSettings,
	sourceVersion: string): void {
	const full = issue as { -readonly [K in keyof Issue]: Issue[K] };
	full.area = settings.area;
	full.category = settings.category;
	full.severity = settings.severity;
	full.projectKey = target.projectKey;
	full.sourceKey = target.sourceKey;
	full.targetKey = target.targetKey;
	full.sourceKind = target.sourceKind;
	full.sourceVersion = sourceVersion;
}
