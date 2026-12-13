import { analyzeQuerySemantics } from '../analysis/sdbl/analyzeQuerySemantics';
import { QUERY_SEMANTIC_FACTS, type QuerySemanticAnalysisResult, type QuerySemanticFact, type QuerySemanticOptions } from '../analysis/sdbl/semanticTypes';
import { combineQueryFacts, withoutNameProblems } from '../analysis/sdbl/combineQueryFacts';
import type { QueryDirectBindings } from '../analysis/sdbl/resolution/resolveQueryFields';
import type { QueryAnalysisResult } from '../analysis/sdbl/syntax/types';
import { queryNamesSchema, queryReadKey, restoreQuerySchemaTypes } from '../core/requests/querySourceProjection';
import { freezeSnapshot } from '../core/freezeSnapshot';
import { isStaleSource } from '../core/sourceError';
import type { QueryTableRead, RequestSource, SourceRequest, SourceValue } from '../core/requests/targetData';
import type { MetadataResolvedTypeResult } from '../contracts/metadata';

export function targetQuerySemantics(token: { readonly isCancellationRequested: boolean }, source: RequestSource) {
	type Analysis = { readonly facts?: readonly QuerySemanticFact[]; readonly reads: Set<string>; readonly result: Promise<QuerySemanticAnalysisResult> };
	const analyses = new Map<string, Analysis>();
	const data = new Map<string, Promise<SourceValue>>();
	const fullTables = new Set<string>();
	const directBindings: QueryDirectBindings = new WeakMap();
	function remember(key: string, analysis: Analysis) {
		analyses.set(key, analysis);
		analysis.result.catch(error => { if (!isStaleSource(error)) { analyses.delete(key); } });
	}
	function analyze(ruleId: string, syntax: () => Promise<QueryAnalysisResult>, request: 'full' | 'base' | readonly QuerySemanticFact[]): Analysis {
		const facts = typeof request === 'string' ? undefined : request;
		const key = typeof request === 'string' ? request : request.join(',');
		const full = request === 'full';
		let pending = analyses.get(key);
		if (!pending) {
			const reads = new Set<string>();
			const read = (req: Extract<SourceRequest, { kind: 'readQueryTable' | 'readQueryType' }>) => {
				const readKey = queryReadKey(req);
				reads.add(readKey);
				const cacheKey = req.kind === 'readQueryTable' ? `${readKey}:${req.full ? 'full' : 'names'}` : readKey;
				let result = data.get(cacheKey);
				if (result) { return result; }
				if (req.kind === 'readQueryTable' && !req.full && fullTables.has(readKey)) {
					result = data.get(`${readKey}:full`)?.then(value => {
						const { schema } = value as QueryTableRead;
						return { schema: schema && freezeSnapshot(queryNamesSchema(schema)) };
					});
				}
				if (req.kind === 'readQueryTable' && req.full) {
					result = data.get(`${readKey}:names`)?.then(async value => {
						const { schema } = value as QueryTableRead;
						if (!schema) { return value; }
						const { types } = await source(ruleId, { ...req, typesOnly: true }) as QueryTableRead;
						if (!types) { throw new Error('Host не подтвердил объявленные типы прочитанной схемы.'); }
						return { schema: freezeSnapshot(restoreQuerySchemaTypes(schema, types)) };
					});
				}
				if (!result) { result = source(ruleId, req).then(freezeSnapshot); }
				data.set(cacheKey, result);
				result.then(() => {
					if (req.kind === 'readQueryTable' && req.full) { fullTables.add(readKey); }
				}, error => { if (!isStaleSource(error)) { data.delete(cacheKey); } });
				return result;
			};
			const result = syntax().then(model => {
				if (key === 'base') { return analyzeQuerySemantics(model, token); }
				const table = async (name: readonly string[]) => (await read({ kind: 'readQueryTable', name, ...(full && { full: true }) }) as QueryTableRead).schema;
				const type = async (schema: NonNullable<QueryTableRead['schema']>, field: NonNullable<QueryTableRead['schema']>['fields'][number]) => {
					if (!schema.owner) { return undefined; }
					const value = await read({ kind: 'readQueryType', table: schema.name, field: field.name }) as MetadataResolvedTypeResult;
					return value.status === 'ready' ? value.type : undefined;
				};
				return full ? analyzeQuerySemantics(model, token, table, type, undefined, directBindings) :
					analyzeQuerySemantics(model, token, table, type, facts ?? [], directBindings);
			});
			pending = { facts, reads, result };
			remember(key, pending);
			if (facts && facts.length > 1 && facts[0] === 'nameProblems') {
				const rest = facts.slice(1);
				const narrow = rest.join(',');
				result.then(value => {
					if (value.status === 'ready' && !analyses.has(narrow)) {
						let projection: Promise<QuerySemanticAnalysisResult> | undefined;
						analyses.set(narrow, { facts: rest, reads,
							get result() { return projection ??= Promise.resolve(withoutNameProblems(value)); } });
					}
				}, () => undefined);
			}
		}
		return pending;
	}

	async function collect(pending: Analysis, dependencies: Set<string>): Promise<QuerySemanticAnalysisResult> {
		const result = await pending.result;
		for (const read of pending.reads) { dependencies.add(read); }
		return result;
	}
	return async function semantics(ruleId: string, syntax: () => Promise<QueryAnalysisResult>, dependencies: Set<string>,
		options?: QuerySemanticOptions): Promise<QuerySemanticAnalysisResult> {
		const keys = options === undefined ? [] : Object.keys(options);
		const full = options !== undefined && 'metadata' in options && options.metadata === true;
		const requested = options !== undefined && 'facts' in options ? options.facts : undefined;
		if (options !== undefined && (keys.length !== 1 || !full && (!Array.isArray(requested) ||
			!Array.from(requested).every(name => QUERY_SEMANTIC_FACTS.includes(name))))) {
			throw new Error('Некорректный набор фактов семантики запроса.');
		}
		const facts = requested ? QUERY_SEMANTIC_FACTS.filter(fact => requested.includes(fact)) : [];
		if (full) { return collect(analyze(ruleId, syntax, 'full'), dependencies); }
		if (facts.length <= 1) { return collect(analyze(ruleId, syntax, facts.length ? facts : 'base'), dependencies); }
		const key = facts.join(',');
		let pending = analyses.get(key);
		if (!pending) {
			const chosen = new Map<QuerySemanticFact, Analysis>();
			const existing = [...analyses.values()].filter(entry => entry.facts?.every(fact => facts.includes(fact)))
				.sort((a, b) => (b.facts?.length ?? 0) - (a.facts?.length ?? 0));
			for (const entry of existing) {
				for (const fact of entry.facts ?? []) { if (!chosen.has(fact)) { chosen.set(fact, entry); } }
			}
			if (!chosen.size) { return collect(analyze(ruleId, syntax, facts), dependencies); }
			const missing = facts.filter(fact => !chosen.has(fact));
			if (missing.length) {
				const additional = analyze(ruleId, syntax, missing);
				for (const fact of missing) { chosen.set(fact, additional); }
			}
			const reads = new Set<string>();
			const result = Promise.all([...chosen].map(async ([fact, entry]) => [fact, await collect(entry, reads)] as const))
				.then(results => combineQueryFacts(new Map(results)));
			pending = { facts, reads, result };
			remember(key, pending);
		}
		return collect(pending, dependencies);
	};
}
