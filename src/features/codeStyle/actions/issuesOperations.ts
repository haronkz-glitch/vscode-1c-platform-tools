import { createCache } from '../cache/cache';
import { rowPairKey, visibleIssueRows, visibleUncheckedPairs } from '../core/issueReadState';
import { checkedFile, issueFilterFields, prepareOrder, reasonAt, type PageOrder, type PageRow, type PageScope } from './issuePageOrder';
import type { IssueReadSnapshot, ReadyIssueState } from '../core/resultsReadiness';
import { stableHash } from '../core/stableIdentity';
import type { CheckMode, RuleDescriptor } from '../core/types';
import type { CodeStyleError, TargetDescriptor } from '../contracts/targets';
import type { Issue, IssueLocation } from '../contracts/diagnostics';
import { createIssueCursor } from './issueCursor';
import { actionData, boundedIssueCauses, ISSUE_DATA_LIMIT } from './issuesResponse';
import type { ActionContext, ActionResult, JsonObject } from './types';

export { issueFilterFields };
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

function metadataDto(target: TargetDescriptor | undefined, issue: PageRow): JsonObject | undefined {
	if (!target || target.targetKey !== issue.field('targetKey') || target.projectKey !== issue.field('projectKey') ||
		target.sourceKey !== issue.field('sourceKey') || target.sourceKind !== issue.field('sourceKind')) { return undefined; }
	const { objectType, objectBelonging, name } = target;
	if (objectType === undefined && objectBelonging === undefined && name === undefined) { return undefined; }
	return {
		...(objectType !== undefined && { objectType }), ...(objectBelonging !== undefined && { objectBelonging }),
		...(name !== undefined && { name }),
	};
}

