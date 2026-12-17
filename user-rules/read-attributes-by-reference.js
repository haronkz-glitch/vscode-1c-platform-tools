// @ts-check
'use strict';

//#region Манифест
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 2,
	version: '1.2.3',
	minPlatformToolsVersion: '0.9.40-rev9',
	requires: ['analyzeBsl', 'moduleInfo', 'metadata.owner', 'metadata.resolveType', 'metadata.resolveMember', 'checkCancellation'],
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
const changes = `Версия 1.2.3. Для уже известных вариантов типа реквизиты запрашиваются одной группой.`;
//#endregion

//#region Типы значений и менеджеры
/**
 * @typedef {import('../docs/code-style-authoring/code-style').BslToken} Token
 * @typedef {import('../docs/code-style-authoring/code-style').MetadataValueType} ValueType
 * @typedef {import('../docs/code-style-authoring/code-style').RangeDto} RangeDto
 * @typedef {{ kind: string, ref: Set<string>, object: Set<string> }} Manager
 * @typedef {{ kind: string, name: string }} ObjectName
 * @typedef {import('../docs/code-style-authoring/code-style').MetadataObjectIdentity} ObjectIdentity
 * @typedef {import('../docs/code-style-authoring/code-style').MetadataIncomplete} Incomplete
 * @typedef {ObjectName & { mode: 'ref' | 'object' | 'section' | 'row', section?: string, object?: ObjectIdentity, type?: ValueType, rowType?: ValueType }} ObjectValue
 * @typedef {ObjectValue | (ObjectName & { mode: 'manager', methods: Manager }) |
 *   { mode: 'literal', literal: string } | { mode: 'structure', fields: Environment } |
 *   { mode: 'unknown', reasons?: readonly Incomplete[] }} Variant
 * @typedef {Variant[] | undefined} Values
 * @typedef {Map<string, Values>} Environment
 * @typedef {{ kind: import('../docs/code-style-authoring/code-style').BslBodyKind, start: number, content: number, end: number }} Clause
 */
const managerKinds = [
	['Catalog', 'Catalogs', 'Справочники', 'code description', 'CreateItem СоздатьЭлемент CreateFolder СоздатьГруппу'],
	['Document', 'Documents', 'Документы', 'number', 'CreateDocument СоздатьДокумент'],
	['ExchangePlan', 'ExchangePlans', 'ПланыОбмена', 'code description', 'CreateNode СоздатьУзел'],
	['ChartOfAccounts', 'ChartsOfAccounts', 'ПланыСчетов', 'code description', 'CreateAccount СоздатьСчет'],
	['ChartOfCharacteristicTypes', 'ChartsOfCharacteristicTypes', 'ПланыВидовХарактеристик', 'code description',
		'CreateItem СоздатьЭлемент CreateFolder СоздатьГруппу'],
	['ChartOfCalculationTypes', 'ChartsOfCalculationTypes', 'ПланыВидовРасчета', 'code description',
		'CreateCalculationType СоздатьВидРасчета'],
	['BusinessProcess', 'BusinessProcesses', 'БизнесПроцессы', 'number', 'CreateBusinessProcess СоздатьБизнесПроцесс'],
	['Task', 'Tasks', 'Задачи', 'number description', 'CreateTask СоздатьЗадачу'],
];
/** @type {Record<string, string>} */
const searchMethods = {
	code: 'FindByCode НайтиПоКоду',
	description: 'FindByDescription НайтиПоНаименованию',
	number: 'FindByNumber НайтиПоНомеру',
};
/** @type {Map<string, Manager>} */
const managers = new Map();
for (const [kind, en, ru, searches, create] of managerKinds) {
	const ref = new Set(['FindByAttribute НайтиПоРеквизиту GetRef ПолучитьСсылку EmptyRef ПустаяСсылка',
		...searches.split(' ').map(key => searchMethods[key])].join(' ').toLowerCase().split(' '));
	const manager = { kind, ref, object: new Set(create.toLowerCase().split(' ')) };
	managers.set(en.toLowerCase(), manager);
	managers.set(ru.toLowerCase(), manager);
}
/** @param {Token} token */
const word = (token) => token?.kind === 'word' && /^[\p{L}_]/u.test(token.text);
/** @param {Token} token */
const keyOf = (token) => token?.text.toLowerCase();
const filled = new Set(['значениезаполнено', 'valueisfilled']);
const each = new Set(['каждого', 'each']);
const earlyLoopExit = new Set(['прервать', 'break', 'продолжить', 'continue', 'перейти', 'goto']);
/** @param {Token} token */
const literal = (token) => token?.kind === 'string' && /^"(?:[^"]|"")*"$/u.test(token.text)
	? token.text.slice(1, -1).replaceAll('""', '"') : undefined;

