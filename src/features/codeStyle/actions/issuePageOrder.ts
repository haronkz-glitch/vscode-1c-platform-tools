import * as path from 'node:path';
import { sameOrUnder } from '../../../shared/projectLayout';
import type { Issue, UncheckedReason } from '../contracts/diagnostics';
import { keyOfPath } from '../core/identity';
import type { IssueReadSnapshot } from '../core/resultsReadiness';
import { compareText } from '../core/stableIdentity';
import { filePath } from '../sources/project/sourcePaths';
import type { IssueRequest } from './issuesOperations';

export const issueFilterFields = {
	area: 'area', category: 'category', severity: 'severity', ruleIds: 'ruleId', sourceKeys: 'sourceKey',
} as const;

export interface PageRow { field<K extends keyof Issue>(key: K): Issue[K] }
type PairIdentity = Pick<Issue, 'ruleId' | 'sourceKey' | 'targetKey'>;
export interface UncheckedRow {
	field<K extends keyof PairIdentity>(key: K): PairIdentity[K];
	uncheckedCount(): number;
	uncheckedAt(index: number): UncheckedReason | undefined;
}
export type PageScope = Omit<IssueReadSnapshot, 'issues' | 'unchecked' | 'targets'>;

export function checkedFile(uri: string, { root, excludedRoots }: PageScope['project']) {
	const absolute = filePath(uri);
	const relative = absolute && path.isAbsolute(absolute) ? path.relative(root, absolute) : undefined;
	if (!absolute || !relative || !sameOrUnder(absolute, root) || excludedRoots.some(dir => sameOrUnder(absolute, dir))) {
		throw new Error('Локация нарушения находится вне области проекта.');
	}
	return { relative: relative.split(path.sep).join('/'), key: keyOfPath(absolute) };
}

type Placement = { row: PageRow; id: string; ruleId: string; source: string; fileKey: string; line: number; column: number };
type ReasonRun = { row: UncheckedRow; start: number };
export interface PageOrder {
	rows: readonly PageRow[];
	files: ReadonlyMap<string, string>;
	targetRuleIds: ReadonlyMap<string, string>;
	missing: readonly string[];
	unchecked: readonly ReasonRun[];
	uncheckedTotal: number;
}
type Preparation = { value: PageOrder; weight: number } | { value: { issueId: string }; weight: number };

/** Cache positions, not public results, texts, range DTOs or unchecked payloads. */
export function prepareOrder(scope: PageScope, request: IssueRequest, descriptors: ReadonlySet<string>,
	issues: Iterable<PageRow>, pairs: Iterable<UncheckedRow>): Preparation {
	const { project, settings } = scope;
	const sources = new Set(scope.sourceKeys);
	const conditions = request.action === 'listIssues' ? (Object.entries(request.filters) as
		[keyof typeof issueFilterFields, readonly string[]][]).map(([k, values]) => [issueFilterFields[k], new Set(values)] as const) : [];
	const missing = new Set(request.action === 'getIssueDetails' ? request.issueIds : []);
	const requestedPairs = request.action === 'getIssueDetails' ? new Set<string>() : undefined;
	const files = new Map<string, string>();
	const targetRuleIds = new Map<string, string>();
	const positions: Placement[] = [];
	let previous: { uri: string; key: string } | undefined;
	let fileWeight = 0, ownerWeight = 0;
	for (const row of issues) {
		const ruleId = row.field('ruleId'), source = row.field('sourceKey'), id = row.field('id');
		const effective = Object.hasOwn(settings.rules, ruleId) ? settings.rules[ruleId] : undefined;
		if (row.field('projectKey') !== project.key || !sources.has(source) || !effective?.enabled || !descriptors.has(ruleId) ||
			row.field('area') !== effective.area || row.field('category') !== effective.category || row.field('severity') !== effective.severity) {
			return { value: { issueId: id }, weight: 64 + id.length * 2 };
		}
		// The explicit snapshot historically chooses the first admitted basis of each target,
		// before the caller's filter. Preserve that choice without holding target DTOs.
		if (request.detail === 'full') {
			const targetKey = row.field('targetKey');
			if (!targetRuleIds.has(targetKey)) {
				targetRuleIds.set(targetKey, ruleId);
				ownerWeight += 96 + (targetKey.length + ruleId.length) * 2;
			}
		}
		if (requestedPairs && !missing.delete(id) || conditions.some(([k, ids]) => !ids.has(row.field(k)))) { continue; }
		const { uri, range: { start } } = row.field('location');
		if (previous?.uri !== uri) {
			const { relative, key } = checkedFile(uri, project);
			if (!files.has(uri)) { fileWeight += 96 + (relative.length + uri.length) * 2; }
			files.set(uri, relative);
			previous = { key, uri };
		}
		positions.push({ row, source, fileKey: previous.key, line: start.line, column: start.character, ruleId, id });
		requestedPairs?.add(JSON.stringify([ruleId, row.field('targetKey')]));
	}
	positions.sort((a, b) => compareText(a.source, b.source) || compareText(a.fileKey, b.fileKey) ||
		a.line - b.line || a.column - b.column || compareText(a.ruleId, b.ruleId) || compareText(a.id, b.id));
	const unchecked: ReasonRun[] = [];
	let uncheckedTotal = 0;
	if (!requestedPairs || requestedPairs.size > 0) {
		for (const row of pairs) {
			const count = row.uncheckedCount();
			if (!count) { continue; }
			const rule = row.field('ruleId');
			if (requestedPairs && !requestedPairs.has(JSON.stringify([rule, row.field('targetKey')]))) { continue; }
			if (conditions.some(([k, ids]) => {
				const value = k === 'ruleId' || k === 'sourceKey' ? row.field(k) : settings.rules[rule]?.[k];
				return value === undefined || !ids.has(value);
			})) { continue; }
			unchecked.push({ row, start: uncheckedTotal });
			uncheckedTotal += count;
		}
	}
	const absent = [...missing];
	return { value: { rows: positions.map(p => p.row), files, targetRuleIds, missing: absent, unchecked, uncheckedTotal },
		weight: 256 + fileWeight + ownerWeight + positions.length * 48 + unchecked.length * 96 +
			absent.reduce((n, id) => n + 32 + id.length * 2, 0) };
}

export function reasonAt(order: PageOrder, index: number) {
	let lo = 0, hi = order.unchecked.length;
	while (hi - lo > 1) {
		const mid = lo + Math.floor((hi - lo) / 2);
		if (order.unchecked[mid].start <= index) { lo = mid; } else { hi = mid; }
	}
	const { start, row } = order.unchecked[lo];
	const { code, reason, propertyKeys } = row.uncheckedAt(index - start)!;
	return { ruleId: row.field('ruleId'), targetKey: row.field('targetKey'), sourceKey: row.field('sourceKey'),
		code, reason, ...(propertyKeys && { propertyKeys: [...propertyKeys] }) };
}
