// @ts-check
'use strict';

//#region Манифест
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 2,
	id: 'block-blank-lines',
	version: '1.0.0',
	minPlatformToolsVersion: '0.9.40-rev2',
	requires: ['analyzeBsl', 'checkCancellation'],
	title: 'Пустые строки в блочных конструкциях',
	description: 'Проверяет пустые строки по краям каждой ветви отдельно. Максимальный размер компактного тела настраивается.',
	area: 'bsl',
	category: 'style',
	sourceKinds: ['bsl'],
	prefetch: ['target'],
	defaultEnabled: true,
	defaultSeverity: 'warning',
};
//#endregion

//#region Документация
const documentation = `Правило проверяет процедуры, функции, циклы и каждую ветвь условий и обработки исключений в сохранённом модуле BSL.
Оно считает непустые физические строки между концом заголовка и следующей границей блока.
В подсчёт входят комментарии, директивы, продолжения литералов и вложенные конструкции.

**maxCompactLines** — максимальное число непустых строк компактного тела (целое от 1, по умолчанию 3).
До порога включительно пустые строки сразу после заголовка и перед границей лишние.
Выше порога с каждой стороны нужна хотя бы одна пустая строка. Увеличение порога расширяет диапазон компактных тел.
Правило отмечает каждый неверно оформленный край один раз. Пустые строки между операторами допустимы.

В пустом теле заголовок и граница должны идти подряд. За пустой промежуток выдаётся одно замечание.
Тела с кодом на одной строке с заголовком или завершающей границей пропускаются.
Если общий анализатор не может определить структуру модуля, правило пропускает весь модуль.`;
//#endregion

//#region Изменения
const changes = `Версия 1.0.0 переводит прежний скрипт на API 2. Загрузчик проверяет доступность анализатора при импорте.
Отмену передаёт checkCancellation. Порог, границы и порядок замечаний сохранены.`;
//#endregion

//#region Параметры
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleOptions} */
const options = {
	maxCompactLines: {
		type: 'number',
		title: 'Максимум непустых строк компактного блока',
		description: 'До указанного числа непустых строк включительно пустые строки по краям тела не нужны; при большем числе обязательны.',
		default: 3,
		min: 1,
		integer: true,
	},
};
//#endregion

//#region Проверка
/** @typedef {import('../docs/code-style-authoring/code-style').RuleIssue & { anchor: string }} BlockIssue */

/**
 * @param {import('../docs/code-style-authoring/code-style').RuleContext<typeof options>} context
 * @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>}
 */
async function check(context) {
	const { checkCancellation } = context;
	checkCancellation();
	const result = await context.analyzeBsl();
	checkCancellation();
	if (result.status === 'skipped') { return { status: 'skipped' }; }

	const { maxCompactLines } = context.settings.options;
	/** @type {BlockIssue[]} */
	const issues = [];
	for (const body of result.model.bodies) {
		checkCancellation();
		checkBody(body, result.model, maxCompactLines, issues);
	}
	return issues.sort((a, b) => {
		const first = a.location.range.start;
		const second = b.location.range.start;
		return first.line - second.line || first.character - second.character || a.anchor.localeCompare(b.anchor);
	});
}

/**
 * @param {import('../docs/code-style-authoring/code-style').BslBody} body
 * @param {import('../docs/code-style-authoring/code-style').BslModel} model
 * @param {number} maxCompactLines
 * @param {BlockIssue[]} issues
 */
function checkBody(body, model, maxCompactLines, issues) {
	if (body.inlineStart || body.inlineEnd) { return; }
	const { kind, headerStart: start, headerEnd: header, boundary } = body;
	const first = header.range.end.line + 1;
	const end = boundary.range.start.line;
	if (end <= first) { return; }

	const { nonBlankPrefix, uri } = model;
	const count = nonBlankPrefix[end] - nonBlankPrefix[first];
	/**
	 * @param {import('../docs/code-style-authoring/code-style').BslToken} token
	 * @param {'empty-body' | 'after-header' | 'before-boundary'} side
	 * @param {string} message
	 */
	function report(token, side, message) {
		const { line, character } = start.range.start;
		issues.push({
			message: `${message}: непустых строк в теле — ${count}, порог — ${maxCompactLines}.`,
			location: { uri, range: token.range },
			anchor: `${kind}:${line}:${character}:${side}`,
		});
	}

	if (count === 0) {
		report(header, 'empty-body', `В пустом теле «${start.text}» не должно быть пустых строк`);
		return;
	}
	const needsBlank = count > maxCompactLines;
	const requirement = needsBlank ? 'нужна пустая строка' : 'лишние пустые строки';
	const blankAfter = nonBlankPrefix[first] === nonBlankPrefix[first + 1];
	const blankBefore = nonBlankPrefix[end - 1] === nonBlankPrefix[end];
	if (blankAfter !== needsBlank) {
		report(header, 'after-header', `После заголовка «${start.text}» ${requirement}`);
	}
	if (blankBefore !== needsBlank) {
		report(boundary, 'before-boundary', `Перед «${boundary.text}» ${requirement}`);
	}
}
//#endregion

//#region Экспорт
module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition<typeof options>} */ (
	{ ...manifest, documentation, changes, options, check }
);
//#endregion
