// @ts-check
'use strict';

//#region Манифест
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 2,
	version: '1.0.0',
	minPlatformToolsVersion: '0.9.40-rev2',
	requires: ['analyzeBsl', 'checkCancellation'],
	id: 'alignment',
	title: 'Выравнивание кода',
	description: 'Проверяет выравнивание табуляцией присваиваний свойствам одного объекта, параметров одного запроса и последовательных вызовов Вставить со строковым ключом у одного объекта (в том числе структуры или соответствия).',
	area: 'bsl',
	category: 'style',
	sourceKinds: ['bsl'],
	prefetch: ['target'],
	defaultEnabled: true,
	defaultSeverity: 'warning',
};
//#endregion

//#region Документация
const documentation = `В модуле BSL проверяются группы из двух и более соседних операторов одного вида.
Все три настройки включены по умолчанию и действуют независимо.

- **alignAssignments** проверяет отступ перед знаком = в присваиваниях свойствам.
  Простые переменные пропускаются. Значение может начинаться на следующей строке.
- **alignQueryParameters** проверяет отступ после запятой перед вторым аргументом
  УстановитьПараметр или SetParameter. Имя параметра может быть выражением.
- **alignStructureInsertions** проверяет тот же отступ у Вставить или Insert.
  Ключом должен быть один строковый литерал. Тип объекта не определяется, поэтому
  проверяются также соответствия. Числовые и вычисляемые ключи пропускаются.

Для обоих вызовов нужны ровно два непустых аргумента. Знак = или начало второго
аргумента должны быть на первой строке оператора. Продолжения выражения, включая
пустые строки и комментарии внутри него, не влияют на выравнивание.

Операторы группы имеют одинаковый визуальный отступ и общего получателя
(имя или цепочка имён через точку без учёта регистра, без вызовов и индексов).
Следующий оператор начинается на строке сразу после завершающей точки с запятой.
Конечный комментарий допустим. Операторы на общей строке пропускаются.
Пустая строка, отдельный комментарий, другая операция, директива или граница
блока разделяют группы, даже если соседняя проверка отключена.

Шаг табуляции равен четырём колонкам. Самая длинная левая часть с учётом
отступа требует одного TAB, остальные дополняются до той же колонки только TAB.
Даже при совпадении колонок пробелы в этом промежутке дают замечание.
У каждой ошибки указано требуемое число табуляций. Если выключить все три
настройки, правило пропустит анализ модуля.`;
//#endregion

//#region Изменения
const changes = `1.0.0 — первый нумерованный выпуск. Правило перешло на API 2 и штатную отмену.
Вместо отдельных обходов и сортировки замечаний все включённые проверки выполняются
за один проход по операторам. Настройки и критерии выравнивания сохранены.`;
//#endregion

//#region Параметры
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleOptions} */
const options = {
	alignAssignments: {
		type: 'boolean',
		title: 'Присваивание свойствам объекта',
		description: 'Проверять табуляции перед знаком присваивания в группе свойств одного объекта.',
		default: true,
	},
	alignQueryParameters: {
		type: 'boolean',
		title: 'Параметры запроса',
		description: 'Проверять табуляции перед значениями параметров одного запроса.',
		default: true,
	},
	alignStructureInsertions: {
		type: 'boolean',
		title: 'Заполнение структуры',
		description: 'Проверять табуляции перед значениями в вызовах Вставить со строковым ключом у одного объекта, включая структуры и соответствия.',
		default: true,
	},
};
//#endregion

