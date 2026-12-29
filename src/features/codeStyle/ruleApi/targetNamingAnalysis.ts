import { isMainThread } from 'node:worker_threads';
import { collectMethodFacts, type MethodFactsResult } from '../analysis/bsl/methodDeclarations';
import { collectVariableNameFacts, type VariableNameParts } from '../analysis/bsl/assignmentFacts';
import type { GetVariableScopes } from '../analysis/bsl/assignmentScopes';
import { analyzeWords } from '../analysis/morphology/analyzeWords';
import type { BslAnalysisResult } from '../analysis/bsl/types';
import type { BslVariablesResult, BslVariablesSelection, WordsAnalysisResult } from '../contracts/bslNames';
import { freezeSnapshot } from '../core/freezeSnapshot';

function bad(): never { throw new TypeError('Некорректный запрос фактов именования BSL.'); }
export function normalizeWords(value: unknown): readonly string[] {
	if (!Array.isArray(value)) { return bad(); }
	const result: string[] = [];
	for (let i = 0; i < value.length; i++) {
		if (!Object.hasOwn(value, i) || typeof value[i] !== 'string') { return bad(); }
		result.push(value[i]);
	}
	return result;
}
export function requiresWorker(): boolean { return isMainThread; }
export async function targetWords(words: readonly string[], check: () => void): Promise<WordsAnalysisResult> {
	return freezeSnapshot({ status:'ready', records: words.length ? await analyzeWords(words, check) : [] });
}

export function targetNamingAnalysis(check: () => void, getScopes: GetVariableScopes) {
	let methods: MethodFactsResult | undefined;
	const parts: VariableNameParts = {};
	return {
		methods: (analysis: BslAnalysisResult) => methods ??= collectMethodFacts(analysis, check),
		variables: (analysis: BslAnalysisResult, selection: Required<BslVariablesSelection>): BslVariablesResult =>
			freezeSnapshot(collectVariableNameFacts(analysis, selection, check, getScopes, parts)),
	};
}
