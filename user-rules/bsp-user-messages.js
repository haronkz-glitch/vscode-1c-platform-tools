'use strict';

const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');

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

function checkCancellation(cancellation) {
	if (cancellation.isCancellationRequested) {
		throw new Error('Проверка отменена.');
	}
}

function moduleInfo(context) {
	const { uri, sourceRoot, format } = context.target;
	const edt = format === 'edt';
	const relative = path.relative(sourceRoot, fileURLToPath(uri)).split(path.sep).join('/');
	const common = (edt ? /^CommonModules\/([^/]+)\/Module\.bsl$/i : /^CommonModules\/([^/]+)\/Ext\/Module\.bsl$/i)
		.exec(relative);
	if (common) {
		const name = common[1];
		const { configuration, others } = context.project.layout;
		const base = [configuration, ...others].some(source => source && !source.isExtension &&
			source.format === format && path.relative(sourceRoot, edt ? path.join(source.dir, 'src') : source.dir) === '');
		const metadata = edt ? path.join(sourceRoot, 'CommonModules', name, name + '.mdo') :
			path.join(sourceRoot, 'CommonModules', name + '.xml');
		return {
			metadata: pathToFileURL(metadata).href,
			excludedBody: base ? bspImplementations.get(name.toLowerCase()) : undefined,
		};
	}
	const configurationModule = (edt ? /^Configuration\/([^/]+)\.bsl$/i : /^Ext\/([^/]+)\.bsl$/i)
		.exec(relative)?.[1].toLowerCase();
	switch (configurationModule) {
		case 'managedapplicationmodule':
		case 'ordinaryapplicationmodule':
			return { context: CLIENT };
		case 'sessionmodule':
			return { context: SERVER };
	}
	const form = edt ? /^(?:CommonForms|(?:[^/]+\/[^/]+\/)?Forms)\/[^/]+\/Module\.bsl$/i :
		/^(?:CommonForms|(?:[^/]+\/[^/]+\/)?Forms)\/[^/]+\/Ext\/Form\/Module\.bsl$/i;
	const command = edt ? /^(?:CommonCommands|(?:[^/]+\/[^/]+\/)?Commands)\/[^/]+\/CommandModule\.bsl$/i :
		/^(?:CommonCommands|(?:[^/]+\/[^/]+\/)?Commands)\/[^/]+\/Ext\/CommandModule\.bsl$/i;
	const service = edt ? /^(?:HTTP|Web)Services\/[^/]+\/Module\.bsl$/i :
		/^(?:HTTP|Web)Services\/[^/]+\/Ext\/Module\.bsl$/i;
	return form.test(relative) || command.test(relative) || service.test(relative) ? { context: SERVER } : {};
}

async function readModuleContext(context, module) {
	if (!module.metadata) { return module.context; }
	const snapshot = await context.readRelated(module.metadata, { optional: true });
	checkCancellation(context.cancellation);
	if (!snapshot) { return undefined; }

	const xml = snapshot.text.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, '');
	const common = /<(?:[\w.-]+:)?CommonModule\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?CommonModule\s*>/i.exec(xml)?.[1];
	const properties = context.target.format === 'edt' ? common :
		/<(?:[\w.-]+:)?Properties\s*>([\s\S]*?)<\/(?:[\w.-]+:)?Properties\s*>/i.exec(common ?? '')?.[1];
	if (!properties) { return undefined; }

	const enabled = /<((?:[\w.-]+:)?(ClientManagedApplication|ClientOrdinaryApplication|Server))\s*>\s*(?:true|1)\s*<\/\1\s*>/gi;
	let sides = 0;
	for (const match of properties.matchAll(enabled)) {
		sides |= match[2].toLowerCase() === 'server' ? SERVER : CLIENT;
	}
	return sides || undefined;
}

function conditionSides(text) {
	const tokens = text.match(/[\p{L}\p{M}\p{N}_]+|\S/gu) ?? [];
	let index = 0;
	let valid = true;
	// A mask keeps all possible true and false sides, including those for unrecognized flags.
	function term() {
		const token = tokens[index++];
		switch (token) {
			case '(': {
				const value = either();
				if (tokens[index++] !== ')') { valid = false; }
				return value;
			}
			case 'не': case 'not': {
				const [yes, no] = term();
				return [no, yes];
			}
			default:
				if (!token || !/^[\p{L}_]/u.test(token)) { valid = false; }
				return [branchContexts.get(token) ?? BOTH, BOTH];
		}
	}
	function all() {
		let [yes, no] = term();
		while (tokens[index] === 'и' || tokens[index] === 'and') {
			index++;
			const [nextYes, nextNo] = term();
			yes &= nextYes;
			no |= nextNo;
		}
		return [yes, no];
	}
	function either() {
		let [yes, no] = all();
		while (tokens[index] === 'или' || tokens[index] === 'or') {
			index++;
			const [nextYes, nextNo] = all();
			yes |= nextYes;
			no &= nextNo;
		}
		return [yes, no];
	}
	const result = either();
	return valid && index === tokens.length ? result : [BOTH, BOTH];
}

