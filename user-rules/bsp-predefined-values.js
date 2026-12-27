// @ts-check
'use strict';

//#region Манифест
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 3,
	version: '1.2.1',
	minPlatformToolsVersion: '0.9.40-rev19',
	requires: ['bsl.callSites', 'checkCancellation', 'bsl.moduleInfo', 'bsl.readCommonModuleFlags'],
	id: 'bsp-predefined-values',
	title: 'Предопределённые значения через БСП',
	description: 'Проверяет прямые вызовы ПредопределенноеЗначение и PredefinedValue в клиентском коде.',
	area: 'bsl',
	category: 'style',
	sourceKinds: ['bsl'],
	defaultEnabled: true,
	defaultSeverity: 'warning',
	references: [{
		title: '№443 «Получение предопределенных значений на клиенте»',
		url: 'https://its.1c.ru/db/content/v8std/src/500/i8100443.htm',
	}],
};
//#endregion

//#region Документация
const documentation = `В подтверждённо клиентском коде BSL замените глобальные вызовы ПредопределенноеЗначение
и PredefinedValue на ОбщегоНазначенияКлиент.ПредопределенныйЭлемент. Правило отмечает имя вызова
при любом аргументе, включая значения перечислений, пустые ссылки, точки маршрута и вычисляемые имена.
Наличие БСП и доступность функции проверьте перед заменой.

Правило учитывает директивы метода, вид модуля, свойства общего модуля и ветви препроцессора.
Серверный, смешанный и неизвестный контексты пропускаются. В общем клиент-серверном модуле
одного условия Клиент недостаточно. Для кода инициализации формы возможны управляемый клиент и сервер.

Исключены методы объектов, локальные объявления и вызовы одноимённых методов, строки и комментарии.
В базовой конфигурации пропускается тело функции ОбщегоНазначенияКлиент.ПредопределенныйЭлемент,
чтобы замена не привела к рекурсии. Соседние методы и перехватчики расширений проверяются.`;
//#endregion

//#region Изменения
const changes = '1.2.1 — правило использует bsl.callSites, bsl.moduleInfo, bsl.readCommonModuleFlags API 3.';
//#endregion

//#region Контекст выполнения
/** @typedef {import('../docs/code-style-authoring/code-style').BslExportContext} Mode */
/** @typedef {import('../docs/code-style-authoring/code-style').CommonModuleFlags} Flags */
const calleeNames = ['ПредопределенноеЗначение', 'PredefinedValue'];
const bspModule = 'ОбщегоНазначенияКлиент';
const bspFunction = 'ПредопределенныйЭлемент';
/** @type {Record<Mode, keyof Flags>} */
const flagFor = {
	managedClient: 'clientManagedApplication', ordinaryClient: 'clientOrdinaryApplication',
	server: 'server', externalConnection: 'externalConnection',
};
/** @param {Mode} mode */
const client = mode => mode === 'managedClient' || mode === 'ordinaryClient';
//#endregion

//#region Проверка
/**
 * @param {import('../docs/code-style-authoring/code-style').RuleContext} context
 * @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>}
 */
async function check(context) {
	const { checkCancellation } = context;
	checkCancellation();
	const result = await context.bsl.callSites({ filter: { calleeNames } });
	checkCancellation();
	if (result.status === 'skipped') { return { status: 'skipped' }; }

	const module = context.bsl.moduleInfo();
	const bsp = module.kind === 'common' && module.isBase && module.name.toLowerCase() === bspModule.toLowerCase();
	/** @type {readonly Mode[]} */
	const defaults = module.kind === 'managedApplication' ? ['managedClient'] :
		module.kind === 'ordinaryApplication' ? ['ordinaryClient'] : [];
	/** @type {Flags | undefined} */
	let flags;
	const issues = [];
	let contextUnchecked = false;
	for (const site of result.records) {
		checkCancellation();
		const { caller, branchContexts: branch, annotationContexts: annotation } = site;
		if (site.kind !== 'global' || site.hasLocalDeclaration || !branch.some(client)) { continue; }
		if (bsp && caller?.kind === 'function' && caller.name.toLowerCase() === bspFunction.toLowerCase()) { continue; }
		if (module.kind === 'common' && !annotation) {
			flags ??= await context.bsl.readCommonModuleFlags() ?? {};
			checkCancellation();
			const possible = branch.filter(mode => flags?.[flagFor[mode]] === true);
			if (!possible.every(client)) { continue; }
			const unknown = branch.filter(mode => flags?.[flagFor[mode]] === undefined);
			if ((!possible.length && unknown.some(client)) || (possible.length && !unknown.every(client))) {
				contextUnchecked = true;
				continue;
			}
			if (!possible.length) { continue; }
		} else {
			// Managed forms can initialize variables on both the client and the server.
			const modes = annotation ?? (module.kind === 'form' && !caller ? ['managedClient', 'server'] : defaults);
			const possible = branch.filter(mode => modes.includes(mode));
			if (!possible.length || !possible.every(client)) { continue; }
		}
		issues.push({
			message: `Используйте ${bspModule}.${bspFunction} вместо глобального вызова ${site.calleeName}.`,
			location: site.location,
		});
	}
	return contextUnchecked ? { issues, unchecked: [{ code: 'common-module-flags',
		reason: 'Не подтверждены контексты выполнения общего модуля.' }] } : issues;
}
//#endregion

//#region Экспорт
module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition} */ (
	{ ...manifest, documentation, changes, check }
);
//#endregion
