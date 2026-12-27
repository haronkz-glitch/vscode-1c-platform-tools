// @ts-check
'use strict';

//#region Манифест
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 3,
	id: 'block-blank-lines',
	version: '1.1.1',
	minPlatformToolsVersion: '0.9.40-rev19',
	requires: ['bsl.bodies', 'checkCancellation'],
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
const changes = '1.1.1 — правило использует bsl.bodies API 3.';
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
	const result = await context.bsl.bodies({ filter: { hasSpacing: true } });
	checkCancellation();
	if (result.status === 'skipped') { return { status: 'skipped' }; }

	const { maxCompactLines } = context.settings.options;
	/** @type {BlockIssue[]} */
	const issues = [];
	for (const { body, spacing } of result.records) {
		checkCancellation();
		if (spacing) { checkBody(body, spacing, result.uri, maxCompactLines, issues); }
	}
	return issues.sort((a, b) => {
		const first = a.location.range.start;
		const second = b.location.range.start;
		return first.line - second.line || first.character - second.character || a.anchor.localeCompare(b.anchor);
	});
}

/**
 * @param {import('../docs/code-style-authoring/code-style').BslBody} body
 * @param {import('../docs/code-style-authoring/code-style').BslBodySpacing} spacing
 * @param {string} uri
 * @param {number} maxCompactLines
 * @param {BlockIssue[]} issues
 */
function checkBody(body, spacing, uri, maxCompactLines, issues) {
	const { kind, headerStart, headerEnd, boundary } = body;
	const { nonBlankLines: count } = spacing;
	/**
	 * @param {import('../docs/code-style-authoring/code-style').RangeDto} range
	 * @param {'empty-body' | 'after-header' | 'before-boundary'} side
	 * @param {string} message
	 */
	function report(range, side, message) {
		const { line, character } = headerStart.range.start;
		issues.push({
			message: `${message}: непустых строк в теле — ${count}, порог — ${maxCompactLines}.`,
			location: { uri, range },
			anchor: `${kind}:${line}:${character}:${side}`,
		});
	}

	if (count === 0) {
		report(headerEnd.range, 'empty-body', `В пустом теле «${headerStart.text}» не должно быть пустых строк`);
		return;
	}
	const needsBlank = count > maxCompactLines;
	const requirement = needsBlank ? 'нужна пустая строка' : 'лишние пустые строки';
	if (spacing.blankAfterHeader !== needsBlank) {
		report(headerEnd.range, 'after-header', `После заголовка «${headerStart.text}» ${requirement}`);
	}
	if (spacing.blankBeforeBoundary !== needsBlank) {
		report(boundary.range, 'before-boundary', `Перед «${boundary.text}» ${requirement}`);
	}
}
//#endregion

//#region Экспорт
module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition<typeof options>} */ (
	{ ...manifest, documentation, changes, options, check }
);
//#endregion
