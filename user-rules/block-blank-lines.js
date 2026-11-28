'use strict';

const MAX_COMPACT_LINES = 3;
const KEYWORDS = new Map([
	['procedure', 'процедура'], ['endprocedure', 'конецпроцедуры'],
	['function', 'функция'], ['endfunction', 'конецфункции'], ['async', 'асинх'], ['export', 'экспорт'],
	['if', 'если'], ['then', 'тогда'], ['elsif', 'иначеесли'], ['else', 'иначе'], ['endif', 'конецесли'],
	['for', 'для'], ['while', 'пока'], ['do', 'цикл'], ['enddo', 'конеццикла'],
	['try', 'попытка'], ['except', 'исключение'], ['endtry', 'конецпопытки'],
].flatMap(([english, russian]) => [[english, english], [russian, english]]));

function checkCancellation(cancellation) {
	if (cancellation.isCancellationRequested) {
		throw new Error('Проверка отменена.');
	}
}

function literalEnd(line, start, quote) {
	let end = line.indexOf(quote, start);
	while (end >= 0 && quote === '"' && line[end + 1] === '"') {
		end = line.indexOf(quote, end + 2);
	}
	return end < 0 ? -1 : end + 1;
}

function tokenize(lines, cancellation) {
	const tokens = [];
	const nonblank = [0];
	const lexeme = /\/\/|[\p{L}\p{M}\p{N}_]+|\S/gu;
	let inString = false;
	for (let line = 0; line < lines.length; line++) {
		checkCancellation(cancellation);
		const source = lines[line];
		const trimmed = source.trimStart();
		nonblank.push(nonblank[line] + Number(trimmed.length > 0));
		if (!trimmed || trimmed.startsWith('//')) { continue; }

		lexeme.lastIndex = 0;
		if (inString) {
			if (!trimmed.startsWith('|')) { return undefined; }
			const character = source.length - trimmed.length;
			tokens.push({ text: '|', line, character });
			const end = literalEnd(source, character + 1, '"');
			if (end < 0) { continue; }
			inString = false;
			lexeme.lastIndex = end;
		} else if (trimmed.startsWith('#') || trimmed.startsWith('&')) {
			const name = /^[#&]\s*[\p{L}\p{M}\p{N}_]*/u.exec(trimmed)[0];
			tokens.push({ text: name, line, character: source.length - trimmed.length, directive: true });
			continue;
		}

		let match;
		while ((match = lexeme.exec(source))) {
			const text = match[0];
			if (text === '//') { break; }
			const previous = tokens.at(-1)?.text;
			const kind = previous === '.' || previous === '~' ? undefined : KEYWORDS.get(text.toLowerCase());
			tokens.push({ text, kind, line, character: match.index });
			if (text !== '"' && text !== "'") { continue; }
			const end = literalEnd(source, lexeme.lastIndex, text);
			if (end < 0) {
				if (text === "'") { return undefined; }
				inString = true;
				break;
			}
			lexeme.lastIndex = end;
		}
	}
	return inString ? undefined : { tokens, nonblank };
}

// Незаконченный заголовок нельзя продолжать токенами соседнего блока или директивы.
function headerEnd(tokens, start, terminator) {
	const closers = [];
	let index = start + 1;
	if (terminator === ')') {
		const name = tokens[index++];
		if (!name || name.kind || !/^[\p{L}_]/u.test(name.text) || tokens[index]?.text !== '(') { return -1; }
	}
	for (; index < tokens.length; index++) {
		const token = tokens[index];
		if (token.kind === terminator && !closers.length && index > start + 1) { return index; }
		if (token.directive || token.kind || token.text === ';') { return -1; }
		if (token.text === '(') { closers.push(')'); }
		if (token.text === '[') { closers.push(']'); }
		if (token.text === ')' || token.text === ']') {
			if (closers.pop() !== token.text) { return -1; }
			if (!closers.length && terminator === ')') {
				return tokens[index + 1]?.kind === 'export' ? index + 1 : index;
			}
		}
	}
	return -1;
}

function checkBody(body, boundary, previous, nonblank, uri, issues) {
	const { start, header, mixedStart } = body;
	if (mixedStart || previous.line === boundary.line) { return; }
	const first = header.line + 1;
	const last = boundary.line - 1;
	if (last < first) { return; }
	const count = nonblank[boundary.line] - nonblank[first];
	const details = `непустых строк в теле — ${count}, порог — ${MAX_COMPACT_LINES}.`;
	function report(token, side, message) {
		const { line, character } = token;
		issues.push({
			message,
			location: { uri, range: { start: { line, character }, end: { line, character: character + token.text.length } } },
			anchor: `${start.kind}:${start.line}:${start.character}:${side}`,
		});
	}
	if (count === 0) {
		report(header, 'empty-body', `В пустом теле «${start.text}» не должно быть пустых строк: ${details}`);
		return;
	}
	const needsBlank = count > MAX_COMPACT_LINES;
	const requirement = needsBlank ? 'нужна пустая строка' : 'лишние пустые строки';
	const blankAfter = nonblank[first] === nonblank[first + 1];
	const blankBefore = nonblank[last] === nonblank[last + 1];
	if (blankAfter !== needsBlank) {
		report(header, 'after-header', `После заголовка «${start.text}» ${requirement}: ${details}`);
	}
	if (blankBefore !== needsBlank) {
		report(boundary, 'before-boundary', `Перед «${boundary.text}» ${requirement}: ${details}`);
	}
}

function analyze(text, uri, cancellation) {
	const source = tokenize(text.split(/\r\n|\n|\r/), cancellation);
	if (!source) { return { status: 'skipped' }; }
	const { tokens, nonblank } = source;
	const issues = [];
	const directives = [];
	let body;
	for (let index = 0; index < tokens.length; index++) {
		checkCancellation(cancellation);
		const token = tokens[index];
		if (token.directive) {
			const directive = token.text.toLowerCase().replace(/\s/g, '');
			if (/^#(вставка|конецвставки|удаление|конецудаления|insert|endinsert|delete|enddelete)$/.test(directive)) {
				return { status: 'skipped' };
			}
			if (directive === '#если' || directive === '#if') {
				directives.push({ body, sawElse: false });
			} else if (/^#(иначеесли|elsif|иначе|else|конецесли|endif)$/.test(directive)) {
				const entry = directives.at(-1);
				// Смена ветви внешнего Если или Попытки также меняет объект активного тела.
				if (!entry || entry.body !== body) { return { status: 'skipped' }; }
				if (directive === '#конецесли' || directive === '#endif') {
					directives.pop();
				} else {
					if (entry.sawElse) { return { status: 'skipped' }; }
					entry.sawElse = directive === '#иначе' || directive === '#else';
				}
			}
			continue;
		}

		const kind = token.kind;
		if (!kind) { continue; }
		let close;
		let terminator;
		switch (kind) {
			case 'export':
				// У переменных модуля тоже бывает модификатор Экспорт.
				if (body) { return { status: 'skipped' }; }
				continue;
			case 'async': {
				const next = tokens[index + 1]?.kind;
				if (next !== 'procedure' && next !== 'function') { return { status: 'skipped' }; }
				continue;
			}
			case 'procedure': case 'function':
				if (body) { return { status: 'skipped' }; }
				close = 'end' + kind;
				terminator = ')';
				break;
			case 'if':
				close = 'endif';
				terminator = 'then';
				break;
			case 'for': case 'while':
				close = 'enddo';
				terminator = 'do';
				break;
			case 'try':
				close = 'endtry';
				break;
			case 'elsif': case 'else': case 'except': {
				const previous = body?.start.kind;
				const allowed = kind === 'except' ? previous === 'try' : previous === 'if' || previous === 'elsif';
				if (!allowed) { return { status: 'skipped' }; }
				checkBody(body, token, tokens[index - 1], nonblank, uri, issues);
				close = body.close;
				body = body.parent;
				if (kind === 'elsif') { terminator = 'then'; }
				break;
			}
			default:
				if (kind !== body?.close || body.start.kind === 'try') { return { status: 'skipped' }; }
				checkBody(body, token, tokens[index - 1], nonblank, uri, issues);
				body = body.parent;
				continue;
		}
		if (terminator) {
			index = headerEnd(tokens, index, terminator);
			if (index < 0) { return { status: 'skipped' }; }
		}
		const header = tokens[index];
		body = { parent: body, start: token, close, header, mixedStart: tokens[index + 1]?.line === header.line };
	}
	if (body || directives.length) { return { status: 'skipped' }; }
	return issues.sort((a, b) => {
		const first = a.location.range.start;
		const second = b.location.range.start;
		return first.line - second.line || first.character - second.character || a.anchor.localeCompare(b.anchor);
	});
}

async function check(context) {
	checkCancellation(context.cancellation);
	const snapshot = await context.read();
	checkCancellation(context.cancellation);
	if (typeof snapshot?.text !== 'string') { throw new TypeError('В снимке BSL отсутствует текст модуля.'); }
	const result = analyze(snapshot.text, context.target.uri, context.cancellation);
	checkCancellation(context.cancellation);
	return result;
}

module.exports = {
	apiVersion: 1,
	rule: {
		id: 'block-blank-lines',
		title: 'Пустые строки в блочных конструкциях',
		description: `Проверяет каждую ветвь отдельно. При числе непустых строк до ${MAX_COMPACT_LINES} включительно пустые строки по краям лишние, при большем числе — обязательны.`,
		area: 'bsl',
		category: 'style',
		sourceKinds: ['bsl'],
		defaultEnabled: true,
		defaultSeverity: 'warning',
		check,
	},
};
