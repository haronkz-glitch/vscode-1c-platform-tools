// @ts-check
'use strict';

//#region Манифест
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 2,
	version: '2.0.0',
	minPlatformToolsVersion: '0.9.40-rev21',
	requires: ['analyzeBsl', 'checkCancellation', 'moduleInfo', 'readCommonModuleFlags', 'createBranchTracker', 'analyzeBslFlow', 'analyzeBslExports'],
	execution: 'worker',
	showSuccessBadge: false,
	id: 'bsp-reuse',
	title: 'Переопределение БСП',
	description: 'Рекомендует доступные процедуры сообщений и методы коллекций БСП вместо ручного кода.',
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
		{ title: '№452 «Поиск в коллекциях значений»', url: 'https://its.1c.ru/db/content/v8std/src/400/300/i8100452.htm' },
		{ title: 'БСП 3.1.11.189: дополнение коллекций', url: 'https://github.com/VasiliiPRO1C/ssl_3_1_11_189/blob/fcddcd0af1706273455dded439c2fa6c825a6ac0/CommonModules/ОбщегоНазначенияКлиентСервер/Ext/Module.bsl#L605-L687' },
		{ title: 'БСП 3.1.11.189: свёртка и разность массивов', url: 'https://github.com/VasiliiPRO1C/ssl_3_1_11_189/blob/fcddcd0af1706273455dded439c2fa6c825a6ac0/CommonModules/ОбщегоНазначенияКлиентСервер/Ext/Module.bsl#L835-L867' },
		{ title: 'БСП 3.1.11.189: свойство структуры', url: 'https://github.com/VasiliiPRO1C/ssl_3_1_11_189/blob/fcddcd0af1706273455dded439c2fa6c825a6ac0/CommonModules/ОбщегоНазначенияКлиентСервер/Ext/Module.bsl#L976-L1004' },
	],
};
//#endregion

//#region Документация
const documentation = `Девять независимых галочек включены по умолчанию: глобальное сообщение, прямое
создание сообщения, устаревший вызов БСП; дополнение массива (в том числе только отсутствующими
значениями), свёртка, разность, дополнение структуры, дополнение соответствия и свойство структуры
со значением по умолчанию. При отключении всех галочек анализ не запускается.

Рекомендуется только подтверждённый экспорт БСП в нужном контексте без нового клиент-серверного
вызова. Нет БСП, сигнатуры, локального доказательства или доступа — нет замечания. Для сообщений
сохраняйте поля, момент вывода, статус и Отказ. Для коллекций вручную сверяйте поведение, если
поставщик изменил реализацию одноимённого метода. Это совет по читаемости, не гарантия ускорения.
Автоматической замены и миграции настроек нет: удалите ранее импортированное правило сообщений,
импортируйте bsp-reuse.js и настройте его заново. Требуется 1С Platform Tools 0.9.40-rev21 или новее.`;
//#endregion

//#region Изменения
const changes = '2.0.0 — новый ID, три проверки сообщений с подтверждением доступа и шесть проверок коллекций/структуры.';
//#endregion

//#region Параметры
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleOptions} */
const options = {
	checkGlobalMessage: { type: 'boolean', title: 'Глобальный вызов «Сообщить»', default: true },
	checkUserMessageConstructor: { type: 'boolean', title: 'Создание «СообщениеПользователю»', default: true },
	checkDeprecatedBspCall: { type: 'boolean', title: 'Устаревшая процедура БСП', default: true },
	checkAppendArray: { type: 'boolean', title: 'Дополнение массива (в том числе только уникальными значениями)', default: true },
	checkFoldArray: { type: 'boolean', title: 'Получение массива уникальных значений', default: true },
	checkArrayDifference: { type: 'boolean', title: 'Получение разности массивов', default: true },
	checkMergeStructure: { type: 'boolean', title: 'Дополнение структуры', default: true },
	checkMergeMap: { type: 'boolean', title: 'Дополнение соответствия', default: true },
	checkStructureProperty: { type: 'boolean', title: 'Получение значения свойства структуры', default: true },
};
//#endregion

