import { compareText } from '../core/stableIdentity';
import { RULE_AREAS, RULE_CATEGORIES, SEVERITIES } from '../contracts/diagnostics';
import { createIssueReader, issueFilterFields, type IssueFilterKey, type IssueRequest } from './issuesOperations';
import { objectFields } from './json';
import type { ActionDefinition, JsonObject, JsonValue } from './types';

const classifications: Partial<Record<IssueFilterKey, readonly string[]>> = {
	area: RULE_AREAS, category: RULE_CATEGORIES, severity: SEVERITIES,
};
const defaultLimit = 100;
const detailLevels = ['brief', 'full'] as const;
const filterKeys = Object.keys(issueFilterFields) as IssueFilterKey[];

function normalizedIds(input: JsonValue, field: string): string[] {
	if (!Array.isArray(input) || !input.length || input.some(id => typeof id !== 'string' || !id.length)) {
		throw new Error(`${field}: ожидается непустой массив непустых строк.`);
	}
	const ids: readonly string[] = input;
	return [...new Set(ids)].sort(compareText);
}

function validateIssueRequest(input: JsonValue, action: IssueRequest['action']): IssueRequest {
	const list = action === 'listIssues';
	const params = objectFields(input, 'params', ['action', 'limit', 'cursor', ...(list ? ['filters', 'detail'] : ['issueIds'])]);
	if (params.action !== action) { throw new Error(`params.action: ожидается ${action}.`); }
	const limit = params.limit === undefined ? defaultLimit : params.limit;
	if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit <= 0) {
		throw new Error('limit: ожидается положительное безопасное целое число.');
	}
	const cursor = params.cursor;
	if (cursor !== undefined && (typeof cursor !== 'string' || !cursor.length)) {
		throw new Error('cursor: ожидается непустая строка с nextCursor предыдущей порции.');
	}
	const page = { limit, ...(cursor !== undefined && { cursor }) };
	if (!list) {
		return { ...page, action, issueIds: normalizedIds(params.issueIds, 'issueIds'), detail: 'full' };
	}
	const detail = params.detail === undefined ? 'brief' : params.detail;
	if (detail !== 'brief' && detail !== 'full') { throw new Error('detail: допустимые значения brief, full.'); }
	const inputFilters = params.filters === undefined ? {} : objectFields(params.filters, 'filters', filterKeys);
	const filters: Partial<Record<IssueFilterKey, readonly string[]>> = {};
	for (const key of filterKeys) {
		if (!Object.hasOwn(inputFilters, key)) { continue; }
		const ids = normalizedIds(inputFilters[key], `filters.${key}`);
		const allowed = classifications[key];
		if (allowed && ids.some(id => !allowed.includes(id))) {
			throw new Error(`filters.${key}: допустимые значения ${allowed.join(', ')}.`);
		}
		filters[key] = ids;
	}
	return { ...page, action, filters, detail };
}

const filtersExample = { area: ['queries', 'forms'], severity: ['error', 'warning'] };
const issueIdsExample = ['<issueId из listIssues>', '<другой issueId>'];
const fullDescription = 'Полная запись дополнительно содержит доступные targetKey, sourceKind, anchor, relatedLocations, ' +
	'profileId, profileLabel, propertyDifferences, propertyFindings, fix и metadata. В rules добавляются description и references при наличии.';
const outputDescription = [
	'Данные выдаются в data. При status=ready поле incomplete=true означает, что в области есть непроверенные пары.',
	'result содержит projectKey, checkMode, total (все найденные после отбора), плоские items и словарь rules по ruleId для items этой порции. В каждой записи rules есть title, area, category и severity.',
	'Запись items содержит стабильный issueId, ruleId, sourceKey, message, относительный file и range. Строка и колонка в start и end нумеруются с 1, конец диапазона исключающий.',
	'При нехватке данных result.unchecked содержит ruleId, targetKey, sourceKey, code, reason и доступные propertyKeys. uncheckedTotal учитывает все причины в области, каждая занимает одну позицию порции.',
	'При hasMore=true повторите все исходные параметры, передав nextCursor как cursor. limit задаёт верхнюю границу порции, ограниченной также размером JSON.',
	'При status=pending (incomplete=true) повторите исходный запрос. Поле message описывает причину ожидания. Инструмент ждёт до 60 секунд штатные проверки проекта.',
	'При status=error причина указана в data.error. При invalidCursor, cursorMismatch или staleCursor начните новую выдачу без cursor.',
	'Значения в угловых скобках в примерах замените техническими значениями из указанных ответов.',
].join(' ');

