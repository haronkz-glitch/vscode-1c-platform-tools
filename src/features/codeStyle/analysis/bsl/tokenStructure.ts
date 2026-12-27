import { createWeakCache } from '../../cache/cache';
import type { PositionDto } from '../../contracts/diagnostics';
import type { BslModel, BslToken } from './types';

function buildTokenStructure(model: BslModel, check: () => void) {
	const { codeTokens } = model;
	const closing = new Map<number, number>();
	let matching: Map<number, number> | undefined, withinStatement: Map<number, number> | undefined;
	const directives: number[] = [], stack: number[] = [];
	let reset = -1;
	for (let i = 0; i < codeTokens.length; i++) {
		check();
		const token = codeTokens[i];
		if (token.kind === 'preprocessor') { directives.push(i); }
		const text = token.text;
		if (text === '(' || text === '[') { stack.push(i); }
		else if (text === ')' || text === ']') {
			const open = stack.pop();
			if (open === undefined) { reset = i; continue; }
			const sameKind = (codeTokens[open].text === '(') === (text === ')');
			const valid = sameKind && open > reset;
			// Well-formed tokens use one map. A mismatch and a fence exclude different pairs.
			if (!sameKind) { matching ??= new Map(closing); }
			if (!valid) { withinStatement ??= new Map(closing); reset = i; }
			closing.set(open, i);
			if (sameKind) { matching?.set(open, i); }
			if (valid) { withinStatement?.set(open, i); }
		} else if ((stack.at(-1) ?? -1) > reset && (text === ';' || token.kind === 'preprocessor' ||
			token.kind === 'annotation' || token.keyword?.startsWith('end'))) { reset = i; }
	}
	return { closing, matching: matching ?? closing, withinStatement: withinStatement ?? closing, directives,
		complete: reset === -1 && stack.length === 0 };
}

const structures = createWeakCache<BslModel, ReturnType<typeof buildTokenStructure>>();

export function tokenStructure(model: BslModel, check: () => void) {
	check();
	return structures.getOrCompute(model, () => buildTokenStructure(model, check));
}

export function codeTokenAt(tokens: readonly BslToken[], position: PositionDto): number | undefined {
	let low = 0, high = tokens.length;
	while (low < high) {
		const middle = Math.floor((low + high) / 2);
		const start = tokens[middle].range.start;
		const order = start.line - position.line || start.character - position.character;
		if (order === 0) { return middle; }
		if (order < 0) { low = middle + 1; }
		else { high = middle; }
	}
	return undefined;
}
