// @ts-check
'use strict';

//#region Манифест
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 2,
	version: '1.1.0',
	minPlatformToolsVersion: '0.9.40-rev2',
	requires: ['analyzeBsl', 'checkCancellation'],
	id: 'method-description',
	title: 'Описание процедур и функций',
	description: 'Проверяет документацию методов BSL в выбранных областях и у экспортных методов.',
	area: 'bsl',
	sourceKinds: ['bsl'],
	category: 'style',
	defaultSeverity: 'warning',
	defaultEnabled: true,
	references: [
		{
			title: 'Стандарт 1С №453 «Описание процедур и функций»',
			url: 'https://its.1c.ru/db/content/v8std/src/400/100/i8100453.htm',
			points: ['2–6'],
		},
		{
			title: 'Стандарт 1С №455 «Структура модуля»',
			url: 'https://its.1c.ru/db/content/v8std/src/400/100/i8100455.htm',
			points: ['1.2–1.7', '2.3', '2.6'],
		},
		{
			title: 'Стандарт 1С №641 «Структуры и таблицы значений в качестве параметров процедур и функций»',
			url: 'https://its.1c.ru/db/content/v8std/src/400/100/i8100641.htm',
			points: ['1.4–1.5'],
		},
	],
};
//#endregion

//#region Документация
const documentation = `Правило проверяет комментарии к процедурам и функциям модулей BSL.
Все десять переключателей включены по умолчанию. Достаточно одного из четырёх
условий применимости. При совпадении нескольких условий метод проверяется один раз.

- **publicInterface** — область ПрограммныйИнтерфейс или Public.
- **internalInterface** — область СлужебныйПрограммныйИнтерфейс или Internal.
- **privateMethods** — область СлужебныеПроцедурыИФункции или Private.
- **exportedMethods** — экспортные процедуры и функции в любой части модуля.

В выбранных областях учитываются также вложенные области и неэкспортные методы.
Если отключить все четыре условия, правило пропустит анализ модуля.

Описание составляют соседние строки // непосредственно перед объявлением,
включая Асинх или Async, либо перед примыкающими директивами компиляции.
Пустая физическая строка разрывает блок. Пустые строки с // допустимы,
но одних разделителей и пустых комментариев недостаточно.

**maxShortProcedureLines** — максимум непустых строк тела, при котором разрешено
пропустить описание неэкспортной процедуры без параметров (целое от 1, по умолчанию 5).
Учитываются комментарии, директивы и строки с кодом тела рядом с заголовком или
концом процедуры. Увеличение порога освобождает от описания более длинные процедуры.
Если описание есть, оно всегда проверяется по включённым настройкам.

- **purpose** требует текст назначения перед именованными секциями.
- **minimumPurposeLength** действует только с purpose. Нужно не менее 10 символов
  без // и внешних пробелов, строки назначения соединяются одним пробелом.
- **parameters** проверяет состав, повторы, порядок и типы параметров в секции
  Параметры или Parameters. Регистр имён не учитывается.
- **returnValue** требует секцию Возвращаемое значение или Returns с типом
  результата у функции и запрещает эту секцию у процедуры.
- **aggregateFields** требует описать состав у параметров (при включённом parameters)
  и результата (при включённом returnValue). Если выключить, достаточно объявить тип;
  уже написанные вложенные строки по-прежнему проверяются на тип и оформление
  соответствующими настройками.
- **formatting** проверяет положение комментария перед директивами, заголовки
  и порядок секций, относительные отступы, разделители, синтаксис типов и ссылок.
  Пример (Example) и Варианты вызова (Call options) необязательны.

Состав — свойства Структура/Structure и колонки ТаблицаЗначений/ValueTable,
ДеревоЗначений/ValueTree, в том числе во вложениях, вариантах и элементах коллекций.
Например, при пустом составе параметра правило пояснит: «Не описан состав свойств
или колонок: параметр „Настройки“, тип „Структура“». Добавьте вложенные строки
«* Имя - Тип» либо ссылку «см. Модуль.Метод». Это шаблоны, а не найденные поля.
Например, при неверном порядке описаний правило укажет фактическое и ожидаемое имена.
Ссылка вида «см. Модуль.Метод» или «see Module.Method» вместо всего описания
освобождает от отдельных секций. Имена по ссылкам, фактические типы и смысл
текста не проверяются. При отключении всех проверок содержания и оформления
сохраняется проверка наличия комментария. Выбор служебных методов и пороги
длины задаются проектом.`;
//#endregion

