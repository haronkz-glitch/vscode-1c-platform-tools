import type { BslLayoutBlock, CommentRun } from '../../contracts/bslLayout';
import type { PositionDto, RangeDto } from '../../contracts/diagnostics';
import type { BslBody, BslCodeBody, BslModel, BslToken } from './types';

type Run = Omit<CommentRun, 'placement'>;
interface BodyFacts {
	readonly body: BslCodeBody;
	readonly id: number;
	ordinaryCount: number;
	ordinal: number;
	hasDirectConditionalBoundary: boolean;
}
export interface FlowStatement {
	readonly segment:number; readonly from:number; readonly end:number; readonly bodyId:number; readonly ordinal:number; readonly methodKey:string;
}
interface Statement extends FlowStatement {
	readonly first: BslToken;
	readonly last: BslToken;
	readonly leading: BslToken;
	readonly inlineScope?: RangeDto;
}

const compare = (a: PositionDto, b: PositionDto) => a.line - b.line || a.character - b.character;
const isVar = (t: BslToken) => t.kind === 'word' && /^(?:перем|var)$/iu.test(t.text);
const isConditional = (t: BslToken) => /^#\s*(?:если|иначеесли|иначе|конецесли|if|elsif|else|endif)(?![\p{L}\p{M}\p{N}_])/iu.test(t.text);

// Two adjacent values cannot introduce a second call/assignment without a separator.
// Do not try to recover a missing semicolon or parse the expressions on either side.
function ambiguousStart(tokens: readonly BslToken[], first: number, i: number): boolean {
	const word = tokens[i], previous = tokens[i - 1], next = tokens[i + 1];
	if (word.kind !== 'word' || next?.kind !== 'symbol' || !['.', '[', '(', '='].includes(next.text)
		|| /^(?:и|или|and|or)$/iu.test(word.text)) { return false; }
	return previous.kind === 'string' || previous.kind === 'date' || previous.text === ')' || previous.text === ']'
		|| (previous.kind === 'word' && previous !== tokens[first]
			&& !/^(?:и|или|не|новый|ждать|and|or|not|new|await)$/iu.test(previous.text));
}

/** Index physical groups between code tokens. Blank lines separate runs, never join them. */
function indexTokens(model: BslModel, check: () => void) {
	const before = new Map<BslToken, Run>(), following = new Map<BslToken, Run>();
	const inline = new Map<number, { after: BslToken; run: Run }>();
	let previous: BslToken | undefined, group: Run | undefined, otherComment = false;
	for (const token of model.tokens) {
		check();
		const { range } = token, line = range.start.line;
		if (token.kind !== 'comment') {
			if (group) {
				if (group.range.end.line + 1 === line) { before.set(token, group); }
				if (previous && !otherComment) { following.set(previous, group); }
			}
			previous = token; group = undefined; otherComment = false;
			continue;
		}
		const hasText = token.text.slice(2).trim().length > 0;
		if (previous?.range.end.line === line) {
			inline.set(line, { after: previous, run: { range, lineCount: 1, hasText } });
			otherComment = true;
		} else if (group && group.range.end.line + 1 === line) {
			group = { range: { start: group.range.start, end: range.end }, lineCount: group.lineCount + 1, hasText: group.hasText || hasText };
		} else {
			otherComment ||= !!group;
			group = { range, lineCount: 1, hasText };
		}
	}
	return { before, following, inline };
}

function candidate(out: CommentRun[], run: Run | undefined, placement: CommentRun['placement']): void {
	if (run) { out.push({ ...run, placement }); }
}

export function methodKey(body: BslBody): string {
	const { line, character } = body.headerStart.range.start;
	return 'method:' + line + ':' + character;
}

