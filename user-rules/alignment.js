// @ts-check
'use strict';

//#region Манифест
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 3,
	version: '1.1.0',
	minPlatformToolsVersion: '0.9.40-rev23',
	requires: ['analyzeBslLayout', 'checkCancellation'],
	id: 'alignment',
	title: 'Выравнивание кода',
	description: 'Проверяет выравнивание табуляцией присваиваний свойствам одного объекта, параметров одного запроса и последовательных вызовов Вставить со строковым ключом у одного объекта (в том числе структуры или соответствия).',
	area: 'bsl',
	category: 'style',
	sourceKinds: ['bsl'],
	prefetch: ['target'],
	defaultEnabled: true,
	defaultSeverity: 'warning',
};
//#endregion

//#region Документация
const documentation = `В модуле BSL проверяются группы из двух и более соседних операторов одного вида.
Все три настройки включены по умолчанию и действуют независимо.

- **alignAssignments** проверяет отступ перед знаком = в присваиваниях свойствам.
  Простые переменные пропускаются. Значение может начинаться на следующей строке.
- **alignQueryParameters** проверяет отступ после запятой перед вторым аргументом
  УстановитьПараметр или SetParameter. Имя параметра может быть выражением.
- **alignStructureInsertions** проверяет тот же отступ у Вставить или Insert.
  Ключом должен быть один строковый литерал. Тип объекта не определяется, поэтому
  проверяются также соответствия. Числовые и вычисляемые ключи пропускаются.

Для обоих вызовов нужны ровно два непустых аргумента. Знак = или начало второго
аргумента должны быть на первой строке оператора. Продолжения выражения, включая
пустые строки и комментарии внутри него, не влияют на выравнивание.

Операторы группы имеют одинаковый визуальный отступ и общего получателя
(имя или цепочка имён через точку без учёта регистра, без вызовов и индексов).
Следующий оператор начинается на строке сразу после завершающей точки с запятой.
Конечный комментарий допустим. Операторы на общей строке пропускаются.
Пустая строка, отдельный комментарий, другая операция, директива или граница
блока разделяют группы, даже если соседняя проверка отключена.

Шаг табуляции равен четырём колонкам. Самая длинная левая часть с учётом
отступа требует одного TAB, остальные дополняются до той же колонки только TAB.
Даже при совпадении колонок пробелы в этом промежутке дают замечание.
У каждой ошибки указано требуемое число табуляций. Если выключить все три
настройки, правило пропустит анализ модуля.`;
//#endregion

//#region Изменения
const changes = '1.1.0 — правило группирует точки выравнивания из API 3.';
//#endregion

//#region Параметры
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleOptions} */
const options = {
	alignAssignments: {
		type: 'boolean',
		title: 'Присваивание свойствам объекта',
		description: 'Проверять табуляции перед знаком присваивания в группе свойств одного объекта.',
		default: true,
	},
	alignQueryParameters: {
		type: 'boolean',
		title: 'Параметры запроса',
		description: 'Проверять табуляции перед значениями параметров одного запроса.',
		default: true,
	},
	alignStructureInsertions: {
		type: 'boolean',
		title: 'Заполнение структуры',
		description: 'Проверять табуляции перед значениями в вызовах Вставить со строковым ключом у одного объекта, включая структуры и соответствия.',
		default: true,
	},
};
//#endregion

//#region Проверка
/** @typedef {import('../docs/code-style-authoring/code-style').BslAlignment} Point */
const TAB_SIZE = 4;
const checks = /** @type {const} */ ({
	assignment: { option: 'alignAssignments', messageStart: 'Перед знаком =' },
	setParameter: { option: 'alignQueryParameters', messageStart: 'Перед значением параметра запроса' },
	insert: { option: 'alignStructureInsertions', messageStart: 'Перед значением в вызове Вставить' },
});

/**
 * @param {import('../docs/code-style-authoring/code-style').RuleContext<typeof options>} context
 * @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>}
 */
async function check(context) {
	const { checkCancellation, settings } = context;
	checkCancellation();
	if (!Object.values(checks).some(({ option }) => settings.options[option])) { return []; }
	const result = await context.analyzeBslLayout({ section: 'alignment' });
	checkCancellation();
	if (result.status === 'skipped') { return { status: 'skipped' }; }

	const { uri, records } = result;
	/** @type {import('../docs/code-style-authoring/code-style').RuleIssue[]} */
	const issues = [];
	/** @type {Point[]} */
	const group = [];
	let maxColumn = 0;
	function finishGroup() {
		if (group.length >= 2) {
			const targetStop = Math.floor(maxColumn / TAB_SIZE) + 1;
			for (const { kind, gap, pointRange, prefixColumn } of group) {
				checkCancellation();
				const { line, character } = pointRange.start;
				const expectedTabs = targetStop - Math.floor(prefixColumn / TAB_SIZE);
				if (gap.length === expectedTabs && gap === '\t'.repeat(expectedTabs)) { continue; }
				issues.push({
					message: `${checks[kind].messageStart} требуется табуляций: ${expectedTabs}.`,
					location: { uri, range: pointRange },
					anchor: `${line}:${character}`,
				});
			}
		}
		group.length = 0;
		maxColumn = 0;
	}

	for (const point of records) {
		checkCancellation();
		if (!settings.options[checks[point.kind].option]) { finishGroup(); continue; }
		const previous = group.at(-1);
		if (previous && (point.ordinal !== previous.ordinal + 1 || point.pointRange.start.line !== previous.endLine + 1
			|| point.kind !== previous.kind || point.receiver !== previous.receiver || point.indent !== previous.indent)) {
			finishGroup();
		}
		maxColumn = Math.max(maxColumn, point.prefixColumn);
		group.push(point);
	}
	finishGroup();
	return issues;
}
//#endregion

//#region Экспорт
module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition<typeof options>} */ (
	{ ...manifest, documentation, changes, options, check }
);
//#endregion
