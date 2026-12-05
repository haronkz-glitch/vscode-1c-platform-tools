import type * as vscode from 'vscode';
import { analyzeBsl } from '../analysis/bsl/analyzeBsl';
import type { BslAnalysisResult } from '../analysis/bsl/types';
import { analyzeQueries } from '../analysis/sdbl/analyzeQueries';
import { analyzeQuerySemantics } from '../analysis/sdbl/analyzeQuerySemantics';
import type { QuerySemanticAnalysisResult } from '../analysis/sdbl/semanticTypes';
import type { QueryAnalysisResult } from '../analysis/sdbl/types';
import { freezeSnapshot } from './freezeSnapshot';
import { normalizeIssues } from './normalizeIssues';
import { SourceDataError, sourceError } from './sourceError';
import type { BslMetadataRead, QueryTableRead, RequestSource, Resource, RuleBinding, TargetData, WorkerPair } from './targetData';
import type { ConfigurationProperties, DependencySnapshot, EffectiveRuleSettings, PairStatus, RuleContext,
	RuleDefinition, RuleInput, TargetSnapshot } from './types';

export function errorStatus(code: string): PairStatus {
	switch (code) {
		case 'cancelled': return 'cancelled';
		case 'unsupportedSource': return 'unsupported';
		case 'dirtySource': case 'staleSource': return 'stale';
		default: return 'error';
	}
}
function input<T>(prefetched: Resource<T> | undefined, read: () => Promise<T>): Promise<T> {
	if (!prefetched) { return read().then(freezeSnapshot); }
	return prefetched.ok ? Promise.resolve(prefetched.value) :
		Promise.reject(new SourceDataError(prefetched.code, prefetched.message));
}

