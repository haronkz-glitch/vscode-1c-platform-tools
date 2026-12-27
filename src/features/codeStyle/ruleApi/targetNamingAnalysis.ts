import { isMainThread } from 'node:worker_threads';
import { collectMethodFacts } from '../analysis/bsl/methodDeclarations';
import { collectVariableNameFacts } from '../analysis/bsl/assignmentFacts';
import type { GetVariableScopes } from '../analysis/bsl/assignmentScopes';
import { analyzeWords } from '../analysis/morphology/analyzeWords';
import type { BslAnalysisResult } from '../analysis/bsl/types';
import type { BslNamesResult, BslNamesSelection, MethodRegion, WordsAnalysisResult } from '../contracts/bslNames';
import { freezeSnapshot } from '../core/freezeSnapshot';

const kinds = ['procedure', 'function'] as const;
const regions: readonly MethodRegion[] = ['public', 'internal', 'private', 'other'];
function bad(): never { throw new TypeError('Некорректный запрос фактов именования BSL.'); }
function strings<T extends string>(value: unknown, allowed?: readonly T[]): readonly T[] {
	if (!Array.isArray(value)) { return bad(); }
	const result: T[] = [];
	for (let i = 0; i < value.length; i++) {
		if (!Object.hasOwn(value, i) || typeof value[i] !== 'string' || (allowed && !allowed.includes(value[i]))) { return bad(); }
		result.push(value[i]);
	}
	return result;
}
export function normalizeBslNamesSelection(input: unknown): BslNamesSelection {
	if (!input || typeof input !== 'object' || Array.isArray(input)) { return bad(); }
	const value = input as Record<string, unknown>;
	const own = (key: string) => Object.hasOwn(value, key);
	if (!own('section')) { return bad(); }
	const keys = Reflect.ownKeys(value);
	if (value.section === 'methods') {
		if (keys.some(k => !['section', 'kinds', 'regions', 'exported'].includes(k as string))) { return bad(); }
		if (own('exported') && typeof value.exported !== 'boolean') { return bad(); }
		return { section:'methods',
			...(own('kinds') ? { kinds: strings(value.kinds, kinds) } : {}),
			...(own('regions') ? { regions: strings(value.regions, regions) } : {}),
			...(own('exported') ? { exported: value.exported as boolean } : {}) };
	}
	if (value.section === 'variables' && own('names') && own('rhs') &&
		typeof value.names === 'boolean' && typeof value.rhs === 'boolean' &&
		keys.every(k => ['section','names','rhs'].includes(k as string))) {
		return { section:'variables', names:value.names, rhs:value.rhs };
	}
	return bad();
}
export const normalizeWords = (input: unknown): readonly string[] => strings(input);
export function emptyNames(selection: BslNamesSelection): BslNamesResult | undefined {
	if (selection.section === 'methods' && (selection.kinds?.length === 0 || selection.regions?.length === 0)) {
		return freezeSnapshot({ status:'ready', section:'methods', records:[] });
	}
	if (selection.section === 'variables' && !selection.names && !selection.rhs) {
		return freezeSnapshot({ status:'ready', section:'variables', declarations:[], assignments:[] });
	}
}
export function requiresWorker(): boolean { return isMainThread; }
export async function targetWords(words: readonly string[], check: () => void): Promise<WordsAnalysisResult> {
	return freezeSnapshot({ status:'ready', records: words.length ? await analyzeWords(words, check) : [] });
}

/** Lazily held, target-local neutral projections. Calls must go through the worker guard in targetRunner. */
export function targetNamingAnalysis(check: () => void, getScopes: GetVariableScopes) {
	let methods: ReturnType<typeof collectMethodFacts> | undefined;
	let variableResults: Map<number, ReturnType<typeof collectVariableNameFacts>> | undefined;
	return (analysis: BslAnalysisResult, selection: BslNamesSelection): BslNamesResult => {
		check();
		if (selection.section === 'methods') {
			methods ??= collectMethodFacts(analysis, {}, check);
			if (methods.status === 'skipped') { return freezeSnapshot({ ...methods, section: 'methods' }); }
			const records = methods.records.filter(f => {
				check();
				return (!selection.kinds || selection.kinds.includes(f.kind)) &&
					(!selection.regions || selection.regions.includes(f.region)) &&
					(selection.exported === undefined || selection.exported === f.exported);
			});
			return freezeSnapshot({ status:'ready', section:'methods', records });
		}
		const key = Number(selection.names) | (Number(selection.rhs) << 1);
		variableResults ??= new Map();
		let result = variableResults.get(key);
		if (!result) {
			const full = variableResults.get(3);
			if (full?.status === 'ready') {
				result = { status:'ready', declarations:selection.names ? full.declarations : [],
					assignments:selection.rhs ? full.assignments : full.assignments.map(({ rhsForm: _form, nameWords: _words, ...rest }) => {
						check(); return rest;
					}) };
			} else { result = collectVariableNameFacts(analysis, selection, check, getScopes); }
			variableResults.set(key, result);
		}
		return freezeSnapshot({ ...result, section:'variables' });
	};
}
