import type { BslAlignment } from '../../contracts/bslLayout';
import type { BslModel, BslToken } from './types';

type Statement = { first: number; last: number; endLine: number };
type Closer = { text: string; depth: number; previous?: Closer };
type OpenStatement = { first: number; malformed: boolean; closer?: Closer };
type Condition = { entry?: OpenStatement; exit?: OpenStatement; hasElse?: boolean };

function moreOpen(first?: OpenStatement, second?: OpenStatement) {
	if (!first) { return second; }
	if (!second) { return first; }
	return (second.closer?.depth ?? 0) > (first.closer?.depth ?? 0) ? second : first;
}

function crossDirective(token: BslToken, statement: OpenStatement | undefined, conditions: Condition[]) {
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

function* statements(model: BslModel, check: () => void): Generator<Statement> {
	const headers = new Map<BslToken, BslToken>();
	const boundaries = new Set<BslToken>();
	for (const body of model.bodies) {
		check();
		headers.set(body.headerStart, body.headerEnd);
		boundaries.add(body.boundary);
	}
	const { tokens } = model;
	const conditions: Condition[] = [];
	let headerEnd: BslToken | undefined;
	let statement: OpenStatement | undefined;
	let previous = -1;
	let pending: Statement | undefined;
	for (let index = 0; index < tokens.length; index++) {
		check();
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

function readChain(tokens: readonly BslToken[], statement: Statement, check: () => void) {
	const names = [];
	let next = statement.first;
	while (next <= statement.last) {
		check();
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

function callAlignment(tokens: readonly BslToken[], statement: Statement, open: number, check: () => void) {
	if (!isSymbol(tokens[open], '(')) { return undefined; }
	let depth = 1;
	let comma;
	for (let index = open + 1; index <= statement.last; index++) {
		check();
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

const TAB_SIZE = 4;
const IDENTIFIER = /^[\p{L}_][\p{L}\p{M}\p{Nd}_]*$/u;

function isSymbol(token: BslToken | undefined, text: string) {
	return token?.kind === 'symbol' && token.text === text;
}

function isIdentifier(token: BslToken | undefined) {
	return token?.kind === 'word' && !token.keyword && IDENTIFIER.test(token.text);
}

function columnAt(line: string, end: number) {
	let column = 0;
	for (let index = 0; index < end; index++) {
		column += line[index] === '\t' ? TAB_SIZE - (column % TAB_SIZE) : 1;
	}
	return column;
}

export function alignment(model: BslModel, check: () => void): BslAlignment[] {
	const { tokens, lines } = model;
	const records: BslAlignment[] = [];
	let ordinal = 0;
	for (const statement of statements(model, check)) {
		const position = ordinal++;
		const chain = readChain(tokens, statement, check);
		if (!chain) { continue; }
		const { member, receiver, next } = chain;
		let kind: BslAlignment['kind'];
		let match;
		if (next < statement.last && isSymbol(tokens[next], '=')) {
			kind = 'assignment';
			match = { prefix: tokens[next - 1], point: tokens[next] };
		} else {
			if (member === 'установитьпараметр' || member === 'setparameter') {
				kind = 'setParameter';
			} else if ((member === 'вставить' || member === 'insert') && tokens[next + 1]?.kind === 'string'
				&& isSymbol(tokens[next + 2], ',')) {
				kind = 'insert';
			} else { continue; }
			match = callAlignment(tokens, statement, next, check);
		}
		if (!match) { continue; }
		const { prefix, point } = match;
		const { line, character } = tokens[statement.first].range.start;
		if (point.kind === 'comment' || point.range.start.line !== line) { continue; }
		const prefixEnd = prefix.range.end.character;
		records.push({
			kind, ordinal: position, receiver, indent: columnAt(lines[line], character), endLine: statement.endLine,
			prefixColumn: columnAt(lines[line], prefixEnd), gap: lines[line].slice(prefixEnd, point.range.start.character),
			pointRange: point.range,
		});
	}
	return records;
}