type SelectedRule = RuleBinding & { settings: EffectiveRuleSettings };
/** The same ordered runner is used inside Worker isolates and for compatible host-only rules. */
export async function runTarget<T extends SelectedRule>(data: TargetData, rules: readonly T[],
	load: (ref: T) => RuleDefinition, token: vscode.CancellationToken,
	ruleToken: (id: string) => vscode.CancellationToken, source: RequestSource): Promise<WorkerPair[]> {
	const { project, target, targetUri, sourceVersion, prefetched } = data;
	freezeSnapshot(project);
	freezeSnapshot(target);
	freezeSnapshot(prefetched);
	const results: WorkerPair[] = [];
	const locations = new Map([[target.uri, targetUri], [targetUri, targetUri]]);
	const resolve = async (uris: Set<string>, ruleId: string, optional?: true): Promise<void> => {
		if ([...uris].some(uri => typeof uri !== 'string' || !uri.startsWith('file:'))) {
			throw new Error('Правило вернуло некорректный файловый URI.');
		}
		const missing = [...uris].filter(uri => !locations.has(uri));
		if (!missing.length) { return; }
		const resolved = await source(ruleId, {
			kind: 'resolveLocations', uris: missing, ...(optional && { optional }),
		}) as readonly [string, string][];
		for (const [raw, canonical] of resolved) { locations.set(raw, canonical); locations.set(canonical, canonical); }
	};
	const canonical = (uri: string): string => {
		const value = locations.get(uri);
		if (!value) { throw new Error('Правило вернуло некорректную локацию.'); }
		return value;
	};
	let detail: Promise<TargetSnapshot> | undefined;
	let configuration: Promise<ConfigurationProperties> | undefined;
	let bslAnalysis: Promise<BslAnalysisResult> | undefined;
	let queryAnalysis: Promise<QueryAnalysisResult> | undefined;
	let querySemantics: Promise<QuerySemanticAnalysisResult> | undefined;
	let queryMetadataSemantics: Promise<QuerySemanticAnalysisResult> | undefined;
	const queryMetadataUris = new Set<string>();
	const related = new Map<string, Promise<DependencySnapshot>>();
	const bslMetadata = new Map<string, Promise<BslMetadataRead>>();
	for (const ref of rules) {
		const { id: ruleId, definitionRevision, settings } = ref;
		const cancellation = ruleToken(ruleId);
		const usedInputs = new Set<RuleInput>();
		const usedRelatedUris = new Set<string>();
		const pending = new Set<Promise<unknown>>();
		const track = <T>(promise: Promise<T>): Promise<T> => {
			pending.add(promise);
			void promise.catch(() => {});
			return promise;
		};
		const read = () => {
			usedInputs.add('target');
			return detail ??= input(prefetched.target, () => source(ruleId, { kind: 'readTarget' }) as Promise<TargetSnapshot>);
		};
		const readBsl = async (): Promise<DependencySnapshot> => {
			const snapshot = await read();
			if (typeof snapshot.text !== 'string') { throw new SourceDataError('sourceReadFailed', 'Нет текста BSL-модуля.'); }
			return snapshot as DependencySnapshot;
		};
		const getBslAnalysis = () => bslAnalysis ??= readBsl().then(snapshot => analyzeBsl(snapshot, token));
		const getQueryAnalysis = () => queryAnalysis ??= getBslAnalysis().then(bsl => analyzeQueries(bsl, token));
		const assertActive = (): void => {
			if (token.isCancellationRequested || cancellation.isCancellationRequested) {
				throw new SourceDataError('cancelled', 'Операция отменена.');
			}
		};
		function readRelated(requested: string): Promise<DependencySnapshot>;
		function readRelated(requested: string, options: { readonly optional: true }): Promise<DependencySnapshot | undefined>;
		function readRelated(requested: string, options?: { readonly optional: true }): Promise<DependencySnapshot | undefined> {
			return track((async () => {
				await resolve(new Set([requested]), ruleId, options?.optional);
				if (options?.optional && !locations.has(requested)) { return undefined; }
				const uri = canonical(requested);
				if (target.sourceKind === 'bsl' && uri === targetUri) { return readBsl(); }
				usedRelatedUris.add(uri);
				let snapshot = related.get(uri);
				if (!snapshot) {
					snapshot = (source(ruleId, { kind: 'readRelated', uri }) as Promise<DependencySnapshot>).then(freezeSnapshot);
					related.set(uri, snapshot);
				}
				return snapshot;
			})());
		}
		const base = { ruleId, definitionRevision, settingsRevision: settings.revision, sourceVersion };
		try {
			assertActive();
			const rule = load(ref);
			const context: RuleContext = {
				project, target, sourceVersion, settings: freezeSnapshot(settings), cancellation,
				read: () => track(read()),
				analyzeBsl: () => {
					if (target.sourceKind !== 'bsl') {
						return track(Promise.reject(new SourceDataError('unsupportedSource', 'Анализ BSL доступен только для модуля.')));
					}
					usedInputs.add('target');
					return track(getBslAnalysis());
				},
				analyzeQueries: () => {
					if (target.sourceKind !== 'bsl') {
						return track(Promise.reject(new SourceDataError('unsupportedSource', 'Анализ запросов доступен только для модуля BSL.')));
					}
					usedInputs.add('target');
					return track(getQueryAnalysis());
				},
				analyzeQuerySemantics: options => {
					if (target.sourceKind !== 'bsl') {
						return track(Promise.reject(new SourceDataError('unsupportedSource', 'Анализ запросов доступен только для модуля BSL.')));
					}
					usedInputs.add('target');
					if (options?.metadata === true) {
						queryMetadataSemantics ??= getQueryAnalysis().then(syntax => analyzeQuerySemantics(syntax, token, async name => {
							const result = await source(ruleId, { kind: 'readQueryTable', name: name.segments.map(part => part.text) }) as QueryTableRead;
							for (const uri of result.uris) { queryMetadataUris.add(uri); }
							return result.schema;
						}));
						return track(queryMetadataSemantics.then(result => {
							for (const uri of queryMetadataUris) { usedRelatedUris.add(uri); }
							return result;
						}));
					}
					return track(querySemantics ??= getQueryAnalysis().then(syntax => analyzeQuerySemantics(syntax, token)));
				},
				readBslMetadata: (kind, name) => track((async () => {
					if (target.sourceKind !== 'bsl') { return undefined; }
					if ((kind !== undefined || name !== undefined) && (typeof kind !== 'string' || typeof name !== 'string')) {
						throw new TypeError('Ожидались вид и имя объекта метаданных.');
					}
					const object = kind !== undefined && name !== undefined ? { kind, name } : undefined;
					const key = JSON.stringify([kind?.toLowerCase(), name?.toLowerCase()]);
					let read = bslMetadata.get(key);
					if (!read) {
						read = (source(ruleId, { kind: 'readBslMetadata', object }) as Promise<BslMetadataRead>).then(freezeSnapshot);
						bslMetadata.set(key, read);
					}
					const result = await read;
					for (const uri of result.uris) { usedRelatedUris.add(uri); }
					return result.object;
				})()),
				readRelated,
				readConfiguration: () => {
					usedInputs.add('configuration');
					return track(configuration ??= input(prefetched.configuration,
						() => source(ruleId, { kind: 'readConfiguration' }) as Promise<ConfigurationProperties>));
				},
			};
			const raw = await rule.check(Object.freeze(context));
			await Promise.all(pending);
			assertActive();
			const skipped = 'status' in raw && raw.status === 'skipped';
			const checkedPropertyKeys = 'checkedPropertyKeys' in raw ? raw.checkedPropertyKeys : undefined;
			const unverifiedPropertyKeys = 'unverifiedPropertyKeys' in raw ? raw.unverifiedPropertyKeys : undefined;
			const entries = skipped ? [] : 'issues' in raw ? raw.issues : raw;
			if (!Array.isArray(entries) || [checkedPropertyKeys, unverifiedPropertyKeys].some(keys =>
				keys !== undefined && (!Array.isArray(keys) || !keys.every(key => typeof key === 'string' && key.trim())))) {
				throw new Error('Некорректный результат проверки правила.');
			}
			const checked = new Set(checkedPropertyKeys);
			if (unverifiedPropertyKeys?.some(key => checked.has(key))) {
				throw new Error('Проверенное свойство помечено как непроверенное.');
			}
			const uris = new Set<string>();
			for (const entry of entries) {
				uris.add(entry.location.uri);
				for (const location of entry.relatedLocations ?? []) { uris.add(location.uri); }
			}
			await resolve(uris, ruleId);
			for (const rawUri of uris) {
				const uri = canonical(rawUri);
				if (uri !== targetUri) { usedRelatedUris.add(uri); }
			}
			const issues = normalizeIssues(entries, rule, target, settings, sourceVersion, canonical);
			if (issues.some(issue => issue.propertyFindings?.some(finding => !checked.has(finding.propertyKey)))) {
				throw new Error('Замечание относится к непроверенному свойству.');
			}
			assertActive();
			results.push({ ...base, status: skipped ? 'skipped' : 'completed', issues,
				checkedPropertyKeys: checkedPropertyKeys && [...checked],
				unverifiedPropertyKeys: unverifiedPropertyKeys && [...new Set(unverifiedPropertyKeys)],
				usedInputs: [...usedInputs], usedRelatedUris: [...usedRelatedUris] });
		} catch (error) {
			await Promise.allSettled(pending);
			const resolved = token.isCancellationRequested || cancellation.isCancellationRequested
				? new SourceDataError('cancelled', 'Операция отменена.') : sourceError(error, 'ruleCheckFailed');
			results.push({ ...base, status: errorStatus(resolved.code), issues: [], usedInputs: [], usedRelatedUris: [],
				errorStack: error instanceof Error ? error.stack : undefined,
				error: { code: resolved.code, message: resolved.message, projectKey: project.key, targetKey: target.targetKey, ruleId } });
		}
	}
	return results;
}
