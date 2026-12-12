import type { EffectiveRuleSettings, Issue, IssueLocation, PropertyCoverage, RuleCheckResult, RuleDefinition, RuleIssue, TargetDescriptor } from './types';
import { compareText, stableIssueId } from './stableIdentity';

export function normalizeLocation({ uri, range }: IssueLocation, canonical: (uri: string) => string): IssueLocation {
	const { start, end } = range;
	const first = { line: start.line, character: start.character };
	const last = { line: end.line, character: end.character };
	if (typeof uri !== 'string' || !uri.startsWith('file:') ||
		![first.line, first.character, last.line, last.character].every(n => Number.isSafeInteger(n) && n >= 0) ||
		last.line < first.line || (last.line === first.line && last.character < first.character)) {
		throw new Error('Правило вернуло некорректную локацию.');
	}
	return { uri: canonical(uri), range: { start: first, end: last } };
}

export function unpackRuleResult(raw: RuleCheckResult): PropertyCoverage & {
	entries: readonly RuleIssue[]; skipped: boolean; checked: ReadonlySet<string>;
} {
	const skipped = 'status' in raw && raw.status === 'skipped';
	const checkedPropertyKeys = 'checkedPropertyKeys' in raw ? raw.checkedPropertyKeys : undefined;
	const unverifiedPropertyKeys = 'unverifiedPropertyKeys' in raw ? raw.unverifiedPropertyKeys : undefined;
	const entries = skipped ? [] : 'issues' in raw ? raw.issues : raw;
	if (!Array.isArray(entries) || [checkedPropertyKeys, unverifiedPropertyKeys].some(keys =>
		keys !== undefined && (!Array.isArray(keys) || !keys.every(key => typeof key === 'string' && key.trim())))) {
		throw new Error('Некорректный результат проверки правила.');
	}
	const checked = new Set(checkedPropertyKeys);
	if (unverifiedPropertyKeys?.some(key => checked.has(key))) {
		throw new Error('Проверенное свойство помечено как непроверенное.');
	}
	return { entries, skipped, checked, checkedPropertyKeys, unverifiedPropertyKeys };
}

export function normalizeIssues(raw: readonly RuleIssue[], rule: RuleDefinition, target: TargetDescriptor,
	{ area, category, severity }: EffectiveRuleSettings, sourceVersion: string, canonical: (uri: string) => string,
	checked: ReadonlySet<string>): readonly Issue[] {
	const normalizeIssueLocation = (location: IssueLocation) => normalizeLocation(location, canonical);
	const validated: RuleIssue[] = [];
	for (const issue of raw) {
		const relatedLocations = issue?.relatedLocations ?? undefined;
		if (!issue || typeof issue.message !== 'string' || !issue.message.trim() ||
			!Array.isArray(relatedLocations ?? []) ||
			(issue.anchor !== undefined && (typeof issue.anchor !== 'string' || issue.anchor.length === 0))) {
			throw new Error('Правило вернуло некорректную локацию или сообщение.');
		}
		const identity = issue as Partial<Issue>;
		if ((identity.projectKey !== undefined && identity.projectKey !== target.projectKey) ||
			(identity.sourceKey !== undefined && identity.sourceKey !== target.sourceKey) ||
			(identity.targetKey !== undefined && identity.targetKey !== target.targetKey)) {
			throw new Error('Замечание относится к другой проверяемой цели.');
		}
		if (issue.fix !== undefined && (!rule.fix || !issue.fix || typeof issue.fix.kind !== 'string' ||
			!issue.fix.kind.trim() || (issue.fix.description !== undefined && typeof issue.fix.description !== 'string'))) {
			throw new Error('Правило вернуло недопустимое описание исправления.');
		}
		if ((issue.propertyFindings !== undefined && (!Array.isArray(issue.propertyFindings) ||
			issue.propertyFindings.some(f => !f || typeof f.propertyKey !== 'string' || !f.propertyKey.trim() ||
				typeof f.message !== 'string' || !f.message.trim()))) ||
			(issue.profileId !== undefined && (typeof issue.profileId !== 'string' || !issue.profileId.trim())) ||
			(issue.profileLabel !== undefined && (typeof issue.profileLabel !== 'string' || !issue.profileLabel.trim())) ||
			(issue.propertyDifferences !== undefined && (!Array.isArray(issue.propertyDifferences) ||
				issue.propertyDifferences.some(d => !d || typeof d.propertyKey !== 'string' || !d.propertyKey.trim() ||
					typeof d.message !== 'string' || !d.message.trim() || ![d.actual, d.expected].every(value =>
						typeof value === 'boolean' || typeof value === 'string'))))) {
			throw new Error('Правило вернуло некорректное описание отличий свойств.');
		}
		validated.push({
			message: issue.message, anchor: issue.anchor, fix: issue.fix && { kind: issue.fix.kind, ...(issue.fix.description === undefined ? {} : { description: issue.fix.description }) },
			profileId: issue.profileId, profileLabel: issue.profileLabel,
			propertyFindings: issue.propertyFindings?.map(({ propertyKey, message }) => ({ propertyKey, message })),
			propertyDifferences: issue.propertyDifferences?.map(({ propertyKey, actual, expected, message }) =>
				({ propertyKey, actual, expected, message })),
			location: normalizeIssueLocation(issue.location),
			relatedLocations: relatedLocations && Array.from(relatedLocations, normalizeIssueLocation),
		});
	}
	validated.sort((a, b) =>
		compareText(a.location.uri, b.location.uri) ||
		a.location.range.start.line - b.location.range.start.line ||
		a.location.range.start.character - b.location.range.start.character ||
		compareText(a.anchor ?? '', b.anchor ?? '') || compareText(a.message, b.message));
	const duplicates = new Map<string, number>();
	const issues = validated.map((issue) => {
		const anchor = issue.anchor ?? JSON.stringify([issue.location.uri, issue.location.range, issue.message]);
		const occurrence = duplicates.get(anchor) ?? 0;
		duplicates.set(anchor, occurrence + 1);
		return {
			...issue, id: stableIssueId(rule.id, target, anchor, occurrence),
			ruleId: rule.id, area, category, severity,
			projectKey: target.projectKey, sourceKey: target.sourceKey,
			targetKey: target.targetKey, sourceKind: target.sourceKind,
			sourceVersion,
		};
	});
	if (issues.some(issue => issue.propertyFindings?.some(finding => !checked.has(finding.propertyKey)))) {
		throw new Error('Замечание относится к непроверенному свойству.');
	}
	return issues;
}
