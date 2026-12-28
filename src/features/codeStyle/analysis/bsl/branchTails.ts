import type { BslBranchTailFact } from '../../contracts/bslFlow';
import { methodKey, type FlowIndex } from './flowIndex';
import { bodyIdFor, lower, rangeFor } from './localValueFacts';
import type { FlowStatement } from './statementLayout';
import type { BslCodeBody } from './types';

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

function commonTail(ix: FlowIndex, branches: readonly BslCodeBody[], check: () => void) {
	const entries = branches.map(branch => {
		check();
		return ix.byBody.get(bodyIdFor(ix, branch)) ?? [];
	});
	// Keep child constructs in place so that a match cannot cross one.
	function statement(branch: number, offset: number) {
		check();
		const entry = entries[branch].at(-1 - offset);
		return entry && 'from' in entry ? entry : undefined;
	}
	function matches(offset: number): boolean {
		const first = statement(0, offset);
		if (!first) { return false; }
		for (let i = 1; i < entries.length; i++) {
			const other = statement(i, offset);
			if (!other || !sameStatement(ix, first, other, check)) { return false; }
		}
		return true;
	}
	let operatorCount = 0;
	while (matches(operatorCount)) { operatorCount++; }
	if (!operatorCount) { return; }
	const branchRanges = entries.map((_, i) =>
		rangeFor(ix, statement(i, operatorCount - 1)!.from, statement(i, 0)!.end));
	return { operatorCount, branchRanges };
}

export function branchTails(ix: FlowIndex, check: () => void): BslBranchTailFact[] {
	check();
	const { ts, bodies } = ix;
	// Prefix counts cover nested exits and barriers without walking each subtree again.
	const exits = new Uint32Array(ts.length + 1), barriers = new Uint32Array(ts.length + 1);
	for (let i = 0; i < ts.length; i++) {
		check();
		const t = ts[i];
		const exit = t.kind === 'word' && ix.startStatement.has(i)
			&& /^(?:возврат|return|прервать|break|продолжить|continue|вызватьисключение|raise)$/iu.test(t.text);
		const barrier = t.kind === 'preprocessor' || t.kind === 'annotation'
			|| (t.kind === 'word' && ts[i - 1]?.text !== '.' && /^(?:перем|var)$/iu.test(t.text));
		exits[i + 1] = exits[i] + Number(exit);
		barriers[i + 1] = barriers[i] + Number(barrier);
	}

	const result: BslBranchTailFact[] = [];
	for (const [id, first] of bodies.entries()) {
		check();
		if (first.kind !== 'if' || !ix.usable(ix.owners[id])) { continue; }
		const branches = ix.branches.get(first.constructIndex), last = branches?.at(-1);
		if (!branches || branches[0] !== first || last?.kind !== 'else') { continue; }
		if (branches.some((branch, i) => {
			check();
			return branch.parentIndex !== first.parentIndex || (i > 0 && i < branches.length - 1 && branch.kind !== 'elsif');
		})) { continue; }
		const from = first.headerStart.codeIndex, end = last.boundary.codeIndex + 1;
		if (barriers[end] !== barriers[from]) { continue; }
		const tail = commonTail(ix, branches, check);
		if (tail) {
			result.push({ methodKey: methodKey(ix.owners[id]), keywordRange: first.headerStart.range,
				...tail, hasExplicitExit: exits[end] !== exits[from] });
		}
	}
	return result;
}
