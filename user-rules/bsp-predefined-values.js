// @ts-check
'use strict';

//#region Манифест
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 2,
	version: '1.1.0',
	minPlatformToolsVersion: '0.9.40-rev9',
	requires: ['analyzeBsl', 'checkCancellation', 'moduleInfo', 'readCommonModuleFlags', 'createBranchTracker'],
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
const changes = '1.1.0 — контексты общего модуля получаются из штатных свойств, неизвестные флаги видны в сводке.';
//#endregion

//#region Контекст выполнения
/** @typedef {import('../docs/code-style-authoring/code-style').BslToken} BslToken */
const MANAGED_CLIENT = 1;
const ORDINARY_CLIENT = 2;
const CLIENT = MANAGED_CLIENT | ORDINARY_CLIENT;
const SERVER = 4;
const EXTERNAL = 8;
const CLIENT_SERVER = CLIENT | SERVER;
const ALL_CONTEXTS = CLIENT_SERVER | EXTERNAL;
const callNames = new Set(['предопределенноезначение', 'predefinedvalue']);
const bspModule = 'ОбщегоНазначенияКлиент';
const bspFunction = 'ПредопределенныйЭлемент';
const annotationContexts = new Map([
	['наклиенте', CLIENT], ['atclient', CLIENT],
	['насервере', SERVER], ['atserver', SERVER],
	['насерверебезконтекста', SERVER], ['atservernocontext', SERVER],
	['наклиентенасервере', CLIENT_SERVER], ['atclientatserver', CLIENT_SERVER],
	['наклиентенасерверебезконтекста', CLIENT_SERVER], ['atclientatservernocontext', CLIENT_SERVER],
]);
// Client, Server and the thick-client flags can be defined on both sides in file mode.
const branchContexts = new Map([
	['тонкийклиент', MANAGED_CLIENT], ['thinclient', MANAGED_CLIENT],
	['вебклиент', MANAGED_CLIENT], ['webclient', MANAGED_CLIENT],
	['мобильныйклиент', MANAGED_CLIENT], ['mobileclient', MANAGED_CLIENT],
	['мобильноеприложениеклиент', MANAGED_CLIENT], ['mobileappclient', MANAGED_CLIENT],
	['толстыйклиентуправляемоеприложение', MANAGED_CLIENT | SERVER], ['thickclientmanagedapplication', MANAGED_CLIENT | SERVER],
	['толстыйклиентобычноеприложение', ORDINARY_CLIENT | SERVER], ['thickclientordinaryapplication', ORDINARY_CLIENT | SERVER],
	['мобильноеприложениесервер', SERVER], ['mobileappserver', SERVER],
	['мобильныйавтономныйсервер', SERVER], ['mobilestandaloneserver', SERVER],
	['внешнеесоединение', EXTERNAL], ['externalconnection', EXTERNAL],
]);
const moduleContexts = new Map([
	['managedApplication', MANAGED_CLIENT], ['ordinaryApplication', ORDINARY_CLIENT],
]);

/** @param {import('../docs/code-style-authoring/code-style').CommonModuleFlags | undefined} flags */
function commonModuleContext(flags) {
	const contexts = [[flags?.clientManagedApplication, MANAGED_CLIENT], [flags?.clientOrdinaryApplication, ORDINARY_CLIENT],
		[flags?.server, SERVER], [flags?.externalConnection, EXTERNAL]];
	let known = 0, unknown = 0;
	for (const [enabled, side] of /** @type {[boolean | undefined, number][]} */ (contexts)) {
		if (enabled === undefined) { unknown |= side; }
		else if (enabled) { known |= side; }
	}
	return { known, unknown };
}
//#endregion

//#region Проверка
/**
 * @param {import('../docs/code-style-authoring/code-style').RuleContext} context
 * @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>}
 */
async function check(context) {
	const { checkCancellation } = context;
	checkCancellation();
	const result = await context.analyzeBsl();
	checkCancellation();
	if (result.status === 'skipped') { return { status: 'skipped' }; }

	const { uri, bodies, codeTokens: tokens } = result.model;
	const module = context.moduleInfo();
	const bsp = module.kind === 'common' && module.isBase && module.name.toLowerCase() === bspModule.toLowerCase();
	/** @type {Map<BslToken, { boundary: BslToken, excluded: boolean }>} */
	const routines = new Map();
	/** @type {Set<string>} */
	const localNames = new Set();
	for (const body of bodies) {
		checkCancellation();
		if (body.kind !== 'procedure' && body.kind !== 'function') { continue; }
		const name = body.name.text.toLowerCase();
		const excluded = bsp && body.kind === 'function' && name === bspFunction.toLowerCase();
		routines.set(body.headerStart, { boundary: body.boundary, excluded });
		if (callNames.has(name)) { localNames.add(name); }
	}

	// shortcut: masks lose flag correlations within a side, track individual modes if unreachable branches must be excluded.
	const trackBranch = context.createBranchTracker(ALL_CONTEXTS, name => {
		const yes = branchContexts.get(name);
		return yes === undefined ? undefined : [yes, yes === EXTERNAL ? CLIENT_SERVER : ALL_CONTEXTS];
	});
	let branch = ALL_CONTEXTS;
	let defaultContext = module.kind === 'common' ? undefined : moduleContexts.get(module.kind) ?? 0;
	let routine;
	let annotation;
	let routineContext;
	const issues = [];
	let contextUnchecked = false, unknownContexts = 0;
	for (let index = 0; index < tokens.length; index++) {
		checkCancellation();
		const token = tokens[index];
		if (token.kind === 'preprocessor') {
			branch = trackBranch(token);
			annotation = undefined;
			continue;
		}
		if (token.kind === 'annotation') {
			const name = /^&\s*([\p{L}]+)/u.exec(token.text)?.[1].toLowerCase();
			if (name) { annotation = annotationContexts.get(name) ?? annotation; }
			continue;
		}
		const opening = routines.get(token);
		if (opening) {
			routine = opening;
			routineContext = annotation;
		}
		if (token.keyword !== 'async') { annotation = undefined; }
		if (token === routine?.boundary) {
			routine = undefined;
			routineContext = undefined;
		}
		if (routine?.excluded || !(branch & CLIENT) || token.kind !== 'word' || tokens[index + 1]?.text !== '(') { continue; }
		const name = token.text.toLowerCase();
		if (!callNames.has(name) || localNames.has(name)) { continue; }
		const previous = tokens[index - 1]?.text.toLowerCase();
		if (previous === '.' || previous === 'новый' || previous === 'new') { continue; }

		// Managed forms can initialize variables on both the client and the server.
		const initialization = module.kind === 'form' && !routine ? MANAGED_CLIENT | SERVER : undefined;
		let sides = routineContext ?? initialization ?? defaultContext;
		let unknown = 0;
		if (sides === undefined) {
			const { known, unknown } = commonModuleContext(await context.readCommonModuleFlags());
			checkCancellation();
			sides = defaultContext = known;
			unknownContexts = unknown;
		}
		if (routineContext === undefined && initialization === undefined) { unknown = unknownContexts & branch; }
		const possible = sides & branch;
		if (!(possible & ~CLIENT) && ((possible | unknown) & CLIENT) && unknown &&
			(!possible || (unknown & ~CLIENT))) { contextUnchecked = true; continue; }
		if (!possible || (possible & CLIENT) !== possible) { continue; }
		issues.push({
			message: `Используйте ${bspModule}.${bspFunction} вместо глобального вызова ${token.text}.`,
			location: { uri, range: token.range },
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