/** A lexical segment belongs to exactly one immediate body. Uncertain boundaries invalidate its whole method. */
export function buildStatementLayout(model: BslModel, check: () => void) {
	check();
	const { codeTokens: ts, bodies } = model, comments = indexTokens(model, check);
	const valid = new Set<string>();
	const unsafe = new Set<string>(), jumps = new Set<string>();
	const starts = new Map<number,number>();
	const opens = new Map<number, number>();
	const statements: Statement[] = [], controls: BodyFacts[] = [];
	for (const [id, body] of bodies.entries()) { check(); opens.set(body.headerStart.codeIndex, id); }

	function scanMethod(method: BslCodeBody, id: number): boolean {
		const key = methodKey(method);
		const end = method.boundary.codeIndex;
		const stack: BodyFacts[] = [{ body: method, id, ordinaryCount: 0, ordinal: 0, hasDirectConditionalBoundary: false }];
		// Only the first physical line can have a query explanation. If its comment is inside
		// an argument, remember that argument's extent, not the other arguments of the call.
		const pairs: { close: string; argument: number }[] = [];
		let partial: { depth: number; wholeList: boolean; start: PositionDto } | undefined;
		let inlineScope: RangeDto | undefined;
		let segment = 0;
		let first = -1, label: BslToken | undefined, inlineAfter: BslToken | undefined;

		function finish(last: number, semicolon: boolean): boolean {
			if (pairs.length) { return false; }
			if (first >= 0) {
				const t = ts[last];
				if (t.kind === 'symbol' && t.text !== ')' && t.text !== ']') { return false; }
				// An unfinished logical expression is not a completed ordinary operator.
				if (t.kind === 'word' && /^(?:and|or|not|и|или|не)$/iu.test(t.text)
					&& ts[last - 1]?.text !== '.') { return false; }
				if (!isVar(ts[first])) {
					const frame = stack[stack.length - 1];
					statements.push({ segment, from:first, end:last+1, bodyId:frame.id, ordinal:frame.ordinal++, methodKey: key, first: ts[first], last: ts[last + Number(semicolon)], leading: label ?? ts[first], inlineScope });
					stack[stack.length - 1].ordinaryCount++;
				}
			}
			first = -1; label = undefined; partial = undefined; inlineScope = undefined;
			return true;
		}

		for (let i = method.headerEnd.codeIndex + 1; i <= end; i++) {
			check();
			const t = ts[i], current = stack[stack.length - 1], openingId = opens.get(i);
			const opening = openingId === undefined ? undefined : bodies[openingId];
			if (t === current.body.boundary || opening) {
				if (t === current.body.boundary) {
					if (!finish(i - 1, false)) { return false; }
					stack.pop();
				} else if (first >= 0) { return false; } // No proven separator before an independent construct.
				label = undefined;
				if (opening && openingId !== undefined) {
					if (opening.parentIndex === null || bodies[opening.parentIndex] !== stack.at(-1)?.body) { return false; }
					if (!['elsif','else','except'].includes(opening.kind)) { starts.set(opening.constructIndex,stack[stack.length-1].ordinal++); }
					const frame = { body: opening, id: openingId, ordinaryCount: 0, ordinal: 0, hasDirectConditionalBoundary: false };
					controls.push(frame); stack.push(frame);
					i = opening.headerEnd.codeIndex;
				}
			} else if (t.kind === 'preprocessor' || t.kind === 'annotation') {
				if (first >= 0) { return false; }
				if (t.kind === 'preprocessor' && isConditional(t)) { current.hasDirectConditionalBoundary = true; unsafe.add(key); segment++; }
				label = undefined;
			} else if (t.kind === 'symbol' && t.text === ';') {
				if (!finish(i - 1, true)) { return false; }
			} else if (first < 0 && t.text === '~') {
				if (ts[i + 1]?.kind !== 'word' || ts[i + 2]?.text !== ':') { return false; }
				unsafe.add(key); jumps.add(key); i += 2;
				// A leading label on the same line may carry a before comment for its own command.
				label = ts[i + 1]?.range.start.line === t.range.start.line ? t : undefined;
			} else {
				if (first < 0 && /^(?:goto|перейти)$/iu.test(t.text)) { unsafe.add(key); jumps.add(key); }
				if (first < 0) { first = i; inlineAfter = comments.inline.get(t.range.start.line)?.after; }
				else if (!pairs.length && ambiguousStart(ts, first, i)) { return false; }
				const pair = pairs.at(-1);
				const close = t.kind === 'symbol' && (t.text === ')' || t.text === ']');
				const open = t.kind === 'symbol' && (t.text === '(' || t.text === '[');
				const comma = t.kind === 'symbol' && t.text === ',';
				if (partial?.depth === pairs.length && (close || (comma && !partial.wholeList))) {
					inlineScope = { start: partial.start, end: t.range.start }; partial = undefined;
				}
				if (close && pairs.pop()?.close !== t.text) { return false; }
				if (open) { pairs.push({ close: t.text === '(' ? ')' : ']', argument: i + 1 }); }
				if (inlineAfter === t && pairs.length) {
					if (comma && pair) {
						inlineScope = { start: ts[pair.argument].range.start, end: t.range.start };
					} else {
						partial = { depth: pairs.length, wholeList: open, start: ts[pairs[pairs.length - 1].argument].range.start };
					}
				}
				if (comma && pair) { pair.argument = i + 1; }
			}
		}
		if (stack.length === 0) { valid.add(key); }
		return stack.length === 0;
	}

	for (const [id, body] of bodies.entries()) {
		check();
		if (body.kind !== 'procedure' && body.kind !== 'function') { continue; }
		const ns = statements.length, nc = controls.length;
		if (!scanMethod(body, id)) { statements.length = ns; controls.length = nc; }
	}

	function blockComments(body: BslCodeBody): CommentRun[] {
		const result: CommentRun[] = [], headerEnd = body.headerEnd;
		candidate(result, comments.before.get(body.headerStart), 'before');
		const inline = comments.inline.get(headerEnd.range.end.line);
		if (inline?.after === headerEnd) { candidate(result, inline.run, 'inline'); }
		const next = ts[headerEnd.codeIndex + 1];
		// The next token must start an ordinary command, child, or boundary, not a fence/declaration/label.
		if (next.kind !== 'annotation' && next.kind !== 'preprocessor' && !isVar(next) && next.text !== ';' && next.text !== '~') {
			candidate(result, comments.following.get(headerEnd), 'bodyStart');
		}
		return result;
	}

	function blocks(): readonly BslLayoutBlock[] {
		check();
		const byId = new Map<number, BslLayoutBlock & { ordinaryCount: number; branchCount: number;
			hasDirectConditionalBoundary: boolean; childIds: number[] }>();
		for (const facts of controls) {
			check();
			const { body } = facts, id = body.constructIndex;
			let block = byId.get(id);
			if (!block) {
				const kind = body.kind;
				if (kind !== 'if' && kind !== 'for' && kind !== 'while' && kind !== 'try') { continue; }
				const parent = byId.get(bodies[body.parentIndex!].constructIndex);
				parent?.childIds.push(id);
				block = { kind, id, parentId: parent?.id ?? null, keywordRange: body.headerStart.range, ordinaryCount: 0,
					branchCount: 0, hasDirectConditionalBoundary: false, childIds: [], comments: blockComments(body) };
				byId.set(id, block);
			}
			block.branchCount++; block.ordinaryCount += facts.ordinaryCount;
			block.hasDirectConditionalBoundary ||= facts.hasDirectConditionalBoundary;
		}
		return Array.from(byId.values());
	}

	function statementFor(literalRange: RangeDto) {
		check();
		let low = 0, high = statements.length;
		while (low < high) {
			const mid = low + Math.floor((high - low) / 2);
			if (compare(statements[mid].first.range.start, literalRange.start) <= 0) { low = mid + 1; }
			else { high = mid; }
		}
		const s = statements[low - 1];
		if (!s || compare(literalRange.end, s.last.range.end) > 0) { return; }
		const result: CommentRun[] = [];
		candidate(result, comments.before.get(s.leading), 'before');
		const inline = comments.inline.get(s.first.range.start.line);
		if (inline && (!s.inlineScope || (compare(s.inlineScope.start, literalRange.start) <= 0 && compare(literalRange.end, s.inlineScope.end) <= 0))
			&& compare(inline.after.range.start, s.first.range.start) >= 0
			&& compare(inline.after.range.end, s.last.range.end) <= 0) { candidate(result, inline.run, 'inline'); }
		return { anchor: s.first.range, range: { start: s.first.range.start, end: s.last.range.end }, comments: result };
	}

	return { blocks, statementFor, statements: statements as readonly FlowStatement[], valid, unsafe, jumps, starts };
}
