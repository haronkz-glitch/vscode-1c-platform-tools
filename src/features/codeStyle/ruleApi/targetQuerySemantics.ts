import type { QueryTypeInput, ReadQueryFieldType } from '../analysis/sdbl/queryMetadata';
import type { ReadQuerySchema } from '../analysis/sdbl/queryTableSchema';
import { KnownBatch } from '../core/requests/knownBatch';
import { analyzeQuerySemantics } from '../analysis/sdbl/analyzeQuerySemantics';
import { QUERY_SEMANTIC_FACTS, type QuerySemanticAnalysisResult, type QuerySemanticFact, type QuerySemanticOptions } from '../analysis/sdbl/semanticTypes';
import { combineQueryFacts, withoutNameProblems } from '../analysis/sdbl/combineQueryFacts';
import type { QueryDirectBindings } from '../analysis/sdbl/resolution/resolveQueryFields';
import type { QueryAnalysisResult } from '../analysis/sdbl/syntax/types';
import { queryNamesSchema, queryReadKey, restoreQuerySchemaTypes, type QuerySourceRequest } from '../core/requests/querySourceProjection';
import { freezeSnapshot } from '../core/freezeSnapshot';
import { createCache, createSourceCache } from '../cache/cache';
import type { QueryTableRead, RequestSource, SourceValue } from '../core/requests/targetData';
import type { MetadataResolvedTypeResult } from '../contracts/metadata';

function typeRequest({ schema, field }: QueryTypeInput) {
	return { kind: 'readQueryType', table: schema.name, field: field.name } as const;
}

