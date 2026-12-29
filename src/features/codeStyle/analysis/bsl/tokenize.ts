import type { BslCodeToken, BslKeyword, BslToken } from './types';

const keywords = new Map<string, BslKeyword>();
for (const [english, russian] of [
	['procedure', 'процедура'], ['endprocedure', 'конецпроцедуры'],
	['function', 'функция'], ['endfunction', 'конецфункции'], ['async', 'асинх'], ['export', 'экспорт'],
	['if', 'если'], ['then', 'тогда'], ['elsif', 'иначеесли'], ['else', 'иначе'], ['endif', 'конецесли'],
	['for', 'для'], ['while', 'пока'], ['do', 'цикл'], ['enddo', 'конеццикла'],
	['try', 'попытка'], ['except', 'исключение'], ['endtry', 'конецпопытки'],
] as const) {
	keywords.set(english, english);
	keywords.set(russian, english);
}

function literalEnd(line: string, start: number, quote: string): number {
	let end = line.indexOf(quote, start);
	while (end >= 0 && quote === '"' && line[end + 1] === '"') {
		end = line.indexOf(quote, end + 2);
	}
	return end < 0 ? -1 : end + 1;
}

export function tokenize(lines: readonly string[], checkCancellation: () => void) {
	const tokens: BslToken[] = [];
	const codeTokens: BslCodeToken[] = [];
	const nonBlankPrefix = [0];
	const lexeme = /\/\/|([\p{L}\p{M}\p{N}_]+)|\S/gu;
	let inString = false;
	let previousText: string | undefined;

	function emit(kind: BslToken['kind'], line: number, start: number, end: number, text = lines[line].slice(start, end)) {
		const keyword = kind === 'word' && previousText !== '.' && previousText !== '~' ? keywords.get(text.toLowerCase()) : undefined;
		const range = { start: { line, character: start }, end: { line, character: end } };
		if (kind === 'comment') {
			tokens.push({ kind, text, range });
			return;
		}
		const token = keyword
			? { kind, text, range, codeIndex: codeTokens.length, keyword }
			: { kind, text, range, codeIndex: codeTokens.length };
		tokens.push(token);
		codeTokens.push(token);
		previousText = text;
	}

	for (let line = 0; line < lines.length; line++) {
		checkCancellation();
		const source = lines[line];
		const trimmed = source.trimStart();
		nonBlankPrefix.push(nonBlankPrefix[line] + Number(trimmed.length > 0));
		if (!trimmed) { continue; }
		const start = source.length - trimmed.length;
		if (trimmed.startsWith('//')) {
			emit('comment', line, start, source.length);
			continue;
		}

		lexeme.lastIndex = start;
		if (inString) {
			if (!trimmed.startsWith('|')) { return undefined; }
			const end = literalEnd(source, start + 1, '"');
			emit('string', line, start, end < 0 ? source.length : end);
			if (end < 0) { continue; }
			inString = false;
			lexeme.lastIndex = end;
		} else if (trimmed.startsWith('#') || trimmed.startsWith('&')) {
			emit(trimmed.startsWith('#') ? 'preprocessor' : 'annotation', line, start, source.length);
			continue;
		}

		let match: RegExpExecArray | null;
		while ((match = lexeme.exec(source))) {
			checkCancellation();
			const text = match[0];
			if (text === '//') {
				emit('comment', line, match.index, source.length);
				break;
			}
			if (text === '"' || text === "'") {
				const end = literalEnd(source, lexeme.lastIndex, text);
				emit(text === '"' ? 'string' : 'date', line, match.index, end < 0 ? source.length : end);
				if (end < 0) {
					if (text === "'") { return undefined; }
					inString = true;
					break;
				}
				lexeme.lastIndex = end;
			} else {
				emit(match[1] ? 'word' : 'symbol', line, match.index, lexeme.lastIndex, text);
			}
		}
	}
	return inString ? undefined : { tokens, nonBlankPrefix, codeTokens };
}