function branchSides(token, stack, sides) {
	const directive = token.text.split('//', 1)[0].toLowerCase();
	const [, keyword, expression] = /^#\s*([\p{L}\p{M}\p{N}_]+)\s*(.*?)\s*$/u.exec(directive) ?? [];
	switch (keyword) {
		case 'конецесли': case 'endif':
			return stack.pop().outer;
		case 'если': case 'if':
			stack.push({ outer: sides, remaining: sides });
			break;
		case 'иначеесли': case 'elsif':
			break;
		case 'иначе': case 'else':
			return stack.at(-1).remaining;
		default:
			return sides;
	}
	const frame = stack.at(-1);
	const condition = /^(.*?)(?<![\p{L}\p{M}\p{N}_])(?:тогда|then)$/u.exec(expression)?.[1] ?? '';
	const [yes, no] = conditionSides(condition);
	const branch = frame.remaining & yes;
	frame.remaining &= no;
	return branch;
}

function violation(tokens, index, options, localNames) {
	const token = tokens[index];
	if (token.kind !== 'word') { return undefined; }
	const name = token.text.toLowerCase();
	const previous = tokens[index - 1]?.text.toLowerCase();
	const constructor = previous === 'новый' || previous === 'new';
	if (constructor) {
		if (options.checkUserMessageConstructor && (name === 'сообщениепользователю' || name === 'usermessage')) {
			return `вместо прямого создания ${token.text}`;
		}
		return undefined;
	}
	if (tokens[index + 1]?.text !== '(') { return undefined; }
	if (options.checkGlobalMessage && (name === 'сообщить' || name === 'message') &&
		previous !== '.' && !localNames.has(name)) {
		return `вместо глобального вызова ${token.text}`;
	}
	if (options.checkDeprecatedBspCall && name === 'сообщитьпользователю' && previous === '.' &&
		tokens[index - 2]?.text.toLowerCase() === deprecatedModule && tokens[index - 3]?.text !== '.') {
		return `вместо устаревшего вызова ${tokens[index - 2].text}.${token.text}`;
	}
	return undefined;
}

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

async function check(context) {
	checkCancellation(context.cancellation);
	const options = context.settings.options;
	if (!options.checkGlobalMessage && !options.checkUserMessageConstructor && !options.checkDeprecatedBspCall) { return []; }
	const result = await context.analyzeBsl();
	checkCancellation(context.cancellation);
	if (result.status === 'skipped') { return { status: 'skipped' }; }

	const { uri, bodies } = result.model;
	const module = moduleInfo(context);
	const tokens = result.model.tokens.filter(token => token.kind !== 'comment');
	const routines = new Map();
	for (const body of bodies) {
		checkCancellation(context.cancellation);
		if (body.kind === 'procedure' || body.kind === 'function') { routines.set(body.headerStart, body); }
	}
	const localNames = new Set();
	if (options.checkGlobalMessage) {
		for (let index = 0; index < tokens.length; index++) {
			checkCancellation(context.cancellation);
			if (routines.has(tokens[index])) { localNames.add(tokens[index + 1].text.toLowerCase()); }
		}
	}

	const issues = [];
	const branches = [];
	let branch = BOTH;
	let body;
	let excluded = false;
	let annotation;
	let routineContext;
	let defaultContext;
	for (let index = 0; index < tokens.length; index++) {
		checkCancellation(context.cancellation);
		const token = tokens[index];
		if (token.kind === 'preprocessor') {
			branch = branchSides(token, branches, branch);
			annotation = undefined;
			continue;
		}
		if (token.kind === 'annotation') {
			const name = /^&\s*([\p{L}]+)/u.exec(token.text)?.[1].toLowerCase();
			annotation = annotationContexts.get(name) ?? annotation;
			continue;
		}
		const opening = routines.get(token);
		if (opening) {
			body = opening;
			excluded = tokens[index + 1].text.toLowerCase() === module.excludedBody;
			routineContext = annotation;
		}
		if (token.keyword !== 'async') { annotation = undefined; }
		if (token === body?.boundary) {
			body = undefined;
			excluded = false;
			routineContext = undefined;
		}
		if (excluded) { continue; }
		const replacement = violation(tokens, index, options, localNames);
		if (!replacement) { continue; }
		const sides = routineContext ?? await (defaultContext ??= readModuleContext(context, module));
		const effectiveSides = branch === BOTH ? sides : ((sides ?? BOTH) & branch) || sides;
		issues.push({
			message: recommendation(effectiveSides, replacement),
			location: { uri, range: token.range },
		});
	}
	return issues;
}

module.exports = {
	apiVersion: 1,
	rule: {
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
		options: {
			checkGlobalMessage: { type: 'boolean', title: 'Глобальный вызов «Сообщить»', default: true },
			checkUserMessageConstructor: { type: 'boolean', title: 'Создание «СообщениеПользователю»', default: true },
			checkDeprecatedBspCall: { type: 'boolean', title: 'Устаревшая процедура БСП', default: true },
		},
		check,
	},
};
