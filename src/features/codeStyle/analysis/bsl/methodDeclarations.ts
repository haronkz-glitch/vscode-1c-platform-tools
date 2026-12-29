import type { MethodDeclarationFact, MethodRegion } from '../../contracts/bslNames';
import type { BslAnalysisResult, BslBody, BslToken } from './types';
import { firstIdentifierWord } from './identifierWords';

type MethodFact = MethodDeclarationFact & { hasLocalNameLiteral: boolean };
export type MethodFactsResult =
	| { readonly status: 'ready'; readonly byBody: ReadonlyMap<number, MethodDeclarationFact> }
	| Extract<BslAnalysisResult, { status: 'skipped' }>;

const standardRegions = new Map<string, MethodRegion>([
	['программныйинтерфейс', 'public'], ['public', 'public'], ['interface', 'public'],
	['служебныйпрограммныйинтерфейс', 'internal'], ['internal', 'internal'],
	['служебныепроцедурыифункции', 'private'], ['private', 'private'], ['internalproceduresandfunctions', 'private'],
]);
type MethodBody = Extract<BslBody, { kind: 'procedure' | 'function' }>;

export function collectMethodFacts(analysis: BslAnalysisResult, checkCancellation: () => void): MethodFactsResult {
	checkCancellation();
	if (analysis.status === 'skipped') { return analysis; }

	const headers = new Map<BslToken, MethodBody>();
	for (const body of analysis.model.bodies) {
		checkCancellation();
		if (body.parentIndex === null && (body.kind === 'procedure' || body.kind === 'function')) {
			headers.set(body.headerStart, body);
		}
	}

	const regions: MethodRegion[] = [];
	const localNames = new Set<string>();
	const byBody = new Map<number, MethodFact>();
	let conditionalDepth = 0;
	let annotations = false;
	let currentMethod: MethodBody | undefined;

	for (const token of analysis.model.codeTokens) {
		checkCancellation();
		if (token.kind === 'string') {
			const localName = /^"([\p{L}_][\p{L}\p{M}\p{N}_]*)"$/u.exec(token.text)?.[1];
			if (localName) { localNames.add(localName.toLowerCase()); }
		}
		if (currentMethod) {
			if (token === currentMethod.boundary) { currentMethod = undefined; }
			continue;
		}

		currentMethod = headers.get(token);
		if (currentMethod) {
			byBody.set(currentMethod.constructIndex, {
				region: regions.at(-1) ?? 'other',
				conditional: conditionalDepth > 0,
				hasAnnotations: annotations,
				hasLocalNameLiteral: false,
				firstWord: firstIdentifierWord(currentMethod.name.text),
			});
			annotations = false;
			continue;
		}
		if (token.kind === 'annotation') { annotations = true; }
		if (token.kind !== 'preprocessor') { continue; }

		const directive = /^#\s*([\p{L}\p{M}\p{N}_]+)/u.exec(token.text)?.[1].toLowerCase();
		switch (directive) {
			case 'если': case 'if': conditionalDepth++; break;
			case 'конецесли': case 'endif': conditionalDepth--; break;
			case 'область': case 'region': {
				const name = /^#\s*(?:область|region)\s+([\p{L}_][\p{L}\p{M}\p{N}_]*)\s*(?:\/\/.*)?$/iu.exec(token.text)?.[1];
				if (!name || conditionalDepth > 0) { return { status: 'skipped', reason: 'ambiguous-structure' }; }
				regions.push(standardRegions.get(name.toLowerCase()) ?? regions.at(-1) ?? 'other');
				break;
			}
			case 'конецобласти': case 'endregion':
				if (!/^#\s*(?:конецобласти|endregion)\s*(?:\/\/.*)?$/iu.test(token.text)
					|| conditionalDepth > 0 || !regions.length) {
					return { status: 'skipped', reason: 'ambiguous-structure' };
				}
				regions.pop();
				break;
		}
	}
	if (regions.length || conditionalDepth) { return { status: 'skipped', reason: 'ambiguous-structure' }; }
	for (const method of headers.values()) {
		checkCancellation();
		byBody.get(method.constructIndex)!.hasLocalNameLiteral = localNames.has(method.name.text.toLowerCase());
	}
	return { status: 'ready', byBody };
}