/** @param {Variant} value @param {Variant} other */
function sameVariant(value, other) {
	if (value.mode === 'literal') { return other.mode === 'literal' && value.literal === other.literal; }
	if (value.mode === 'structure') { return other.mode === 'structure' && value.fields === other.fields; }
	if (value.mode === 'unknown') {
		return other.mode === 'unknown' && (value.reasons === other.reasons || !!value.reasons && !!other.reasons &&
			value.reasons.length === other.reasons.length && value.reasons.every(reason => other.reasons?.some(otherReason => reason.key === otherReason.key)));
	}
	if (value.mode !== other.mode || value.kind !== other.kind || value.name !== other.name) { return false; }
	if (value.mode === 'manager' || other.mode === 'manager') { return true; }
	return value.section === other.section && value.object?.sourceKey === other.object?.sourceKey &&
		value.object?.targetKey === other.object?.targetKey;
}

/** @param {Values[]} values @returns {Values} */
function merge(values) {
	if (!values.length) { return undefined; }
	/** @type {Variant[]} */
	const merged = [];
	for (const variants of values) {
		for (const value of variants ?? [{ mode: 'unknown' }]) {
			if (!merged.some(other => sameVariant(value, other))) { merged.push(value); }
		}
	}
	return merged.some(value => value.mode !== 'unknown' || value.reasons?.length) ? merged : undefined;
}

/** @param {Environment} target @param {Environment[]} branches */
function join(target, branches) {
	for (const name of new Set(branches.flatMap(branch => [...branch.keys()]))) {
		target.set(name, merge(branches.map(branch => branch.get(name))));
	}
}

/** @param {Environment} environment */
function clearStructures(environment) {
	for (const [name, values] of environment) {
		if (values?.some(value => value.mode === 'structure')) { environment.set(name, undefined); }
	}
}
//#endregion

//#region Границы выражений и ветвей
/** @param {{ position: number }[]} events @param {number} start */
function lowerBound(events, start) {
	let low = 0;
	let high = events.length;
	while (low < high) {
		const middle = Math.floor((low + high) / 2);
		if (events[middle].position < start) { low = middle + 1; }
		else { high = middle; }
	}
	return low;
}

/**
 * @param {import('../docs/code-style-authoring/code-style').BslModel} model
 * @param {() => void} checkCancellation
 */