/** @typedef {import('../docs/code-style-authoring/code-style').BslToken} BslToken */
/** @typedef {import('../docs/code-style-authoring/code-style').BslLocalPath} Path */
/** @typedef {import('../docs/code-style-authoring/code-style').BslLocalExpr} Expr */
/** @typedef {import('../docs/code-style-authoring/code-style').BslLocalPatternFact} Fact */
/** @typedef {Extract<Fact,{kind:'foreach'}>} ForEach */
/** @typedef {import('../docs/code-style-authoring/code-style').RuleIssue} Issue */
/** @typedef {import('../docs/code-style-authoring/code-style').RuleContext<typeof options>} Context */
/** @typedef {import('../docs/code-style-authoring/code-style').BslExportContext} Side */
/** @typedef {import('../docs/code-style-authoring/code-style').BslRequestedExport} RequestedExport */
/** @typedef {import('../docs/code-style-authoring/code-style').BslExportSiteFact} SiteFact */
/** @typedef {{record:RequestedExport, sites:ReadonlyMap<string,RequestedExport['sites'][number]>}} ExportLookup */
/** @typedef {import('../docs/code-style-authoring/code-style').BslExportsSelection['requests'][number]} Request */
/** @typedef {{key:string,location:Issue['location']}} Candidate */
/** @typedef {Candidate & {replacement:string, originalName?:string, receivers:readonly string[]}} MessageCandidate */
/** @typedef {Candidate & {name:string, text:string}} PatternCandidate */
/** @typedef {Context['settings']['options']} Settings */

const clientModule = 'ОбщегоНазначенияКлиент';
const serverModule = 'ОбщегоНазначения';
const sharedModule = 'ОбщегоНазначенияКлиентСервер';
const messageMethod = 'СообщитьПользователю';
const deprecatedModule = sharedModule.toLowerCase();
const bspImplementations = new Map([
	[serverModule.toLowerCase(), 'сообщитьпользователю'],
	[clientModule.toLowerCase(), 'сообщитьпользователю'],
	[deprecatedModule, 'сообщитьпользователю'],
	['общегоназначенияслужебныйклиентсервер', 'сообщениепользователю'],
]);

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

/** @param {Context} context @param {Settings} settings @param {Extract<Awaited<ReturnType<Context['analyzeBsl']>>,{status:'ready'}>['model']} model */
async function messageCandidates(context, settings, model) {
	const { uri, bodies, codeTokens:tokens } = model, module = context.moduleInfo();
	const excludedBody = module.kind === 'common' && module.isBase ? bspImplementations.get(module.name.toLowerCase()) : undefined;
	/** @type {Map<BslToken, {boundary:BslToken,excluded:boolean,receivers:readonly string[]}>} */ const routines = new Map();
	const localNames = new Set();
	const defaults = ['managedApplication','ordinaryApplication'].includes(module.kind) ? [clientModule] :
		['service','session','command','form'].includes(module.kind) ? [serverModule] : [clientModule,serverModule];
	const indexOf = new Map(tokens.map((token,index) => [token,index]));
	for (const body of bodies) {
		context.checkCancellation();
		if (!('name' in body)) { continue; }
		const name = body.name.text.toLowerCase(), index = indexOf.get(body.headerStart) ?? 0;
		const previous = tokens[index-1]?.keyword === 'async' ? tokens[index-2] : tokens[index-1];
		const directive = previous?.kind === 'annotation' ? /^&\s*([\p{L}_]+)/u.exec(previous.text)?.[1].toLowerCase() : undefined;
		const receivers = /^(?:atclient|наклиенте)$/u.test(directive ?? '') ? [clientModule] :
			/^(?:atserver|насервере|atservernocontext|насерверебезконтекста)$/u.test(directive ?? '') ? [serverModule] :
			directive === undefined ? defaults : [clientModule,serverModule];
		routines.set(body.headerStart,{boundary:body.boundary,excluded:name===excludedBody,receivers});
		if (settings.checkGlobalMessage) { localNames.add(name); }
	}
	/** @type {MessageCandidate[]} */ const found = [];
	const client = 1, server = 2, both = client | server;
	const trackBranch = context.createBranchTracker(both, name => {
		if (/^(?:тонкийклиент|thinclient|вебклиент|webclient|мобильныйклиент|mobileclient|мобильноеприложениеклиент|mobileappclient)$/u.test(name)) {
			return [client, both];
		}
		if (/^(?:мобильноеприложениесервер|mobileappserver|мобильныйавтономныйсервер|mobilestandaloneserver)$/u.test(name)) {
			return [server, both];
		}
		if (/^(?:внешнеесоединение|externalconnection)$/u.test(name)) { return [0, both]; }
	});
	let branch = both;
	let routine;
	for (const [index,token] of tokens.entries()) {
		context.checkCancellation();
		if (token.kind === 'preprocessor') { branch = trackBranch(token); continue; }
		if (routines.has(token)) { routine = routines.get(token); continue; }
		if (token === routine?.boundary) { routine = undefined; continue; }
		if (routine?.excluded) { continue; }
		const replacement = violation(tokens,index,settings,localNames);
		if (!replacement) { continue; }
		const name = token.text.toLowerCase(), originalName = name === 'сообщитьпользователю' ? sharedModule :
			name === 'сообщить' || name === 'message' ? token.text : undefined;
		const receivers = (routine?.receivers ?? defaults).filter(name => branch & (name === clientModule ? client : server));
		if (receivers.length) {
			found.push({ key:'message:'+index, location:{uri,range:token.range}, replacement, originalName, receivers });
		}
	}
	// Only message candidates need this early narrowing. The SDK consumes the same
	// cached caller flags to establish actual side availability at each position.
	if (found.length && module.kind === 'common') {
		context.checkCancellation();
		const flags = await context.readCommonModuleFlags();
		context.checkCancellation();
		const clientPossible = flags?.clientManagedApplication !== false || flags.clientOrdinaryApplication !== false;
		const serverPossible = flags?.server !== false;
		return found.map(candidate => ({...candidate,receivers:candidate.receivers.filter(name => name === clientModule ? clientPossible : serverPossible)}))
			.filter(candidate => candidate.receivers.length);
	}
	return found;
}

