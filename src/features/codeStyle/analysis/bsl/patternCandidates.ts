import type { BslLocalOperation, BslLocalPatternsSelection } from '../../contracts/bslFlow';
import type { FlowIndex, Method } from './flowIndex';
import { localSyntax, lower, type ExprSpan, type LocalPathSpan, type SimpleSpan } from './localValueFacts';
import type { FlowStatement } from './statementLayout';

export type IfSpan = { kind: 'if'; condition: ExprSpan; then: SimpleSpan[]; otherwise?: SimpleSpan[]; end: number; from: number };
export type OperationSpan = SimpleSpan | IfSpan;
type SpanBase = { method: Method; bodyId: number; from: number; end: number };
export type PatternSpan = SpanBase & (
	| { kind: 'assignmentRun'; operations: Extract<SimpleSpan, { kind: 'assign' }>[] }
	| { kind: 'foreach'; operations: OperationSpan[]; collection: LocalPathSpan; iterator: LocalPathSpan; before?: Extract<SimpleSpan, { kind: 'assign' }> }
	| { kind: 'if'; operations: [IfSpan] }
);

export function scopeOf(shape: PatternSpan, check: () => void) {
	const names = new Set<string>(), kinds = new Set<BslLocalOperation['kind']>(), paths: LocalPathSpan[] = [];
	function expression(e: ExprSpan) {
		check();
		switch (e.kind) {
			case 'path': paths.push(e); break;
			case 'call': names.add(lower(e.name)); paths.push(e.receiver); e.args.forEach(expression); break;
			case 'constructor': e.args.forEach(expression); break;
			case 'compare': expression(e.left); expression(e.right); break;
			case 'and': e.items.forEach(expression); break;
			case 'not': expression(e.value); break;
		}
	}
	function operation(o: OperationSpan) {
		check(); kinds.add(o.kind);
		if (o.kind === 'assign') { paths.push(o.target); expression(o.value); }
		else if (o.kind === 'call') { expression(o.expression); }
		else { expression(o.condition); o.then.forEach(operation); o.otherwise?.forEach(operation); }
	}
	if (shape.kind === 'foreach') { paths.push(shape.collection, shape.iterator); }
	shape.operations.forEach(operation);
	return { names,kinds,paths };
}

type Match = { shape: PatternSpan; scope: ReturnType<typeof scopeOf> };
type Candidate = { bodyId: number; index: number; matches?: Match[] } & (
	| { kind: 'assignmentRun'; end: number }
	| { kind: 'foreach' | 'if'; branches: readonly number[] }
);

