// @ts-check
'use strict';

/** @typedef {import('../docs/code-style-authoring/code-style').AssignmentRhsForm} AssignmentRhsForm */
/** @typedef {import('../docs/code-style-authoring/code-style').RangeDto} RangeDto */

/** @type {readonly [string, readonly string[]][]} */
const collections = [
	['array', ['фиксированныймассив', 'fixedarray', 'массив', 'array']],
	['structure', ['фиксированнаяструктура', 'fixedstructure', 'структура', 'structure']],
	['map', ['фиксированноесоответствие', 'fixedmap', 'соответствие', 'map']],
	['value-table', ['таблицазначений', 'valuetable']],
];

const compounds = new Map([
	['фиксированныймассив', ['фиксированный', 'массив']],
	['fixedarray', ['fixed', 'array']],
	['фиксированнаяструктура', ['фиксированная', 'структура']],
	['fixedstructure', ['fixed', 'structure']],
	['фиксированноесоответствие', ['фиксированное', 'соответствие']],
	['fixedmap', ['fixed', 'map']],
	['таблицазначений', ['таблица', 'значений']],
	['valuetable', ['value', 'table']],
]);

/** @param {readonly string[] | null | undefined} words */
function nameFamily(words) {
	if (!words?.length) { return undefined; }
	const lower = words.map(word => word.toLowerCase());
	const families = new Set();
	for (const [family, markers] of collections) {
		for (const marker of markers) {
			// Markers have either one segment or two; always consume whole segments.
			const parts = compounds.get(marker);
			const prefix = lower[0] === marker || (parts && lower[0] === parts[0] && lower[1] === parts[1]);
			const suffix = lower.at(-1) === marker || (parts && lower.at(-2) === parts[0] && lower.at(-1) === parts[1]);
			if (prefix || suffix) { families.add(family); }
		}
	}
	if (lower.length > 1) {
		if (lower.at(-1) === 'ссылка' || lower.at(-1) === 'ref') { families.add('reference'); }
		if (lower.at(-1) === 'объект' || lower.at(-1) === 'object') { families.add('object'); }
	}
	return families.size === 1 ? [...families][0] : undefined;
}

/** @param {AssignmentRhsForm | undefined} form */
function rhsFamily(form) {
	if (!form) { return undefined; }
	const name = form.name.toLowerCase();
	if (form.kind === 'constructor') {
		return collections.find(([, markers]) => markers.includes(name))?.[0];
	}
	if (form.kind === 'terminalProperty') {
		return ['ссылка', 'ref'].includes(name) ? 'reference' : undefined;
	}
	if (!form.hasArguments && ['получитьобъект', 'getobject'].includes(name)) { return 'object'; }
	const path = form.directReceiverPath;
	if (!path) { return undefined; }
	const root = path[0].toLowerCase();
	const document = ['документы', 'documents'].includes(root);
	const catalog = ['справочники', 'catalogs'].includes(root);
	if (!document && !catalog) { return undefined; }
	if (!form.hasArguments) {
		if (['пустаяссылка', 'emptyref'].includes(name)) { return 'reference'; }
		if (document && ['создатьдокумент', 'createdocument'].includes(name)) { return 'object'; }
		if (catalog && ['создатьэлемент', 'createitem', 'создатьгруппу', 'createfolder'].includes(name)) { return 'object'; }
	} else {
		if (document && ['найтипономеру', 'findbynumber'].includes(name)) { return 'reference'; }
		if (catalog && ['найтипокоду', 'findbycode'].includes(name)) { return 'reference'; }
	}
	return undefined;
}

const familyNames = new Map([
	['array', ['массив', 'массива']],
	['structure', ['структуру', 'структуры']],
	['map', ['соответствие', 'соответствия']],
	['value-table', ['таблицу значений', 'таблицы значений']],
	['reference', ['ссылку', 'ссылки']],
	['object', ['объект', 'объекта']],
]);

/** @param {string} scopeKey @param {string} name */
const bindingKey = (scopeKey, name) => JSON.stringify([scopeKey, name.toLowerCase()]);
/** @param {RangeDto} a @param {RangeDto} b */
const positionOrder = (a, b) => a.start.line - b.start.line || a.start.character - b.start.character;

/** @param {string} title */
const toggle = title => /** @type {const} */ ({ type: 'boolean', default: true, title });

/** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition} */
module.exports = {
	apiVersion: 2,
	version: '1.0.0',
	minPlatformToolsVersion: '0.9.40-rev17',
	execution: 'worker',
	id: 'variable-parameter-naming',
	title: 'Имена переменных и параметров',
	description: 'Проверяет оформление имён и соответствие явно названной семьи значения форме правой части.',
	area: 'bsl',
	category: 'style',
	sourceKinds: ['bsl'],
	defaultEnabled: true,
	defaultSeverity: 'warning',
	showSuccessBadge: false,
	requires: ['moduleInfo', 'analyzeBslNames', 'checkCancellation'],
	references: [
		{ title: 'Стандарт 1С №454 «Имена переменных»', url: 'https://its.1c.ru/db/content/v8std/src/400/100/i8100454.htm' },
		{ title: 'Стандарт 1С №640 «Имена параметров процедур и функций»', url: 'https://its.1c.ru/db/content/v8std/src/400/100/i8100640.htm', points: ['1'] },
	],
	options: {
		checkInitialCapital: toggle('Имя начинается с заглавной буквы'),
		checkLeadingUnderscore: toggle('Имя не начинается с подчёркивания'),
		checkMinimumLength: toggle('Минимальная длина имени'),
		minNameLength: { type: 'number', default: 3, min: 2, integer: true, title: 'Минимум символов в имени' },
		checkRhsNameContract: toggle('Тип в имени и правая часть присваивания'),
	},
	documentation: 'Четыре независимые проверки включены по умолчанию. Формальные параметры и переменные отмечаются при объявлении, неявные имена общих модулей — на первом присваивании или заголовке цикла. Для короткого подтверждённого итератора длиной 1–2 символа регистр и длина не проверяются; начальное подчёркивание проверяется независимо. Четвёртая галочка проверяет проектное соглашение об именах, а не фактические типы: только явно обозначенная семья имени и известная форма RHS. Неизвестные формы, поля, неоднозначные привязки и параметры перехватов пропускаются. Автоматического переименования нет.',
	changes: '1.0.0: первая проверка по общим лексическим фактам имён BSL.',
	/** @param {import('../docs/code-style-authoring/code-style').RuleContext} context */
	async check(context) {
		context.checkCancellation();
		const {
			checkInitialCapital, checkLeadingUnderscore, checkMinimumLength, minNameLength, checkRhsNameContract,
		} = context.settings.options;
		const names = !!(checkInitialCapital || checkLeadingUnderscore || checkMinimumLength);
		const rhs = !!checkRhsNameContract;
		if (!names && !rhs) { return []; }
		const common = context.moduleInfo().kind === 'common';
		const result = await context.analyzeBslNames({ section: 'variables', names, rhs });
		context.checkCancellation();
		if (result.status === 'skipped') { return { status: 'skipped' }; }
		if (result.section !== 'variables') { throw new Error('Не получены факты имён переменных.'); }

		/** @type {Map<string, {name: string, range: RangeDto}>} */
		const explicit = new Map();
		/** @type {Map<string, {name: string, range: RangeDto}>} */
		const implicit = new Map();
		const shortIterators = new Set();
		const intercepted = new Set();
		/** @type {Map<string, {range: RangeDto, messages: string[]}>} */
		const issues = new Map();
		/** @param {Map<string, {name: string, range: RangeDto}>} map @param {string} key @param {{name: string, range: RangeDto}} fact */
		function remember(map, key, fact) {
			const previous = map.get(key);
			if (!previous || positionOrder(fact.range, previous.range) < 0) { map.set(key, fact); }
		}
		/** @param {RangeDto} range @param {string} message */
		function add(range, message) {
			const id = JSON.stringify(range.start);
			let issue = issues.get(id);
			if (!issue) { issue = { range, messages: [] }; issues.set(id, issue); }
			issue.messages.push(message);
		}

		if (names) {
			for (const fact of result.declarations) {
				context.checkCancellation();
				const key = bindingKey(fact.scopeKey, fact.name);
				if (fact.kind === 'parameter' && fact.interceptedParameter) { intercepted.add(key); continue; }
				if (fact.kind !== 'iterator') { remember(explicit, key, fact); }
			}
			for (const fact of result.declarations) {
				context.checkCancellation();
				if (fact.kind !== 'iterator') { continue; }
				const key = bindingKey(fact.scopeKey, fact.name);
				if (fact.interceptedParameter || intercepted.has(key)) { continue; }
				if (!common && !explicit.has(key)) { continue; }
				if ([...fact.name].length <= 2) { shortIterators.add(key); }
				if (!explicit.has(key)) { remember(implicit, key, fact); }
			}
			for (const fact of result.assignments) {
				context.checkCancellation();
				if (common && fact.explicitBinding === 'none' && !fact.interceptedParameter) {
					const key = bindingKey(fact.scopeKey, fact.name);
					if (!explicit.has(key) && !intercepted.has(key)) { remember(implicit, key, fact); }
				}
			}
			for (const [key, fact] of [...explicit, ...implicit]) {
				context.checkCancellation();
				if (intercepted.has(key)) { continue; }
				const short = shortIterators.has(key);
				const first = [...fact.name][0];
				if (checkInitialCapital && !short && /^\p{L}$/u.test(first) && first !== first.toUpperCase()) {
					add(fact.range, `Имя «${fact.name}» должно начинаться с заглавной буквы.`);
				}
				if (checkLeadingUnderscore && first === '_') {
					add(fact.range, `Имя «${fact.name}» не должно начинаться с подчёркивания.`);
				}
				if (checkMinimumLength && !short && [...fact.name].length < Number(minNameLength)) {
					add(fact.range, `Имя «${fact.name}» короче ${minNameLength} символов.`);
				}
			}
		}
		if (rhs) {
			for (const fact of result.assignments) {
				context.checkCancellation();
				if (fact.interceptedParameter || fact.explicitBinding === 'unknown' ||
					(fact.explicitBinding === 'none' && !common)) { continue; }
				const expected = nameFamily(fact.nameWords);
				const actual = rhsFamily(fact.rhsForm);
				if (!expected || !actual || expected === actual || !fact.rhsForm) { continue; }
				const form = fact.rhsForm;
				const operation = form.kind === 'constructor' ? `Новый ${form.name}` :
					form.kind === 'terminalCall' ? `вызов ${form.name}` : `свойство ${form.name}`;
				add(fact.range, `Имя «${fact.name}» обозначает ${familyNames.get(expected)?.[0]}, а правая часть имеет форму «${operation}», принятую для ${familyNames.get(actual)?.[1]}. Проверьте название или выражение.`);
			}
		}
		context.checkCancellation();
		return [...issues.values()].sort((a, b) => positionOrder(a.range, b.range)).map(issue => ({
			location: { uri: context.target.uri, range: issue.range },
			message: issue.messages.join(' '),
		}));
	},
};
