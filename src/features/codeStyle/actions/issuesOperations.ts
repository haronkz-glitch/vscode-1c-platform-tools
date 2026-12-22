import * as path from 'node:path';
import { sameOrUnder } from '../../../shared/projectLayout';
import { createCache } from '../cache/cache';
import { keyOfPath } from '../core/identity';
import type { IssueReadSnapshot } from '../core/resultsReadiness';
import { compareText, stableHash } from '../core/stableIdentity';
import type { CheckMode, RuleDescriptor } from '../core/types';
import type { CodeStyleError, TargetDescriptor } from '../contracts/targets';
import type { Issue, IssueLocation } from '../contracts/diagnostics';
import { filePath } from '../sources/project/sourcePaths';
import { createIssueCursor } from './issueCursor';
import { actionData, boundedIssueCauses, ISSUE_DATA_LIMIT } from './issuesResponse';
import type { ActionContext, ActionResult, JsonObject } from './types';

export const issueFilterFields = {
	area: 'area', category: 'category', severity: 'severity', ruleIds: 'ruleId', sourceKeys: 'sourceKey',
} as const;
export type IssueFilterKey = keyof typeof issueFilterFields;
type IssueFilters = Partial<Record<IssueFilterKey, readonly string[]>>;
export type IssueRequest = { readonly limit: number; readonly cursor?: string } & (
	{ readonly action: 'listIssues'; readonly detail: 'brief' | 'full'; readonly filters: IssueFilters } |
	{ readonly action: 'getIssueDetails'; readonly detail: 'full'; readonly issueIds: readonly string[] }
);

export type PageQuery = { request: IssueRequest; marker?: { position: number; revision: string }; project: string; fingerprint: string };

export function failure(projectKey: string, checkMode: CheckMode | undefined, code: string, message: string,
	extra: JsonObject = {}): ActionResult {
	return {
		success: false, incomplete: false, error: { code, message },
		data: { ...extra, status: 'error', projectKey, ...(checkMode !== undefined && { checkMode }) },
	};
}

function technicalReason({ code, message, projectKey, sourceKey, targetKey, ruleId, sourceKind,
	repositoryKey, repositoryRoot, path }: CodeStyleError): JsonObject {
	return {
		code, message,
		...(projectKey !== undefined && { projectKey }), ...(sourceKey !== undefined && { sourceKey }),
		...(targetKey !== undefined && { targetKey }), ...(ruleId !== undefined && { ruleId }),
		...(sourceKind !== undefined && { sourceKind }), ...(repositoryKey !== undefined && { repositoryKey }),
		...(repositoryRoot !== undefined && { repositoryRoot }), ...(path !== undefined && { path }),
	};
}

function checkedFile(uri: string, { root, excludedRoots }: IssueReadSnapshot['project']) {
	const absolute = filePath(uri);
	const relative = absolute && path.isAbsolute(absolute) ? path.relative(root, absolute) : undefined;
	// The store already verified physical ownership when it accepted the result.
	if (!absolute || !relative || !sameOrUnder(absolute, root) ||
		excludedRoots.some(excluded => sameOrUnder(absolute, excluded))) {
		throw new Error('Локация нарушения находится вне области проекта.');
	}
	return { absolute, relative: relative.split(path.sep).join('/') };
}

function locationDto({ range }: IssueLocation, file: string): JsonObject {
	const { start, end } = range;
	return {
		file,
		range: {
			start: { line: start.line + 1, column: start.character + 1 },
			end: { line: end.line + 1, column: end.character + 1 },
		},
	};
}

function metadataDto(target: TargetDescriptor | undefined, issue: Issue): JsonObject | undefined {
	if (!target || target.targetKey !== issue.targetKey || target.projectKey !== issue.projectKey ||
		target.sourceKey !== issue.sourceKey || target.sourceKind !== issue.sourceKind) { return undefined; }
	const { objectType, objectBelonging, name } = target;
	if (objectType === undefined && objectBelonging === undefined && name === undefined) { return undefined; }
	return {
		...(objectType !== undefined && { objectType }), ...(objectBelonging !== undefined && { objectBelonging }),
		...(name !== undefined && { name }),
	};
}

