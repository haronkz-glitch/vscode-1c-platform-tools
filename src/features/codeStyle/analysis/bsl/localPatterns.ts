import type { BslLocalExpr, BslLocalOperation, BslLocalPath, BslLocalPatternFact, BslLocalPatternsSelection, BslSimpleAssign, BslSimpleIf } from '../../contracts/bslFlow';
import type { QueryAnalysisResult } from '../sdbl/syntax/types';
import { methodKey, type FlowIndex, type Method } from './flowIndex';
import { bodyIdFor, localExceptionBody, localSyntax, lower, rangeFor, statementRange, type ExprSpan, type LocalPathSpan, type LocalValueFacts, type SimpleSpan } from './localValueFacts';
import type { FlowStatement } from './statementLayout';
import type { BslBody } from './types';

type IfSpan = { kind: 'if'; condition: ExprSpan; then: SimpleSpan[]; otherwise?: SimpleSpan[]; end: number; from: number };
type OperationSpan = SimpleSpan | IfSpan;
type SpanBase = { method: Method; bodyId: number; from: number; end: number };
type PatternSpan = SpanBase & (
	| { kind: 'assignmentRun'; operations: Extract<SimpleSpan, { kind: 'assign' }>[] }
	| { kind: 'foreach'; operations: OperationSpan[]; collection: LocalPathSpan; iterator: LocalPathSpan; before?: Extract<SimpleSpan, { kind: 'assign' }> }
	| { kind: 'if'; operations: [IfSpan] }
);

function scanShapes(ix: FlowIndex, selection: BslLocalPatternsSelection, check: () => void) {
	const { kinds } = selection, syntax = localSyntax(ix,check);
	const wantsRun = kinds.includes('assignmentRun') && (!selection.filter?.operationKinds || selection.filter.operationKinds.includes('assign'));
	const adjacent = (previous: FlowStatement, next: number) => previous.end + Number(ix.ts[previous.end]?.text === ';') === next;
	function simpleBody(body: BslBody): SimpleSpan[] | undefined {
		const result: SimpleSpan[] = [];
		for (const entry of ix.byBody.get(bodyIdFor(ix,body)) ?? []) {
			check(); if (!('from' in entry)) { return; }
			const op = syntax.simple(entry); if (!op) { return; } result.push(op);
		}
		return result;
	}
	function ifShape(branches: BslBody[]): IfSpan | undefined {
		const [first, second] = branches, from = ix.pos.get(first.headerStart)!;
		if (first.kind !== 'if' || branches.length > 2 || (second && second.kind !== 'else')) { return; }
		const condition = syntax.expression(from + 1, ix.pos.get(first.headerEnd)!);
		const then = simpleBody(first), otherwise = second ? simpleBody(second) : undefined;
		if (!condition || !then || (second && !otherwise)) { return; }
		return { kind:'if', condition, then, otherwise, from, end:ix.pos.get((second ?? first).boundary)! + 1 };
	}
	function* patterns(): Iterable<PatternSpan> {
		for (const [bodyId, entries] of ix.byBody) {
			check(); const method = ix.owners[bodyId]; if (!ix.usable(method) || localExceptionBody(ix,bodyId,check)) { continue; }
			let run: Extract<SimpleSpan, { kind: 'assign' }>[] = [];
			function flush(): PatternSpan | undefined {
				const operations = run; run = [];
				if (operations.length < 2) { return; }
				const last = operations.at(-1)!.st;
				return { kind:'assignmentRun',method,bodyId,from:operations[0].st.from,end:last.end+Number(ix.ts[last.end]?.text===';'),operations };
			}
			for (const [index, entry] of entries.entries()) {
				check();
				if ('from' in entry) {
					const op = wantsRun && ix.ts[entry.from + 1]?.text === '.' && ix.ts[entry.from + 3]?.text === '=' ? syntax.simple(entry) : undefined;
					if (op?.kind === 'assign' && op.target.member) {
						const previous = run.at(-1);
						if (previous && (syntax.word(previous.target.at) !== syntax.word(op.target.at) || !adjacent(previous.st, entry.from))) {
							const result = flush(); if (result) { yield result; }
						}
						run.push(op); continue;
					}
					const result = flush(); if (result) { yield result; } continue;
				}
				const result = flush(); if (result) { yield result; }
				const bs = ix.branches.get(entry.construct)!, first = bs[0], from = ix.pos.get(first.headerStart)!;
				if (kinds.includes('if') && !ix.inLoop[bodyId]) {
					const op = ifShape(bs);
					if (op) { yield { kind:'if',method,bodyId,from,end:op.end,operations:[op] }; }
				}
				if (!kinds.includes('foreach') || ix.inLoop[bodyId]) { continue; }
				const loop = syntax.foreach(first);
				if (!loop) { continue; }
				const inside = ix.byBody.get(bodyIdFor(ix,first)) ?? [], head = inside[0];
				const operations = simpleBody(first);
				const conditional = !operations && inside.length === 1 && 'construct' in head ? ifShape(ix.branches.get(head.construct)!) : undefined;
				if (!operations?.length && !conditional) { continue; }
				const previous = entries[index - 1];
				const before = previous && 'from' in previous && adjacent(previous,from) ? syntax.simple(previous) : undefined;
				yield { kind:'foreach',method,bodyId,from,end:ix.pos.get(first.boundary)!+1,operations:conditional?[conditional]:operations!,...loop,
					...(before?.kind==='assign' && {before}) };
			}
			const result = flush(); if (result) { yield result; }
		}
	}
	return patterns();
}