//#region Проверка
/**
 * @typedef {import('../docs/code-style-authoring/code-style').BslModel} BslModel
 * @typedef {import('../docs/code-style-authoring/code-style').BslToken} BslToken
 * @typedef {import('../docs/code-style-authoring/code-style').RuleContext<typeof options>} Context
 * @typedef {Context['checkCancellation']} CheckCancellation
 * @typedef {{ first: number, last: number, endLine: number }} Statement
 * @typedef {{ receiver: string, member: string, next: number }} Chain
 * @typedef {{ prefix: BslToken, point: BslToken }} Alignment
 * @typedef {(tokens: readonly BslToken[], statement: Statement, chain: Chain, checkCancellation: CheckCancellation) => Alignment | undefined} Matcher
 * @typedef {{ option: keyof typeof options, run: Matcher, messageStart: string }} Check
 */

/** @type {Check[]} */
const checks = [
	{ option: 'alignAssignments', run: checkAssignments, messageStart: 'Перед знаком =' },
	{ option: 'alignQueryParameters', run: checkQueryParameters, messageStart: 'Перед значением параметра запроса' },
	{ option: 'alignStructureInsertions', run: checkStructureInsertions, messageStart: 'Перед значением в вызове Вставить' },
];

/**
 * @param {Context} context
 * @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>}
 */
async function check(context) {
	const { checkCancellation, settings } = context;
	checkCancellation();
	const enabled = checks.filter(({ option }) => settings.options[option]);
	if (enabled.length === 0) { return []; }
	const result = await context.analyzeBsl();
	checkCancellation();
	if (result.status === 'skipped') { return { status: 'skipped' }; }
	return checkGroups(result.model, enabled, checkCancellation);
}
//#endregion

//#region Границы операторов
/**
 * @typedef {{ text: string, depth: number, previous?: Closer }} Closer
 * @typedef {{ first: number, malformed: boolean, closer?: Closer }} OpenStatement
 * @typedef {{ entry?: OpenStatement, exit?: OpenStatement, hasElse?: boolean }} Condition
 */

/**
 * @param {OpenStatement | undefined} first
 * @param {OpenStatement | undefined} second
 */
function moreOpen(first, second) {
	if (!first) { return second; }
	if (!second) { return first; }
	return (second.closer?.depth ?? 0) > (first.closer?.depth ?? 0) ? second : first;
}

/**
 * @param {BslToken} token
 * @param {OpenStatement | undefined} statement
 * @param {Condition[]} conditions
 */
function crossDirective(token, statement, conditions) {
	if (statement) { statement.malformed = true; }
	if (token.kind !== 'preprocessor') { return statement; }
	const directive = /^#\s*([\p{L}\p{M}\p{N}_]+)/u.exec(token.text)?.[1].toLowerCase();
	switch (directive) {
		case 'if': case 'если':
			conditions.push({ entry: statement && { ...statement } });
			break;
		case 'elsif': case 'иначеесли': case 'else': case 'иначе': {
			const condition = conditions[conditions.length - 1];
			condition.exit = moreOpen(condition.exit, statement);
			condition.hasElse = directive === 'else' || directive === 'иначе';
			return condition.entry && { ...condition.entry };
		}
		case 'endif': case 'конецесли': {
			const { entry, exit, hasElse } = conditions[conditions.length - 1];
			conditions.pop();
			// shortcut: keep the deepest unfinished branch, revisit if the analyzer correlates conditions across directives.
			return moreOpen(moreOpen(exit, statement), hasElse ? undefined : entry);
		}
	}
	return statement;
}

/**
 * @param {BslModel} model
 * @param {CheckCancellation} checkCancellation
 * @returns {Generator<Statement>}
 */