//#region Изменения
const changes = `1.1.0 — добавлен переключатель описания состава структур и колонок (по умолчанию включён).
Уточнены замечания: они называют проблемный параметр, вложенное свойство, тип или строку и подсказывают исправление.
1.0.0 — первый нумерованный выпуск. Правило перешло на API 2 и штатную отмену.
Имя метода берётся из общей модели BSL. Сохранены настройки, исключение для коротких
процедур, порядок замечаний и ссылки на стандарты.`;
//#endregion

//#region Параметры
/** @param {string} title */
function toggle(title) {
	return /** @type {const} */ ({ type: 'boolean', title, default: true });
}

/** @satisfies {import('../docs/code-style-authoring/code-style').RuleOptions} */
const options = {
	publicInterface: toggle('Программный интерфейс'),
	internalInterface: toggle('Служебный программный интерфейс'),
	privateMethods: toggle('Служебные процедуры и функции'),
	exportedMethods: toggle('Все экспортные процедуры и функции'),
	purpose: toggle('Описание назначения метода'),
	minimumPurposeLength: toggle('Минимальная длина описания'),
	parameters: toggle('Описание параметров'),
	returnValue: toggle('Описание возвращаемого значения'),
	aggregateFields: toggle('Описание свойств структур и колонок таблиц значений'),
	formatting: toggle('Корректность оформления комментария'),
	maxShortProcedureLines: {
		type: 'number',
		title: 'Максимум непустых строк короткой процедуры без параметров',
		default: 5,
		integer: true,
		min: 1,
	},
};
//#endregion

//#region Проверка
/**
 * @typedef {import('../docs/code-style-authoring/code-style').RuleContext<typeof options>} Context
 * @typedef {Context['settings']['options']} Settings
 * @typedef {Context['checkCancellation']} CheckCancellation
 * @typedef {import('../docs/code-style-authoring/code-style').BslToken} BslToken
 * @typedef {Extract<import('../docs/code-style-authoring/code-style').BslBody, { kind: 'procedure' | 'function' }>} Method
 * @typedef {{ text: string, indent: number, range: BslToken['range'] }} Row
 * @typedef {(message: string, row?: Row) => void} Report
 * @typedef {{ kind: string, heading: Row, rows: Row[], contentIndent?: number }} Section
 */

/**
 * @param {Context} context
 * @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>}
 */
async function check(context) {
	const { checkCancellation, settings: { options } } = context;
	checkCancellation();
	if (!options.publicInterface && !options.internalInterface && !options.privateMethods && !options.exportedMethods) { return []; }
	const result = await context.analyzeBsl();
	checkCancellation();
	if (result.status === 'skipped') { return { status: 'skipped' }; }

	const { tokens, bodies, lines, nonBlankPrefix, uri } = result.model;
	/** @type {import('../docs/code-style-authoring/code-style').RuleIssue[]} */
	const issues = [];
	/** @type {number[]} */
	const regions = [];
	let enabledDepth = 0;
	let index = 0;
	for (const body of bodies) {
		checkCancellation();
		if (body.kind !== 'procedure' && body.kind !== 'function') { continue; }
		while (tokens[index] !== body.headerStart) {
			checkCancellation();
			enabledDepth += updateRegions(tokens[index++], regions, options);
		}
		const exported = body.headerEnd.keyword === 'export';
		if (!enabledDepth && !(options.exportedMethods && exported)) { continue; }

		/** @type {Report} */
		const report = (message, row) => {
			issues.push({ message, location: { uri, range: (row ?? body.name).range } });
		};
		const comment = readComment(tokens, lines, index, checkCancellation);
		if (!comment) {
			const short = body.kind === 'procedure' && !exported && isShortProcedure(body, nonBlankPrefix, options.maxShortProcedureLines)
				&& !readParameters(tokens, index, body, checkCancellation).length;
			if (!short) { report(`Отсутствует документирующий комментарий к методу «${body.name.text}»`); }
		} else if (options.purpose || options.parameters || options.returnValue || options.formatting) {
			const parameters = options.parameters || options.formatting ? readParameters(tokens, index, body, checkCancellation) : [];
			checkComment(comment, body.kind, parameters, options, report, checkCancellation);
		}
	}
	return issues.sort((a, b) => a.location.range.start.line - b.location.range.start.line
		|| a.location.range.start.character - b.location.range.start.character);
}
//#endregion

