// @ts-check
'use strict';

//#region Манифест
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 2,
	version: '1.1.0',
	minPlatformToolsVersion: '0.9.40-rev9',
	requires: ['analyzeBsl', 'checkCancellation', 'moduleInfo', 'readCommonModuleFlags', 'createBranchTracker'],
	id: 'bsp-user-messages',
	title: 'Сообщения пользователю через БСП',
	description: 'Проверяет прямой вывод сообщений средствами платформы и вызовы устаревшей процедуры БСП.',
	area: 'bsl',
	category: 'style',
	sourceKinds: ['bsl'],
	defaultEnabled: true,
	defaultSeverity: 'warning',
	references: [
		{
			title: '№418 «Ограничение на использование метода Сообщить»',
			url: 'https://its.1c.ru/db/content/v8std/src/1%C2%A0200/900/i8100418.htm',
		},
		{
			title: '№439 «Использование директив компиляции и инструкций препроцессора»',
			url: 'https://its.1c.ru/db/content/v8std/src/400/200/i8100439.htm',
			points: ['2'],
		},
		{
			title: '№440 «Использование дублирующего кода»',
			url: 'https://its.1c.ru/db/content/v8std/src/400/200/i8100440.htm',
			points: ['2'],
		},
	],
};
//#endregion

//#region Документация
const documentation = `В коде BSL отмечается имя вызова или создаваемого типа. Для замены на клиенте
используйте ОбщегоНазначенияКлиент.СообщитьПользователю, на сервере — ОбщегоНазначения.СообщитьПользователю.
Если код общий, вынесите вывод в вызывающий код. При неизвестном контексте указаны обе процедуры.
Правило учитывает директивы метода, вид модуля, свойства общего модуля и ветви препроцессора.
Условия Клиент и Сервер сами по себе не разделяют стороны в файловом режиме.

Все три параметра включены по умолчанию. Отключение каждого снимает только соответствующую проверку.
- **checkGlobalMessage** — глобальный вызов Сообщить или Message. Методы объектов и имена,
  объявленные в текущем модуле, исключены.
- **checkUserMessageConstructor** — прямое создание СообщениеПользователю или UserMessage
  с аргументами или без них, даже если сообщение ещё не выведено.
- **checkDeprecatedBspCall** — вызов ОбщегоНазначенияКлиентСервер.СообщитьПользователю.

В базовой конфигурации пропускаются тела СообщитьПользователю в модулях ОбщегоНазначения,
ОбщегоНазначенияКлиент и ОбщегоНазначенияКлиентСервер, а также СообщениеПользователю
в ОбщегоНазначенияСлужебныйКлиентСервер. Соседние методы и расширения проверяются.
Строки и комментарии игнорируются. Автоматической замены нет.`;
//#endregion

//#region Изменения
const changes = '1.1.0 — контексты общего модуля получаются из штатных свойств, неизвестные флаги видны в сводке.';
//#endregion

//#region Параметры
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleOptions} */
const options = {
	checkGlobalMessage: { type: 'boolean', title: 'Глобальный вызов «Сообщить»', default: true },
	checkUserMessageConstructor: { type: 'boolean', title: 'Создание «СообщениеПользователю»', default: true },
	checkDeprecatedBspCall: { type: 'boolean', title: 'Устаревшая процедура БСП', default: true },
};
//#endregion

//#region Контекст выполнения
/** @typedef {import('../docs/code-style-authoring/code-style').BslToken} BslToken */
const CLIENT = 1;
const SERVER = 2;
const BOTH = CLIENT | SERVER;
const clientProcedure = 'ОбщегоНазначенияКлиент.СообщитьПользователю';
const serverProcedure = 'ОбщегоНазначения.СообщитьПользователю';
const deprecatedModule = 'общегоназначенияклиентсервер';
const bspImplementations = new Map([
	['общегоназначения', 'сообщитьпользователю'],
	['общегоназначенияклиент', 'сообщитьпользователю'],
	[deprecatedModule, 'сообщитьпользователю'],
	['общегоназначенияслужебныйклиентсервер', 'сообщениепользователю'],
]);
const annotationContexts = new Map([
	['наклиенте', CLIENT], ['atclient', CLIENT],
	['насервере', SERVER], ['atserver', SERVER],
	['насерверебезконтекста', SERVER], ['atservernocontext', SERVER],
	['наклиентенасервере', BOTH], ['atclientatserver', BOTH],
	['наклиентенасерверебезконтекста', BOTH], ['atclientatservernocontext', BOTH],
]);
// Client, Server and ThickClient flags can be defined on both sides in file mode.
const branchContexts = new Map([
	['тонкийклиент', CLIENT], ['thinclient', CLIENT],
	['вебклиент', CLIENT], ['webclient', CLIENT],
	['мобильныйклиент', CLIENT], ['mobileclient', CLIENT],
	['мобильноеприложениеклиент', CLIENT], ['mobileappclient', CLIENT],
	['мобильноеприложениесервер', SERVER], ['mobileappserver', SERVER],
	['мобильныйавтономныйсервер', SERVER], ['mobilestandaloneserver', SERVER],
]);
const moduleContexts = new Map([
	['managedApplication', CLIENT], ['ordinaryApplication', CLIENT],
	['session', SERVER], ['form', SERVER], ['command', SERVER], ['service', SERVER],
]);

