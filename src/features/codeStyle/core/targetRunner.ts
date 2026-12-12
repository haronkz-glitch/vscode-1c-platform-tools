import type * as vscode from 'vscode';
import { analyzeBsl } from '../analysis/bsl/analyzeBsl';
import { createBranchTracker } from '../analysis/bsl/branchTracker';
import { createModuleInfo } from '../analysis/bsl/moduleInfo';
import type { BslAnalysisResult } from '../analysis/bsl/types';
import { analyzeQueries } from '../analysis/sdbl/analyzeQueries';
import { analyzeQuerySemantics } from '../analysis/sdbl/analyzeQuerySemantics';
import { unwrapGroups } from '../analysis/sdbl/rowBounds';
import type { QueryMetadataAnalysisResult, QuerySemanticAnalysisResult } from '../analysis/sdbl/semanticTypes';
import type { QueryAnalysisResult, QueryExpression } from '../analysis/sdbl/types';
import { freezeSnapshot } from './freezeSnapshot';
import { roleRightsResult } from './roleRights';
import { validMetadataRef } from './targetData';
import type { MetadataApi, MetadataObjectListResult, MetadataObjectRef, MetadataPropertiesReadResult, MetadataRelationsReadResult } from './types';
import { normalizeIssues, unpackRuleResult } from './normalizeIssues';
import { SourceDataError, sourceError } from './sourceError';
import type { BslMetadataRead, CompactIssue, QueryTableRead, RequestSource, Resource, RoleRightsRead, RuleBinding, TargetData, WorkerPair } from './targetData';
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

function reference(ref: MetadataObjectRef): MetadataObjectRef {
	return typeof ref === 'string' ? ref : { sourceKey: ref.sourceKey, targetKey: ref.targetKey };
}

type SelectedRule = RuleBinding & { settings: EffectiveRuleSettings };
type TargetArgs<T extends SelectedRule> = [data: TargetData, rules: readonly T[],
	load: (ref: T) => RuleDefinition, token: vscode.CancellationToken,
	ruleToken: (id: string) => vscode.CancellationToken, source: RequestSource];
const unsupportedQuery = 'Анализ запросов доступен только для модуля BSL.';

