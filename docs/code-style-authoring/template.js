// @ts-check

//#region Манифест
/** @satisfies {import('./code-style').RuleManifest} */
const manifest = {
	apiVersion: 2,
	id: 'sample-long-comment',
	version: '1.0.0',
	// Версия сборки для разработки. При публикации укажите первый выпуск с нужным API.
	minPlatformToolsVersion: '0.9.40-rev2',
	requires: ['analyzeBsl', 'checkCancellation'],
	title: 'Длинный комментарий',
	description: 'Отмечает комментарии BSL длиннее заданного предела.',
	area: 'bsl',
	category: 'style',
	defaultSeverity: 'hint',
	defaultEnabled: false,
	sourceKinds: ['bsl'],
};
//#endregion

//#region Документация
const documentation = `В сохранённом модуле BSL проверяются токены комментариев.
Длина считается в кодовых единицах UTF-16 от // включительно до конца строки.
Сочетание // в строковом литерале не считается комментарием.

**maxLength** — допустимая длина (целое число от 1, по умолчанию 80).
Ровно столько единиц допустимо. Каждый более длинный комментарий даёт одно замечание.
Увеличьте предел, чтобы разрешить более длинные комментарии.`;
//#endregion

//#region Изменения
const changes = 'Первый выпуск';
//#endregion

//#region Параметры
/** @satisfies {import('./code-style').RuleOptions} */
const options = {
	maxLength: { type: 'number', default: 80, integer: true, min: 1, title: 'Максимальная длина комментария' },
};
//#endregion

//#region Проверка
/**
 * @param {import('./code-style').RuleContext<typeof options>} context
 * @returns {Promise<import('./code-style').RuleCheckResult>}
 */
async function check(context) {
	const { checkCancellation } = context;
	checkCancellation();
	const result = await context.analyzeBsl();
	checkCancellation();
	if (result.status === 'skipped') { return { status: 'skipped' }; }

	const { maxLength } = context.settings.options;
	const { uri, tokens } = result.model;
	const issues = [];
	for (const token of tokens) {
		checkCancellation();
		if (token.kind === 'comment' && token.text.length > maxLength) {
			issues.push({
				message: `Длина комментария ${token.text.length} превышает предел ${maxLength}.`,
				location: { uri, range: token.range },
			});
		}
	}
	return issues;
}
//#endregion

//#region Экспорт
module.exports = /** @satisfies {import('./code-style').RuleDefinition<typeof options>} */ (
	{ ...manifest, documentation, changes, options, check }
);
//#endregion