/** @param {Path} a @param {Path} b */
const same = (a,b) => a.bindingKey === b.bindingKey;
/** @param {Path} a @param {Path} b */
const distinct = (a,b) => !same(a,b) && !!a.proof?.allocationKey && !!b.proof?.allocationKey && a.proof.allocationKey !== b.proof.allocationKey;
/** @param {Expr} p @param {Path} binding */
const bare = (p,binding) => p.kind === 'path' && !p.member && same(p,binding);
/** @param {Path} p @param {'array'|'structure'|'map'} kind */
const object = (p,kind) => !p.member && p.proof?.objectKind === kind && !!p.proof.allocationKey;
/** @param {string} name @param {string} russian @param {string} english */
const verb = (name,russian,english) => [russian,english].includes(name.toLowerCase());
/** @param {string} text */
const quote = text => '"' + text.replaceAll('"','""') + '"';
/** @param {ForEach} fact @param {Path} result */
function freshArray(fact,result) {
	const prev = fact.before;
	return prev && !prev.target.member && same(prev.target,result) &&
		prev.target.proof?.allocationKey === result.proof?.allocationKey && prev.value.kind === 'constructor' &&
		prev.value.objectKind === 'array' && !prev.value.arguments.length;
}
/** @param {Path} p */
function homogeneous(p) {
	const kinds = p.proof?.elementKinds;
	const kind = kinds?.[0];
	return kinds && kind && ['boolean','number','date'].includes(kind) && kinds.every(value => value === kind) ? kind : undefined;
}