function* statements(model, checkCancellation) {
	/** @type {Map<BslToken, BslToken>} */
	const headers = new Map();
	/** @type {Set<BslToken>} */
	const boundaries = new Set();
	for (const body of model.bodies) {
		checkCancellation();
		headers.set(body.headerStart, body.headerEnd);
		boundaries.add(body.boundary);
	}
	const { tokens } = model;
	/** @type {Condition[]} */
	const conditions = [];
	let headerEnd;
	/** @type {OpenStatement | undefined} */
	let statement;
	let previous = -1;
	let pending;
	for (let index = 0; index < tokens.length; index++) {
		checkCancellation();
		const token = tokens[index];
		if (token.kind === 'comment') { continue; }
		const { line } = token.range.start;
		if (pending) {
			// The next significant token may share the completed operator's last line.
			if (line > pending.endLine) { yield pending; }
			pending = undefined;
		}
		const before = previous;
		previous = index;
		headerEnd ??= headers.get(token);
		if (headerEnd || boundaries.has(token)) {
			statement = undefined;
			if (token === headerEnd) { headerEnd = undefined; }
			continue;
		}
		if (token.kind === 'preprocessor' || token.kind === 'annotation') {
			statement = crossDirective(token, statement, conditions);
			continue;
		}
		if (isSymbol(token, ';') && !statement?.closer) {
			if (statement && !statement.malformed) {
				pending = { first: statement.first, last: before, endLine: line };
			}
			statement = undefined;
			continue;
		}
		if (!statement) {
			if (isSymbol(token, '~') && isIdentifier(tokens[index + 1]) && isSymbol(tokens[index + 2], ':')
				&& tokens[index + 2].range.start.line === line) {
				index += 2;
				previous = index;
				continue;
			}
			statement = { first: index, malformed: tokens[before]?.range.end.line === line };
		}
		if (token.kind === 'symbol') {
			const { closer } = statement;
			switch (token.text) {
				case '(':
				case '[':
					statement.closer = {
						text: token.text === '(' ? ')' : ']', previous: closer, depth: (closer?.depth ?? 0) + 1,
					};
					break;
				case ')':
				case ']':
					if (closer?.text !== token.text) { statement.malformed = true; }
					statement.closer = closer?.previous;
					break;
			}
		}
	}
	if (pending) { yield pending; }
}
//#endregion

//#region Распознавание вида операции
/**
 * @param {readonly BslToken[]} tokens
 * @param {Statement} statement
 * @param {CheckCancellation} checkCancellation
 * @returns {Chain | undefined}
 */
function readChain(tokens, statement, checkCancellation) {
	const names = [];
	let next = statement.first;
	while (next <= statement.last) {
		checkCancellation();
		const token = tokens[next++];
		if (!isIdentifier(token)) { return undefined; }
		names.push(token.text.toLowerCase());
		if (!isSymbol(tokens[next], '.')) { break; }
		next++;
	}
	const member = names.pop();
	if (!member || !names.length) { return undefined; }
	return { receiver: names.join('.'), member, next };
}

/**
 * @param {readonly BslToken[]} tokens
 * @param {Statement} statement
 * @param {number} open
 * @param {CheckCancellation} checkCancellation
 */
function callAlignment(tokens, statement, open, checkCancellation) {
	if (!isSymbol(tokens[open], '(')) { return undefined; }
	let depth = 1;
	let comma;
	for (let index = open + 1; index <= statement.last; index++) {
		checkCancellation();
		const token = tokens[index];
		if (token.kind !== 'symbol') { continue; }
		if (token.text === '(' || token.text === '[') {
			depth++;
		} else if (token.text === ')' || token.text === ']') {
			depth--;
			if (depth === 0) {
				if (index === statement.last && comma !== undefined && comma + 1 < index) {
					return { prefix: tokens[comma], point: tokens[comma + 1] };
				}
				return undefined;
			}
		} else if (token.text === ',' && depth === 1) {
			if (comma !== undefined || index === open + 1) { return undefined; }
			comma = index;
		}
	}
	return undefined;
}

/** @type {Matcher} */
function checkAssignments(tokens, statement, { next }) {
	if (next >= statement.last || !isSymbol(tokens[next], '=')) { return undefined; }
	return { prefix: tokens[next - 1], point: tokens[next] };
}

/** @type {Matcher} */
function checkQueryParameters(tokens, statement, { member, next }, checkCancellation) {
	if (member !== 'установитьпараметр' && member !== 'setparameter') { return undefined; }
	return callAlignment(tokens, statement, next, checkCancellation);
}