//#region Области и параметры метода
/** @type {Map<string, keyof Settings>} */
const REGIONS = new Map([
	['программныйинтерфейс', 'publicInterface'], ['public', 'publicInterface'],
	['служебныйпрограммныйинтерфейс', 'internalInterface'], ['internal', 'internalInterface'],
	['служебныепроцедурыифункции', 'privateMethods'], ['private', 'privateMethods'],
]);
const PARAMETER_MODIFIER = /^(?:знач|val)$/iu;

/**
 * @param {BslToken} token
 * @param {number[]} stack
 * @param {Settings} options
 */
function updateRegions(token, stack, options) {
	if (token.kind !== 'preprocessor') { return 0; }
	const directive = /^#\s*([\p{L}\p{M}\p{N}_]+)(?:\s+([\p{L}\p{M}\p{N}_]+))?/u.exec(token.text);
	if (!directive) { return 0; }
	switch (directive[1].toLowerCase()) {
		case 'область': case 'region': {
			const option = REGIONS.get(directive[2]?.toLowerCase());
			const enabled = Number(option !== undefined && options[option] === true);
			stack.push(enabled);
			return enabled;
		}
		case 'конецобласти': case 'endregion':
			return -(stack.pop() ?? 0);
		default:
			return 0;
	}
}

/**
 * @param {readonly BslToken[]} tokens
 * @param {number} start
 * @param {Method} method
 * @param {CheckCancellation} checkCancellation
 */
function readParameters(tokens, start, method, checkCancellation) {
	const parameters = [];
	let depth = 0;
	let expectName = true;
	for (let index = start + 1; tokens[index] !== method.headerEnd; index++) {
		checkCancellation();
		const token = tokens[index];
		if (token.kind === 'symbol') {
			if (token.text === '(' || token.text === '[') { depth++; }
			if (token.text === ')' || token.text === ']') { depth--; }
			if (depth === 1 && token.text === ',') { expectName = true; }
		} else if (depth === 1 && expectName && token.kind === 'word' && !PARAMETER_MODIFIER.test(token.text)) {
			parameters.push(token.text);
			expectName = false;
		}
	}
	return parameters;
}

/**
 * @param {Method} body
 * @param {readonly number[]} nonBlankPrefix
 * @param {number} maxLines
 */
function isShortProcedure(body, nonBlankPrefix, maxLines) {
	const start = body.headerEnd.range.end.line;
	const end = body.boundary.range.start.line;
	const count = start === end
		? Number(body.inlineStart || body.inlineEnd)
		: nonBlankPrefix[end] - nonBlankPrefix[start + 1] + Number(body.inlineStart) + Number(body.inlineEnd);
	return count <= maxLines;
}
//#endregion

