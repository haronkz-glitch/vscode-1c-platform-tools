import { freezeSnapshot } from '../../core/freezeSnapshot';
import type { DependencySnapshot } from '../../contracts/targets';
import { tokenize } from './tokenize';
import type { BslAnalysisResult, BslBodyKind, BslCodeBody, BslCodeToken, BslKeyword } from './types';

type Terminator = ')' | 'then' | 'do';
type Skipped = Extract<BslAnalysisResult, { status: 'skipped' }>;

function findHeaderEnd(tokens: readonly BslCodeToken[], start: number, terminator: Terminator, checkCancellation: () => void): number {
	const closers: string[] = [];
	let index = start + 1;
	if (terminator === ')') {
		const name = tokens[index++];
		if (name?.kind !== 'word' || name.keyword || !/^[\p{L}_]/u.test(name.text) || tokens[index]?.text !== '(') { return -1; }
	}
	for (; index < tokens.length; index++) {
		checkCancellation();
		const token = tokens[index];
		if (token.keyword === terminator && !closers.length && index > start + 1) { return index; }
		if (token.keyword || token.kind === 'preprocessor' || token.kind === 'annotation' || token.text === ';') { return -1; }
		if (token.text === '(') { closers.push(')'); }
		if (token.text === '[') { closers.push(']'); }
		if (token.text === ')' || token.text === ']') {
			if (closers.pop() !== token.text) { return -1; }
			if (!closers.length && terminator === ')') {
				return tokens[index + 1]?.keyword === 'export' ? index + 1 : index;
			}
		}
	}
	return -1;
}

interface OpenBody {
	index: number;
	kind: BslBodyKind;
	close: BslKeyword;
	constructIndex: number;
	headerStartIndex: number;
	headerEndIndex: number;
}

interface OpenDirective {
	body: OpenBody | undefined;
	sawElse: boolean;
}

function handleDirective(text: string, body: OpenBody | undefined, directives: OpenDirective[]): Skipped | undefined {
	const directive = /^#\s*([\p{L}\p{M}\p{N}_]+)/u.exec(text)?.[1].toLowerCase();
	switch (directive) {
		case 'вставка': case 'конецвставки': case 'удаление': case 'конецудаления':
		case 'insert': case 'endinsert': case 'delete': case 'enddelete':
			return { status: 'skipped', reason: 'unsupported-preprocessor' };
		case 'если': case 'if':
			directives.push({ body, sawElse: false });
			break;
		case 'иначеесли': case 'elsif': case 'иначе': case 'else': case 'конецесли': case 'endif': {
			const entry = directives.at(-1);
			if (!entry || entry.body !== body) { return { status: 'skipped', reason: 'ambiguous-structure' }; }
			if (directive === 'endif' || directive === 'конецесли') { directives.pop(); }
			else {
				if (entry.sawElse) { return { status: 'skipped', reason: 'ambiguous-structure' }; }
				entry.sawElse = directive === 'else' || directive === 'иначе';
			}
			break;
		}
	}
}

function parseBodies(tokens: readonly BslCodeToken[], checkCancellation: () => void): BslCodeBody[] | Skipped {
	const bodies: BslCodeBody[] = [];
	const stack: OpenBody[] = [];
	const directives: OpenDirective[] = [];
	let nextIndex = 0;

	function finish(body: OpenBody, boundaryIndex: number) {
		stack.pop();
		const headerEnd = tokens[body.headerEndIndex];
		const boundary = tokens[boundaryIndex];
		const hasContent = boundaryIndex > body.headerEndIndex + 1;
		const { kind, headerStartIndex } = body;
		bodies[body.index] = {
			...(kind === 'procedure' || kind === 'function' ? { kind, name: tokens[headerStartIndex + 1] } : { kind }),
			parentIndex: stack.at(-1)?.index ?? null, constructIndex: body.constructIndex,
			headerStart: tokens[headerStartIndex], headerEnd, boundary,
			inlineStart: hasContent && tokens[body.headerEndIndex + 1].range.start.line === headerEnd.range.end.line,
			inlineEnd: hasContent && tokens[boundaryIndex - 1].range.end.line === boundary.range.start.line,
		};
	}

	for (let index = 0; index < tokens.length; index++) {
		checkCancellation();
		const token = tokens[index];
		const body = stack.at(-1);
		if (token.kind === 'preprocessor') {
			const skipped = handleDirective(token.text, body, directives);
			if (skipped) { return skipped; }
			continue;
		}

		const kind = token.keyword;
		let close: BslKeyword;
		let terminator: Terminator | undefined;
		let constructIndex = nextIndex;
		switch (kind) {
			case undefined:
				continue;
			case 'export':
				// Module variables can also be exported.
				if (body) { return { status: 'skipped', reason: 'ambiguous-structure' }; }
				continue;
			case 'async': {
				const next = tokens[index + 1]?.keyword;
				if (next !== 'procedure' && next !== 'function') { return { status: 'skipped', reason: 'incomplete' }; }
				continue;
			}
			case 'procedure': case 'function':
				if (body) { return { status: 'skipped', reason: 'ambiguous-structure' }; }
				close = kind === 'procedure' ? 'endprocedure' : 'endfunction';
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
				if (!body || (kind === 'except' ? body.kind !== 'try' : body.kind !== 'if' && body.kind !== 'elsif')) {
					return { status: 'skipped', reason: 'ambiguous-structure' };
				}
				finish(body, index);
				close = body.close;
				constructIndex = body.constructIndex;
				if (kind === 'elsif') { terminator = 'then'; }
				break;
			}
			default:
				if (!body || kind !== body.close || body.kind === 'try') { return { status: 'skipped', reason: 'ambiguous-structure' }; }
				finish(body, index);
				continue;
		}
		const headerStartIndex = index;
		if (terminator) {
			index = findHeaderEnd(tokens, index, terminator, checkCancellation);
			if (index < 0) { return { status: 'skipped', reason: 'incomplete' }; }
		}
		stack.push({ index: nextIndex++, kind, close, constructIndex, headerStartIndex, headerEndIndex: index });
	}
	return stack.length || directives.length ? { status: 'skipped', reason: 'incomplete' } : bodies;
}

export function analyzeBsl(source: DependencySnapshot, cancellation: { readonly isCancellationRequested: boolean }): BslAnalysisResult {
	function checkCancellation() {
		if (cancellation.isCancellationRequested) { throw new Error('Проверка отменена.'); }
	}
	checkCancellation();
	if (typeof source.text !== 'string') { throw new TypeError('В снимке BSL отсутствует текст модуля.'); }
	const lines = source.text.split(/\r\n|\r|\n/);
	const lexical = tokenize(lines, checkCancellation);
	if (!lexical) { return Object.freeze({ status: 'skipped', reason: 'incomplete' }); }
	const bodies = parseBodies(lexical.codeTokens, checkCancellation);
	if (!Array.isArray(bodies)) { return Object.freeze(bodies); }
	for (let i = 0; i < lexical.tokens.length; i++) {
		if (i % 256 === 0) { checkCancellation(); }
		const token = lexical.tokens[i];
		Object.freeze(token.range.start);
		Object.freeze(token.range.end);
		Object.freeze(token.range);
		Object.freeze(token);
	}
	Object.freeze(lexical.tokens);
	Object.freeze(lexical.codeTokens);
	checkCancellation();
	return freezeSnapshot({
		status: 'ready',
		model: { uri: source.uri, sourceVersion: source.version, text: source.text, lines, ...lexical, bodies },
	});
}
