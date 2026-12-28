// @ts-check
'use strict';

//#region Манифест
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 3,
	version: '1.3.1',
	minPlatformToolsVersion: '0.9.40-rev19',
	requires: ['bsl.memberAccesses', 'checkCancellation'],
	id: 'read-attributes-by-reference',
	title: 'Чтение реквизитов по ссылке',
	description: 'Чтение одного реквизита по ссылке может загрузить объект с табличными частями. '
		+ 'Используйте ОбщегоНазначения.ЗначениеРеквизитаОбъекта, для нескольких реквизитов одной ссылки используйте '
		+ 'ОбщегоНазначения.ЗначенияРеквизитовОбъекта.',
	references: [{
		title: 'Стандарт 1С №496 «Чтение отдельных реквизитов объекта из базы данных»',
		url: 'https://its.1c.ru/db/content/v8std/src/300/300/i8100496.htm',
	}],
	area: 'bsl',
	category: 'performance',
	defaultSeverity: 'error',
	defaultEnabled: true,
	sourceKinds: ['bsl'],
};
//#endregion

//#region Документация
const documentation = `Правило проверяет каждый шаг цепочки в сохранённом модуле BSL по стандарту 1С №496.
Оно отмечает чтение стандартного, прикладного или применимого общего реквизита через ссылку.
Например, в выражении ДокументОбъект.Контрагент.ИНН отмечается ИНН, если Контрагент — ссылка
на справочник с этим реквизитом. В квадратных скобках допустимы литерал и однозначно известное имя.

Поддерживаются справочники, документы, планы обмена, счетов, видов характеристик и видов расчёта,
бизнес-процессы и задачи. Тип определяется по метаданным, известным вызовам менеджеров и присваиваниям.
После слияния ветвей и при составном типе реквизит должен подтверждаться у всех вариантов ссылки.
Недостающие подтверждения от метаданных отмечаются в сводке проверки. Если анализатор BSL пропустил модуль,
его метаданные не запрашиваются.

Правило не отмечает запись в конечное поле, вызов метода, табличную часть, поля объекта, структуры
или строки таблицы, комментарии и текст запроса. Если поле содержит ссылку, следующий шаг проверяется.
В серверном коде используйте ОбщегоНазначения.ЗначениеРеквизитаОбъекта(Контрагент, "ИНН"),
для нескольких реквизитов одной ссылки — ОбщегоНазначения.ЗначенияРеквизитовОбъекта.
Правило не меняет код автоматически.`;
//#endregion

//#region Изменения
const changes = '1.3.1 — правило использует bsl.memberAccesses API 3. Проверка охватывает все варианты получателя.';
//#endregion

//#region Проверка
/**
 * @param {import('../docs/code-style-authoring/code-style').RuleContext} context
 * @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>}
 */
async function check(context) {
	const { checkCancellation } = context;
	checkCancellation();
	const result = await context.bsl.memberAccesses({ filter: { access: ['read'] } });
	checkCancellation();
	if (result.status === 'skipped') { return { status: 'skipped' }; }
	const issues = [];
	for (const { access, alternatives, name, range, receiverText } of result.records) {
		checkCancellation();
		const matches = access === 'read' && alternatives.length > 0 && alternatives.every(variant => {
			const member = variant.resolution?.presenceComplete && variant.resolution.present[0]?.member;
			return variant.mode === 'ref' && !!member && member.kind !== 'table';
		});
		if (!matches) { continue; }
		const replacement = 'ОбщегоНазначения.ЗначениеРеквизитаОбъекта(' + receiverText + ', "' + name + '")';
		issues.push({
			message: 'Чтение реквизита "' + name + '" по ссылке. В серверном коде используйте ' + replacement + '.',
			location: { uri: result.uri, range },
		});
	}
	return result.incomplete.length ? { issues, unchecked: result.incomplete } : issues;
}
//#endregion

//#region Экспорт
module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition} */ (
	{ ...manifest, documentation, changes, check }
);
//#endregion