function indexTokens(model, checkCancellation) {
	const { bodies, codeTokens } = model;
	/** @type {Map<Token, number | undefined>} */
	const indices = new Map();
	/** @type {Map<number, Clause[]>} */
	const groups = new Map();
	/** @type {Clause[][]} */
	const directives = [];
	/** @type {Map<number, number>} */
	const close = new Map();
	/** @type {[number, string][]} */
	const stack = [];
	/** @type {{ position: number, name?: string }[] | undefined} */
	let writes;
	/** @type {{ position: number }[] | undefined} */
	let exits;

	for (const body of bodies) {
		checkCancellation();
		if (!writes && (body.kind === 'for' || body.kind === 'while' || body.kind === 'try')) {
			writes = [];
			exits = [];
		}
		indices.set(body.headerStart, undefined);
		indices.set(body.headerEnd, undefined);
		indices.set(body.boundary, undefined);
	}
	for (let index = 0; index < codeTokens.length; index++) {
		checkCancellation();
		const token = codeTokens[index];
		if (writes && exits) {
			if (token.keyword === 'for' && each.has(keyOf(codeTokens[index + 1])) && word(codeTokens[index + 2])) {
				writes.push({ position: index, name: keyOf(codeTokens[index + 2]) });
			}
			if (word(token)) {
				const previous = codeTokens[index - 1]?.text;
				const next = codeTokens[index + 1]?.text;
				const name = keyOf(token);
				if (next === '=' && previous !== '.' || ['(', ','].includes(previous) && [')', ','].includes(next)) {
					writes.push({ position: index, name });
				}
				if (next === '(' && !filled.has(name)) { writes.push({ position: index }); }
				if (earlyLoopExit.has(name) && previous !== '.') { exits.push({ position: index }); }
			}
		}
		if (indices.has(token)) { indices.set(token, index); }
		if (token.text === '(' || token.text === '[') { stack.push([index, token.text === '(' ? ')' : ']']); }
		if (token.text === ')' || token.text === ']') {
			const open = stack.pop();
			if (open?.[1] === token.text) { close.set(open[0], index); }
		}
		if (token.kind !== 'preprocessor') { continue; }
		const directive = /^#\s*(\p{L}+)/u.exec(keyOf(token))?.[1];
		switch (directive) {
			case 'если': case 'if':
				directives.push([{ kind: 'if', start: index, content: index + 1, end: 0 }]);
				break;
			case 'иначеесли': case 'elsif': case 'иначе': case 'else': {
				const clauses = directives.at(-1);
				if (!clauses) { break; }
				clauses[clauses.length - 1].end = index;
				clauses.push({ kind: directive === 'else' || directive === 'иначе' ? 'else' : 'elsif',
					start: index, content: index + 1, end: 0 });
				break;
			}
			case 'конецесли': case 'endif': {
				const clauses = directives.pop();
				if (!clauses) { break; }
				clauses[clauses.length - 1].end = index;
				groups.set(clauses[0].start, clauses);
				break;
			}
		}
	}

	/** @param {Token} token */
	function indexOf(token) {
		const index = indices.get(token);
		if (index === undefined) { throw new Error('Граница блока отсутствует в токенах BSL.'); }
		return index;
	}

	for (const body of bodies) {
		checkCancellation();
		const first = bodies[body.constructIndex];
		const groupStart = indexOf(first.headerStart);
		const clauses = groups.get(groupStart) ?? [];
		clauses.push({
			kind: body.kind, start: first === body ? groupStart : indexOf(body.headerStart),
			content: indexOf(body.headerEnd) + 1, end: indexOf(body.boundary),
		});
		groups.set(groupStart, clauses);
	}
	return { groups, close, writes, exits };
}

/** @param {Token} first @param {Token} last */
function positionRange(first, last) {
	const start = first.range.start;
	const end = last.range.end;
	return first === last && first.kind === 'string' ? {
		start: { ...start, character: start.character + 1 },
		end: { ...end, character: end.character - 1 },
	} : { start, end };
}

//#endregion