function itemDto(issue: PageRow, files: ReadonlyMap<string, string>, getTarget: (row: PageRow) => TargetDescriptor | undefined,
	relatedFiles?: { getOrCompute(uri: string): string }): JsonObject {
	const location = issue.field('location'), file = files.get(location.uri)!;
	const brief = { issueId: issue.field('id'), ruleId: issue.field('ruleId'), sourceKey: issue.field('sourceKey'),
		message: issue.field('message'), ...locationDto(location, file) };
	if (!relatedFiles) { return brief; }
	const targetKey = issue.field('targetKey'), sourceKind = issue.field('sourceKind'), anchor = issue.field('anchor');
	const relatedLocations = issue.field('relatedLocations'), profileId = issue.field('profileId'), profileLabel = issue.field('profileLabel');
	const propertyDifferences = issue.field('propertyDifferences'), propertyFindings = issue.field('propertyFindings'), fix = issue.field('fix');
	const metadata = metadataDto(getTarget(issue), issue);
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

function ruleDto(issue: PageRow, { title, description, references }: RuleDescriptor, full: boolean): JsonObject {
	const area = issue.field('area'), category = issue.field('category'), severity = issue.field('severity');
	return {
		title, area, category, severity,
		...(full && { description, ...(references !== undefined && {
			references: references.map(({ title, url, points }) => ({ title, url, ...(points !== undefined && { points }) })),
		}) }),
	};
}

function pageSize(action: IssueRequest['action'], result: JsonObject, incomplete: boolean): number {
	return JSON.stringify(actionData(action, incomplete, result)).length;
}

function buildPage(snapshot: PageScope, request: IssueRequest, order: PageOrder,
	descriptors: ReadonlyMap<string, RuleDescriptor>, getTarget: (row: PageRow, ownerRule: string) => TargetDescriptor | undefined,
	offset: number, cursorAt: (position: number) => string): ActionResult {
	const { action, detail, limit } = request;
	const { checkMode, project: { key: projectKey } } = snapshot;
	const { rows, missing, uncheckedTotal } = order;
	const resolveTarget = (row: PageRow) => getTarget(row, order.targetRuleIds.get(row.field('targetKey'))!);
	const total = rows.length;
	const issuePositionCount = total + missing.length;
	const positionCount = issuePositionCount + uncheckedTotal;
	if (offset > 0 && offset >= positionCount) {
		return failure(projectKey, checkMode, 'invalidCursor', 'Позиция курсора недопустима. Начните новую выдачу без cursor.');
	}
	const details = action === 'getIssueDetails';
	const full = detail === 'full';
	const relatedFiles = full ? createCache((uri: string) => checkedFile(uri, snapshot.project).relative) : undefined;
	const base = {
		status: 'ready', projectKey, checkMode, total, items: [], rules: {}, hasMore: false, ...(details && { notFoundIds: [] }),
		...(uncheckedTotal && { unchecked: [], uncheckedTotal }),
	};
	const sizes = [pageSize(action, base, uncheckedTotal > 0)];
	const items: JsonObject[] = [];
	const notFoundIds: string[] = [];
	const unchecked: JsonObject[] = [];
	const rules = new Map<string, { dto: JsonObject; index: number }>();
	const end = offset + Math.min(limit, positionCount - offset);
	for (let position = offset; position < end; position++) {
		let size = sizes[sizes.length - 1];
		if (position < total) {
			const issue = rows[position];
			const ruleId = issue.field('ruleId');
			const dto = itemDto(issue, order.files, resolveTarget, relatedFiles);
			size += JSON.stringify(dto).length + (items.length ? 1 : 0);
			if (!rules.has(ruleId)) {
				const rule = ruleDto(issue, descriptors.get(ruleId)!, full);
				size += JSON.stringify(ruleId).length + 1 + JSON.stringify(rule).length + (rules.size ? 1 : 0);
				if (size > ISSUE_DATA_LIMIT) { break; }
				rules.set(ruleId, { dto: rule, index: position });
			}
			if (size > ISSUE_DATA_LIMIT) { break; }
			items.push(dto);
		} else if (position < issuePositionCount) {
			const id = missing[position - total];
			size += JSON.stringify(id).length + (notFoundIds.length ? 1 : 0);
			if (size > ISSUE_DATA_LIMIT) { break; }
			notFoundIds.push(id);
		} else {
			const reason = reasonAt(order, position - issuePositionCount);
			size += JSON.stringify(reason).length + (unchecked.length ? 1 : 0);
			if (size > ISSUE_DATA_LIMIT) { break; }
			unchecked.push(reason);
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
		const issueId = rows[offset]?.field('id');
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
		...(uncheckedTotal && { unchecked: unchecked.slice(0, Math.max(0, offset + count - Math.max(offset, issuePositionCount))) }),
	};
	if (pageSize(action, result, uncheckedTotal > 0) > ISSUE_DATA_LIMIT) {
		throw new Error('Порция результатов не помещается в допустимый размер ответа.');
	}
	return { success: true, incomplete: uncheckedTotal > 0, data: result };
}

type StoredOrder = ReturnType<typeof prepareOrder>['value'];

function projectPage(scope: PageScope, request: IssueRequest, offset: number, cursorAt: (position: number) => string,
	select: (descriptors: ReadonlySet<string>) => StoredOrder, getTarget: (row: PageRow, ownerRule: string) => TargetDescriptor | undefined): ActionResult {
	const descriptors = new Map(scope.rules.map(rule => [rule.id, rule]));
	const filters = request.action === 'listIssues' ? request.filters : {};
	const unknownRule = filters.ruleIds?.find(id => !descriptors.has(id) || !Object.hasOwn(scope.settings.rules, id));
	if (unknownRule !== undefined) {
		return failure(scope.project.key, scope.checkMode, 'unknownRule', `Неизвестное правило Code Style: ${unknownRule}`);
	}
	const unknownSource = filters.sourceKeys?.find(id => !scope.sourceKeys.includes(id));
	if (unknownSource !== undefined) {
		return failure(scope.project.key, scope.checkMode, 'unknownSource', `Неизвестный источник Code Style: ${unknownSource}`);
	}
	const order = select(new Set(descriptors.keys()));
	if ('issueId' in order) {
		return failure(scope.project.key, scope.checkMode, 'resultsUnavailable',
			'Результат проверки расходится с применёнными настройками проекта.', { issueId: order.issueId });
	}
	return buildPage(scope, request, order, descriptors, getTarget, offset, cursorAt);
}

/** Used by both the local service and the Store Worker. No snapshot or row crosses this boundary. */
export function readReadyPage(state: ReadyIssueState, page: PageQuery, cursors: ReturnType<typeof createIssueCursor>): ActionResult {
	return state.project('mcp.page', (view, scope) => {
		const key = scope.project.key;
		if (stableHash(key) !== page.project || scope.settings.projectKey !== key) {
			return failure(key, scope.checkMode, 'resultsUnavailable', 'Получены результаты другого проекта.');
		}
		try {
			return projectPage(scope, page.request, page.marker?.position ?? 0,
				position => cursors.encode(page.project, page.fingerprint, state.revision, position),
				ids => view.memo<StoredOrder>('mcp:' + scope.revision + ':' + page.fingerprint, () =>
					prepareOrder(scope, page.request, ids, visibleIssueRows(view, scope), visibleUncheckedPairs(view, scope))),
				(row, ownerRule) => view.getTarget({ ...rowPairKey(row), ruleId: ownerRule }));
		} catch (error) {
			return failure(key, scope.checkMode, 'resultsUnavailable', error instanceof Error ? error.message : String(error));
		}
	});
}

/** Compatibility for callers supplying an explicit snapshot rather than a Store. */
function readyPage(snapshot: IssueReadSnapshot, request: IssueRequest, offset: number,
	cursorAt: (position: number) => string): ActionResult {
	return projectPage(snapshot, request, offset, cursorAt, ids => prepareOrder(snapshot, request, ids,
		snapshot.issues.map(issue => ({ field: <K extends keyof Issue>(k: K) => issue[k] })),
		(snapshot.unchecked ?? []).map(pair => ({ field: <K extends keyof typeof pair>(k: K) => pair[k],
			uncheckedCount: () => pair.unchecked?.length ?? 0, uncheckedAt: (i: number) => pair.unchecked?.[i] }))).value,
		row => snapshot.targets.get(row.field('targetKey')));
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
