// @ts-check
'use strict';

/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 3,
	id: 'query-subquery-in-join-condition',
	version: '1.1.0',
	minPlatformToolsVersion: '0.9.40-rev23',
	requires: ['analyzeQuerySyntax', 'checkCancellation'],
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
Проверка использует синтаксис запроса без чтения метаданных.
Автоисправление не предусмотрено. Эффект зависит от плана СУБД.`;
const changes = 'Версия 1.1.0. Диапазоны подзапросов в условиях соединений поступают из общего анализа API 3.';

/** @typedef {import('../docs/code-style-authoring/code-style').RangeDto} Range */

/**
 * @param {import('../docs/code-style-authoring/code-style').RuleContext} context
 * @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>}
 */
async function check(context) {
	const cancel = context.checkCancellation;
	cancel();
	const result = await context.analyzeQuerySyntax();
	cancel();
	if (result.status === 'skipped' || !result.packages.length && result.skippedPackages.length) { return { status: 'skipped' }; }
	/** @type {Map<string, Range>} */
	const ranges = new Map();
	for (const { joinConditionSubqueries } of result.packages) {
		cancel();
		for (const range of joinConditionSubqueries) {
			cancel();
			const { start, end } = range;
			ranges.set(`${start.line}:${start.character}:${end.line}:${end.character}`, range);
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
			location: { uri: result.uri, range },
		};
	});
}

module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition} */ (
	{ ...manifest, documentation, changes, check }
);