/** @param {ForEach} fact @param {Settings} settings */
function collectionPattern(fact, settings) {
	const { collection:src, iterator } = fact;
	if (same(src,iterator) || fact.operations.length !== 1 ||
		fact.usesAfter.find(use => use.bindingKey === iterator.bindingKey)?.count !== 0) { return; }
	const [op] = fact.operations;
	const body = op.kind === 'if' && !op.else && op.then.length === 1 ? op.then[0] : op;
	if (body.kind !== 'call') { return; }
	const {receiver:dest,name,arguments:args} = body.expression;
	if (same(dest,iterator) || !distinct(dest,src)) { return; }
	if (op.kind === 'call' && args.length === 2 && verb(name,'вставить','insert')) {
		const [key,value] = args;
		const kind = object(src,'structure') && object(dest,'structure') && settings.checkMergeStructure ? 'ДополнитьСтруктуру' :
			object(src,'map') && object(dest,'map') && settings.checkMergeMap ? 'ДополнитьСоответствие' : undefined;
		const fromIterator = (/** @type {Expr} */ p, /** @type {string} */ ru, /** @type {string} */ en) =>
			p.kind === 'path' && !!p.member && verb(p.member,ru,en) && same(p,iterator) && p.proof?.memberKnown === true &&
			p.proof.ownerKey === src.proof?.allocationKey;
		if (kind && fromIterator(key,'ключ','key') && fromIterator(value,'значение','value')) {
			return {name:kind,text:`Замените цикл на ${sharedModule}.${kind}(${dest.root}, ${src.root}, Истина). Истина сохраняет перезапись совпадающих ключей.`};
		}
		return;
	}
	if (!object(src,'array') || !object(dest,'array') || !verb(name,'добавить','add') || args.length !== 1 || !bare(args[0],iterator)) { return; }
	/** @param {boolean} unique */
	const append = unique => ({name:'ДополнитьМассив',text:`Замените цикл на ${sharedModule}.ДополнитьМассив(${dest.root}, ${src.root}, ${unique?'Истина':'Ложь'}).`});
	if (op.kind === 'call') { return settings.checkAppendArray ? append(false) : undefined; }
	if (op.kind !== 'if' || op.condition.kind !== 'compare' || op.condition.operator !== '=') { return; }
	const {left:find,right:undef} = op.condition;
	if (find.kind !== 'call' || !verb(find.name,'найти','find') || find.arguments.length !== 1 || !bare(find.arguments[0],iterator) ||
		undef.kind !== 'literal' || undef.scalarKind !== 'undefined' || !/^(?:undefined|неопределено)$/iu.test(undef.text) ||
		!object(find.receiver,'array') || same(find.receiver,iterator)) { return; }
	const fresh = freshArray(fact,dest);
	if (same(find.receiver,dest)) {
		if (find.receiver.proof?.allocationKey !== dest.proof?.allocationKey) { return; }
		const kind = homogeneous(src);
		if (!kind) { return; }
		if (fresh) {
			return settings.checkFoldArray ? {name:'СвернутьМассив',text:`Замените создание массива и цикл на ${dest.root} = ${sharedModule}.СвернутьМассив(${src.root}).`} : undefined;
		}
		if (settings.checkAppendArray && homogeneous(dest) === kind) { return append(true); }
	} else if (fresh && distinct(find.receiver,dest) && settings.checkArrayDifference) {
		return {name:'РазностьМассивов',text:`Замените создание массива и цикл на ${dest.root} = ${sharedModule}.РазностьМассивов(${src.root}, ${find.receiver.root}). Порядок и повторы оставшихся элементов сохранятся.`};
	}
}

/** @param {Extract<Fact,{kind:'if'}>} fact */
function structureProperty(fact) {
	const {condition,then,else:alternative} = fact.operation;
	if (condition.kind !== 'call' || !verb(condition.name,'свойство','property') || !object(condition.receiver,'structure') ||
		condition.arguments.length !== 1 || then.length !== 1 || alternative?.length !== 1) { return; }
	const [key] = condition.arguments, [present] = then, [fallback] = alternative, receiver = condition.receiver;
	if (key.kind !== 'literal' || key.scalarKind !== 'string' || typeof key.value !== 'string' ||
		!/^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(key.value) ||
		present.kind !== 'assign' || fallback.kind !== 'assign' || present.target.member || fallback.target.member ||
		!same(present.target,fallback.target) || same(present.target,receiver) ||
		present.value.kind !== 'path' || !same(present.value,receiver) || present.value.member?.toLowerCase() !== key.value.toLowerCase()) { return; }
	const value = fallback.value;
	const text = value.kind === 'literal' ? value.text :
		value.kind === 'path' && !value.member && value.proof?.scalarKind ? value.root : undefined;
	if (!text) { return; }
	return {name:'СвойствоСтруктуры',text:`Замените условие на ${present.target.root} = ${sharedModule}.СвойствоСтруктуры(${receiver.root}, ${quote(key.value)}, ${text}). Значение по умолчанию используется только при отсутствии свойства.`};
}

