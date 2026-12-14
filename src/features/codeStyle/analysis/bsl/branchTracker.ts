import { createWeakCache } from '../../cache/cache';
import type { BslToken } from './types';

type Masks = readonly [yes: number, no: number];
type ResolveFlag = (lowerName: string) => Masks | undefined;

function lexDirective(directive: BslToken): readonly string[] {
	const text = directive.text;
	const comment = text.indexOf('//');
	return (comment < 0 ? text : text.slice(0, comment)).toLowerCase().match(/[\p{L}\p{M}\p{N}_]+|\S/gu) ?? [];
}

const directives = createWeakCache(lexDirective);

function condition(tokens: readonly string[], unknown: Masks, resolveFlag: ResolveFlag): Masks {
	const end = tokens.at(-1);
	if (end !== 'тогда' && end !== 'then') { return unknown; }
	const values: Masks[] = [];
	const operators: ('(' | 'not' | 'and' | 'or')[] = [];
	function apply() {
		const operator = operators.pop();
		const [yes, no] = values.pop()!;
		if (operator === 'not') { values.push([no, yes]); return; }
		const [leftYes, leftNo] = values.pop()!;
		values.push(operator === 'and' ? [leftYes & yes, leftNo | no] : [leftYes | yes, leftNo & no]);
	}

	let expectTerm = true;
	for (let i = 2; i < tokens.length - 1; i++) {
		const token = tokens[i];
		if (expectTerm) {
			if (token === '(') { operators.push('('); continue; }
			if (token === 'не' || token === 'not') { operators.push('not'); continue; }
			if (!/^[\p{L}_]/u.test(token) || /^(и|and|или|or|тогда|then)$/.test(token)) { return unknown; }
			values.push(resolveFlag(token) ?? unknown);
			expectTerm = false;
		} else {
			const and = token === 'и' || token === 'and';
			while (operators.length && operators.at(-1) !== '(' && !(and && operators.at(-1) === 'or')) { apply(); }
			if (token === ')') {
				if (operators.pop() !== '(') { return unknown; }
				continue;
			}
			if (!and && token !== 'или' && token !== 'or') { return unknown; }
			operators.push(and ? 'and' : 'or');
			expectTerm = true;
		}
	}
	if (expectTerm) { return unknown; }
	while (operators.length) {
		if (operators.at(-1) === '(') { return unknown; }
		apply();
	}
	return values[0];
}

export function createBranchTracker(all: number, resolveFlag: ResolveFlag): (directive: BslToken) => number {
	const stack: { outer: number; remaining: number }[] = [];
	const unknown: Masks = [all, all];
	let active = all;
	return directive => {
		const tokens = directive.kind === 'preprocessor' && Object.isFrozen(directive)
			? directives.getOrCompute(directive) : lexDirective(directive);
		switch (tokens[1]) {
			case 'если': case 'if':
				stack.push({ outer: active, remaining: active });
				break;
			case 'иначеесли': case 'elsif': break;
			case 'иначе': case 'else': return active = stack.at(-1)!.remaining;
			case 'конецесли': case 'endif': return active = stack.pop()!.outer;
			default: return active;
		}
		const frame = stack.at(-1)!;
		const [yes, no] = condition(tokens, unknown, resolveFlag);
		active = frame.remaining & yes;
		frame.remaining &= no;
		return active;
	};
}
