import type * as vscode from 'vscode';
import { analyzeBsl } from '../analysis/bsl/analyzeBsl';
import { createBranchTracker } from '../analysis/bsl/branchTracker';
import { createModuleInfo } from '../analysis/bsl/moduleInfo';
import type { BslAnalysisResult } from '../analysis/bsl/types';
import { analyzeQueries } from '../analysis/sdbl/analyzeQueries';
import { targetQuerySemantics } from './targetQuerySemantics';
import { unwrapGroups } from '../analysis/sdbl/rowBounds';
import type { QueryFactsAnalysisResult, QueryMetadataAnalysisResult, QuerySemanticAnalysisResult, QuerySemanticFact, QuerySemanticOptions } from '../analysis/sdbl/semanticTypes';
import type { QueryAnalysisResult, QueryExpression } from '../analysis/sdbl/types';
import { freezeSnapshot } from './freezeSnapshot';
import { metadataMethods, metadataReference, MetadataTypes } from './metadataApi';
import { metadataMemberTransport } from './metadataMemberTransport';
import { roleRightsResult, selectRoleRights, validRoleRightsSelection, type RoleRightsSelection } from './roleRights';
import { metadataRequestKey, validMetadataRef } from './targetData';
import type { MetadataApi, MetadataObjectRef } from './types';
import { normalizeIssues, unpackRuleResult } from './normalizeIssues';
import { isStaleSource, SourceDataError, sourceError } from './sourceError';
import { comparePlatformToolsVersions } from './ruleVersions';
import type { CommonModuleFlagsRead, CompactIssue, RequestSource, Resource, RoleRightsRead, RuleBinding, SourceValue, TargetData, WorkerPair } from './targetData';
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
	const fullRights = new Map<string, RoleRightsRead>();
	let detail: Promise<TargetSnapshot> | undefined;
	let configuration: Promise<ConfigurationProperties> | undefined;
	let bslAnalysis: Promise<BslAnalysisResult> | undefined;
	let queryAnalysis: Promise<QueryAnalysisResult> | undefined;
	const querySemantics = targetQuerySemantics(token, source);
	const metadataReads = new Map<string, Promise<SourceValue>>();
	const metadataTransport = metadataMemberTransport(source);
	const { moduleInfo } = createModuleInfo(project, target);
	let commonModuleFlags: Promise<CommonModuleFlagsRead> | undefined;
	const knownMetadataTypes = new MetadataTypes();
	const related = new Map<string, Promise<DependencySnapshot>>();
	for (const ref of rules) {
		const { id: ruleId, definitionRevision, settings } = ref;
		const cancellation = ruleToken(ruleId);
		const usedInputs = new Set<RuleInput>();
		const usedRelatedUris = new Set<string>();
		const usedRoleUris = new Set<string>();
		let usedCommonModuleFlags: true | undefined;
		const usedQueryReads = new Set<string>();
		const usedMetadataReads = new Set<string>();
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
		function semantics<F extends QuerySemanticFact>(options: { readonly facts: readonly F[] }): Promise<QueryFactsAnalysisResult<F>>;
		function semantics(options?: QuerySemanticOptions): Promise<QuerySemanticAnalysisResult> {
			return trackAnalysis(unsupportedQuery, async () => {
				const result = await querySemantics(ruleId, getQueryAnalysis, usedQueryReads, options);
				knownMetadataTypes.remember(result);
				return result;
			});
		}
		const metadataSource: RequestSource = (id, request) => {
			const key = metadataRequestKey(request);
			if (!key) { return source(id, request); }
			usedMetadataReads.add(key);
			let result = metadataReads.get(key);
			if (!result) {
				result = metadataTransport(id, request).then(freezeSnapshot).catch(error => {
					if (!isStaleSource(error)) { metadataReads.delete(key); }
					throw error;
				});
				metadataReads.set(key, result);
			}
			return result;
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
			const revision9 = (comparePlatformToolsVersions(rule.minPlatformToolsVersion, '0.9.40-rev9') ?? -1) >= 0;
			const context: RuleContext = {
				project, target, sourceVersion, settings: freezeSnapshot(settings), cancellation,
				checkCancellation, moduleInfo, createBranchTracker, unwrapQueryGroups,
				readCommonModuleFlags: () => track((async () => {
					assertActive();
					if (moduleInfo().kind !== 'common') { return undefined; }
					usedCommonModuleFlags = true;
					commonModuleFlags ??= (source(ruleId, { kind: 'readCommonModuleFlags' }) as Promise<CommonModuleFlagsRead>).then(freezeSnapshot);
					const { flags } = await commonModuleFlags;
					if (!revision9 && (!flags || [flags.clientManagedApplication, flags.clientOrdinaryApplication, flags.server,
						flags.externalConnection].includes(undefined))) {
						throw new SourceDataError('ruleApiMigrationRequired', 'Обновите скрипт правила для работы с неполными флагами общего модуля в 0.9.40-rev9.');
					}
					return flags;
				})()),
				read: () => track(read()),
				analyzeBsl: () => trackAnalysis('Анализ BSL доступен только для модуля.', getBslAnalysis),
				analyzeQueries: () => trackAnalysis(unsupportedQuery, getQueryAnalysis),
				analyzeQuerySemantics: semantics,
				metadata: Object.freeze<MetadataApi>({
					...metadataMethods(target, ruleId, metadataSource, knownMetadataTypes, assertActive, track, rule.minPlatformToolsVersion),
					roleRights: (...args: [] | [MetadataObjectRef | RoleRightsSelection] | [MetadataObjectRef, RoleRightsSelection]) => track((async () => {
						assertActive();
						const currentRoleSelection = args.length === 1 && validRoleRightsSelection(args[0]);
						const object = currentRoleSelection ? undefined : args[0] as MetadataObjectRef | undefined;
						const selection = currentRoleSelection ? args[0] as RoleRightsSelection : args[1];
						if (args.length > 2 || selection !== undefined && !validRoleRightsSelection(selection)) {
							throw new Error('Некорректный отбор прав роли.');
						}
						if (target.sourceKind !== 'metadata' || (args.length && !currentRoleSelection ? !validMetadataRef(object!) :
							target.isSourceRoot || target.objectType !== 'Role')) {
							return freezeSnapshot({ status: 'skipped' as const, reason: 'Роль недоступна.' });
						}
						const ref = object && metadataReference(object);
						const normalized = selection && { names: [...new Set(selection.names.map(name => name.toLowerCase()))].sort() };
						const role = JSON.stringify(typeof ref === 'string' ? ref.toLowerCase() : ref ?? null);
						const key = JSON.stringify([role, normalized]);
						let read = rights.get(key);
						if (!read) {
							const full = normalized && fullRights.get(role);
							read = full ? Promise.resolve({ uris: full.uris, snapshot: freezeSnapshot(selectRoleRights(full.snapshot, normalized.names)) }) :
								(source(ruleId, { kind: 'readRoleRights', ...(ref && { object: ref }),
									...(normalized && { selection: normalized }) }) as Promise<RoleRightsRead>).then(freezeSnapshot);
							rights.set(key, read);
						}
						const result = await read;
						const { snapshot, uris } = result;
						if (!normalized && snapshot.status === 'ready') { fullRights.set(role, result); }
						assertActive();
						if (!revision9 && snapshot.status === 'ready' && snapshot.incomplete?.key === 'role-rights-source-unverified') {
							throw new SourceDataError('ruleApiMigrationRequired', 'Обновите скрипт правила для работы с неполными правами роли в 0.9.40-rev9.');
						}
						for (const uri of uris) { usedRoleUris.add(uri); }
						return roleRightsResult(snapshot, assertActive);
					})()),
				}),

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
			const { entries, skipped, checked, checkedPropertyKeys, unverifiedPropertyKeys, unchecked } = unpackRuleResult(raw);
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
				...(unchecked && { unchecked }),
				usedInputs: [...usedInputs], usedRelatedUris: [...usedRelatedUris],
				...(usedQueryReads.size && { usedQueryReads: [...usedQueryReads] }),
				...(usedMetadataReads.size && { usedMetadataReads: [...usedMetadataReads] }), ...(usedRoleUris.size && { usedRoleUris: [...usedRoleUris] }),
				...(usedCommonModuleFlags && { usedCommonModuleFlags }) });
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