/** Keep immediate-body order across kinds, independent of the first consumer's selection. */
function indexPatterns(ix: FlowIndex, check: () => void) {
	const candidates: Candidate[] = [], localNames: string[] = [];
	for (const body of ix.bodies) {
		check();
		if ('name' in body) { localNames.push(body.name.text); }
	}
	for (const [bodyId, entries] of ix.byBody) {
		check();
		if (!ix.usable(ix.owners[bodyId]) || ix.exceptionContext[bodyId]) { continue; }
		let start = -1;
		for (let index = 0; index <= entries.length; index++) {
			check();
			const entry = entries[index];
			if (entry && 'from' in entry && ix.ts[entry.from + 1]?.text === '.' && ix.ts[entry.from + 3]?.text === '=') {
				if (start < 0) { start = index; }
				continue;
			}
			if (start >= 0 && index - start >= 2) { candidates.push({ kind: 'assignmentRun', bodyId, index: start, end: index }); }
			start = -1;
			if (!entry || 'from' in entry || ix.loopEntry[bodyId] !== undefined) { continue; }
			const first = ix.bodies[entry.construct];
			if (first.kind === 'if' || first.kind === 'for') {
				const branches = ix.branches.get(entry.construct)!;
				candidates.push({ kind: first.kind === 'if' ? 'if' : 'foreach', bodyId, index, branches });
			}
		}
	}

	const syntax = localSyntax(ix, check);
	const adjacent = (previous: FlowStatement, next: number) => previous.end + Number(ix.ts[previous.end]?.text === ';') === next;
	function simpleBody(bodyId: number): SimpleSpan[] | undefined {
		const result: SimpleSpan[] = [];
		for (const entry of ix.byBody.get(bodyId) ?? []) {
			check(); if (!('from' in entry)) { return; }
			const op = syntax.simple(entry); if (!op) { return; } result.push(op);
		}
		return result;
	}
	function ifShape(branches: readonly number[]): IfSpan | undefined {
		const [firstId, secondId] = branches, first = ix.bodies[firstId], from = first.headerStart.codeIndex;
		const second = branches.length === 2 ? ix.bodies[secondId] : undefined;
		if (first.kind !== 'if' || branches.length > 2 || (second && second.kind !== 'else')) { return; }
		const condition = syntax.expression(from + 1, first.headerEnd.codeIndex);
		const then = simpleBody(firstId), otherwise = second ? simpleBody(secondId) : undefined;
		if (!condition || !then || (second && !otherwise)) { return; }
		return { kind:'if', condition, then, otherwise, from, end:(second ?? first).boundary.codeIndex + 1 };
	}
	function recognize(candidate: Candidate): Match[] {
		const { bodyId, index, kind } = candidate, method = ix.owners[bodyId], entries = ix.byBody.get(bodyId)!;
		const matches: Match[] = [];
		const add = (shape: PatternSpan) => matches.push({ shape, scope: scopeOf(shape, check) });
		if (kind === 'assignmentRun') {
			let run: Extract<SimpleSpan, { kind: 'assign' }>[] = [];
			function flush() {
				if (run.length >= 2) {
					const last = run.at(-1)!.st;
					add({ kind: 'assignmentRun', method, bodyId, from: run[0].st.from,
						end: last.end + Number(ix.ts[last.end]?.text === ';'), operations: run });
				}
				run = [];
			}
			for (let i = index; i < candidate.end; i++) {
				check();
				const entry = entries[i] as FlowStatement, op = syntax.simple(entry);
				if (op?.kind !== 'assign' || !op.target.member) { flush(); continue; }
				const previous = run.at(-1);
				if (previous && (syntax.word(previous.target.at) !== syntax.word(op.target.at) || !adjacent(previous.st, entry.from))) {
					flush();
				}
				run.push(op);
			}
			flush();
		} else if (kind === 'if') {
			const op = ifShape(candidate.branches);
			if (op) { add({ kind, method, bodyId, from: op.from, end: op.end, operations: [op] }); }
		} else {
			const firstId = candidate.branches[0], first = ix.bodies[firstId], loop = syntax.foreach(first);
			if (!loop) { return matches; }
			const inside = ix.byBody.get(firstId) ?? [], head = inside[0];
			const operations = simpleBody(firstId);
			const conditional = !operations && inside.length === 1 && 'construct' in head ? ifShape(ix.branches.get(head.construct)!) : undefined;
			if (!operations?.length && !conditional) { return matches; }
			const previous = entries[index - 1], from = first.headerStart.codeIndex;
			const before = previous && 'from' in previous && adjacent(previous, from) ? syntax.simple(previous) : undefined;
			add({ kind, method, bodyId, from, end: first.boundary.codeIndex + 1, operations: conditional ? [conditional] : operations!, ...loop,
				...(before?.kind === 'assign' && { before }) });
		}
		return matches;
	}

	function* select({ filter }: BslLocalPatternsSelection, checkRule: () => void) {
		for (const candidate of candidates) {
			checkRule();
			if (filter?.kinds && !filter.kinds.includes(candidate.kind)) { continue; }
			if (candidate.kind === 'assignmentRun' && filter?.operationKinds && !filter.operationKinds.includes('assign')) { continue; }
			candidate.matches ??= recognize(candidate);
			yield* candidate.matches;
		}
	}
	return { localNames, select };
}

export interface PatternSearch {
	readonly check: () => void;
	index?: ReturnType<typeof indexPatterns>;
}

export function patternCandidates(ix: FlowIndex) {
	return ix.patterns.index ??= indexPatterns(ix, ix.patterns.check);
}