function itemDto(issue: Issue, file: string, snapshot: IssueReadSnapshot,
	relatedFiles?: { getOrCompute(uri: string): string }): JsonObject {
	const { id: issueId, ruleId, sourceKey, message, location } = issue;
	const brief = { issueId, ruleId, sourceKey, message, ...locationDto(location, file) };
	if (!relatedFiles) { return brief; }
	const { targetKey, sourceKind, anchor, relatedLocations, profileId, profileLabel, propertyDifferences, propertyFindings, fix } = issue;
	const metadata = metadataDto(snapshot.targets.get(targetKey), issue);
	return {
		...brief, targetKey, sourceKind,
		...(anchor !== undefined && { anchor }), ...(profileId !== undefined && { profileId }),
		...(profileLabel !== undefined && { profileLabel }), ...(metadata !== undefined && { metadata }),
		...(relatedLocations !== undefined && { relatedLocations: relatedLocations.map(loc =>
			locationDto(loc, loc.uri === location.uri ? file : relatedFiles.getOrCompute(loc.uri))) }),
		...(propertyDifferences !== undefined && { propertyDifferences: propertyDifferences.map(
			({ propertyKey, message, actual, expected }) => ({ propertyKey, message, actual, expected })) }),
		...(propertyFindings !== undefined && { propertyFindings: propertyFindings.map(
			({ propertyKey, message }) => ({ propertyKey, message })) }),
		...(fix !== undefined && { fix: { kind: fix.kind, ...(fix.description !== undefined && { description: fix.description }) } }),
	};
}

function ruleDto(issue: Issue, { title, description, references }: RuleDescriptor, full: boolean): JsonObject {
	const { area, category, severity } = issue;
	return {
		title, area, category, severity,
		...(full && { description, ...(references !== undefined && {
			references: references.map(({ title, url, points }) => ({ title, url, ...(points !== undefined && { points }) })),
		}) }),
	};
}

type LocatedIssue = { readonly issue: Issue; readonly file: string; readonly fileKey: string };

function compareIssue(left: LocatedIssue, right: LocatedIssue): number {
	const a = left.issue;
	const b = right.issue;
	return compareText(a.sourceKey, b.sourceKey) || compareText(left.fileKey, right.fileKey) ||
		a.location.range.start.line - b.location.range.start.line ||
		a.location.range.start.character - b.location.range.start.character ||
		compareText(a.ruleId, b.ruleId) || compareText(a.id, b.id);
}

function pageSize(action: IssueRequest['action'], result: JsonObject): number {
	return JSON.stringify(actionData(action, false, result)).length;
}

