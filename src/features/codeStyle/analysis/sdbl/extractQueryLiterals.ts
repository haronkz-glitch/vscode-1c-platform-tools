import { setImmediate } from 'node:timers/promises';
import type { PositionDto, RangeDto } from '../../core/types';
import type { BslModel, BslToken } from '../bsl/types';

export interface QueryLiteral {
	readonly text: string;
	readonly range: RangeDto;
	readonly rangeAt: (start: number, end: number) => RangeDto;
}

interface Delimiter {
	readonly index: number;
	readonly close: ')' | ']';
	readonly kind: 'group' | 'call' | 'transform' | 'index';
}

interface SourceSpan {
	readonly offset: number;
	readonly start: PositionDto;
	readonly end?: PositionDto;
}

const tokenChunkSize = 4096;
const leadingTrivia = /^(?:\s+|\/\/[^\n]*)*/u;
const queryStart = /^(?:выбрать|select|уничтожить|drop)(?![\p{L}\p{M}\p{N}_])/iu;
const stringTransforms = new Set([
	'стрзаменить', 'strreplace', 'стршаблон', 'strtemplate',
	'стрзаменитьпорегулярномувыражению', 'strreplacebyregularexpression',
	'врег', 'upper', 'нрег', 'lower', 'трег', 'title',
	'сокрл', 'triml', 'сокрп', 'trimr', 'сокрлп', 'trimall',
	'лев', 'left', 'прав', 'right', 'сред', 'mid',
	'стрполучитьстроку', 'strgetline', 'стрразделить', 'strsplit', 'стрсоединить', 'strconcat',
	'формат', 'format', 'строка', 'string', 'нстр', 'nstr',
]);
const groupPrefixes = new Set(['возврат', 'return', 'вызватьисключение', 'raise', 'и', 'and', 'или', 'or', 'не', 'not']);
const statementEnds = new Set<BslToken['keyword']>([
	'else', 'elsif', 'endif', 'enddo', 'except', 'endtry', 'endprocedure', 'endfunction',
]);

function isSymbol(token: BslToken | undefined, text: string): boolean {
	return token?.kind === 'symbol' && token.text === text;
}

function delimiterKind(tokens: readonly BslToken[], index: number): Delimiter['kind'] {
	const preceding = tokens[index - 1];
	if (preceding?.kind !== 'word' || preceding.keyword) { return 'group'; }
	const name = preceding.text.toLowerCase();
	if (isSymbol(tokens[index - 2], '.')) { return 'call'; }
	if (groupPrefixes.has(name)) { return 'group'; }
	return stringTransforms.has(name) ? 'transform' : 'call';
}

function isReturn(token: BslToken | undefined): boolean {
	return token?.kind === 'word' && /^(?:return|возврат)$/iu.test(token.text);
}

function isStandalone(tokens: readonly BslToken[], first: number, last: number, stack: readonly Delimiter[],
	assignment: number | undefined, checkCancellation: () => void): boolean {
	let depth = stack.length - 1;
	while (depth >= 0 && stack[depth].kind === 'group' && stack[depth].index === first - 1
		&& isSymbol(tokens[last + 1], ')')) {
		checkCancellation();
		depth--;
		first--;
		last++;
	}
	const preceding = tokens[first - 1];
	const following = tokens[last + 1];
	const enclosure = stack[depth];
	if (enclosure) {
		// Скобки вызова ограничивают аргумент, даже если результат вызова участвует в конкатенации.
		if (enclosure.kind !== 'call'
			|| (first !== enclosure.index + 1 && !isSymbol(preceding, ','))
			|| (!isSymbol(following, ')') && !isSymbol(following, ','))) { return false; }
		for (let parent = depth - 1; parent >= 0; parent--) {
			checkCancellation();
			if (stack[parent].kind === 'transform') { return false; }
		}
		return true;
	}
	const startsExpression = assignment === first - 1 || isReturn(preceding);
	return startsExpression && (!following || isSymbol(following, ';') || following.kind === 'preprocessor'
		|| statementEnds.has(following.keyword));
}

function sourcePosition(spans: readonly SourceSpan[], offset: number, after: boolean): PositionDto {
	let left = 0;
	let right = spans.length;
	while (left + 1 < right) {
		const middle = Math.floor((left + right) / 2);
		if (spans[middle].offset <= offset) { left = middle; }
		else { right = middle; }
	}
	const span = spans[left];
	return after && span.end ? span.end : {
		line: span.start.line,
		character: span.start.character + offset - span.offset + Number(after),
	};
}