//#region Проверка
const nonObjectModules = new Set(['common', 'form', 'command', 'service', 'managedApplication', 'ordinaryApplication', 'session']);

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

	const { model } = result;
	const tokens = model.codeTokens;
	const { groups, close, writes, exits } = indexTokens(model, checkCancellation);
	/** @type {import('../docs/code-style-authoring/code-style').RuleIssue[]} */
	const issues = [];
	/** @type {Map<string, {code: string, reason: string}>} */
	const unchecked = new Map();
	/** @param {Incomplete | undefined} reason @param {string} fallback */
	function unavailable(reason, fallback) {
		const code = reason?.key.split(':', 1)[0] ?? 'metadata-member-unknown';
		unchecked.set(code, { code, reason: reason?.reason ?? fallback });
	}
	const owner = nonObjectModules.has(context.moduleInfo().kind) ? undefined : await context.metadata.owner();
	checkCancellation();
	const objectModule = owner?.status === 'ready' && (!owner.moduleKind || owner.moduleKind === 'object');
	if (objectModule && !owner.complete) { unavailable(owner.incomplete, 'Действующий владелец модуля не подтверждён.'); }
	/** @type {ObjectValue | undefined} */
	const thisObject = objectModule ?
		{ kind: owner.object.kind, name: owner.object.name, object: owner.object, mode: 'object' } : undefined;

	//#region Метаданные и обращения
	/** @param {ValueType} type @param {ValueType} [rowType] @returns {Promise<Values>} */
	async function fieldValues(type, rowType) {
		/** @type {Variant[]} */
		const values = [];
		for (const alternative of type.alternatives) {
			const { object, kind, section } = alternative;
			const mode = kind === 'reference' ? 'ref' : kind === 'table' ? 'section' : kind === 'object' || kind === 'row' ? kind : undefined;
			if (!object || !mode) {
				if (!values.some(value => value.mode === 'unknown')) { values.push({ mode: 'unknown' }); }
				continue;
			}
			const result = type.single ? undefined : await context.metadata.resolveType(type, { alternative: alternative.key });
			const narrowed = type.single ? type : result?.status === 'ready' ? result.type : undefined;
			values.push({ kind: object.kind, name: object.name, object, mode, section, type: narrowed, rowType });
		}
		if (!type.complete) {
			values.push({ mode: 'unknown', reasons: type.incomplete });
		}
		return values.length ? values : undefined;
	}

	/** @param {ObjectValue} value */
	async function resolvedType(value) {
		if (value.type) { return value.type; }
		if (value.mode !== 'ref' && value.mode !== 'object') { return undefined; }
		const result = await context.metadata.resolveType({
			object: value.object ?? { kind: value.kind, name: value.name },
			representation: value.mode === 'ref' ? 'reference' : 'object',
		});
		if (result.status === 'ready' && result.complete) { return result.type; }
		unavailable(result.status === 'ready' ? result.incomplete : undefined,
			result.status === 'skipped' ? result.reason : 'Объект, обозначенный типом, не подтверждён.');
		return undefined;
	}

	/** @param {ObjectValue} value @param {string} name */
	async function metadataMember(value, name) {
		if (!/^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(name)) { return undefined; }
		const type = await resolvedType(value);
		if (!type) { return undefined; }
		return acceptMemberResult(await context.metadata.resolveMember(type, name));
	}

	/** @param {import('../docs/code-style-authoring/code-style').MetadataResolvedMemberResult} result */
	function acceptMemberResult(result) {
		checkCancellation();
		if (result.status !== 'ready' || !result.member.presenceComplete) {
			unavailable(result.status === 'ready' ? result.incomplete : undefined,
				result.status === 'skipped' ? result.reason : 'Доступность реквизита не подтверждена.');
			return undefined;
		}
		return result.member.present[0]?.member;
	}

	/** @param {number} start @param {number} end @param {RangeDto} range @param {string} name */
	function report(start, end, range, name) {
		let receiver = tokens[start].text;
		for (let index = start + 1; index < end; index++) {
			const previous = tokens[index - 1].range.end;
			const position = tokens[index].range.start;
			if (previous.line !== position.line || previous.character !== position.character) { receiver += ' '; }
			receiver += tokens[index].text;
		}
		const replacement = 'ОбщегоНазначения.ЗначениеРеквизитаОбъекта(' + receiver + ', "' + name + '")';
		issues.push({
			message: 'Чтение реквизита "' + name + '" по ссылке. В серверном коде используйте ' + replacement + '.',
			location: { uri: model.uri, range },
		});
	}

	/** @param {Token} token @param {Environment} environment @returns {Promise<Values>} */
	async function initial(token, environment) {
		const name = keyOf(token);
		if (environment.has(name)) { return environment.get(name); }
		if (!thisObject) { return undefined; }
		if (name === 'этотобъект' || name === 'thisobject') { return [thisObject]; }
		const member = await metadataMember(thisObject, name);
		return member && fieldValues(member.type, member.rowType);
	}

	/**
	 * @param {Variant[]} values
	 * @param {string} name
	 * @returns {Promise<{ confirmed: boolean, next: Values }>}
	 */
	async function member(values, name) {
		function knownMembers() {
			if (!context.metadata.resolveMembers || !/^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(name)) { return undefined; }
			const items = [];
			for (const value of values) {
				if ((value.mode !== 'ref' && value.mode !== 'object' && value.mode !== 'row') || !value.type) { return undefined; }
				items.push({ type: value.type, name });
			}
			return context.metadata.resolveMembers(items);
		}
		const pending = knownMembers();
		/** @param {Variant} value @param {number} index @returns {Promise<{ referenceAttribute?: boolean, next?: Values }>} */
		async function resolveVariant(value, index) {
			if (value.mode === 'structure') { return { next: value.fields.get(name) }; }
			if (value.mode === 'unknown') {
				for (const reason of value.reasons ?? []) { unavailable(reason, 'Состав типа не подтверждён.'); }
				return {};
			}
			if (value.mode !== 'ref' && value.mode !== 'object' && value.mode !== 'row') { return {}; }
			const member = pending ? acceptMemberResult(await pending[index]) : await metadataMember(value, name);
			return member ? { referenceAttribute: value.mode === 'ref' && member.kind !== 'table',
				next: await fieldValues(member.type, member.rowType) } : {};
		}
		const results = await Promise.all(values.map(resolveVariant));
		return { confirmed: results.length > 0 && results.every(entry => entry.referenceAttribute),
			next: merge(results.map(entry => entry.next)) };
	}

	/** @param {Values} values @returns {Values} */
	function rows(values) {
		if (!values) { return undefined; }
		/** @type {Values} */
		const result = values.map(value => value.mode === 'section' ?
			{ ...value, mode: 'row', type: value.rowType } : value.mode === 'unknown' ? value : { mode: 'unknown' });
		return result.some(value => value.mode === 'row' || value.mode === 'unknown' && value.reasons?.length) ? result : undefined;
	}

	//#endregion

	//#region Выражения
	/**
	 * @param {number} open
	 * @param {number} end
	 * @param {Environment} environment
	 * @param {boolean} [mayWrite]
	 * @returns {Promise<Values[]>}
	 */
	async function argumentsOf(open, end, environment, mayWrite = false) {
		const args = [];
		const writable = [];
		let start = open + 1;
		for (let index = start; index <= end; index++) {
			checkCancellation();
			if (index === end || tokens[index].text === ',') {
				args.push(await expression(start, index, environment));
				if (mayWrite && index === start + 1 && word(tokens[start])) { writable.push(keyOf(tokens[start])); }
				start = index + 1;
			} else {
				index = close.get(index) ?? index;
			}
		}
		for (const name of writable) {
			if (environment.has(name)) { environment.set(name, undefined); }
		}
		if (mayWrite) {
			for (const name of globals) { environment.set(name, undefined); }
			if (args.some(arg => arg?.some(value => value.mode === 'structure'))) { clearStructures(environment); }
		}
		return args;
	}

	/** @param {Values} values */
	function stringName(values) {
		if (!values || values[0]?.mode !== 'literal') { return undefined; }
		const first = values[0].literal;
		const key = first.toLowerCase();
		return values.every(value => value.mode === 'literal' && value.literal.toLowerCase() === key) ? first : undefined;
	}

	/** @param {Values[]} args @returns {Values} */
	function structure(args) {
		const names = stringName(args[0])?.split(',').map(name => name.trim().toLowerCase());
		return names && [{ mode: 'structure', fields: new Map(names.map((name, index) => [name, args[index + 1]])) }];
	}

	/** @param {Variant} value @param {string} method @returns {Promise<Values>} */
	async function callResult(value, method) {
		if (value.mode === 'manager') {
			const mode = value.methods.ref.has(method) ? 'ref' : value.methods.object.has(method) ? 'object' : undefined;
			return mode && [{ mode, kind: value.kind, name: value.name }];
		}
		if (method === 'получитьобъект' || method === 'getobject') {
			if (value.mode === 'unknown') { return [value]; }
			if (value.mode !== 'ref') { return undefined; }
			const type = await resolvedType(value);
			const alternative = type?.alternatives[0];
			if (!alternative || !type) { return undefined; }
			const result = await context.metadata.resolveType(type, { alternative: alternative.key, representation: 'object' });
			return result.status === 'ready' ? fieldValues(result.type) : undefined;
		}
		return undefined;
	}

	/**
	 * @param {number} start
	 * @param {number} end
	 * @param {Environment} environment
	 * @param {boolean} [write]
	 * @returns {Promise<{ values: Values, end: number }>}
	 */
	async function chain(start, end, environment, write = false) {
		const token = tokens[start];
		const name = keyOf(token);
		const next = tokens[start + 1];
		const label = literal(token);
		let index = start + 1;
		/** @type {Values} */
		let values;
		const manager = managers.get(name);
		const groupEnd = token.text === '(' ? close.get(start) : undefined;
		const callEnd = next?.text === '(' ? close.get(index) : undefined;
		if (manager && next?.text === '.' && word(tokens[start + 2]) &&
			!environment.has(name) && !(thisObject && await metadataMember(thisObject, name))) {
			values = [{ mode: 'manager', kind: manager.kind, name: tokens[start + 2].text, methods: manager }];
			index = start + 3;
		} else if (label !== undefined) {
			values = [{ mode: 'literal', literal: label }];
		} else if (groupEnd !== undefined && groupEnd < end) {
			index = groupEnd + 1;
			values = await expression(start + 1, index - 1, environment);
		} else if ((name === 'новый' || name === 'new') && word(next)) {
			index = start + 2;
			const type = keyOf(next);
			const constructorEnd = close.get(index);
			if (constructorEnd !== undefined && constructorEnd < end && tokens[index].text === '(') {
				const args = await argumentsOf(index, constructorEnd, environment);
				index = constructorEnd + 1;
				if (type === 'структура' || type === 'structure') { values = structure(args); }
			}
		} else if ((word(token) || token.text === '?') && callEnd !== undefined && callEnd < end) {
			const args = await argumentsOf(index, callEnd, environment, token.text !== '?' && !filled.has(name));
			index = callEnd + 1;
			if (token.text === '?' && args.length === 3) { values = merge(args.slice(1)); }
		} else if (word(token)) {
			values = await initial(token, environment);
		}
		while (index < end) {
			checkCancellation();
			const receiverEnd = index;
			const operator = tokens[index].text;
			let range;
			let memberName;
			if (operator === '.' && word(tokens[index + 1]) && index + 1 < end) {
				const property = tokens[index + 1];
				range = property.range;
				memberName = property.text;
				index += 2;
				const methodEnd = tokens[index]?.text === '(' ? close.get(index) : undefined;
				if (methodEnd !== undefined && methodEnd < end) {
					const method = memberName.toLowerCase();
					const returned = merge(await Promise.all((values ?? []).map(value => callResult(value, method))));
					await argumentsOf(index, methodEnd, environment, !returned);
					if (values?.some(value => value.mode === 'structure')) { clearStructures(environment); }
					values = returned;
					index = methodEnd + 1;
					continue;
				}
			} else if (operator === '[') {
				const last = close.get(index);
				if (last === undefined || last >= end) { break; }
				const key = await expression(index + 1, last, environment);
				index = last + 1;
				const row = rows(values);
				if (row) { values = row; continue; }
				memberName = stringName(key);
				if (memberName === undefined) { values = undefined; continue; }
				let firstToken = receiverEnd + 1;
				let lastToken = last - 1;
				while (tokens[firstToken].text === '(' && close.get(firstToken) === lastToken) {
					firstToken++;
					lastToken--;
				}
				range = positionRange(tokens[firstToken], tokens[lastToken]);
			} else {
				break;
			}
			if (!values) { continue; }
			const access = await member(values, memberName.toLowerCase());
			if (access.confirmed && !(write && index === end)) { report(start, receiverEnd, range, memberName); }
			values = access.next;
		}
		return { values, end: index };
	}

	/**
	 * @param {number} start
	 * @param {number} end
	 * @param {Environment} environment
	 * @param {boolean} [write]
	 * @returns {Promise<Values>}
	 */
	async function expression(start, end, environment, write = false) {
		let sole;
		for (let index = start; index < end;) {
			checkCancellation();
			const result = await chain(index, end, environment, write);
			if (index === start && result.end === end) { sole = result.values; }
			index = result.end;
		}
		return sole;
	}

	//#endregion

	//#region Объявления и присваивания
	/** @param {number} start @param {number} end */
	function assignment(start, end) {
		if (!word(tokens[start])) { return undefined; }
		let index = start + 1;
		while (index < end) {
			const token = tokens[index];
			if (token.text === '=') { return index; }
			if (token.text === '.' && word(tokens[index + 1])) { index += 2; }
			else if (token.text === '[') {
				const last = close.get(index);
				if (last === undefined || last >= end) { break; }
				index = last + 1;
			} else { break; }
		}
		return undefined;
	}

	/** @param {number} start @param {number} end @param {Environment} environment */
	function declarations(start, end, environment) {
		for (let index = start; index < end; index++) {
			checkCancellation();
			if (!['перем', 'var'].includes(keyOf(tokens[index])) || tokens[index - 1]?.text === '.') { continue; }
			do {
				if (word(tokens[++index])) { environment.set(keyOf(tokens[index]), undefined); }
				index++;
			} while (tokens[index]?.text === ',');
		}
	}

	/** @param {number} start @param {number} end @param {Environment} incoming */
	function withoutAssignments(start, end, incoming) {
		const environment = new Map(incoming);
		if (writes) {
			for (let index = lowerBound(writes, start); index < writes.length && writes[index].position < end; index++) {
				checkCancellation();
				const write = writes[index];
				if (write.name !== undefined) {
					environment.set(write.name, undefined);
				} else {
					for (const name of globals) { environment.set(name, undefined); }
				}
			}
		}
		clearStructures(environment);
		return environment;
	}

	/** @param {Clause} clause @param {Environment} environment */
	function parameters(clause, environment) {
		const open = clause.start + 2;
		const end = close.get(open);
		if (end === undefined) { return; }
		for (let index = open + 1; index < end; index++) {
			if (index === open + 1 || tokens[index - 1].text === ',') {
				if (['знач', 'val'].includes(keyOf(tokens[index]))) { index++; }
				if (word(tokens[index])) { environment.set(keyOf(tokens[index]), undefined); }
			}
			index = close.get(index) ?? index;
		}
	}
	//#endregion

	//#region Обход модуля
	/** @param {Clause} clause */
	function hasEarlyExit(clause) {
		checkCancellation();
		const exit = exits?.[lowerBound(exits, clause.content)];
		return exit !== undefined && exit.position < clause.end;
	}

	/** @type {Environment} */
	const moduleEnvironment = new Map();
	let declarationStart = 0;
	for (const clauses of groups.values()) {
		const clause = clauses[0];
		if (clause.kind !== 'procedure' && clause.kind !== 'function') { continue; }
		declarations(declarationStart, clause.start, moduleEnvironment);
		declarationStart = clause.end + 1;
	}
	declarations(declarationStart, tokens.length, moduleEnvironment);
	let globals = new Set(moduleEnvironment.keys());

	/**
	 * @param {number} start
	 * @param {number} end
	 * @param {Environment} environment
	 * @returns {Promise<void>}
	 */
	async function scan(start, end, environment) {
		for (let index = start; index < end;) {
			checkCancellation();
			const clauses = groups.get(index);
			if (clauses) {
				const first = clauses[0];
				const last = clauses[clauses.length - 1];
				switch (first.kind) {
					case 'procedure': case 'function': {
						/** @type {Environment} */
						const declared = new Map();
						parameters(first, declared);
						declarations(first.content, first.end, declared);
						const local = new Map([...moduleEnvironment, ...declared]);
						const savedGlobals = globals;
						globals = new Set([...globals].filter(name => !declared.has(name)));
						await scan(first.content, first.end, local);
						globals = savedGlobals;
						break;
					}
					case 'if': {
						const branches = [];
						const remaining = new Map(environment);
						for (const clause of clauses) {
							await expression(clause.start + 1, clause.content - 1, remaining);
							const branch = new Map(remaining);
							await scan(clause.content, clause.end, branch);
							branches.push(branch);
						}
						if (last.kind !== 'else') { branches.push(remaining); }
						join(environment, branches);
						break;
					}
					case 'for': case 'while': {
						const possibleWrites = withoutAssignments(first.start, first.end, environment);
						const loop = new Map(possibleWrites);
						if (first.kind === 'for' && each.has(keyOf(tokens[first.start + 1]))
							&& ['из', 'in'].includes(keyOf(tokens[first.start + 3]))) {
							const values = await expression(first.start + 4, first.content - 1, loop);
							loop.set(keyOf(tokens[first.start + 2]), rows(values));
						} else {
							await expression(first.start + 1, first.content - 1, loop);
						}
						await scan(first.content, first.end, loop);
						const exit = hasEarlyExit(first) ? possibleWrites : withoutAssignments(first.start, first.content, environment);
						join(environment, [exit, loop]);
						break;
					}
					case 'try': {
						const body = new Map(environment);
						const caught = withoutAssignments(first.content, first.end, environment);
						await scan(first.content, first.end, body);
						await scan(last.content, last.end, caught);
						join(environment, [body, caught]);
						break;
					}
				}
				index = last.end + 1;
				continue;
			}
			const token = tokens[index];
			if (token.text === '~' && word(tokens[index + 1]) && tokens[index + 2]?.text === ':') {
				for (const name of environment.keys()) { environment.set(name, undefined); }
				index += 3;
				continue;
			}
			if (token.kind === 'annotation' || token.kind === 'preprocessor' || token.text === ';' || token.keyword === 'async') {
				index++;
				continue;
			}
			let stop = index + 1;
			for (; stop < end && tokens[stop].text !== ';' && !groups.has(stop); stop++) {
				if (tokens[stop].kind === 'preprocessor' || tokens[stop].kind === 'annotation') { break; }
				stop = close.get(stop) ?? stop;
			}
			const equal = assignment(index, stop);
			if (equal === undefined) {
				await expression(index, stop, environment);
			} else {
				if (equal > index + 1) { await expression(index, equal, environment, true); clearStructures(environment); }
				const values = await expression(equal + 1, stop, environment);
				if (equal === index + 1) { environment.set(keyOf(token), values); }
			}
			index = stop;
		}
	}
	//#endregion

	await scan(0, tokens.length, new Map(moduleEnvironment));
	checkCancellation();
	return unchecked.size ? { issues, unchecked: [...unchecked.values()] } : issues;
}

//#endregion

//#region Экспорт
module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition} */ (
	{ ...manifest, documentation, changes, check }
);
//#endregion
