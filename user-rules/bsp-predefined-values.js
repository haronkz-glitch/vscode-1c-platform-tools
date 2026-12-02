'use strict';

const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');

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
const metadataContexts = new Map([
	['clientmanagedapplication', MANAGED_CLIENT], ['clientordinaryapplication', ORDINARY_CLIENT],
	['server', SERVER], ['externalconnection', EXTERNAL],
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

function checkCancellation(cancellation) {
	if (cancellation.isCancellationRequested) { throw new Error('Проверка отменена.'); }
}

function moduleInfo(context) {
	const { uri, sourceRoot, format } = context.target;
	const edt = format === 'edt';
	const relative = path.relative(sourceRoot, fileURLToPath(uri)).split(path.sep).join('/');
	const common = (edt ? /^CommonModules\/([^/]+)\/Module\.bsl$/i : /^CommonModules\/([^/]+)\/Ext\/Module\.bsl$/i).exec(relative);
	if (common) {
		const name = common[1];
		const { configuration, others } = context.project.layout;
		const excluded = name.toLowerCase() === bspModule.toLowerCase() &&
			[configuration, ...others].some(source => source && !source.isExtension && source.format === format &&
				path.relative(sourceRoot, edt ? path.join(source.dir, 'src') : source.dir) === '');
		const metadata = edt ? path.join(sourceRoot, 'CommonModules', name, name + '.mdo') :
			path.join(sourceRoot, 'CommonModules', name + '.xml');
		return { metadata: pathToFileURL(metadata).href, excluded };
	}
	const application = edt ? /^Configuration\/(Managed|Ordinary)ApplicationModule\.bsl$/i :
		/^Ext\/(Managed|Ordinary)ApplicationModule\.bsl$/i;
	const mode = application.exec(relative)?.[1].toLowerCase();
	if (mode === 'managed') { return { sides: MANAGED_CLIENT }; }
	if (mode === 'ordinary') { return { sides: ORDINARY_CLIENT }; }
	const form = edt ? /^(?:CommonForms|(?:[^/]+\/[^/]+\/)?Forms)\/[^/]+\/Module\.bsl$/i :
		/^(?:CommonForms|(?:[^/]+\/[^/]+\/)?Forms)\/[^/]+\/Ext\/Form\/Module\.bsl$/i;
	return { sides: 0, form: form.test(relative) };
}

async function readModuleContext(context, module) {
	if (!module.metadata) { return module.sides; }
	const snapshot = await context.readRelated(module.metadata, { optional: true });
	checkCancellation(context.cancellation);
	if (!snapshot) { return 0; }

	const xml = snapshot.text.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, '');
	const common = /<(?:[\w.-]+:)?CommonModule\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?CommonModule\s*>/i.exec(xml)?.[1];
	const properties = context.target.format === 'edt' ? common :
		/<(?:[\w.-]+:)?Properties\s*>([\s\S]*?)<\/(?:[\w.-]+:)?Properties\s*>/i.exec(common ?? '')?.[1];
	if (!properties) { return 0; }

	const enabled = /<((?:[\w.-]+:)?([\w.-]+))\s*>\s*(?:true|1)\s*<\/\1\s*>/gi;
	let sides = 0;
	for (const match of properties.matchAll(enabled)) {
		sides |= metadataContexts.get(match[2].toLowerCase()) ?? 0;
	}
	return sides;
}

function conditionSides(text) {
	const tokens = text.match(/[\p{L}\p{M}\p{N}_]+|\S/gu) ?? [];
	let index = 0;
	let valid = true;

	// Each mask records the sides on which the condition can be true or false.
	// shortcut: masks lose flag correlations within a side, track individual modes if unreachable branches must be excluded.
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
			default: {
				if (!token || !/^[\p{L}_]/u.test(token)) { valid = false; }
				const yes = branchContexts.get(token) ?? ALL_CONTEXTS;
				return [yes, yes === EXTERNAL ? CLIENT_SERVER : ALL_CONTEXTS];
			}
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
	return valid && index === tokens.length ? result : [ALL_CONTEXTS, ALL_CONTEXTS];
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

async function check(context) {
	const { cancellation } = context;
	checkCancellation(cancellation);
	const result = await context.analyzeBsl();
	checkCancellation(cancellation);
	if (result.status === 'skipped') { return { status: 'skipped' }; }

	const { uri, bodies } = result.model;
	const module = moduleInfo(context);
	const tokens = result.model.tokens.filter(token => token.kind !== 'comment');
	const routines = new Map();
	for (const body of bodies) {
		checkCancellation(cancellation);
		if (body.kind === 'procedure' || body.kind === 'function') { routines.set(body.headerStart, body); }
	}
	const localNames = new Set();
	for (let index = 0; index < tokens.length; index++) {
		checkCancellation(cancellation);
		if (routines.has(tokens[index])) { localNames.add(tokens[index + 1].text.toLowerCase()); }
	}

	const issues = [];
	const branches = [];
	let branch = ALL_CONTEXTS;
	let body;
	let excluded = false;
	let annotation;
	let routineContext;
	let defaultContext;
	for (let index = 0; index < tokens.length; index++) {
		checkCancellation(cancellation);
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
			excluded = module.excluded && body.kind === 'function' &&
				tokens[index + 1].text.toLowerCase() === bspFunction.toLowerCase();
			routineContext = annotation;
		}
		if (token.keyword !== 'async') { annotation = undefined; }
		if (token === body?.boundary) {
			body = undefined;
			excluded = false;
			routineContext = undefined;
		}
		if (excluded || !(branch & CLIENT) || token.kind !== 'word') { continue; }
		const name = token.text.toLowerCase();
		if (!callNames.has(name) || localNames.has(name) || tokens[index + 1]?.text !== '(') { continue; }
		const previous = tokens[index - 1]?.text.toLowerCase();
		if (previous === '.' || previous === 'новый' || previous === 'new') { continue; }

		// Managed forms can initialize variables on both the client and the server.
		const initialization = module.form && !body ? MANAGED_CLIENT | SERVER : undefined;
		const sides = routineContext ?? initialization ?? (defaultContext ??= await readModuleContext(context, module));
		checkCancellation(cancellation);
		const possible = sides & branch;
		if (!possible || (possible & CLIENT) !== possible) { continue; }
		issues.push({
			message: `Используйте ${bspModule}.${bspFunction} вместо глобального вызова ${token.text}.`,
			location: { uri, range: token.range },
		});
	}
	return issues;
}

const rule = {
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
	check,
};

module.exports = { apiVersion: 1, rule };
