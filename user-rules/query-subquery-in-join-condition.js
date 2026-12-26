// @ts-check
'use strict';

/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 2,
	id: 'query-subquery-in-join-condition',
	version: '1.0.0',
	minPlatformToolsVersion: '0.9.40-rev8',
	requires: ['analyzeQueries', 'checkCancellation'],
	execution: 'worker',
	title: 'Вложенный запрос в условии соединения',
	description: 'Находит вложенные запросы в условии ПО соединения таблиц согласно стандарту №656.',
	area: 'queries',
	category: 'performance',
	sourceKinds: ['bsl'],
	defaultSeverity: 'warning',
	defaultEnabled: true,
	showSuccessBadge: false,
	references: [{
		title: 'Стандарт 1С №656 «Ограничения на использование вложенных запросов в условии соединения»',
		url: 'https://its.1c.ru/db/content/v8std/src/300/200/i8100656.htm',
		points: [],
	}],
};

const documentation = `Проверяет вложенный SELECT непосредственно в условии ПО/ON соединения
в статических пакетах запроса BSL. Не запрещает вложенный запрос в ГДЕ или в соединяемом источнике,
но проверяет собственные условия соединений внутри каждого вложенного SELECT.
Подготовьте данные отдельно, например во временной таблице, и соедините по полям,
сохранив фильтры, кратность, корреляцию и смысл внешнего соединения.
Автоисправление не предусмотрено; эффект зависит от плана СУБД.`;
const changes = 'Версия 1.0.0. Добавлена проверка вложенного SELECT непосредственно в условии соединения.';

/** @typedef {import('../docs/code-style-authoring/code-style').RangeDto} Range */

/**
 * @param {import('../docs/code-style-authoring/code-style').RuleContext} context
 * @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>}
 */
async function check(context) {
	const cancel = context.checkCancellation;
	cancel();
	const result = await context.analyzeQueries();
	cancel();
	if (result.status === 'skipped') { return { status: 'skipped' }; }
	const { model } = result;
	if (!model.packages.length && model.skippedPackages.length) { return { status: 'skipped' }; }
	/** @type {{value: unknown, inCondition: boolean}[]} */
	const pending = [{ value: model.packages, inCondition: false }];
	const visited = [new WeakSet(), new WeakSet()];
	/** @type {Map<string, Range>} */
	const ranges = new Map();
	while (pending.length) {
		cancel();
		const { value, inCondition } = /** @type {NonNullable<ReturnType<typeof pending.pop>>} */ (pending.pop());
		if (!value || typeof value !== 'object') { continue; }
		const seen = visited[Number(inCondition)];
		if (seen.has(value)) { continue; }
		seen.add(value);
		const record = /** @type {Readonly<Record<string, unknown>>} */ (value);
		if (record.kind === 'join') {
			pending.push({ value: record.left, inCondition: false }, { value: record.right, inCondition: false },
				{ value: record.condition, inCondition: true });
		} else if (record.kind === 'subquery') {
			const { range, query } = /** @type {import('../docs/code-style-authoring/code-style').QuerySubquery} */ (value);
			if (inCondition) {
				const { start, end } = range;
				ranges.set(`${start.line}:${start.character}:${end.line}:${end.character}`, range);
			}
			pending.push({ value: query, inCondition: false });
		} else {
			for (const [key, child] of Object.entries(record)) {
				cancel();
				if (key !== 'range' && key !== 'operatorRange' && child && typeof child === 'object') {
					pending.push({ value: child, inCondition });
				}
			}
		}
	}
	return [...ranges.values()].sort((a, b) => {
		cancel();
		return a.start.line - b.start.line || a.start.character - b.start.character ||
			a.end.line - b.end.line || a.end.character - b.end.character;
	}).map(range => {
		cancel();
		return {
			message: 'В условии соединения ПО используется вложенный запрос (стандарт №656). Подготовьте его результат отдельно, например во временной таблице, и соедините по полям.',
			location: { uri: model.uri, range },
		};
	});
}

module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition} */ (
	{ ...manifest, documentation, changes, check }
);