/** @param {Context} context @param {Settings} settings */
async function patternCandidates(context,settings) {
	const arrays = settings.checkAppendArray || settings.checkFoldArray || settings.checkArrayDifference;
	const merge = settings.checkMergeStructure || settings.checkMergeMap;
	/** @type {import('../docs/code-style-authoring/code-style').LocalPatternKind[]} */ const kinds = [];
	/** @type {import('../docs/code-style-authoring/code-style').LocalObjectKind[]} */ const receiverKinds = [];
	const methodNames = [];
	if (arrays || merge) { kinds.push('foreach'); }
	if (arrays) { receiverKinds.push('array'); methodNames.push('Добавить','Add'); }
	if (settings.checkAppendArray || settings.checkFoldArray || settings.checkArrayDifference) { methodNames.push('Найти','Find'); }
	if (settings.checkMergeStructure || settings.checkStructureProperty) { receiverKinds.push('structure'); }
	if (settings.checkMergeMap) { receiverKinds.push('map'); }
	if (merge) { methodNames.push('Вставить','Insert'); }
	if (settings.checkStructureProperty) { kinds.push('if'); methodNames.push('Свойство','Property'); }
	context.checkCancellation();
	const reply = await context.analyzeBslFlow({section:'localPatterns',kinds,filter:{receiverKinds,methodNames}});
	context.checkCancellation();
	if (reply.status === 'skipped') { return; }
	/** @type {PatternCandidate[]} */ const found = [];
	if (reply.section !== 'localPatterns') { return found; }
	for (const fact of reply.records) {
		context.checkCancellation();
		const pattern = fact.kind === 'foreach' ? collectionPattern(fact,settings) :
			fact.kind === 'if' && settings.checkStructureProperty ? structureProperty(fact) : undefined;
		if (pattern) { found.push({...pattern,key:`pattern:${fact.range.start.line}:${fact.range.start.character}`,location:{uri:reply.uri,range:fact.range}}); }
	}
	return found;
}

const arities = /** @type {const} */ ({
	СообщитьПользователю:['procedure',1,5], ДополнитьМассив:['procedure',2,3], СвернутьМассив:['function',1,1],
	РазностьМассивов:['function',2,2], ДополнитьСтруктуру:['procedure',2,3], ДополнитьСоответствие:['procedure',2,3],
	СвойствоСтруктуры:['function',2,3],
});
/** @param {RequestedExport|undefined} record @param {string} name */
function compatible(record,name) {
	const signature = arities[/** @type {keyof typeof arities} */(name)], d = record?.declaration;
	if (!signature || record?.state !== 'present' || !d || d.kind !== signature[0] ||
		d.requiredParameterCount !== signature[1] || d.parameterCount !== signature[2] || d.parameters?.length !== signature[2] ||
		d.parameters.some((parameter, index) => index < signature[1] && parameter.defaultValue !== undefined)) { return false; }
	if (name === messageMethod) {
		const [, key, field, path, refusal] = d.parameters;
		return key.defaultValue?.kind === 'undefined' && field.defaultValue?.kind === 'string' && field.defaultValue.value === '' &&
			path.defaultValue?.kind === 'string' && path.defaultValue.value === '' && !refusal.byValue &&
			refusal.defaultValue?.kind === 'boolean' && refusal.defaultValue.value === false;
	}
	const last = d.parameters[2]?.defaultValue;
	return signature[2] !== 3 || (name === 'ДополнитьМассив' ? last?.kind === 'boolean' && last.value === false : last?.kind === 'undefined');
}
/** @param {ExportLookup|undefined} entry @param {string} name @param {string} key @param {readonly Side[]|undefined} sides */
function allowed(entry,name,key,sides) {
	const site = entry?.sites.get(key);
	const selected = sides ?? site?.contexts;
	return compatible(entry?.record,name) && site?.contextComplete && site.visibility === 'clear' && !!selected?.length &&
		selected.every(context => site.access.some(a => a.context === context && a.state === 'available'));
}