function decodeLiteral(tokens: readonly BslToken[], first: number, last: number, lines: readonly string[],
	checkCancellation: () => void): QueryLiteral | undefined {
	const parts: string[] = [];
	const spans: SourceSpan[] = [];
	let length = 0;

	function append(part: string, start: PositionDto, end?: PositionDto): void {
		if (!part) { return; }
		parts.push(part);
		spans.push({ offset: length, start, end });
		length += part.length;
	}

	for (let index = first; index <= last; index++) {
		checkCancellation();
		const token = tokens[index];
		const { line, character } = token.range.start;
		if (index > first) {
			const previousEnd = tokens[index - 1].range.end;
			// Оба способа записи добавляют один LF независимо от пробелов, комментариев и числа физических строк.
			const newlineStart = previousEnd.line === line ? previousEnd
				: { line: previousEnd.line, character: lines[previousEnd.line].length };
			const newlineEnd = previousEnd.line === line ? previousEnd : { line: previousEnd.line + 1, character: 0 };
			append('\n', newlineStart, newlineEnd);
		}
		// Токенизатор выдаёт фрагмент с | только после строки без закрывающей кавычки.
		const continuation = index < last && tokens[index + 1].text.startsWith('|');
		const end = token.text.length - Number(!continuation);
		let start = 1;
		for (let quote = token.text.indexOf('""', start); quote >= 0 && quote < end; quote = token.text.indexOf('""', start)) {
			checkCancellation();
			append(token.text.slice(start, quote), { line, character: character + start });
			append('"', { line, character: character + quote }, { line, character: character + quote + 2 });
			start = quote + 2;
		}
		append(token.text.slice(start, end), { line, character: character + start });
	}

	const text = parts.join('');
	if (!queryStart.test(text.replace(leadingTrivia, ''))) { return undefined; }
	const range = { start: tokens[first].range.start, end: tokens[last].range.end };
	return {
		text, range,
		rangeAt(start, end) {
			const startPosition = start === text.length ? sourcePosition(spans, start - 1, true)
				: sourcePosition(spans, start, false);
			return { start: startPosition, end: start === end ? startPosition : sourcePosition(spans, end - 1, true) };
		},
	};
}

/**
 * Извлекает самостоятельные литералы запросов из токенов сохранённого BSL-модуля.
 * @param model Структурная модель того же снимка модуля.
 * @param checkCancellation Проверка отмены анализа цели.
 * @returns Асинхронный итератор литералов с отображением диапазонов UTF-16 в исходный BSL.
 */
export async function* extractQueryLiterals(model: BslModel, checkCancellation: () => void): AsyncGenerator<QueryLiteral> {
	const tokens: BslToken[] = [];
	checkCancellation();
	for (let index = 0; index < model.tokens.length; index++) {
		checkCancellation();
		if (index && index % tokenChunkSize === 0) {
			await setImmediate();
			checkCancellation();
		}
		const token = model.tokens[index];
		if (token.kind !== 'comment') { tokens.push(token); }
	}

	const stack: Delimiter[] = [];
	const headerEnds = new Set(model.bodies.map(body => body.headerEnd));
	let statementStart = 0;
	let assignment: number | undefined;
	let first = 0;
	for (let index = 0; index < tokens.length; index++) {
		checkCancellation();
		if (index && index % tokenChunkSize === 0) {
			await setImmediate();
			checkCancellation();
		}
		const token = tokens[index];
		if (token.kind === 'string') {
			if (tokens[index - 1]?.kind !== 'string') { first = index; }
			if (tokens[index + 1]?.kind !== 'string' && isStandalone(tokens, first, index, stack, assignment, checkCancellation)) {
				const literal = decodeLiteral(tokens, first, index, model.lines, checkCancellation);
				if (literal) { yield literal; }
			}
		} else if (isSymbol(token, '(')) {
			stack.push({ index, close: ')', kind: delimiterKind(tokens, index) });
		} else if (isSymbol(token, '[')) {
			stack.push({ index, close: ']', kind: 'index' });
		} else if (isSymbol(token, ')') || isSymbol(token, ']')) {
			if (stack.pop()?.close !== token.text) { stack.length = 0; }
		} else if (isSymbol(token, '=') && !stack.length && assignment === undefined && !isReturn(tokens[statementStart])) {
			const target = tokens[index - 1];
			if (target?.kind === 'word' || isSymbol(target, ']')) { assignment = index; }
		}
		if (isSymbol(token, ';') || token.kind === 'preprocessor' || token.kind === 'annotation'
			|| headerEnds.has(token) || statementEnds.has(token.keyword)) {
			stack.length = 0;
			statementStart = index + 1;
			assignment = undefined;
		}
	}
	checkCancellation();
}
