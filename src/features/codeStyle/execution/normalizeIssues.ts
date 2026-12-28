import type { EffectiveRuleSettings, RuleDefinition } from '../contracts/rule';
import type { Issue, IssueLocation, PropertyCoverage, RuleCheckResult, RuleIssue, UncheckedReason } from '../contracts/diagnostics';
import type { TargetDescriptor } from '../contracts/targets';
import type { CompactIssue } from '../core/requests/targetData';
import { completeIssue, validIssueLocation } from './completeIssue';
import { compareText, createIssueIdFactory, stableIssueId } from '../core/stableIdentity';

function normalizeLocation({ uri, range }: IssueLocation, canonical: (uri: string) => string): IssueLocation {
	const { start, end } = range;
	const location = { uri, range: {
		start: { line: start.line, character: start.character },
		end: { line: end.line, character: end.character },
	} };
	if (!validIssueLocation(location)) { throw new Error('Правило вернуло некорректную локацию.'); }
	location.uri = canonical(uri);
	return location;
}

export function unpackRuleResult(raw: RuleCheckResult): PropertyCoverage & {
	entries: readonly RuleIssue[]; skipped: boolean; checked: ReadonlySet<string>;
} {
	const skipped = 'status' in raw && raw.status === 'skipped';
	const checkedPropertyKeys = 'checkedPropertyKeys' in raw ? raw.checkedPropertyKeys : undefined;
	const unverifiedPropertyKeys = 'unverifiedPropertyKeys' in raw ? raw.unverifiedPropertyKeys : undefined;
	const unchecked = 'unchecked' in raw ? raw.unchecked : undefined;
	const entries = skipped ? [] : 'issues' in raw ? raw.issues : raw;
	if (!Array.isArray(entries) || !validKeys(checkedPropertyKeys) || !validKeys(unverifiedPropertyKeys) ||
		!validUnchecked(unchecked) || skipped && unchecked !== undefined) {
		throw new Error('Некорректный результат проверки правила.');
	}
	const checked = new Set(checkedPropertyKeys);
	if (unverifiedPropertyKeys?.some(key => checked.has(key))) {
		throw new Error('Проверенное свойство помечено как непроверенное.');
	}
	return { entries, skipped, checked, checkedPropertyKeys, unverifiedPropertyKeys, unchecked: normalizeUnchecked(unchecked) };
}

export function validKeys(keys: unknown): boolean {
	return keys === undefined || Array.isArray(keys) && keys.every(key => typeof key === 'string' && !!key.trim());
}

export function validUnchecked(value: unknown): value is readonly UncheckedReason[] | undefined {
	return value === undefined || Array.isArray(value) && value.every(item => item &&
		typeof item.code === 'string' && /^[a-z][a-z0-9-]*$/u.test(item.code) &&
		typeof item.reason === 'string' && !!item.reason.trim() && validKeys(item.propertyKeys));
}

function normalizeUnchecked(value: readonly UncheckedReason[] | undefined): readonly UncheckedReason[] | undefined {
	if (!value?.length) { return undefined; }
	const groups = new Map<string, UncheckedReason>();
	for (const { code, reason, propertyKeys } of value) {
		const key = JSON.stringify([code, reason]);
		const previous = groups.get(key);
		const keys = propertyKeys && (!previous || previous.propertyKeys)
			? [...new Set([...(previous?.propertyKeys ?? []), ...propertyKeys])] : undefined;
		groups.set(key, { code, reason, ...(keys && { propertyKeys: keys }) });
	}
	return [...groups.values()];
}

export function normalizeIssues(raw: readonly RuleIssue[], rule: RuleDefinition, target: TargetDescriptor,
	settings: EffectiveRuleSettings, sourceVersion: string, canonical: (uri: string) => string,
	checked: ReadonlySet<string>, format?: 'compact'): readonly CompactIssue[] {
	const normalizeIssueLocation = (location: IssueLocation) => normalizeLocation(location, canonical);
	const validated: (RuleIssue & { id: string; ruleId: string })[] = [];
	for (const issue of raw) {
		const relatedLocations = issue?.relatedLocations ?? undefined;
		if (!issue || typeof issue.message !== 'string' || !issue.message.trim() ||
			(relatedLocations !== undefined && !Array.isArray(relatedLocations)) ||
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
			id: '', ruleId: '',
		});
	}
	validated.sort((a, b) =>
		compareText(a.location.uri, b.location.uri) ||
		a.location.range.start.line - b.location.range.start.line ||
		a.location.range.start.character - b.location.range.start.character ||
		compareText(a.anchor ?? '', b.anchor ?? '') || compareText(a.message, b.message));
	const batchId = validated.length > 1 ? createIssueIdFactory(target) : undefined;
	const duplicates = new Map<string, number>();
	for (const issue of validated) {
		const anchor = issue.anchor ?? JSON.stringify([issue.location.uri, issue.location.range, issue.message]);
		const occurrence = duplicates.get(anchor) ?? 0;
		duplicates.set(anchor, occurrence + 1);
		issue.id = batchId ? batchId(rule.id, anchor, occurrence) : stableIssueId(rule.id, target, anchor, occurrence);
		issue.ruleId = rule.id;
		if (!format) { completeIssue(issue, target, settings, sourceVersion); }
	}
	if (validated.some(issue => issue.propertyFindings?.some(finding => !checked.has(finding.propertyKey)))) {
		throw new Error('Замечание относится к непроверенному свойству.');
	}
	return validated;
}