function scopeOf(shape: PatternSpan, check: () => void) {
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

/** Query schemas are needed only for direct column-bearing operations, not arbitrary row reads. */
function queryMemberUses(shape: PatternSpan, facts: LocalValueFacts, check: () => void): LocalPathSpan[] {
	const observations = facts.method(shape.method).paths;
	const observed = (p: LocalPathSpan) => observations.get(p.at);
	if (shape.kind === 'assignmentRun') {
		const paths: LocalPathSpan[] = [];
		for (const op of shape.operations) {
			check();
			if (op.target.member && op.value.kind === 'path' && op.value.member && observed(op.target) && observed(op.value)) {
				paths.push(op.target,op.value);
			}
		}
		return paths;
	}
	if (shape.kind !== 'foreach' || shape.operations.length !== 1) { return []; }
	const iterator = observed(shape.iterator)?.key;
	const iteratorPath = (e: ExprSpan): e is LocalPathSpan => e.kind === 'path' && iterator !== undefined && observed(e)?.key === iterator;
	const column = (e: ExprSpan): e is LocalPathSpan => iteratorPath(e) && e.member !== undefined;
	// Only the structure/arity and previously proven local receiver are inspected here;
	// choosing a replacement method and checking its equivalence are still rule policy.
	function arrayArgument(op: OperationSpan): ExprSpan | undefined {
		if (op.kind === 'call' && op.expression.args.length === 1 && observed(op.expression.receiver)?.proof?.objectKind === 'array') {
			return op.expression.args[0];
		}
	}
	const [op] = shape.operations;
	if (op.kind === 'assign') { return column(op.target) && op.value.kind === 'literal' ? [op.target] : []; }
	if (op.kind === 'call') {
		const arg = arrayArgument(op); return arg && column(arg) ? [arg] : [];
	}
	if (op.otherwise || op.then.length !== 1) { return []; }
	const arg = arrayArgument(op.then[0]);
	if (!arg || !iteratorPath(arg) || arg.member) { return []; }
	const paths: LocalPathSpan[] = [];
	function condition(e: ExprSpan) {
		check();
		if (e.kind === 'and') { e.items.forEach(condition); }
		else if (e.kind === 'compare') {
			if (column(e.left) && e.right.kind === 'literal') { paths.push(e.left); }
			else if (column(e.right) && e.left.kind === 'literal') { paths.push(e.right); }
		}
	}
	condition(op.condition);
	return paths;
}

function projector(ix: FlowIndex, path: (p: LocalPathSpan) => BslLocalPath | undefined, check: () => void) {
	function expressions(items: readonly ExprSpan[]): BslLocalExpr[] | undefined {
		const values: BslLocalExpr[] = [];
		for (const item of items) { const value = expression(item); if (!value) { return; } values.push(value); }
		return values;
	}
	function expression(e: ExprSpan): BslLocalExpr | undefined {
		check();
		switch (e.kind) {
			case 'path': return path(e);
			case 'literal': return { kind: e.kind, scalarKind: e.scalarKind, text: e.text, ...(e.value !== undefined && { value: e.value }) };
			case 'call': {
				const receiver = path(e.receiver), args = expressions(e.args);
				return receiver && args && { kind:e.kind, receiver, name:e.name, arguments:args };
			}
			case 'constructor': {
				const args = expressions(e.args); return args && { kind:e.kind, name:e.name, objectKind:e.objectKind, arguments:args };
			}
			case 'compare': {
				const left = expression(e.left), right = expression(e.right); return left && right && { ...e, left, right };
			}
			case 'and': { const items = expressions(e.items); return items && { kind:e.kind, items }; }
			case 'not': { const value = expression(e.value); return value && { kind:e.kind, value }; }
		}
	}
	function simple(o: SimpleSpan) {
		const range = statementRange(ix,o.st);
		if (o.kind === 'assign') {
			const target = path(o.target), value = expression(o.value); return target && value && { kind:o.kind, range, target, value };
		}
		const e = expression(o.expression); return e?.kind === 'call' ? { kind:o.kind, range, expression:e } : undefined;
	}
	function many<T, R>(values: readonly T[], get: (value: T) => R | undefined): R[] | undefined {
		const output: R[] = [];
		for (const value of values) { check(); const f = get(value); if (f === undefined) { return; } output.push(f); }
		return output;
	}
	function conditional(o: IfSpan): BslSimpleIf | undefined {
		const condition = expression(o.condition), then = many(o.then,simple), otherwise = o.otherwise ? many(o.otherwise,simple) : undefined;
		if (condition && then && (!o.otherwise || otherwise)) { return { kind:'if',range:rangeFor(ix,o.from,o.end),condition,then,...(otherwise && {else:otherwise}) }; }
	}
	return { simple, conditional, many };
}

/** Shape and operation filters run before the shared proof index is even requested. */
export async function localPatterns(ix: FlowIndex, selection: BslLocalPatternsSelection, getFacts: () => LocalValueFacts,
	getQuery: (() => Promise<QueryAnalysisResult>) | undefined, check: () => void) {
	const records: BslLocalPatternFact[] = [], filter = selection.filter;
	let cachedFacts: LocalValueFacts | undefined;
	const matchesShape = (scope: ReturnType<typeof scopeOf>) =>
		(!filter?.operationKinds || filter.operationKinds.some(k => scope.kinds.has(k))) && (!filter?.methodNames || filter.methodNames.some(n => scope.names.has(n)));
	const matchesReceivers = (scope: ReturnType<typeof scopeOf>, proofPath: (p: LocalPathSpan) => BslLocalPath | undefined) =>
		!filter?.receiverKinds || scope.paths.some(span => {
			const kind = proofPath(span)?.proof?.objectKind; return kind !== undefined && filter.receiverKinds!.includes(kind);
		});
	for (const shape of scanShapes(ix,selection,check)) {
		check(); const scope = scopeOf(shape,check);
		if (!matchesShape(scope)) { continue; }
		const facts = cachedFacts ??= getFacts(), method = facts.method(shape.method);
		if (method.unsafe || shape.kind !== 'assignmentRun' && scope.paths.some(path => !method.paths.has(path.at))) { continue; }
		if (filter?.receiverKinds && !scope.paths.some(path => {
			const kind = method.paths.get(path.at)?.proof?.objectKind;
			return kind !== undefined && filter.receiverKinds!.includes(kind);
		})) { continue; }
		let schemas: Awaited<ReturnType<LocalValueFacts['getQuerySchemas']>> | undefined;
		if (getQuery && queryMemberUses(shape,facts,check).some(path => facts.needQuery(shape.method,path))) {
			check(); schemas = await facts.getQuerySchemas(getQuery); check();
		}
		let repeatedBody = shape.bodyId;
		if (shape.kind === 'assignmentRun' && ix.inLoop[repeatedBody]) {
			while (ix.bodies[repeatedBody].kind !== 'for' && ix.bodies[repeatedBody].kind !== 'while') {
				check(); repeatedBody = ix.bodies[repeatedBody].parentIndex!;
			}
		}
		const loopEntry = shape.kind === 'assignmentRun' && ix.inLoop[shape.bodyId] ? ix.pos.get(ix.bodies[repeatedBody].headerEnd)! : undefined;
		const path = (p: LocalPathSpan): BslLocalPath | undefined => {
			const fact = facts.read(shape.method,p,schemas);
			if (!fact?.proof || loopEntry === undefined) { return fact; }
			// A definition from before the enclosing loop is not a proof for its next iteration.
			const { proof, ...syntax } = fact;
			const freshHere = (key: string | undefined) => key !== undefined && Number(key.slice('allocation:'.length)) > loopEntry;
			return freshHere(proof.allocationKey) && (!proof.ownerKey || freshHere(proof.ownerKey)) ? fact : syntax;
		};
		const p = projector(ix,path,check);
		if (!matchesReceivers(scope,path)) { continue; }
		const base = { methodKey:methodKey(shape.method),methodName:shape.method.name.text,bodyId:shape.bodyId,range:rangeFor(ix,shape.from,shape.end) };
		if (shape.kind === 'assignmentRun') {
			let assignments: BslSimpleAssign[] = [], operations: typeof shape.operations = [];
			const flush = () => {
				if (assignments.length >= 2) {
					const part = scopeOf({...shape,operations},check);
					if (matchesShape(part) && matchesReceivers(part,path)) {
						const range = {start:assignments[0].range.start,end:assignments.at(-1)!.range.end};
						records.push({...base,kind:shape.kind,range,assignments});
					}
				}
				assignments = []; operations = [];
			};
			for (const o of shape.operations) {
				check(); const fact = p.simple(o);
				if (fact?.kind === 'assign') { assignments.push(fact); operations.push(o); }
				else { flush(); }
			}
			flush();
		} else if (shape.kind === 'if') {
			const operation = p.conditional(shape.operations[0]); if (operation) { records.push({ ...base,kind:shape.kind,operation }); }
		} else {
			const iterator = path(shape.iterator), collection = path(shape.collection);
			if (!iterator || !collection || iterator.bindingKey === collection.bindingKey) { continue; }
			const operations = p.many<OperationSpan,BslLocalOperation>(shape.operations,o => o.kind === 'if' ? p.conditional(o) : p.simple(o));
			if (!operations) { continue; }
			const writesIterator = (o: BslLocalOperation): boolean => o.kind === 'if' ? o.then.some(writesIterator) || !!o.else?.some(writesIterator)
				: o.kind === 'assign' ? !o.target.member && o.target.bindingKey === iterator.bindingKey : o.expression.receiver.bindingKey === iterator.bindingKey;
			if (operations.some(writesIterator)) { continue; }
			const before = shape.before && p.simple(shape.before);
			const participants = new Map(scope.paths.map(span => { const item = path(span)!; return [item.bindingKey,item.root]; }));
			const usesAfter = [...participants.values()].map(root => method.usesAfter(root,shape.end-1));
			records.push({ ...base,kind:shape.kind,iterator,collection,operations,usesAfter,...(before?.kind==='assign' && {before}) });
		}
	}
	const localNames: string[] = [];
	for (const body of ix.model.bodies) { check(); if ('name' in body) { localNames.push(body.name.text); } }
	records.sort((a,b) => a.range.start.line-b.range.start.line || a.range.start.character-b.range.start.character);
	return { records,localNames };
}