/** @param {Context} context @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>} */
async function check(context) {
	const settings = Object.fromEntries(Object.keys(options).map(k => [k,settingsEnabled(k)]));
	/** @param {string} key */
	function settingsEnabled(key) { return context.settings.options[/** @type {keyof typeof options} */ (key)] !== false; }
	const enabled = /** @type {Settings} */ (settings);
	const messagesEnabled = enabled.checkGlobalMessage || enabled.checkUserMessageConstructor || enabled.checkDeprecatedBspCall;
	const patternsEnabled = enabled.checkAppendArray || enabled.checkFoldArray || enabled.checkArrayDifference ||
		enabled.checkMergeStructure || enabled.checkMergeMap || enabled.checkStructureProperty;
	if (!messagesEnabled && !patternsEnabled) { return []; }
	context.checkCancellation();
	/** @type {MessageCandidate[]} */ let messages = [];
	if (messagesEnabled) {
		const result = await context.analyzeBsl();
		context.checkCancellation();
		if (result.status === 'skipped') { return {status:'skipped'}; }
		messages = await messageCandidates(context,enabled,result.model);
	}
	const patterns = patternsEnabled ? await patternCandidates(context,enabled) : [];
	context.checkCancellation();
	if (!patterns) { return {status:'skipped'}; }
	if (!messages.length && !patterns.length) { return []; }

	/** @type {Request[]} */ const requests = [];
	/** @param {Candidate} candidate */
	const positioned = candidate => [{key:candidate.key,position:candidate.location.range.start}];
	for (const message of messages) {
		context.checkCancellation();
		const sites = positioned(message);
		for (const receiverName of message.receivers) {
			requests.push({kind:'export',receiverName,methodName:messageMethod,sites});
		}
		if (message.originalName) { requests.push({kind:'visibility',receiverName:message.originalName,sites}); }
	}
	for (const pattern of patterns) {
		context.checkCancellation();
		requests.push({kind:'export',receiverName:sharedModule,methodName:pattern.name,sites:positioned(pattern)});
	}
	const result = await context.analyzeBslExports({requests});
	context.checkCancellation();
	if (result.status === 'skipped') { return {status:'skipped'}; }
	/** @type {Map<string,ExportLookup>} */ const providers = new Map();
	/** @type {Map<string,SiteFact>} */ const visible = new Map();
	for (const record of result.records) {
		context.checkCancellation();
		const receiver = record.receiverName.toLowerCase();
		if (record.kind === 'export') {
			const sites = new Map();
			for (const site of record.sites) { context.checkCancellation(); sites.set(site.key,site); }
			providers.set(receiver+'.'+record.methodName.toLowerCase(), {record,sites});
		}
		else { for (const site of record.sites) { context.checkCancellation(); visible.set(receiver+':'+site.key,site); } }
	}
	/** @param {string} module @param {string} method @returns {ExportLookup|undefined} */
	const get = (module,method) => providers.get(module.toLowerCase()+'.'+method.toLowerCase());
	/** @type {Issue[]} */ const issues = [];
	for (const {key,location,replacement,originalName,receivers} of messages) {
		context.checkCancellation();
		if (originalName && visible.get(originalName.toLowerCase()+':'+key)?.visibility !== 'clear') { continue; }
		const client = get(clientModule,messageMethod), server = get(serverModule,messageMethod);
		const site = (receivers.includes(clientModule) ? client?.sites.get(key) : undefined) ?? server?.sites.get(key);
		if (!site?.contextComplete || !site.contexts.length || site.contexts.includes('externalConnection')) { continue; }
		const c = site.contexts.filter(s => s !== 'server'), s = site.contexts.filter(s => s === 'server');
		if (c.length && !allowed(client,messageMethod,key,c) || s.length && !allowed(server,messageMethod,key,s)) { continue; }
		const message = c.length && s.length ?
			`Вынесите вывод сообщения в вызывающий код ${replacement}. На клиенте используйте ${clientModule}.${messageMethod}, на сервере — ${serverModule}.${messageMethod}.` :
			`Используйте ${c.length ? clientModule : serverModule}.${messageMethod} ${replacement}.`;
		issues.push({message:message+' При переносе учтите поля сообщения, момент вывода, статус и Отказ.',location});
	}
	for (const {key,location,name,text} of patterns) {
		context.checkCancellation();
		if (allowed(get(sharedModule,name),name,key,undefined)) { issues.push({message:text,location,anchor:`bspReuse:${name}:${key}`}); }
	}
	const seen = new Set();
	return issues.sort((a,b) => a.location.range.start.line-b.location.range.start.line ||
		a.location.range.start.character-b.location.range.start.character).filter(issue => {
		context.checkCancellation();
		const key = JSON.stringify(issue.location);
		if (seen.has(key)) { return false; }
		seen.add(key);
		return true;
	});
}

module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition<typeof options>} */ (
	{ ...manifest, documentation, changes, options, check }
);