function buildPage(snapshot: IssueReadSnapshot, request: IssueRequest, issues: readonly LocatedIssue[],
	descriptors: ReadonlyMap<string, RuleDescriptor>, missing: readonly string[], unchecked: readonly JsonObject[], offset: number,
	cursorAt: (position: number) => string): ActionResult {
	const { action, detail, limit } = request;
	const { checkMode, project: { key: projectKey } } = snapshot;
	const total = issues.length;
	const issuePositionCount = total + missing.length;
	const positionCount = issuePositionCount + unchecked.length;
	const details = action === 'getIssueDetails';
	const full = detail === 'full';
	const relatedFiles = full ? createCache((uri: string) => checkedFile(uri, snapshot.project).relative) : undefined;
	const base = {
		status: 'ready', projectKey, checkMode, total, items: [], rules: {}, hasMore: false, ...(details && { notFoundIds: [] }),
		...(unchecked.length && { unchecked: [], uncheckedTotal: unchecked.length }),
	};
	const sizes = [pageSize(action, base)];
	const items: JsonObject[] = [];
	const notFoundIds: string[] = [];
	const rules = new Map<string, { dto: JsonObject; index: number }>();
	const end = offset + Math.min(limit, positionCount - offset);
	for (let position = offset; position < end; position++) {
		let size = sizes[sizes.length - 1];
		if (position < total) {
			const { issue, file } = issues[position];
			const dto = itemDto(issue, file, snapshot, relatedFiles);
			size += JSON.stringify(dto).length + (items.length ? 1 : 0);
			if (!rules.has(issue.ruleId)) {
				const rule = ruleDto(issue, descriptors.get(issue.ruleId)!, full);
				size += JSON.stringify(issue.ruleId).length + 1 + JSON.stringify(rule).length + (rules.size ? 1 : 0);
				if (size > ISSUE_DATA_LIMIT) { break; }
				rules.set(issue.ruleId, { dto: rule, index: position });
			}
			if (size > ISSUE_DATA_LIMIT) { break; }
			items.push(dto);
		} else if (position < issuePositionCount) {
			const id = missing[position - total];
			size += JSON.stringify(id).length + (notFoundIds.length ? 1 : 0);
			if (size > ISSUE_DATA_LIMIT) { break; }
			notFoundIds.push(id);
		} else {
			size += JSON.stringify(unchecked[position - issuePositionCount]).length + (position > issuePositionCount ? 1 : 0);
			if (size > ISSUE_DATA_LIMIT) { break; }
		}
		sizes.push(size);
	}

	// Keep the largest fitting prefix. The final page can use the space otherwise needed by a cursor.
	let count = sizes.length - 1;
	let nextCursor: string | undefined;
	while (count > 0 && offset + count < positionCount) {
		nextCursor = cursorAt(offset + count);
		// hasMore=true uses one character less than false. Appending one property adds its JSON length minus one.
		if (sizes[count] + JSON.stringify({ nextCursor }).length - 2 <= ISSUE_DATA_LIMIT) { break; }
		count--;
	}
	if (count === 0 && offset < positionCount) {
		if (offset >= issuePositionCount) {
			return failure(projectKey, checkMode, 'uncheckedTooLarge', 'Описание непроверенности не помещается в ответ.');
		}
		const issueId = issues[offset]?.issue.id;
		return issueId === undefined
			? failure(projectKey, checkMode, 'issueTooLarge',
				`Отсутствующий идентификатор длиной ${missing[offset - total].length} не помещается в ответ.`)
			: failure(projectKey, checkMode, 'issueTooLarge', 'Нарушение с описанием правила не помещается в ответ.', { issueId });
	}
	const itemCount = Math.min(items.length, count);
	const result = {
		...base,
		items: items.slice(0, itemCount),
		rules: Object.fromEntries([...rules].filter(([, rule]) => rule.index < offset + count).map(([id, rule]) => [id, rule.dto])),
		hasMore: nextCursor !== undefined,
		...(nextCursor !== undefined && { nextCursor }),
		...(details && { notFoundIds: notFoundIds.slice(0, count - itemCount) }),
		...(unchecked.length && { unchecked: unchecked.slice(Math.max(0, offset - issuePositionCount), Math.max(0, offset + count - issuePositionCount)) }),
	};
	if (pageSize(action, result) > ISSUE_DATA_LIMIT) {
		throw new Error('Порция результатов не помещается в допустимый размер ответа.');
	}
	return { success: true, incomplete: unchecked.length > 0, data: result };
}

export function readyPage(snapshot: IssueReadSnapshot, request: IssueRequest, offset: number,
	cursorAt: (position: number) => string): ActionResult {
	const { project, settings, rules, checkMode } = snapshot;
	const descriptors = new Map(rules.map(rule => [rule.id, rule]));
	const sourceKeys = new Set(snapshot.sourceKeys);
	const filters = request.action === 'listIssues' ? request.filters : {};
	const unknownRule = filters.ruleIds?.find(id => !descriptors.has(id) || !Object.hasOwn(settings.rules, id));
	if (unknownRule !== undefined) {
		return failure(project.key, checkMode, 'unknownRule', `Неизвестное правило Code Style: ${unknownRule}`);
	}
	const unknownSource = filters.sourceKeys?.find(id => !sourceKeys.has(id));
	if (unknownSource !== undefined) {
		return failure(project.key, checkMode, 'unknownSource', `Неизвестный источник Code Style: ${unknownSource}`);
	}
	const conditions = (Object.entries(filters) as [IssueFilterKey, readonly string[]][])
		.map(([key, values]) => [issueFilterFields[key], new Set(values)] as const);
	const missing = request.action === 'getIssueDetails' ? new Set(request.issueIds) : undefined;
	const selected: LocatedIssue[] = [];
	for (const issue of snapshot.issues) {
		const { ruleId } = issue;
		const effective = Object.hasOwn(settings.rules, ruleId) ? settings.rules[ruleId] : undefined;
		if (issue.projectKey !== project.key || !sourceKeys.has(issue.sourceKey) || !effective?.enabled ||
			!descriptors.has(ruleId) || issue.area !== effective.area || issue.category !== effective.category ||
			issue.severity !== effective.severity) {
			return failure(project.key, checkMode, 'resultsUnavailable',
				'Результат проверки расходится с применёнными настройками проекта.', { issueId: issue.id });
		}
		if ((missing && !missing.delete(issue.id)) || conditions.some(([key, ids]) => !ids.has(issue[key]))) { continue; }
		const previous = selected.at(-1);
		if (previous && previous.issue.location.uri === issue.location.uri) {
			selected.push({ issue, file: previous.file, fileKey: previous.fileKey });
		} else {
			const { absolute, relative } = checkedFile(issue.location.uri, project);
			selected.push({ issue, file: relative, fileKey: keyOfPath(absolute) });
		}
	}
	const requestedPairs = missing && new Set(selected.map(({ issue }) => JSON.stringify([issue.ruleId, issue.targetKey])));
	const unchecked = (snapshot.unchecked ?? []).filter(pair =>
		(!requestedPairs || requestedPairs.has(JSON.stringify([pair.ruleId, pair.targetKey]))) && conditions.every(([key, ids]) => {
		const value = key === 'ruleId' || key === 'sourceKey' ? pair[key] : settings.rules[pair.ruleId]?.[key];
		return value !== undefined && ids.has(value);
	})).flatMap(({ ruleId, sourceKey, targetKey, unchecked }) => unchecked?.map(({ code, reason, propertyKeys }): JsonObject =>
		({ ruleId, sourceKey, targetKey, code, reason, ...(propertyKeys && { propertyKeys: [...propertyKeys] }) })) ?? []);
	if (offset > 0 && offset >= selected.length + (missing?.size ?? 0) + unchecked.length) {
		return failure(project.key, checkMode, 'invalidCursor', 'Позиция курсора недопустима. Начните новую выдачу без cursor.');
	}
	return buildPage(snapshot, request, selected.sort(compareIssue), descriptors, [...(missing ?? [])], unchecked, offset, cursorAt);
}

