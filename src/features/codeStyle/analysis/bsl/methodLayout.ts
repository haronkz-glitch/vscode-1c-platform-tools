import type { BslCommentRow, BslMethodLayout } from '../../contracts/bslLayout';
import type { BslModel, BslToken } from './types';

export function commentPositions(model: BslModel, check: () => void) {
	const comments = new Map<number, BslToken>();
	for (const token of model.tokens) {
		check();
		if (token.kind === 'comment') { comments.set(token.range.start.line, token); }
	}
	return comments;
}

type Comments = ReadonlyMap<number, BslToken>;

function readComment({ codeTokens, lines }: BslModel, comments: Comments, start: number, check: () => void) {
	if (codeTokens[start - 1]?.keyword === 'async') { start--; }
	let line = codeTokens[start].range.start.line;
	let index = start - 1;
	const annotationAbove = () => codeTokens[index]?.kind === 'annotation' && codeTokens[index].range.start.line === line - 1;
	while (annotationAbove()) {
		check();
		line--;
		index--;
	}
	const rows: BslCommentRow[] = [];
	for (let token = comments.get(line - 1); token; token = comments.get(line - 1)) {
		check();
		const { text, range } = token;
		if (lines[line - 1].slice(0, range.start.character).trim()) { break; }
		const content = text.slice(2).trimStart();
		const indent = text.length - 2 - content.length;
		const character = range.start.character + 2 + indent;
		rows.push({ text: content.trimEnd(), indent, range: { start: { line: line - 1, character }, end: range.end } });
		line--;
	}
	return rows.length ? { rows: rows.reverse(), misplaced: annotationAbove() } : undefined;
}

function updateRegions(token: BslToken, regions: string[]) {
	if (token.kind !== 'preprocessor') { return; }
	const directive = /^#\s*([\p{L}\p{M}\p{N}_]+)(?:\s+([\p{L}\p{M}\p{N}_]+))?/u.exec(token.text);
	switch (directive?.[1].toLowerCase()) {
		case 'область': case 'region': regions.push(directive[2] ?? ''); break;
		case 'конецобласти': case 'endregion': regions.pop(); break;
	}
}

export function methodLayout(model: BslModel, comments: Comments, check: () => void): BslMethodLayout[] {
	const { codeTokens: tokens, bodies, nonBlankPrefix } = model;
	const regions: string[] = [], records: BslMethodLayout[] = [];
	let index = 0;
	for (const body of bodies) {
		check();
		if (!('name' in body)) { continue; }
		while (tokens[index] !== body.headerStart) {
			check();
			updateRegions(tokens[index++], regions);
		}
		const comment = readComment(model, comments, index, check);
		const parameters: string[] = [];
		let depth = 0, expectName = true;
		for (index++; tokens[index] !== body.headerEnd; index++) {
			check();
			const token = tokens[index];
			if (token.kind === 'symbol') {
				if (token.text === '(' || token.text === '[') { depth++; }
				if (token.text === ')' || token.text === ']') { depth--; }
				if (depth === 1 && token.text === ',') { expectName = true; }
			} else if (depth === 1 && expectName && token.kind === 'word' && !/^(?:знач|val)$/iu.test(token.text)) {
				parameters.push(token.text);
				expectName = false;
			}
		}
		const start = body.headerEnd.range.end.line, end = body.boundary.range.start.line;
		const nonBlankLines = start === end
			? Number(body.inlineStart || body.inlineEnd)
			: nonBlankPrefix[end] - nonBlankPrefix[start + 1] + Number(body.inlineStart) + Number(body.inlineEnd);
		records.push({
			kind: body.kind, name: body.name.text, nameRange: body.name.range, exported: body.headerEnd.keyword === 'export',
			regions: [...regions], parameters, nonBlankLines, ...(comment && { comment }),
		});
	}
	return records;
}