function inputSchema(action: IssueRequest['action'], description: string, properties: JsonObject, required: string[]): JsonObject {
	return {
		type: 'object',
		additionalProperties: false,
		description: description + ' ' + outputDescription,
		properties: {
			action: { type: 'string', const: action, description: 'Обязательный идентификатор операции.' },
			...properties,
			limit: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER, default: defaultLimit,
				description: 'Максимальное число позиций порции. По умолчанию 100.' },
			cursor: { type: 'string', minLength: 1, description: 'Непрозрачный nextCursor предыдущей порции того же запроса.' },
		},
		required: ['action', ...required],
	};
}

function idsSchema(description: string, values?: readonly string[]): JsonObject {
	return { type: 'array', minItems: 1, description,
		items: { type: 'string', minLength: 1, ...(values && { enum: values }) } };
}

export function createIssuesActions(key?: Uint8Array): readonly ActionDefinition[] {
	const read = createIssueReader(key);
	const handle: ActionDefinition['handle'] = (context, input) => read(context, input as IssueRequest);
	return [
		{
			id: 'listIssues',
			tool: 'codeStyle_getIssues',
			title: 'Получить список нарушений Code Style',
			description: 'Получить актуальные нарушения проекта с фильтрами и порционной выдачей.',
			effect: 'read',
			inputSchema: inputSchema('listIssues',
				'По умолчанию detail=brief. Для detail=full применяется полная запись. ' + fullDescription,
				{
					filters: {
						type: 'object',
						additionalProperties: false,
						description: 'ИЛИ внутри каждого массива, И между фильтрами. Без фильтров возвращаются все нарушения текущего режима. Неизвестные значения отклоняются.',
						properties: {
							area: idsSchema('Области эффективной классификации правил.', RULE_AREAS),
							category: idsSchema('Категории эффективной классификации правил.', RULE_CATEGORIES),
							severity: idsSchema('Важность нарушений.', SEVERITIES),
							ruleIds: idsSchema('Технические ruleId из codeStyle_manage → getSettings с section=rules.'),
							sourceKeys: idsSchema('Технические sourceKey из codeStyle_manage → getSettings с section=sources.'),
						},
					},
					detail: { type: 'string', enum: detailLevels, default: 'brief', description: 'Краткие (brief) или полные (full) сведения.' },
				}, []),
			examples: [
				{ action: 'listIssues' },
				{ action: 'listIssues', filters: filtersExample },
				{ action: 'listIssues', filters: { ruleIds: ['block-blank-lines'] }, detail: 'full', limit: 20 },
				{ action: 'listIssues', filters: { sourceKeys: ['<sourceKey из getSettings>'] }, detail: 'full' },
				{ action: 'listIssues', filters: filtersExample, cursor: '<nextCursor предыдущего ответа>' },
			],
			validate: input => validateIssueRequest(input, 'listIssues'),
			handle,
		},
		{
			id: 'getIssueDetails',
			tool: 'codeStyle_getIssues',
			title: 'Получить подробности нарушений Code Style',
			description: 'Получить полные актуальные сведения о выбранных нарушениях по issueId.',
			effect: 'read',
			inputSchema: inputSchema('getIssueDetails',
				'Детализация всегда полная. Используйте issueId из listIssues, повторы исключаются. После найденных нарушений возвращаются ID, ' +
				'отсутствующие в текущем проекте и режиме, в notFoundIds этой порции. Каждый найденный или отсутствующий ID занимает одну позицию, total учитывает только найденные. ' + fullDescription,
				{ issueIds: idsSchema('Один или несколько issueId из listIssues.') }, ['issueIds']),
			examples: [{ action: 'getIssueDetails', issueIds: issueIdsExample }],
			validate: input => validateIssueRequest(input, 'getIssueDetails'),
			handle,
		},
	];
}