/** The same ordered runner is used inside Worker isolates and for compatible host-only rules. */
export function runTarget<T extends SelectedRule>(...args: TargetArgs<T>): Promise<WorkerPair[]>;
export function runTarget<T extends SelectedRule>(...args: [...TargetArgs<T>, 'compact']): Promise<WorkerPair<CompactIssue>[]>;
export async function runTarget<T extends SelectedRule>(data: TargetData, rules: readonly T[],
	load: (ref: T) => RuleDefinition, token: vscode.CancellationToken,
	ruleToken: (id: string) => vscode.CancellationToken, source: RequestSource, format?: 'compact'): Promise<WorkerPair<CompactIssue>[]> {
	const { project, target, targetUri, sourceVersion, prefetched } = data;
	freezeSnapshot(project);
	freezeSnapshot(target);
	freezeSnapshot(prefetched);
	const results: WorkerPair<CompactIssue>[] = [];
	const locations = new Map([[target.uri, targetUri], [targetUri, targetUri]]);
	const resolve = async (uris: Set<string>, ruleId: string, optional?: true): Promise<void> => {
		const missing: string[] = [];
		for (const uri of uris) {
			if (typeof uri !== 'string' || !uri.startsWith('file:')) {
				throw new Error('Правило вернуло некорректный файловый URI.');
			}
			if (!locations.has(uri)) { missing.push(uri); }
		}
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
	const rights = new Map<string, Promise<RoleRightsRead>>();
	let detail: Promise<TargetSnapshot> | undefined;
	let configuration: Promise<ConfigurationProperties> | undefined;
	let bslAnalysis: Promise<BslAnalysisResult> | undefined;
	let queryAnalysis: Promise<QueryAnalysisResult> | undefined;
	let querySemantics: Promise<QuerySemanticAnalysisResult> | undefined;
	let queryMetadataSemantics: Promise<QueryMetadataAnalysisResult> | undefined;
	const { moduleInfo, readCommonModuleFlags } = createModuleInfo(project, target);
	const queryMetadataUris = new Set<string>();
	const related = new Map<string, Promise<DependencySnapshot>>();
	const bslMetadata = new Map<string, Promise<BslMetadataRead>>();
	for (const ref of rules) {
		const { id: ruleId, definitionRevision, settings } = ref;
		const cancellation = ruleToken(ruleId);
		const usedInputs = new Set<RuleInput>();
		const usedRelatedUris = new Set<string>();
		const usedRoleUris = new Set<string>();
		let missingCommonModule: true | undefined;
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
		const trackAnalysis = <T>(message: string, analyze: () => Promise<T>): Promise<T> => {
			if (target.sourceKind !== 'bsl') {
				return track(Promise.reject(new SourceDataError('unsupportedSource', message)));
			}
			usedInputs.add('target');
			return track(analyze());
		};
		const assertActive = (): void => {
			if (token.isCancellationRequested || cancellation.isCancellationRequested) {
				throw new SourceDataError('cancelled', 'Операция отменена.');
			}
		};
		const checkCancellation = (): void => {
			if (cancellation.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
		};
		function unwrapQueryGroups<T extends QueryExpression | null | undefined>(expression: T): T extends null | undefined ? T : QueryExpression;
		function unwrapQueryGroups(expression: QueryExpression | null | undefined) {
			return expression === null || expression === undefined ? expression : unwrapGroups(expression, checkCancellation);
		}
		function semantics(): Promise<QuerySemanticAnalysisResult>;
		function semantics(options: { readonly metadata: true }): Promise<QueryMetadataAnalysisResult>;
		function semantics(options?: { readonly metadata: true }): Promise<QuerySemanticAnalysisResult> {
			return trackAnalysis(unsupportedQuery, () => {
				if (options?.metadata !== true) {
					return querySemantics ??= getQueryAnalysis().then(syntax => analyzeQuerySemantics(syntax, token));
				}
				queryMetadataSemantics ??= getQueryAnalysis().then(syntax => analyzeQuerySemantics(syntax, token, async name => {
					const result = await source(ruleId, { kind: 'readQueryTable', name }) as QueryTableRead;
					for (const uri of result.uris) { queryMetadataUris.add(uri); }
					return result.schema;
				}));
				return queryMetadataSemantics.then(result => {
					for (const uri of queryMetadataUris) { usedRelatedUris.add(uri); }
					return result;
				});
			});
		}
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
				checkCancellation, moduleInfo, createBranchTracker, unwrapQueryGroups,
				readCommonModuleFlags: () => track(readCommonModuleFlags(readRelated, () => { missingCommonModule = true; })),
				read: () => track(read()),
				analyzeBsl: () => trackAnalysis('Анализ BSL доступен только для модуля.', getBslAnalysis),
				analyzeQueries: () => trackAnalysis(unsupportedQuery, getQueryAnalysis),
				analyzeQuerySemantics: semantics,
				metadata: Object.freeze<MetadataApi>({
					list: objectType => track((async () => {
						assertActive();
						if (target.sourceKind !== 'metadata' || typeof objectType !== 'string' || !objectType) {
							return freezeSnapshot({ status: 'skipped' as const, reason: 'Вид метаданных недоступен.' });
						}
						const result = await source(ruleId, { kind: 'listMetadata', objectType }) as MetadataObjectListResult;
						assertActive();
						return freezeSnapshot(result);
					})()),
					properties: object => track((async () => {
						assertActive();
						if (target.sourceKind !== 'metadata' || !validMetadataRef(object)) {
							return freezeSnapshot({ status: 'skipped' as const, reason: 'Цель или объект метаданных недоступны.' });
						}
						const snapshot = await source(ruleId, { kind: 'readMetadataProperties', object: reference(object) }) as MetadataPropertiesReadResult;
						assertActive();
						return freezeSnapshot(snapshot);
					})()),
					relations: (object, relationKind, direction) => track((async () => {
						assertActive();
						if (target.sourceKind !== 'metadata' || !validMetadataRef(object) || relationKind !== 'documentPostingRegisters' ||
							(direction !== 'incoming' && direction !== 'outgoing')) {
							return freezeSnapshot({ status: 'skipped' as const, reason: 'Запрошенная связь недоступна для этой цели.' });
						}
						const snapshot = await source(ruleId, { kind: 'readMetadataRelations', object: reference(object), relationKind, direction }) as MetadataRelationsReadResult;
						assertActive();
						return freezeSnapshot(snapshot);
					})()),
					roleRights: (...args: [] | [MetadataObjectRef]) => track((async () => {
						assertActive();
						const object = args[0];
						if (target.sourceKind !== 'metadata' || (args.length ? args.length !== 1 || !validMetadataRef(object!) :
							target.isSourceRoot || target.objectType !== 'Role')) {
							return freezeSnapshot({ status: 'skipped' as const, reason: 'Роль недоступна.' });
						}
						const ref = object && reference(object);
						const key = JSON.stringify(typeof ref === 'string' ? ref.toLowerCase() : ref ?? null);
						let read = rights.get(key);
						if (!read) {
							read = (source(ruleId, { kind: 'readRoleRights', ...(ref && { object: ref }) }) as Promise<RoleRightsRead>).then(freezeSnapshot);
							rights.set(key, read);
						}
						const { snapshot, uris } = await read;
						assertActive();
						for (const uri of uris) { usedRoleUris.add(uri); }
						return roleRightsResult(snapshot, assertActive);
					})()),
				}),
				readBslMetadata: (...[kind, name]: [] | [string, string]) => track((async () => {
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
			const { entries, skipped, checked, checkedPropertyKeys, unverifiedPropertyKeys } = unpackRuleResult(raw);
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
			const issues = normalizeIssues(entries, rule, target, settings, sourceVersion, canonical, checked, format);
			assertActive();
			results.push({ ...base, status: skipped ? 'skipped' : 'completed', issues,
				checkedPropertyKeys: checkedPropertyKeys && [...checked],
				unverifiedPropertyKeys: unverifiedPropertyKeys && [...new Set(unverifiedPropertyKeys)],
				usedInputs: [...usedInputs], usedRelatedUris: [...usedRelatedUris],
				...(usedRoleUris.size && { usedRoleUris: [...usedRoleUris] }), ...(missingCommonModule && { missingCommonModule }) });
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