export function targetQuerySemantics(token: { readonly isCancellationRequested: boolean }, source: RequestSource) {
	type Request = 'full' | 'base' | readonly QuerySemanticFact[];
	type Analysis = { readonly facts?: readonly QuerySemanticFact[]; readonly reads: Set<string>; readonly result: Promise<QuerySemanticAnalysisResult> };
	const analyses = createSourceCache<string, Analysis>();
	const data = createSourceCache<string, Promise<SourceValue>>();
	const readyTables = new Set<string>();
	const directBindings: QueryDirectBindings = new WeakMap();

	function direct(ruleId: string, syntax: () => Promise<QueryAnalysisResult>, request: Request): Analysis {
		const facts = typeof request === 'string' ? undefined : request;
		const full = request === 'full';
		const reads = new Set<string>();
		const prepared = new Map<string, Promise<SourceValue>>();
		const read = (req: QuerySourceRequest, batch?: KnownBatch) => {
			const key = queryReadKey(req);
			if (req.kind !== 'readQueryTable') {
				reads.add(key);
				return prepared.get(key) ?? data.getOrCompute(key, () => source(ruleId, req).then(freezeSnapshot));
			}
			const names = queryReadKey({ kind: req.kind, name: req.name });
			const full = queryReadKey({ ...req, full: true });
			if (!batch) { reads.add(names); }
			if (req.full) { reads.add(full); }
			const pending = data.getOrCompute(key, async () => {
				const previous = req.full ? data.peek(names) : readyTables.has(full) && data.peek(full);
				if (!previous) { return freezeSnapshot(await (batch ? batch.add(req) : source(ruleId, req))); }
				const { schema } = await previous as QueryTableRead;
				if (!schema) { return { schema }; }
				if (!req.full) { return { schema: freezeSnapshot(queryNamesSchema(schema)) }; }
				const { types } = await source(ruleId, { ...req, typesOnly: true }) as QueryTableRead;
				if (!types) { throw new Error('Host не подтвердил объявленные типы прочитанной схемы.'); }
				return { schema: freezeSnapshot(restoreQuerySchemaTypes(schema, types)) };
			});
			return req.full ? pending.then(value => {
				readyTables.add(full);
				if (!('schema' in value && value.schema)) { reads.delete(full); }
				return value;
			}) : pending;
		};
		const result = syntax().then(model => {
			if (request === 'base') { return analyzeQuerySemantics(model, token); }
			const table: ReadQuerySchema = async (name: readonly string[]) => (await read({ kind: 'readQueryTable', name, ...(full && { full: true }) }) as QueryTableRead).schema;
			if (!full) {
				table.known = tables => {
					const batch = new KnownBatch();
					const pending = tables.map(name => {
						const req = { kind: 'readQueryTable', name } as const;
						const result = read(req, batch) as Promise<QueryTableRead>;
						return async () => {
							reads.add(queryReadKey(req));
							return (await result).schema;
						};
					});
					void batch.send(source, ruleId);
					return pending;
				};
			}
			const type: ReadQueryFieldType = async (schema, field) => {
				if (!schema.owner) { return undefined; }
				const value = await read(typeRequest({ schema, field })) as MetadataResolvedTypeResult;
				return value.status === 'ready' ? value.type : undefined;
			};
			if (!full) {
				type.known = (first, inputs) => {
					const firstKey = queryReadKey(typeRequest(first));
					if (!first.schema.owner || prepared.has(firstKey) || data.peek(firstKey)) { return; }
					const batch = new KnownBatch();
					for (const input of inputs()) {
						if (!input.schema.owner) { continue; }
						const req = typeRequest(input);
						const key = queryReadKey(req);
						if (prepared.has(key)) { continue; }
						// Keep each outcome until its logical turn, even if the shared cache evicts a rejection.
						prepared.set(key, data.getOrCompute(key, () => batch.add(req).then(freezeSnapshot)));
					}
					void batch.send(source, ruleId);
				};
			}
			return full ? analyzeQuerySemantics(model, token, table, type, undefined, directBindings) :
				analyzeQuerySemantics(model, token, table, type, facts ?? [], directBindings);
		});
		if (facts && facts.length > 1 && facts[0] === 'nameProblems') {
			const rest = facts.slice(1);
			const narrow = rest.join(',');
			result.then(value => {
				if (value.status !== 'ready') { return; }
				analyses.seedIfAbsent(narrow, () => {
					let projection: Promise<QuerySemanticAnalysisResult> | undefined;
					return { facts: rest, reads,
						get result() { return projection ??= Promise.resolve(withoutNameProblems(value)); } };
				});
			}, () => undefined);
		}
		return { facts, reads, result };
	}

	function analyze(ruleId: string, syntax: () => Promise<QueryAnalysisResult>, request: Request): Analysis {
		const key = typeof request === 'string' ? request : request.join(',');
		return analyses.getOrCompute(key, () => {
			if (typeof request === 'string' || request.length <= 1) { return direct(ruleId, syntax, request); }
			const chosen = new Map<QuerySemanticFact, Analysis>();
			const existing = [...analyses.values()].filter(entry => entry.facts?.every(fact => request.includes(fact)))
				.sort((a, b) => (b.facts?.length ?? 0) - (a.facts?.length ?? 0));
			for (const entry of existing) {
				for (const fact of entry.facts ?? []) { if (!chosen.has(fact)) { chosen.set(fact, entry); } }
			}
			if (!chosen.size) { return direct(ruleId, syntax, request); }
			const missing = request.filter(fact => !chosen.has(fact));
			if (missing.length) {
				const additional = analyze(ruleId, syntax, missing);
				for (const fact of missing) { chosen.set(fact, additional); }
			}
			const reads = new Set<string>();
			const collected = createCache((entry: Analysis) => collect(entry, reads));
			const result = Promise.all([...chosen.values()].map(collected.getOrCompute))
				.then(results => combineQueryFacts(new Map([...chosen.keys()].map((fact, i) => [fact, results[i]]))));
			return { facts: request, reads, result };
		});
	}

	async function collect(pending: Analysis, dependencies: Set<string>): Promise<QuerySemanticAnalysisResult> {
		try { return await pending.result; }
		finally { for (const read of pending.reads) { dependencies.add(read); } }
	}
	return async function semantics(ruleId: string, syntax: () => Promise<QueryAnalysisResult>, dependencies: Set<string>,
		options?: QuerySemanticOptions): Promise<QuerySemanticAnalysisResult> {
		if (options === undefined) { return collect(analyze(ruleId, syntax, 'base'), dependencies); }
		const keys = options && typeof options === 'object' && !Array.isArray(options) ? Reflect.ownKeys(options) : [];
		if (keys.length === 1 && keys[0] === 'metadata' && 'metadata' in options && options.metadata === true) {
			return collect(analyze(ruleId, syntax, 'full'), dependencies);
		}
		const requested = keys.length === 1 && keys[0] === 'facts' && 'facts' in options ? options.facts : undefined;
		if (!Array.isArray(requested) || !Array.from(requested).every(name => QUERY_SEMANTIC_FACTS.includes(name))) {
			throw new TypeError('Некорректный набор фактов семантики запроса.');
		}
		const facts = QUERY_SEMANTIC_FACTS.filter(fact => requested.includes(fact));
		return collect(analyze(ruleId, syntax, facts.length ? facts : 'base'), dependencies);
	};
}