//#region Комментарий и секции
const SECTIONS = new Map([
	['параметры', 'parameters'], ['parameters', 'parameters'],
	['возвращаемое значение', 'returnValue'], ['returns', 'returnValue'],
	['пример', 'example'], ['example', 'example'],
	['варианты вызова', 'callOptions'], ['call options', 'callOptions'],
]);
const SECTION_ORDER = [...new Set(SECTIONS.values())];
const ID = '[\\p{L}_][\\p{L}\\p{M}\\p{N}_]*';
const TYPE_NAME = new RegExp(`^${ID}(?:\\.${ID})?$`, 'u');
const NAME = new RegExp(`^(${ID})(.*)$`, 'u');
const LINK = new RegExp(`^(?:см\\.|see)\\s+${ID}(?:\\.${ID})*\\.?$`, 'iu');
const LINK_PATH = new RegExp(`^(?:см|see)(?:[.:]\\s*|\\s+:?\\s*)(${ID}(?:\\s*\\.+\\s*${ID})*)\\.?$`, 'iu');
const PROPERTY_LINK_PART = /^(?:реквизит|attribute|табличнаячасть|tabularsection|стандартныйреквизит|standardattribute)$/iu;
const AGGREGATE = /^(?:структура|structure|таблицазначений|valuetable|деревозначений|valuetree)$/iu;
const COLLECTION_ROW = /^(?:строкатаблицызначений|valuetablerow|строкадеревазначений|valuetreerow)$/iu;
const SCALAR = /^(?:строка|string|число|number|булево|boolean|дата|date|неопределено|undefined|null)$/iu;
const DASH = /[-–—]/u;
const DECORATIVE = /^[\s=*_~\-–—+.#/\\|<>]+$/u;
const CALL_OPTION = new RegExp(`^${ID}\\s*\\(([^()]*)\\)\\s*[-–—]\\s*\\S`, 'u');

/**
 * @param {readonly BslToken[]} tokens
 * @param {readonly string[]} lines
 * @param {number} start
 * @param {CheckCancellation} checkCancellation
 */
function readComment(tokens, lines, start, checkCancellation) {
	let before = start - 1;
	while (tokens[before]?.kind === 'comment') {
		checkCancellation();
		before--;
	}
	if (tokens[before]?.keyword === 'async') { start = before; }
	let line = tokens[start].range.start.line;
	let index = start - 1;
	while (tokens[index]?.kind === 'annotation' && tokens[index].range.start.line === line - 1) {
		checkCancellation();
		line--;
		index--;
	}
	/** @type {Row[]} */
	const rows = [];
	let first;
	let single = true;
	while (tokens[index]?.kind === 'comment' && tokens[index].range.start.line === line - 1
		&& !lines[line - 1].slice(0, tokens[index].range.start.character).trim()) {
		checkCancellation();
		const { text, range } = tokens[index];
		const content = text.slice(2).trimStart();
		const indent = text.length - 2 - content.length;
		const character = range.start.character + 2 + indent;
		const row = { text: content.trimEnd(), indent, range: { start: { line: line - 1, character }, end: range.end } };
		rows.push(row);
		if (row.text && !DECORATIVE.test(row.text)) {
			if (first) { single = false; }
			first = row;
		}
		line--;
		index--;
	}
	const misplaced = tokens[index]?.kind === 'annotation' && tokens[index].range.start.line === line - 1;
	return first && { rows: rows.reverse(), first, single, misplaced };
}

/**
 * @param {string} name
 * @param {string} heading
 */
function nearHeading(name, heading) {
	if (Math.abs(name.length - heading.length) > 1) { return false; }
	let i = 0;
	while (i < name.length && name[i] === heading[i]) { i++; }
	if (name.length > heading.length) { return name.slice(i + 1) === heading.slice(i); }
	if (name.length < heading.length) { return name.slice(i) === heading.slice(i + 1); }
	return name.slice(i + 1) === heading.slice(i + 1)
		|| (name[i] === heading[i + 1] && name[i + 1] === heading[i] && name.slice(i + 2) === heading.slice(i + 2));
}

/**
 * @param {Row[]} rows
 * @param {boolean} formatting
 * @param {Report} report
 * @param {CheckCancellation} checkCancellation
 */
function splitSections(rows, formatting, report, checkCancellation) {
	const purpose = [];
	/** @type {Section[]} */
	const sections = [];
	let previous = -1;
	for (const row of rows) {
		checkCancellation();
		if (!row.text) { continue; }
		const heading = /^([^:;]+)(?:([:;])(.*))?$/u.exec(row.text);
		const name = heading?.[1].trim().toLowerCase().replace(/\s+/gu, ' ') ?? '';
		const inline = heading?.[3]?.trim();
		const current = sections.at(-1);
		const continuation = inline && current?.contentIndent !== undefined && row.indent > current.contentIndent;
		const exact = continuation ? undefined : SECTIONS.get(name);
		const corrected = !continuation && !exact && heading?.[2] && /^[\p{L}\s]+$/u.test(name)
			? [...SECTIONS.keys()].find(label => nearHeading(name, label)) : undefined;
		const kind = exact ?? (corrected && SECTIONS.get(corrected));
		if (!kind || !heading) {
			if (!current && (name === 'описание' || name === 'description')) {
				if (formatting) { report('У описания назначения не должно быть заголовка', row); }
				if (inline) { purpose.push({ ...row, text: inline }); }
			} else {
				if (current && !DECORATIVE.test(row.text)) { current.contentIndent ??= row.indent; }
				(current?.rows ?? purpose).push(row);
			}
			continue;
		}
		const order = SECTION_ORDER.indexOf(kind);
		if (formatting) {
			const title = heading[1].trim();
			if (corrected) { report(`Неверное название секции «${title}». Используйте «${corrected}:»`, row); }
			else if (heading[2] !== ':') { report(`После заголовка «${title}» требуется двоеточие`, row); }
			else if (inline) { report(`Содержимое секции «${title}» должно начинаться с новой строки`, row); }
			if (order <= previous) {
				report(sections.some(section => section.kind === kind)
					? `Повторён заголовок секции «${title}». Оставьте одну секцию и объедините её содержимое`
					: `Нарушен порядок секций: «${title}» расположена не на своём месте. Размещайте секции по порядку: Параметры, Возвращаемое значение, Пример, Варианты вызова (необязательные можно пропускать)`, row);
			}
		}
		sections.push({ kind, heading: row, rows: inline ? [{ ...row, text: inline }] : [] });
		previous = Math.max(order, previous);
	}
	return { purpose, sections };
}
//#endregion

//#region Типы и вложенные свойства
/** @param {string} value */
function parseType(value) {
	const [type, ...referenceParts] = value.split(':');
	const reference = referenceParts.join(':').trim();
	const variants = type.trim().split(',');
	let valid = true;
	let aggregate = false;
	let collectionRow = false;
	let scalar = true;
	for (const variant of variants) {
		const parts = variant.trim().split(/\s+(?:из|of)\s+/iu);
		const terminal = parts.pop() ?? '';
		valid &&= parts.every(part => TYPE_NAME.test(part)) && (TYPE_NAME.test(terminal) || LINK.test(terminal));
		aggregate ||= AGGREGATE.test(terminal);
		collectionRow ||= COLLECTION_ROW.test(terminal);
		scalar &&= parts.length === 0 && SCALAR.test(terminal);
	}
	if (referenceParts.length) {
		valid &&= (aggregate || collectionRow) && (!reference || LINK.test(reference));
	}
	return {
		valid, scalar, multiple: variants.length > 1,
		needsFields: aggregate && !LINK_PATH.test(reference),
	};
}

/**
 * @param {string} text
 * @param {boolean} named
 */
function splitEntry(text, named) {
	const name = named ? NAME.exec(text) : undefined;
	const rest = (name ? name[2] : text).trimStart();
	const separator = named ? /^[-–—:;=]/u.exec(rest)?.[0] : undefined;
	const value = rest.slice(Number(!!separator));
	const boundary = DASH.exec(value);
	const type = value.slice(0, boundary?.index).trim();
	const explanation = boundary ? value.slice(boundary.index + 1) : undefined;
	return { name: name?.[1], separator, type, hasExplanation: !!explanation?.trim(),
		badExplanation: explanation !== undefined && (!explanation.trim() || DASH.test(explanation[0])),
	};
}

/**
 * @param {Row} row
 * @param {Row} first
 * @param {Row | undefined} previous
 * @param {Report} report
 */
function checkContinuation(row, first, previous, report) {
	if (previous ? row.indent !== previous.indent : row.indent <= first.indent) {
		report('Нарушен относительный отступ продолжения описания', row);
	}
}

/**
 * @param {Section} section
 * @param {Row} row
 * @param {Report} report
 */
function checkSectionIndent(section, row, report) {
	if (row.range !== section.heading.range && row.indent <= section.heading.indent) {
		report('Содержимое секции должно иметь отступ относительно её заголовка', row);
		return false;
	}
	return true;
}

/**
 * @typedef {{ row: Row, name?: string, type: string, hasExplanation: boolean, scalar: boolean, multiple: boolean,
 *   needsFields: boolean, nested: boolean, bullet: boolean, alternate: boolean, children: boolean,
 *   subject: { text: string, path?: string } }} Entry
 */

/**
 * @param {Section} section
 * @param {Set<string>} formalNames
 * @param {boolean} formatting
 * @param {Report} report
 * @param {CheckCancellation} checkCancellation
 */
function readEntries(section, formalNames, formatting, report, checkCancellation) {
	const parameters = section.kind === 'parameters';
	/** @type {Entry[]} */
	const entries = [];
	/** @type {Entry[]} */
	const levels = [];
	let parameter;
	let current;
	let continuation;
	for (const row of section.rows) {
		checkCancellation();
		const stars = /^\*+/u.exec(row.text)?.[0];
		const bullet = DASH.test(row.text[0]);
		if (row.text.length > 1 && DECORATIVE.test(row.text)) { continue; }
		let depth = stars?.length ?? 0;
		const text = row.text.slice(depth || Number(bullet)).trimStart();
		const alternate = bullet && parameters;
		const namedFields = !bullet ? splitEntry(text, true) : undefined;
		const formal = parameters && !!namedFields?.name && formalNames.has(namedFields.name.toLowerCase());
		let type;
		const continuing = current && row.indent > current.row.indent && (current.hasExplanation || continuation);
		if (!depth && !continuing && namedFields?.name && !formal && DASH.test(namedFields.separator ?? '')) {
			for (let ancestor = levels.length - 1; ancestor >= 0; ancestor--) {
				const entry = levels[ancestor];
				if (!entry.needsFields || row.indent <= entry.row.indent) { continue; }
				type = parseType(namedFields.type);
				if (type.valid || !namedFields.type) { depth = ancestor + 1; }
				break;
			}
		}
		const named = depth > 0 || (parameters && !alternate);
		const fields = named && namedFields ? namedFields : splitEntry(text, false);
		if (!named || !type) { type = parseType(fields.type); }
		const parameterIndent = parameter?.row.indent ?? current?.row.indent ?? 0;
		const nextFormal = formal && fields.name?.toLowerCase() !== parameter?.name?.toLowerCase();
		const newEntry = depth || bullet || !current || (parameters
			? (row.indent <= parameterIndent && (fields.separator || formal)) || (nextFormal && (fields.separator || type.valid))
			: type.valid && row.indent <= current.row.indent);
		const indented = !formatting || checkSectionIndent(section, row, report);
		if (!newEntry && current) {
			if (formatting && indented) { checkContinuation(row, current.row, continuation, report); }
			continuation = row;
			continue;
		}
		const level = Math.min(depth, levels.length);
		const parent = levels[level - 1];
		// Путь нужен только для пояснения. Не связываем имена при нарушенной вложенности.
		/** @type {Entry['subject']} */
		let subject;
		if (depth) {
			const parentPath = parent?.subject.path;
			const path = fields.name && depth === level && parentPath !== undefined
				&& !parent.scalar && row.indent > parent.row.indent
				? (parentPath ? `${parentPath}.${fields.name}` : fields.name) : undefined;
			const local = fields.name ? ` «${fields.name}»` : '';
			subject = { path, text: path ? `вложенное свойство «${path}»`
				: `колонка или вложенное свойство${local} (секция «${parameters ? 'Параметры' : 'Возвращаемое значение'}»)` };
		} else if (parameters) {
			const name = alternate ? parameter?.name : fields.name;
			subject = { path: alternate && row.indent <= parameterIndent ? undefined : name, text: alternate ? (name ? `вариант типа параметра «${name}»` : 'вариант типа параметра')
				: (name ? `параметр «${name}»` : 'параметр без имени') };
		} else {
			subject = { path: '', text: 'возвращаемое значение' };
		}
		const entry = { row, subject, name: fields.name, type: fields.type, hasExplanation: fields.hasExplanation,
			scalar: type.scalar, multiple: type.multiple, needsFields: type.needsFields,
			nested: depth > 0, bullet, alternate, children: false };
		if (parent && fields.name) { parent.children = true; }
		if (formatting) {
			if (depth && !stars) {
				const plural = new Intl.PluralRules('ru').select(depth);
				const unit = plural === 'one' ? 'звёздочка' : plural === 'few' ? 'звёздочки' : 'звёздочек';
				report(`Перед именем вложенного свойства или колонки «${fields.name}» требуется ${depth} ${unit}. Добавьте «${'*'.repeat(depth)}» перед именем`, row);
			} else if (depth && (!levels[depth - 1] || (indented && row.indent <= parent.row.indent))) {
				report(`Нарушена вложенность описания: ${subject.text}. Проверьте отступ и число звёздочек относительно родителя`, row);
			} else if (depth && parent.scalar) {
				report(`Вложенный список (${subject.text}) не относится к скалярному типу «${parent.type}». Проверьте отступ и число звёздочек относительно родителя`, row);
			} else if (alternate && !parameter) {
				report('Дополнительный тип должен следовать за описанием параметра', row);
			} else if (alternate && indented && row.indent <= parameterIndent) {
				report('Дополнительный тип должен иметь отступ относительно описания параметра', row);
			} else if (parameters && !depth && !alternate && indented && parameter && row.indent !== parameterIndent) {
				report('Описания параметров должны иметь одинаковый отступ', row);
			} else if (named && (!fields.name || (fields.type && !DASH.test(fields.separator ?? '')))) {
				report('Между именем и типом требуется дефис или тире', row);
			} else if (fields.type && !type.valid) {
				report(`Неверный синтаксис описания типа или ссылки «${fields.type}» (${subject.text}). Укажите имя типа либо «см. Модуль.Метод»`, row);
			} else if (fields.type && fields.badExplanation) {
				report('После разделителя требуется текст пояснения к типу', row);
			}
		}
		if (parameters && !depth && !alternate && fields.name) { parameter = entry; }
		entries.push(entry);
		levels.length = level;
		levels.push(entry);
		current = entry;
		continuation = undefined;
	}
	return entries;
}

/**
 * @param {Entry[]} entries
 * @param {boolean} aggregateFields
 * @param {Report} report
 */
function checkTypes(entries, aggregateFields, report) {
	for (const entry of entries) {
		if (!entry.type) {
			report(entry.name && !entry.nested ? `Не указан тип «${entry.name}»`
				: `Не указан тип: ${entry.subject.text}. Укажите тип либо ссылку «см. Модуль.Метод»`, entry.row);
		} else if (aggregateFields && entry.needsFields && !entry.children) {
			report(`Не описан состав свойств или колонок: ${entry.subject.text}, тип «${entry.type}». Добавьте вложенные строки «* Имя - Тип» с отступом (для вложенного уровня — соответствующее число звёздочек) либо ссылку на существующее описание «см. Модуль.Метод»`, entry.row);
		}
	}
}
//#endregion

//#region Параметры, результат и варианты вызова
/**
 * @param {Entry[]} entries
 * @param {string[]} parameters
 * @param {Set<string>} names
 * @param {boolean} aggregateFields
 * @param {Report} report
 */
function checkParameters(entries, parameters, names, aggregateFields, report) {
	/** @type {Set<string>} */
	const described = new Set();
	let mismatch;
	let sameNames = true;
	for (const entry of entries) {
		if (entry.nested || entry.alternate || !entry.name) { continue; }
		const key = entry.name.toLowerCase();
		if (!names.has(key)) {
			report(`Параметр «${entry.name}» отсутствует в объявлении метода`, entry.row);
			sameNames = false;
		} else if (described.has(key)) {
			report(`Описание параметра «${entry.name}» повторяется`, entry.row);
			sameNames = false;
		}
		if (!mismatch && key !== parameters[described.size]?.toLowerCase()) {
			mismatch = { name: entry.name, row: entry.row, expected: parameters[described.size] };
		}
		described.add(key);
	}
	for (const name of parameters) {
		if (!described.has(name.toLowerCase())) {
			report(`Отсутствует описание параметра «${name}»`);
			sameNames = false;
		}
	}
	if (sameNames && mismatch) {
		report(`Порядок описаний параметров не совпадает с объявлением метода: «${mismatch.name}» описан вместо «${mismatch.expected}». Расположите описания в порядке объявления`, mismatch.row);
	}
	checkTypes(entries, aggregateFields, report);
}

/**
 * @param {Entry[]} entries
 * @param {boolean} aggregateFields
 * @param {Report} report
 */
function checkReturns(entries, aggregateFields, report) {
	const types = entries.filter(entry => !entry.nested);
	if (types.length === 0 || (types.length === 1 && !types[0].type)) {
		report('Отсутствует тип возвращаемого значения', types[0]?.row);
		return;
	}
	checkTypes(entries, aggregateFields, report);
}

/**
 * @param {Section} section
 * @param {Report} report
 * @param {CheckCancellation} checkCancellation
 */
function checkCallOptions(section, report, checkCancellation) {
	let first;
	let continuation;
	for (const row of section.rows) {
		checkCancellation();
		const match = CALL_OPTION.exec(row.text);
		const indented = checkSectionIndent(section, row, report);
		if (match) {
			const types = match[1].trim();
			if (types && !parseType(types).valid) {
				report(`Неверный синтаксис типов в варианте вызова: «${types}». Перечислите типы через запятую в скобках, например (Строка, Число)`, row);
			}
			first = row;
			continuation = undefined;
		} else if (first && row.indent > first.indent && !/^[^\s(]+\s*\(/u.test(row.text)) {
			if (indented) { checkContinuation(row, first, continuation, report); }
			continuation = row;
		} else {
			report('Вариант вызова должен содержать имя метода, список типов и пояснение после дефиса или тире', row);
		}
	}
}
//#endregion

//#region Содержание комментария
/**
 * @param {Row[]} purpose
 * @param {Settings} options
 * @param {Report} report
 * @param {CheckCancellation} checkCancellation
 */
function checkPurpose(purpose, options, report, checkCancellation) {
	const { formatting } = options;
	let first;
	let length = 0;
	let listIndent;
	for (const row of purpose) {
		checkCancellation();
		if (DECORATIVE.test(row.text)) { continue; }
		if (LINK_PATH.test(row.text)) {
			if (formatting && !LINK.test(row.text)) { report(`Неверное оформление ссылки «${row.text}». Используйте «см. Модуль.Метод» или «see Module.Method»`, row); }
			continue;
		}
		if (DASH.test(row.text[0])) { listIndent = row.indent; }
		else if (listIndent === undefined || row.indent <= listIndent) {
			listIndent = undefined;
			if (formatting && first && row.indent !== first.indent) {
				report('Строки описания назначения должны иметь одинаковый отступ', row);
			}
		}
		if (options.purpose && options.minimumPurposeLength && length < 10) {
			length += [...row.text].length + Number(!!first);
		}
		first ??= row;
	}
	if (options.purpose) {
		if (!first) { report('Отсутствует описание назначения метода'); }
		else if (options.minimumPurposeLength && length < 10) {
			report('Описание назначения метода содержит менее 10 символов', first);
		}
	}
}

/**
 * @param {NonNullable<ReturnType<typeof readComment>>} comment
 * @param {Method['kind']} kind
 * @param {string[]} parameters
 * @param {Settings} options
 * @param {Report} report
 * @param {CheckCancellation} checkCancellation
 */
function checkComment(comment, kind, parameters, options, report, checkCancellation) {
	const { formatting } = options;
	if (formatting && comment.misplaced) {
		report('Документирующий комментарий должен находиться перед директивой компиляции', comment.first);
	}
	if (comment.single) {
		const link = LINK_PATH.exec(comment.first.text);
		const path = link?.[1].split(/\s*\.+\s*/u);
		if (path && !path.slice(2, -1).some(part => PROPERTY_LINK_PART.test(part))) {
			if (formatting && !LINK.test(comment.first.text)) { report(`Неверное оформление ссылки на описание метода «${comment.first.text}». Используйте «см. Модуль.Метод» или «see Module.Method»`, comment.first); }
			return;
		}
	}
	const { purpose, sections } = splitSections(comment.rows, formatting, report, checkCancellation);
	checkPurpose(purpose, options, report, checkCancellation);

	const formalNames = new Set(parameters.map(name => name.toLowerCase()));
	const parameterEntries = [];
	const returns = [];
	for (const section of sections) {
		checkCancellation();
		if (section.kind === 'parameters' && (options.parameters || formatting)) {
			for (const entry of readEntries(section, formalNames, formatting, report, checkCancellation)) { parameterEntries.push(entry); }
		} else if (section.kind === 'returnValue' && (options.returnValue || formatting)) {
			const entries = readEntries(section, formalNames, formatting, report, checkCancellation);
			if (formatting) {
				const variants = entries.filter(entry => !entry.nested);
				for (const entry of variants) {
					if (entry.multiple || (variants.length > 1 && !entry.bullet)) {
						report('Варианты возвращаемого значения указываются с новой строки после дефиса или тире', entry.row);
					}
				}
			}
			for (const entry of entries) { returns.push(entry); }
		} else if (formatting && section.kind === 'callOptions') {
			checkCallOptions(section, report, checkCancellation);
		} else if (formatting && section.kind === 'example') {
			for (const row of section.rows) { checkSectionIndent(section, row, report); }
		}
	}
	if (options.parameters) { checkParameters(parameterEntries, parameters, formalNames, options.aggregateFields, report); }
	if (options.returnValue) {
		const header = sections.find(section => section.kind === 'returnValue')?.heading;
		if (kind === 'function') {
			if (!header) { report('Отсутствует секция «Возвращаемое значение»'); }
			else { checkReturns(returns, options.aggregateFields, (message, row) => report(message, row ?? header)); }
		} else if (header) {
			report('У процедуры не должно быть секции «Возвращаемое значение»', header);
		}
	}
}
//#endregion

//#region Экспорт
module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition<typeof options>} */ (
	{ ...manifest, documentation, changes, options, check }
);
//#endregion
