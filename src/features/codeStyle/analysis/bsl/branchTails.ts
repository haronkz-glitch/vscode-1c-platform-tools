import type { BslBranchTailFact } from '../../contracts/bslFlow';
import { methodKey, type FlowIndex } from './flowIndex';
import { lower, rangeFor } from './localValueFacts';
import type { FlowStatement } from './statementLayout';

function sameStatement(ix: FlowIndex, a: FlowStatement, b: FlowStatement, check: () => void): boolean {
	if (a.end - a.from !== b.end - b.from) { return false; }
	for (let i = a.from, j = b.from; i < a.end; i++, j++) {
		check();
		const left = ix.ts[i], right = ix.ts[j];
		if (left.kind !== right.kind) { return false; }
		if (left.kind === 'word' ? lower(left.text) !== lower(right.text) : left.text !== right.text) { return false; }
	}
	return true;
}

function commonTail(ix: FlowIndex, branches: readonly number[], check: () => void) {
	const first = ix.byBody.get(branches[0]);
	// Keep child constructs in place so that a match cannot cross one.
	function statement(entries: typeof first, offset: number) {
		check();
		const entry = entries?.at(-1 - offset);
		return entry && 'from' in entry ? entry : undefined;
	}
	let reference = statement(first, 0);
	if (!reference) { return; }
	const second = ix.byBody.get(branches[1]);
	function group(index: number) {
		return index === 0 ? first : index === 1 ? second : ix.byBody.get(branches[index]);
	}
	function matches(left: FlowStatement, offset: number): boolean {
		for (let i = 1; i < branches.length; i++) {
			const other = statement(group(i), offset);
			if (!other || !sameStatement(ix, left, other, check)) { return false; }
		}
		return true;
	}
	let operatorCount = 0;
	while (reference && matches(reference, operatorCount)) {
		operatorCount++;
		reference = statement(first, operatorCount);
	}
	if (!operatorCount) { return; }
	const branchRanges = branches.map((_, i) => {
		const entries = group(i);
		return rangeFor(ix, statement(entries, operatorCount - 1)!.from, statement(entries, 0)!.end);
	});
	return { operatorCount, branchRanges };
}

export function branchTails(ix: FlowIndex, check: () => void): BslBranchTailFact[] {
	check();
	const { ts, bodies, layout: { statements } } = ix;
	// Starts increase, but nested intervals may end earlier. Leave each cursor on the first match.
	let token = 0, statement = 0;
	function hasBarrier(from: number, end: number): boolean {
		for (token = Math.max(token, from); token < end; token++) {
			check();
			const t = ts[token];
			if (t.kind === 'preprocessor' || t.kind === 'annotation'
				|| (t.kind === 'word' && ts[token - 1]?.text !== '.' && /^(?:перем|var)$/iu.test(t.text))) { return true; }
		}
		return false;
	}
	function hasExit(from: number, end: number): boolean {
		for (; statement < statements.length; statement++) {
			check();
			const start = statements[statement].from;
			if (start >= end) { break; }
			if (start < from) { continue; }
			const t = ts[start];
			if (t.kind === 'word' && /^(?:возврат|return|прервать|break|продолжить|continue|вызватьисключение|raise)$/iu.test(t.text)) { return true; }
		}
		return false;
	}

	const result: BslBranchTailFact[] = [];
	for (const [id, first] of bodies.entries()) {
		check();
		if (first.kind !== 'if' || !ix.usable(ix.owners[id])) { continue; }
		const branches = ix.branches.get(first.constructIndex);
		if (!branches || branches[0] !== id) { continue; }
		const last = bodies[branches.at(-1)!];
		if (last.kind !== 'else' || branches.some((bodyId, i) => {
			check();
			const branch = bodies[bodyId];
			return branch.parentIndex !== first.parentIndex || (i > 0 && i < branches.length - 1 && branch.kind !== 'elsif');
		})) { continue; }
		const from = first.headerStart.codeIndex, end = last.boundary.codeIndex + 1;
		if (hasBarrier(from, end)) { continue; }
		const tail = commonTail(ix, branches, check);
		if (tail) {
			result.push({ methodKey: methodKey(ix.owners[id]), keywordRange: first.headerStart.range,
				...tail, hasExplicitExit: hasExit(from, end) });
		}
	}
	return result;
}