/** @param {import('../docs/code-style-authoring/code-style').CommonModuleFlags | undefined} flags */
function commonModuleContext(flags) {
	const client = flags?.clientManagedApplication || flags?.clientOrdinaryApplication;
	if (flags?.server === undefined || !client &&
		(flags?.clientManagedApplication === undefined || flags?.clientOrdinaryApplication === undefined)) { return undefined; }
	return (client ? CLIENT : 0) | (flags?.server ? SERVER : 0);
}
//#endregion

//#region Замечания
/**
 * @param {readonly BslToken[]} tokens
 * @param {number} index
 * @param {import('../docs/code-style-authoring/code-style').RuleContext<typeof options>['settings']['options']} settings
 * @param {ReadonlySet<string>} localNames
 */
function violation(tokens, index, settings, localNames) {
	const token = tokens[index];
	if (token.kind !== 'word') { return undefined; }
	const name = token.text.toLowerCase();
	const constructor = settings.checkUserMessageConstructor && (name === 'сообщениепользователю' || name === 'usermessage');
	const call = tokens[index + 1]?.text === '(';
	const globalCall = call && settings.checkGlobalMessage && (name === 'сообщить' || name === 'message') && !localNames.has(name);
	if (constructor || globalCall) {
		const previous = tokens[index - 1]?.text.toLowerCase();
		if (previous === 'новый' || previous === 'new') {
			return constructor ? `вместо прямого создания ${token.text}` : undefined;
		}
		if (globalCall && previous !== '.') { return `вместо глобального вызова ${token.text}`; }
	}
	if (call && settings.checkDeprecatedBspCall && name === 'сообщитьпользователю' && tokens[index - 1]?.text === '.' &&
		tokens[index - 2]?.text.toLowerCase() === deprecatedModule && tokens[index - 3]?.text !== '.') {
		return `вместо устаревшего вызова ${tokens[index - 2].text}.${token.text}`;
	}
	return undefined;
}

/**
 * @param {number} sides
 * @param {string} replacement
 */
function recommendation(sides, replacement) {
	switch (sides) {
		case CLIENT:
			return `Используйте ${clientProcedure} ${replacement}.`;
		case SERVER:
			return `Используйте ${serverProcedure} ${replacement}.`;
		case BOTH:
			return `Вынесите вывод сообщения в вызывающий код. На клиенте используйте ${clientProcedure}, на сервере — ${serverProcedure}.`;
		default:
			return `На клиенте используйте ${clientProcedure}, на сервере — ${serverProcedure} ${replacement}.`;
	}
}
//#endregion

//#region Проверка
/**
 * @param {import('../docs/code-style-authoring/code-style').RuleContext<typeof options>} context
 * @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>}
 */
async function check(context) {
	const { checkCancellation } = context;
	checkCancellation();
	const settings = context.settings.options;
	if (!settings.checkGlobalMessage && !settings.checkUserMessageConstructor && !settings.checkDeprecatedBspCall) { return []; }
	const result = await context.analyzeBsl();
	checkCancellation();
	if (result.status === 'skipped') { return { status: 'skipped' }; }

	const { uri, bodies, codeTokens: tokens } = result.model;
	const module = context.moduleInfo();
	const excludedBody = module.kind === 'common' && module.isBase ? bspImplementations.get(module.name.toLowerCase()) : undefined;
	/** @type {Map<BslToken, { boundary: BslToken, excluded: boolean }>} */
	const routines = new Map();
	/** @type {Set<string>} */
	const localNames = new Set();
	for (const body of bodies) {
		checkCancellation();
		if (body.kind !== 'procedure' && body.kind !== 'function') { continue; }
		const name = body.name.text.toLowerCase();
		routines.set(body.headerStart, { boundary: body.boundary, excluded: name === excludedBody });
		if (settings.checkGlobalMessage) { localNames.add(name); }
	}

	const trackBranch = context.createBranchTracker(BOTH, name => [branchContexts.get(name) ?? BOTH, BOTH]);
	let branch = BOTH;
	let defaultContext = module.kind === 'common' ? undefined : moduleContexts.get(module.kind) ?? 0;
	let routine;
	let annotation;
	let routineContext;
	const issues = [];
	let contextUnchecked = false, flagsRead = false;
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
		if (routine?.excluded) { continue; }
		const replacement = violation(tokens, index, settings, localNames);
		if (!replacement) { continue; }
		let sides = routineContext ?? defaultContext;
		if (sides === undefined) {
			if (!flagsRead) {
				flagsRead = true;
				defaultContext = commonModuleContext(await context.readCommonModuleFlags());
				checkCancellation();
			}
			contextUnchecked ||= defaultContext === undefined;
			sides = defaultContext ?? 0;
		}
		const effectiveSides = branch === BOTH ? sides : ((sides || BOTH) & branch) || sides;
		issues.push({
			message: recommendation(effectiveSides, replacement),
			location: { uri, range: token.range },
		});
	}
	return contextUnchecked ? { issues, unchecked: [{ code: 'common-module-flags',
		reason: 'Не подтверждены клиентский и серверный контексты общего модуля.' }] } : issues;
}
//#endregion

//#region Экспорт
module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition<typeof options>} */ (
	{ ...manifest, documentation, changes, options, check }
);
//#endregion
