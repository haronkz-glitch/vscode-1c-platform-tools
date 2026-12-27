import { tokenStructure } from './tokenStructure';
import type { BslBodyKind, BslCodeToken, BslModel } from './types';

export type Clause = { kind: BslBodyKind; start: number; content: number; end: number };
export const filled = new Set(['значениезаполнено', 'valueisfilled']);
export const each = new Set(['каждого', 'each']);
const earlyLoopExit = new Set(['прервать', 'break', 'продолжить', 'continue', 'перейти', 'goto']);

export function memberAccessIndex(model: BslModel, check: () => void) {
	const { bodies, codeTokens } = model;
	const { matching: close, directives } = tokenStructure(model, check);
	const groups = new Map<number, Clause[]>();
	const branches: Clause[][] = [];
	const names: string[] = [];
	const words = new Uint8Array(codeTokens.length);
	const nameAt = (index: number) => names[index] ??= codeTokens[index]?.text.toLowerCase();
	function wordAt(index: number) {
		const token = codeTokens[index];
		if (token?.kind !== 'word') { return false; }
		return (words[index] || (words[index] = /^[\p{L}_]/u.test(token.text) ? 1 : 2)) === 1;
	}

	for (const index of directives) {
		check();
		const directive = /^#\s*(\p{L}+)/u.exec(nameAt(index))?.[1];
		switch (directive) {
			case 'если': case 'if':
				branches.push([{ kind: 'if', start: index, content: index + 1, end: 0 }]);
				break;
			case 'иначеесли': case 'elsif': case 'иначе': case 'else': {
				const clauses = branches.at(-1);
				if (!clauses) { break; }
				clauses[clauses.length - 1].end = index;
				clauses.push({ kind: directive === 'else' || directive === 'иначе' ? 'else' : 'elsif',
					start: index, content: index + 1, end: 0 });
				break;
			}
			case 'конецесли': case 'endif': {
				const clauses = branches.pop();
				if (!clauses) { break; }
				clauses[clauses.length - 1].end = index;
				groups.set(clauses[0].start, clauses);
				break;
			}
		}
	}

	function boundaryIndex(token: BslCodeToken) {
		const index = token.codeIndex;
		if (codeTokens[index] !== token) { throw new Error('Граница блока отсутствует в токенах BSL.'); }
		return index;
	}

	let trackWrites = false;
	for (const body of bodies) {
		check();
		trackWrites ||= body.kind === 'for' || body.kind === 'while' || body.kind === 'try';
		const groupStart = boundaryIndex(bodies[body.constructIndex].headerStart);
		const clauses = groups.get(groupStart) ?? [];
		clauses.push({ kind: body.kind, start: boundaryIndex(body.headerStart),
			content: boundaryIndex(body.headerEnd) + 1, end: boundaryIndex(body.boundary) });
		groups.set(groupStart, clauses);
	}

	const writes: { position: number; name?: string }[] = [], exits: { position: number }[] = [];
	if (trackWrites) {
		for (let index = 0; index < codeTokens.length; index++) {
			check();
			if (!wordAt(index)) { continue; }
			if (codeTokens[index].keyword === 'for' && each.has(nameAt(index + 1)) && wordAt(index + 2)) {
				writes.push({ position: index, name: nameAt(index + 2) });
			}
			const previous = codeTokens[index - 1]?.text, next = codeTokens[index + 1]?.text, name = nameAt(index);
			if (next === '=' && previous !== '.' || (previous === '(' || previous === ',') && (next === ')' || next === ',')) {
				writes.push({ position: index, name });
			}
			if (next === '(' && !filled.has(name)) { writes.push({ position: index }); }
			if (earlyLoopExit.has(name) && previous !== '.') { exits.push({ position: index }); }
		}
	}
	return { model, groups, close, writes, exits, nameAt, wordAt };
}

export type MemberAccessIndex = ReturnType<typeof memberAccessIndex>;
