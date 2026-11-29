'use strict';

const TAB_SIZE = 4;
const IDENTIFIER = /^[\p{L}_][\p{L}\p{M}\p{Nd}_]*$/u;

function checkCancellation(cancellation) {
	if (cancellation.isCancellationRequested) {
		throw new Error('Проверка отменена.');
	}
}

function isSymbol(token, text) {
	return token?.kind === 'symbol' && token.text === text;
}

function isIdentifier(token) {
	return token?.kind === 'word' && !token.keyword && IDENTIFIER.test(token.text);
}

function moreOpen(first, second) {
	if (!first) { return second; }
	if (!second) { return first; }
	return (second.closer?.depth ?? 0) > (first.closer?.depth ?? 0) ? second : first;
}

function crossDirective(token, statement, conditions) {
	if (statement) { statement.malformed = true; }
	if (token.kind !== 'preprocessor') { return statement; }
	const directive = /^#\s*([\p{L}\p{M}\p{N}_]+)/u.exec(token.text)?.[1].toLowerCase();
	switch (directive) {
		case 'if': case 'если':
			conditions.push({ entry: statement && { ...statement } });
			break;
		case 'elsif': case 'иначеесли': case 'else': case 'иначе': {
			const condition = conditions.at(-1);
			condition.exit = moreOpen(condition.exit, statement);
			condition.hasElse = directive === 'else' || directive === 'иначе';
			return condition.entry && { ...condition.entry };
		}
		case 'endif': case 'конецесли': {
			const { entry, exit, hasElse } = conditions.pop();
			// shortcut: keep the deepest unfinished branch, revisit if the analyzer correlates conditions across directives.
			return moreOpen(moreOpen(exit, statement), hasElse ? undefined : entry);
		}
	}
	return statement;
}

function* statements(model, cancellation) {
	const headers = new Map();
	const boundaries = new Set();
	for (const body of model.bodies) {
		checkCancellation(cancellation);
		headers.set(body.headerStart, body.headerEnd);
		boundaries.add(body.boundary);
	}
	const { tokens } = model;
	const conditions = [];
	let headerEnd;
	let statement;
	let previous = -1;
	let pending;
	for (let index = 0; index < tokens.length; index++) {
		checkCancellation(cancellation);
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

function readChain(tokens, statement, cancellation) {
	const names = [];
	let next = statement.first;
	while (next <= statement.last) {
		checkCancellation(cancellation);
		const token = tokens[next++];
		if (!isIdentifier(token)) { return undefined; }
		names.push(token.text.toLowerCase());
		if (!isSymbol(tokens[next], '.')) { break; }
		next++;
	}
	if (names.length < 2) { return undefined; }
	const member = names.pop();
	return { receiver: names.join('.'), member, next };
}

function callAlignment(tokens, statement, open, cancellation) {
	if (!isSymbol(tokens[open], '(')) { return undefined; }
	let depth = 1;
	let comma;
	for (let index = open + 1; index <= statement.last; index++) {
		checkCancellation(cancellation);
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

function columnAt(line, end) {
	let column = 0;
	for (let index = 0; index < end; index++) {
		column += line[index] === '\t' ? TAB_SIZE - (column % TAB_SIZE) : 1;
	}
	return column;
}

function checkGroups(model, cancellation, messageStart, findAlignment) {
	const { tokens, lines, uri } = model;
	const issues = [];
	let group = [];

	function finishGroup() {
		if (group.length >= 2) {
			let maxColumn = 0;
			for (const item of group) {
				checkCancellation(cancellation);
				maxColumn = Math.max(maxColumn, item.prefixColumn);
			}
			const targetStop = Math.floor(maxColumn / TAB_SIZE) + 1;
			for (const { prefixEnd, point, prefixColumn } of group) {
				checkCancellation(cancellation);
				const { line, character } = point.range.start;
				const expectedTabs = targetStop - Math.floor(prefixColumn / TAB_SIZE);
				if (character - prefixEnd === expectedTabs
					&& lines[line].slice(prefixEnd, character) === '\t'.repeat(expectedTabs)) { continue; }
				issues.push({
					message: `${messageStart} требуется табуляций: ${expectedTabs}.`,
					location: { uri, range: point.range },
					anchor: `${line}:${character}`,
				});
			}
		}
		group = [];
	}

	for (const statement of statements(model, cancellation)) {
		const chain = readChain(tokens, statement, cancellation);
		const alignment = chain && findAlignment(tokens, statement, chain, cancellation);
		const { line, character } = tokens[statement.first].range.start;
		if (!alignment || alignment.point.kind === 'comment' || alignment.point.range.start.line !== line) {
			finishGroup();
			continue;
		}
		const indent = columnAt(lines[line], character);
		const previous = group.at(-1);
		if (previous && (chain.receiver !== previous.receiver || indent !== previous.indent || line !== previous.endLine + 1)) {
			finishGroup();
		}
		const prefixEnd = alignment.prefix.range.end.character;
		group.push({
			receiver: chain.receiver, indent, endLine: statement.endLine,
			prefixEnd, prefixColumn: columnAt(lines[line], prefixEnd), point: alignment.point,
		});
	}
	finishGroup();
	return issues;
}

function checkAssignments(model, cancellation) {
	return checkGroups(model, cancellation, 'Перед знаком =', (tokens, statement, { next }) => {
		if (next >= statement.last || !isSymbol(tokens[next], '=')) { return undefined; }
		return { prefix: tokens[next - 1], point: tokens[next] };
	});
}

function checkQueryParameters(model, cancellation) {
	return checkGroups(model, cancellation, 'Перед значением параметра запроса', (tokens, statement, { member, next }, token) => {
		if (member !== 'установитьпараметр' && member !== 'setparameter') { return undefined; }
		return callAlignment(tokens, statement, next, token);
	});
}

function checkStructureInsertions(model, cancellation) {
	return checkGroups(model, cancellation, 'Перед значением в вызове Вставить', (tokens, statement, { member, next }, token) => {
		if (member !== 'вставить' && member !== 'insert') { return undefined; }
		const alignment = callAlignment(tokens, statement, next, token);
		if (alignment && alignment.prefix === tokens[next + 2] && tokens[next + 1]?.kind === 'string') { return alignment; }
		return undefined;
	});
}

const checks = [
	{ option: 'alignAssignments', run: checkAssignments },
	{ option: 'alignQueryParameters', run: checkQueryParameters },
	{ option: 'alignStructureInsertions', run: checkStructureInsertions },
];

async function check(context) {
	const { cancellation, settings } = context;
	checkCancellation(cancellation);
	const enabled = checks.filter(({ option }) => settings.options[option]);
	if (enabled.length === 0) { return []; }
	const result = await context.analyzeBsl();
	checkCancellation(cancellation);
	if (result.status === 'skipped') { return { status: 'skipped' }; }
	return enabled.flatMap(({ run }) => run(result.model, cancellation)).sort((a, b) => {
		const first = a.location.range.start;
		const second = b.location.range.start;
		return first.line - second.line || first.character - second.character;
	});
}

const rule = {
	id: 'alignment',
	title: 'Выравнивание кода',
	description: 'Проверяет выравнивание табуляцией присваиваний свойствам одного объекта, параметров одного запроса и последовательных вызовов Вставить со строковым ключом у одного объекта (в том числе структуры или соответствия).',
	area: 'bsl',
	category: 'style',
	sourceKinds: ['bsl'],
	prefetch: ['target'],
	defaultEnabled: true,
	defaultSeverity: 'warning',
	options: {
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
	},
	check,
};

module.exports = { apiVersion: 1, rule };