export function createIssueReader(key?: Uint8Array) {
	const cursors = createIssueCursor(key);
	return async (context: ActionContext, request: IssueRequest): Promise<ActionResult> => {
		const { cursor, ...normalized } = request;
		const project = stableHash(context.projectKey);
		const fingerprint = stableHash(JSON.stringify(normalized));
		const marker = cursor === undefined ? undefined : cursors.decode(cursor);
		if (cursor !== undefined && !marker) {
			return failure(context.projectKey, undefined, 'invalidCursor', 'Курсор недействителен. Начните новую выдачу без cursor.');
		}
		if (marker && (marker.project !== project || marker.request !== fingerprint)) {
			return failure(context.projectKey, undefined, 'cursorMismatch', 'Курсор относится к другому проекту или запросу. Начните новую выдачу без cursor.');
		}

		if (context.readIssuePage) {
			return context.readIssuePage({ request, marker, project, fingerprint });
		}
		let read = await context.readIssueSnapshot(marker?.revision);
		while (read.status === 'ready') {
			const { snapshot } = read;
			const { revision, checkMode } = snapshot;
			let answer: ActionResult;
			if (marker && marker.revision !== revision) {
				answer = failure(context.projectKey, checkMode, 'staleCursor', 'Результаты изменились. Начните новую выдачу без cursor.');
			} else if (snapshot.project.key !== context.projectKey || snapshot.settings.projectKey !== context.projectKey) {
				answer = failure(context.projectKey, checkMode, 'resultsUnavailable', 'Получены результаты другого проекта.');
			} else {
				try {
					answer = readyPage(snapshot, request, marker?.position ?? 0, position =>
						cursors.encode(project, fingerprint, revision, position));
				} catch (error) {
					answer = failure(context.projectKey, checkMode, 'resultsUnavailable',
						error instanceof Error ? error.message : String(error));
				}
			}
			if (read.isCurrent?.() !== false) { return answer; }
			if (!read.retry) {
				return failure(context.projectKey, checkMode, 'resultsUnavailable', 'Результаты изменились во время чтения.');
			}
			read = await read.retry();
		}
		return readFailure(context.projectKey, read);
	};
}

export function readFailure(projectKey: string, read: Exclude<import('../core/resultsReadiness').IssueReadResult, { status: 'ready' }>) {
	const { status, code, message, checkMode, errors } = read;
	if (status === 'pending') {
		return { success: true, incomplete: true,
			data: { status, projectKey: projectKey, message, ...(checkMode !== undefined && { checkMode }) } };
	}
	const causes = errors && boundedIssueCauses(errors, technicalReason);
	return failure(projectKey, checkMode, code, message, causes?.length ? { errors: causes } : undefined);
}