/** @type {Matcher} */
function checkStructureInsertions(tokens, statement, { member, next }, checkCancellation) {
	if (member !== 'вставить' && member !== 'insert') { return undefined; }
	if (tokens[next + 1]?.kind !== 'string' || !isSymbol(tokens[next + 2], ',')) { return undefined; }
	return callAlignment(tokens, statement, next, checkCancellation);
}
//#endregion

//#region Выравнивание группы
/**
 * @param {BslModel} model
 * @param {Check[]} enabled
 * @param {CheckCancellation} checkCancellation
 */
function checkGroups(model, enabled, checkCancellation) {
	const { tokens, lines, uri } = model;
	/** @type {import('../docs/code-style-authoring/code-style').RuleIssue[]} */
	const issues = [];
	/** @type {{ prefixEnd: number, prefixColumn: number, point: BslToken }[]} */
	const group = [];
	/** @type {Check | undefined} */
	let current;
	let receiver = '';
	let indent = 0;
	let endLine = -1;
	let maxColumn = 0;

	function finishGroup() {
		if (current && group.length >= 2) {
			const targetStop = Math.floor(maxColumn / TAB_SIZE) + 1;
			for (const { prefixEnd, point, prefixColumn } of group) {
				checkCancellation();
				const { line, character } = point.range.start;
				const expectedTabs = targetStop - Math.floor(prefixColumn / TAB_SIZE);
				if (character - prefixEnd === expectedTabs
					&& lines[line].slice(prefixEnd, character) === '\t'.repeat(expectedTabs)) { continue; }
				issues.push({
					message: `${current.messageStart} требуется табуляций: ${expectedTabs}.`,
					location: { uri, range: point.range },
					anchor: `${line}:${character}`,
				});
			}
		}
		group.length = 0;
		maxColumn = 0;
	}

	nextStatement: for (const statement of statements(model, checkCancellation)) {
		const chain = readChain(tokens, statement, checkCancellation);
		if (!chain) { finishGroup(); continue; }
		const { line, character } = tokens[statement.first].range.start;
		for (const check of enabled) {
			const alignment = check.run(tokens, statement, chain, checkCancellation);
			if (!alignment) { continue; }
			const { prefix, point } = alignment;
			if (point.kind === 'comment' || point.range.start.line !== line) { break; }
			const column = columnAt(lines[line], character);
			if (current !== check || receiver !== chain.receiver || indent !== column || line !== endLine + 1) {
				finishGroup();
			}
			current = check;
			receiver = chain.receiver;
			indent = column;
			endLine = statement.endLine;
			const prefixEnd = prefix.range.end.character;
			const prefixColumn = columnAt(lines[line], prefixEnd);
			maxColumn = Math.max(maxColumn, prefixColumn);
			group.push({ prefixEnd, prefixColumn, point });
			continue nextStatement;
		}
		finishGroup();
	}
	finishGroup();
	return issues;
}
//#endregion

//#region Вспомогательные функции
const TAB_SIZE = 4;
const IDENTIFIER = /^[\p{L}_][\p{L}\p{M}\p{Nd}_]*$/u;

/**
 * @param {BslToken | undefined} token
 * @param {string} text
 */
function isSymbol(token, text) {
	return token?.kind === 'symbol' && token.text === text;
}

/** @param {BslToken | undefined} token */
function isIdentifier(token) {
	return token?.kind === 'word' && !token.keyword && IDENTIFIER.test(token.text);
}

/**
 * @param {string} line
 * @param {number} end
 */
function columnAt(line, end) {
	let column = 0;
	for (let index = 0; index < end; index++) {
		column += line[index] === '\t' ? TAB_SIZE - (column % TAB_SIZE) : 1;
	}
	return column;
}
//#endregion

//#region Экспорт
module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition<typeof options>} */ (
	{ ...manifest, documentation, changes, options, check }
);
//#endregion
