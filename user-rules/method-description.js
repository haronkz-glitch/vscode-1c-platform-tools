'use strict';

const REGIONS = new Map([
	['программныйинтерфейс', 'publicInterface'], ['public', 'publicInterface'],
	['служебныйпрограммныйинтерфейс', 'internalInterface'], ['internal', 'internalInterface'],
	['служебныепроцедурыифункции', 'privateMethods'], ['private', 'privateMethods'],
]);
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
const PARAMETER_MODIFIER = /^(?:знач|val)$/iu;
const CALL_OPTION = new RegExp(`^${ID}\\s*\\(([^()]*)\\)\\s*[-–—]\\s*\\S`, 'u');

function checkCancellation(cancellation) {
	if (cancellation.isCancellationRequested) { throw new Error('Проверка отменена.'); }
}

function updateRegions(token, stack, options) {
	if (token.kind !== 'preprocessor') { return 0; }
	const directive = /^#\s*([\p{L}\p{M}\p{N}_]+)(?:\s+([\p{L}\p{M}\p{N}_]+))?/u.exec(token.text);
	switch (directive?.[1].toLowerCase()) {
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

function readMethodHeader(tokens, start, checkCancelled) {
	let index = start + 1;
	while (tokens[index].kind === 'comment') {
		checkCancelled();
		index++;
	}
	const name = tokens[index++];
	while (tokens[index].kind === 'comment') {
		checkCancelled();
		index++;
	}
	const parameters = [];
	let depth = 1;
	let expectName = true;
	for (index++; depth > 0; index++) {
		checkCancelled();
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
	return { name, parameters };
}

function isShortProcedure(body, nonBlankPrefix, maxLines) {
	const start = body.headerEnd.range.end.line;
	const end = body.boundary.range.start.line;
	const count = start === end
		? Number(body.inlineStart || body.inlineEnd)
		: nonBlankPrefix[end] - nonBlankPrefix[start + 1] + Number(body.inlineStart) + Number(body.inlineEnd);
	return count <= maxLines;
}

function readComment(tokens, lines, start, checkCancelled) {
	let before = start - 1;
	while (tokens[before]?.kind === 'comment') {
		checkCancelled();
		before--;
	}
	if (tokens[before]?.keyword === 'async') { start = before; }
	let line = tokens[start].range.start.line;
	let index = start - 1;
	while (tokens[index]?.kind === 'annotation' && tokens[index].range.start.line === line - 1) {
		checkCancelled();
		line--;
		index--;
	}
	const rows = [];
	while (tokens[index]?.kind === 'comment' && tokens[index].range.start.line === line - 1
		&& !lines[line - 1].slice(0, tokens[index].range.start.character).trim()) {
		checkCancelled();
		const { text, range } = tokens[index];
		const content = text.slice(2).trimStart();
		const indent = text.length - 2 - content.length;
		const character = range.start.character + 2 + indent;
		rows.push({ text: content.trimEnd(), indent, range: { start: { line: line - 1, character }, end: range.end } });
		line--;
		index--;
	}
	const misplaced = tokens[index]?.kind === 'annotation' && tokens[index].range.start.line === line - 1;
	return { rows: rows.reverse(), misplaced };
}

function nearHeading(name, heading) {
	if (Math.abs(name.length - heading.length) > 1) { return false; }
	let i = 0;
	while (i < name.length && name[i] === heading[i]) { i++; }
	if (name.length > heading.length) { return name.slice(i + 1) === heading.slice(i); }
	if (name.length < heading.length) { return name.slice(i) === heading.slice(i + 1); }
	return name.slice(i + 1) === heading.slice(i + 1)
		|| (name[i] === heading[i + 1] && name[i + 1] === heading[i] && name.slice(i + 2) === heading.slice(i + 2));
}

function splitSections(rows, formatting, report, checkCancelled) {
	const purpose = [];
	const sections = [];
	let previous = -1;
	for (const row of rows) {
		checkCancelled();
		if (!row.text) { continue; }
		const heading = /^([^:;]+)(?:([:;])(.*))?$/u.exec(row.text);
		const name = heading?.[1].trim().toLowerCase().replace(/\s+/gu, ' ');
		const inline = heading?.[3]?.trim();
		const current = sections.at(-1);
		const continuation = inline && current?.contentIndent !== undefined && row.indent > current.contentIndent;
		const exact = continuation ? undefined : SECTIONS.get(name);
		const corrected = !continuation && !exact && heading?.[2] && /^[\p{L}\s]+$/u.test(name)
			? [...SECTIONS.keys()].find(label => nearHeading(name, label)) : undefined;
		const kind = exact ?? SECTIONS.get(corrected);
		if (!kind) {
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
			if (corrected) { report(`Неверное название секции «${title}»`, row); }
			else if (heading[2] !== ':') { report(`После заголовка «${title}» требуется двоеточие`, row); }
			else if (inline) { report(`Содержимое секции «${title}» должно начинаться с новой строки`, row); }
			if (order <= previous) { report(`Нарушен порядок секций или повторён заголовок «${title}»`, row); }
		}
		sections.push({ kind, heading: row, rows: inline ? [{ ...row, text: inline }] : [] });
		previous = Math.max(order, previous);
	}
	return { purpose, sections };
}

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
		const terminal = parts.pop();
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

function checkContinuation(row, first, previous, report) {
	if (previous ? row.indent !== previous.indent : row.indent <= first.indent) {
		report('Нарушен относительный отступ продолжения описания', row);
	}
}

function checkSectionIndent(section, row, report) {
	if (row.range !== section.heading.range && row.indent <= section.heading.indent) {
		report('Содержимое секции должно иметь отступ относительно её заголовка', row);
		return false;
	}
	return true;
}

function readEntries(section, formalNames, formatting, report, checkCancelled) {
	const parameters = section.kind === 'parameters';
	const entries = [];
	const levels = [];
	let parameter;
	let current;
	let continuation;
	for (const row of section.rows) {
		checkCancelled();
		const stars = /^\*+/u.exec(row.text)?.[0];
		const bullet = DASH.test(row.text[0]);
		if (row.text.length > 1 && DECORATIVE.test(row.text)) { continue; }
		let depth = stars?.length ?? 0;
		const text = row.text.slice(depth || Number(bullet)).trimStart();
		const alternate = bullet && parameters;
		const namedFields = !bullet ? splitEntry(text, true) : undefined;
		const formal = parameters && formalNames.has(namedFields?.name?.toLowerCase());
		let type;
		const continuing = current && row.indent > current.row.indent && (current.hasExplanation || continuation);
		if (!depth && !continuing && namedFields?.name && !formal && DASH.test(namedFields.separator ?? '')) {
			const ancestor = levels.findLastIndex(entry => entry?.needsFields && row.indent > entry.row.indent);
			if (ancestor >= 0) {
				type = parseType(namedFields.type);
				if (type.valid || !namedFields.type) { depth = ancestor + 1; }
			}
		}
		const named = depth > 0 || (parameters && !alternate);
		const fields = named ? namedFields : splitEntry(text, false);
		if (!named || !type) { type = parseType(fields.type); }
		const parameterIndent = parameter?.row.indent ?? current?.row.indent;
		const nextFormal = formal && fields.name.toLowerCase() !== parameter?.name.toLowerCase();
		const newEntry = depth || bullet || !current || (parameters
			? (row.indent <= parameterIndent && (fields.separator || formal)) || (nextFormal && (fields.separator || type.valid))
			: type.valid && row.indent <= current.row.indent);
		const indented = !formatting || checkSectionIndent(section, row, report);
		if (!newEntry) {
			if (formatting && indented) { checkContinuation(row, current.row, continuation, report); }
			continuation = row;
			continue;
		}
		const level = Math.min(depth, levels.length);
		const parent = levels[level - 1];
		const entry = { row, name: fields.name, type: fields.type, hasExplanation: fields.hasExplanation,
			scalar: type.scalar, multiple: type.multiple, needsFields: type.needsFields,
			nested: depth > 0, bullet, alternate, children: false };
		if (parent && fields.name) { parent.children = true; }
		if (formatting) {
			if (depth && !stars) {
				report('Перед именем вложенного свойства или колонки требуется звёздочка', row);
			} else if (depth && (!levels[depth - 1] || (indented && row.indent <= parent.row.indent))) {
				report('Нарушена вложенность описания свойства или колонки', row);
			} else if (depth && parent.scalar) {
				report('Вложенное описание свойства или колонки не относится к скалярному типу', row);
			} else if (alternate && !parameter) {
				report('Дополнительный тип должен следовать за описанием параметра', row);
			} else if (alternate && indented && row.indent <= parameterIndent) {
				report('Дополнительный тип должен иметь отступ относительно описания параметра', row);
			} else if (parameters && !depth && !alternate && indented && parameter && row.indent !== parameterIndent) {
				report('Описания параметров должны иметь одинаковый отступ', row);
			} else if (named && (!fields.name || (fields.type && !DASH.test(fields.separator ?? '')))) {
				report('Между именем и типом требуется дефис или тире', row);
			} else if (fields.type && !type.valid) {
				report('Неверный синтаксис описания типа или ссылки', row);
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

function checkTypes(entries, report) {
	for (const entry of entries) {
		if (!entry.type) {
			const subject = entry.name ? `«${entry.name}»` : 'в описании варианта типа';
			report(`Не указан тип ${subject}`, entry.row);
		} else if (entry.needsFields && !entry.children) {
			report('Отсутствует описание свойств или колонок либо ссылка на их описание', entry.row);
		}
	}
}

function checkParameters(entries, parameters, names, report) {
	const described = new Set();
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
		described.add(key);
	}
	for (const name of parameters) {
		if (!described.has(name.toLowerCase())) {
			report(`Отсутствует описание параметра «${name}»`);
			sameNames = false;
		}
	}
	if (sameNames) {
		const mismatch = entries.filter(entry => !entry.nested && !entry.alternate && entry.name)
			.find((entry, index) => entry.name.toLowerCase() !== parameters[index].toLowerCase());
		if (mismatch) { report('Порядок описаний параметров не совпадает с объявлением метода', mismatch.row); }
	}
	checkTypes(entries, report);
}

function checkReturns(entries, report) {
	const types = entries.filter(entry => !entry.nested);
	if (types.length === 0 || (types.length === 1 && !types[0].type)) {
		report('Отсутствует тип возвращаемого значения', types[0]?.row);
		return;
	}
	checkTypes(entries, report);
}

function checkCallOptions(section, report, checkCancelled) {
	let first;
	let continuation;
	for (const row of section.rows) {
		checkCancelled();
		const match = CALL_OPTION.exec(row.text);
		const indented = checkSectionIndent(section, row, report);
		if (match) {
			const types = match[1].trim();
			if (types && !parseType(types).valid) { report('Неверный синтаксис типов в варианте вызова', row); }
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

function checkComment(comment, content, method, options, report, checkCancelled) {
	const { formatting } = options;
	if (formatting && comment.misplaced) {
		report('Документирующий комментарий должен находиться перед директивой компиляции', content[0]);
	}
	if (content.length === 1) {
		const link = LINK_PATH.exec(content[0].text);
		const path = link?.[1].split(/\s*\.+\s*/u);
		if (path && !path.slice(2, -1).some(part => PROPERTY_LINK_PART.test(part))) {
			if (formatting && !LINK.test(content[0].text)) { report('Неверное оформление ссылки на описание метода', content[0]); }
			return;
		}
	}
	const { purpose, sections } = splitSections(comment.rows, formatting, report, checkCancelled);
	const description = [];
	let listIndent;
	for (const row of purpose) {
		checkCancelled();
		if (DECORATIVE.test(row.text)) { continue; }
		if (LINK_PATH.test(row.text)) {
			if (formatting && !LINK.test(row.text)) { report('Неверное оформление ссылки', row); }
			continue;
		}
		if (DASH.test(row.text[0])) { listIndent = row.indent; }
		else if (listIndent === undefined || row.indent <= listIndent) {
			listIndent = undefined;
			if (formatting && description.length && row.indent !== description[0].indent) {
				report('Строки описания назначения должны иметь одинаковый отступ', row);
			}
		}
		description.push(row);
	}
	if (options.purpose) {
		if (!description.length) { report('Отсутствует описание назначения метода'); }
		else if (options.minimumPurposeLength && [...description.map(row => row.text).join(' ')].length < 10) {
			report('Описание назначения метода содержит менее 10 символов', description[0]);
		}
	}
	const formalNames = new Set(method.parameters.map(name => name.toLowerCase()));
	const parameters = [];
	const returns = [];
	for (const section of sections) {
		checkCancelled();
		if (section.kind === 'parameters' && (options.parameters || formatting)) {
			for (const entry of readEntries(section, formalNames, formatting, report, checkCancelled)) { parameters.push(entry); }
		} else if (section.kind === 'returnValue' && (options.returnValue || formatting)) {
			const entries = readEntries(section, formalNames, formatting, report, checkCancelled);
			const variants = entries.filter(entry => !entry.nested);
			if (formatting) {
				for (const entry of variants) {
					if (entry.multiple || (variants.length > 1 && !entry.bullet)) {
						report('Варианты возвращаемого значения указываются с новой строки после дефиса или тире', entry.row);
					}
				}
			}
			for (const entry of entries) { returns.push(entry); }
		} else if (formatting && section.kind === 'callOptions') {
			checkCallOptions(section, report, checkCancelled);
		} else if (formatting && section.kind === 'example') {
			for (const row of section.rows) { checkSectionIndent(section, row, report); }
		}
	}
	if (options.parameters) { checkParameters(parameters, method.parameters, formalNames, report); }
	if (options.returnValue) {
		const header = sections.find(section => section.kind === 'returnValue')?.heading;
		if (method.kind === 'function') {
			if (!header) { report('Отсутствует секция «Возвращаемое значение»'); }
			else { checkReturns(returns, (message, row) => report(message, row ?? header)); }
		} else if (header) {
			report('У процедуры не должно быть секции «Возвращаемое значение»', header);
		}
	}
}

async function check(context) {
	const { cancellation, settings: { options } } = context;
	const checkCancelled = () => checkCancellation(cancellation);
	checkCancelled();
	if (!options.publicInterface && !options.internalInterface && !options.privateMethods && !options.exportedMethods) { return []; }
	const result = await context.analyzeBsl();
	checkCancelled();
	if (result.status === 'skipped') { return { status: 'skipped' }; }
	const { tokens, bodies, lines, nonBlankPrefix, uri } = result.model;
	const issues = [];
	const regions = [];
	let enabledDepth = 0;
	let index = 0;
	for (const body of bodies) {
		checkCancelled();
		if (body.kind !== 'procedure' && body.kind !== 'function') { continue; }
		const start = body.headerStart.range.start;
		while (tokens[index].range.start.line !== start.line || tokens[index].range.start.character !== start.character) {
			checkCancelled();
			enabledDepth += updateRegions(tokens[index++], regions, options);
		}
		const exported = body.headerEnd.keyword === 'export';
		if (!enabledDepth && !(options.exportedMethods && exported)) { continue; }
		const { name, parameters } = readMethodHeader(tokens, index, checkCancelled);
		const comment = readComment(tokens, lines, index, checkCancelled);
		const content = comment.rows.filter(row => row.text && !DECORATIVE.test(row.text));
		const report = (message, row = name) => issues.push({ message, location: { uri, range: row.range } });
		if (!content.length) {
			const short = body.kind === 'procedure' && !exported && parameters.length === 0
				&& isShortProcedure(body, nonBlankPrefix, options.maxShortProcedureLines);
			if (!short) { report(`Отсутствует документирующий комментарий к методу «${name.text}»`); }
		} else if (options.purpose || options.parameters || options.returnValue || options.formatting) {
			checkComment(comment, content, { kind: body.kind, parameters }, options, report, checkCancelled);
		}
	}
	return issues.sort((a, b) => a.location.range.start.line - b.location.range.start.line
		|| a.location.range.start.character - b.location.range.start.character);
}

function toggle(title) {
	return { type: 'boolean', title, default: true };
}

module.exports = {
	apiVersion: 1,
	rule: {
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
		options: {
			publicInterface: toggle('Программный интерфейс'),
			internalInterface: toggle('Служебный программный интерфейс'),
			privateMethods: toggle('Служебные процедуры и функции'),
			exportedMethods: toggle('Все экспортные процедуры и функции'),
			purpose: toggle('Описание назначения метода'),
			minimumPurposeLength: toggle('Минимальная длина описания'),
			parameters: toggle('Описание параметров'),
			returnValue: toggle('Описание возвращаемого значения'),
			formatting: toggle('Корректность оформления комментария'),
			maxShortProcedureLines: {
				type: 'number',
				title: 'Максимум непустых строк короткой процедуры без параметров',
				default: 5,
				integer: true,
				min: 1,
			},
		},
		check,
	},
};
