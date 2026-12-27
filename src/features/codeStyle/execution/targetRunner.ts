import { normalizeBslExportsSelection } from '../ruleApi/bslExportsSelection';
import { projectBslExports } from '../ruleApi/targetBslExports';
import { prospectiveCallScope } from '../analysis/bsl/prospectiveCallScope';
import { createProviderMethodCache } from '../analysis/bsl/providerMethodCache';
import type { ProviderIdentity } from '../analysis/bsl/callRouting';
import type { BslCallRouteServices } from '../ruleApi/targetBslCalls';
import type { BslFlowResult } from '../contracts/bslFlow';
import { normalizeBslFlowSelection } from '../ruleApi/bslFlowSelection';
import { emptyFlow, projectFlow } from '../ruleApi/targetBslFlow';
import { flowIndex } from '../analysis/bsl/flowIndex';
import { createLocalValueFacts } from '../analysis/bsl/localValueFacts';
import { emptyBslCallsSelection, normalizeBslCallsSelection } from '../ruleApi/bslCallsSelection';
import { projectBslCalls } from '../ruleApi/targetBslCalls';
import type { BslLayoutBlocksResult, BslLayoutQueriesResult, BslLayoutResult, BslLayoutSelection } from '../contracts/bslLayout';
import { normalizeBslLayoutSelection, targetBslLayout } from '../ruleApi/targetBslLayout';
import { normalizeBslNamesSelection, normalizeWords, requiresWorker, emptyNames, targetNamingAnalysis, targetWords } from '../ruleApi/targetNamingAnalysis';
import { callFacts, commonMethodSnapshot, createCallScopeIndex } from '../analysis/bsl/callFacts';
import { createCommonLookup, planCalls } from '../analysis/forms/callArguments';
import { assignmentFacts } from '../analysis/bsl/assignmentFacts';
import { buildVariableScopes, type GetVariableScopes } from '../analysis/bsl/assignmentScopes';
import { planAssignments } from '../analysis/forms/assignmentSelection';
import type { FormPartsReply, FormPartSelection } from '../contracts/form';
import { normalizeFormSelection, selectionNeedsRead } from '../analysis/forms/selection';
import { emptyFormParts } from '../analysis/forms/formSelection';
import { analyzeFormParts } from '../analysis/forms/analyzeForm';
import { formModuleFacts, type FormModuleFacts } from '../analysis/forms/moduleFacts';
import type * as vscode from 'vscode';
import { analyzeBsl } from '../analysis/bsl/analyzeBsl';
import { createBranchTracker } from '../analysis/bsl/branchTracker';
import { createModuleInfo } from '../analysis/bsl/moduleInfo';
import type { BslAnalysisResult } from '../analysis/bsl/types';
import { analyzeQueries } from '../analysis/sdbl/analyzeQueries';
import { targetQuerySemantics } from '../ruleApi/targetQuerySemantics';
import { unwrapGroups } from '../analysis/sdbl/syntax/queryExpressions';
import type { QueryFactsAnalysisResult, QueryMetadataAnalysisResult, QuerySemanticAnalysisResult, QuerySemanticFact, QuerySemanticOptions } from '../analysis/sdbl/semanticTypes';
import type { QueryAnalysisResult, QueryExpression } from '../analysis/sdbl/syntax/types';
import { createSourceCache } from '../cache/cache';
import { freezeSnapshot } from '../core/freezeSnapshot';
import { TargetMetadata } from '../ruleApi/metadataApi';
import type { ConfigurationProperties, DependencySnapshot, TargetSnapshot } from '../contracts/targets';
import type { EffectiveRuleSettings, RuleContext, RuleDefinition, RuleInput } from '../contracts/rule';
import { normalizeIssues, unpackRuleResult } from './normalizeIssues';
import { errorStatus, SourceDataError, sourceError } from '../core/sourceError';
import { comparePlatformToolsVersions } from '../core/ruleCatalog/ruleVersions';
import type { CommonModuleFlagsRead, CompactIssue, RequestSource, Resource, RuleRef, TargetData, WorkerPair } from '../core/requests/targetData';

function input<T>(prefetched: Resource<T> | undefined, read: () => Promise<T>): Promise<T> {
	if (!prefetched) { return read().then(freezeSnapshot); }
	return prefetched.ok ? Promise.resolve(prefetched.value) :
		Promise.reject(new SourceDataError(prefetched.code, prefetched.message));
}

type SelectedRule = Pick<RuleRef, 'id' | 'definitionRevision'> & { settings: EffectiveRuleSettings };
type TargetArgs<T extends SelectedRule> = [data: TargetData, rules: readonly T[],
	load: (ref: T) => RuleDefinition, token: vscode.CancellationToken,
	ruleToken: (id: string) => vscode.CancellationToken, source: RequestSource];
const unsupportedQuery = 'Анализ запросов доступен только для модуля BSL.';

export function runTarget<T extends SelectedRule>(...args: TargetArgs<T>): Promise<WorkerPair[]>;
export function runTarget<T extends SelectedRule>(...args: [...TargetArgs<T>, 'compact', providerCache?: ReturnType<typeof createProviderMethodCache>]): Promise<WorkerPair<CompactIssue>[]>;
export async function runTarget<T extends SelectedRule>(data: TargetData, rules: readonly T[],
	load: (ref: T) => RuleDefinition, token: vscode.CancellationToken,
	ruleToken: (id: string) => vscode.CancellationToken, source: RequestSource, format?: 'compact', providerCache = createProviderMethodCache()): Promise<WorkerPair<CompactIssue>[]> {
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
	let formModule: FormModuleFacts | undefined;
	let formBsl: BslAnalysisResult | undefined;
	let moduleCalls: ReturnType<typeof callFacts> | undefined;
	let callerIndex: ReturnType<typeof createCallScopeIndex> | undefined;
	const providerDigests = new WeakMap<DependencySnapshot, string>();
	let prospective: ReturnType<typeof prospectiveCallScope> | undefined;
	let formAssignments: ReturnType<typeof assignmentFacts> | undefined;
	let queryAnalysis: Promise<QueryAnalysisResult> | undefined;
	const querySemantics = targetQuerySemantics(token, source);
	let layoutAnalysis: ReturnType<typeof targetBslLayout> | undefined;
	let namingAnalysis: ReturnType<typeof targetNamingAnalysis> | undefined;
	const assertTargetActive = () => {
		if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
	};
	const getCallerIndex = (analysis: Extract<BslAnalysisResult,{status:'ready'}>) =>
		callerIndex ??= createCallScopeIndex(analysis.model, assertTargetActive);
	const getModuleCalls = (analysis: BslAnalysisResult | undefined) => moduleCalls ??= callFacts(
		analysis, assertTargetActive, analysis?.status === 'ready' ? getCallerIndex(analysis) : undefined);
	let flow: ReturnType<typeof flowIndex> | undefined;
	let scopes: ReturnType<GetVariableScopes> | undefined;
	const getScopes: GetVariableScopes = model => {
		if (scopes?.model !== model) { scopes = buildVariableScopes(model, assertTargetActive); }
		return scopes;
	};
	let localFacts: ReturnType<typeof createLocalValueFacts> | undefined;
	const { moduleInfo } = createModuleInfo(project, target);
	const retryCancelled = (e: unknown) => e instanceof SourceDataError && e.code === 'cancelled';
	const configuration = createSourceCache<'configuration', Promise<ConfigurationProperties>>(retryCancelled);
	const detail = createSourceCache<'target',Promise<TargetSnapshot>>(retryCancelled);
	const bslAnalysis = createSourceCache<'bsl',Promise<BslAnalysisResult>>(retryCancelled);
	const commonModuleFlags = createSourceCache<'flags', Promise<CommonModuleFlagsRead>>(retryCancelled);
	const metadata = new TargetMetadata(target, source, project);
	const related = createSourceCache<string, Promise<DependencySnapshot>>(retryCancelled);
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
			return detail.getOrCompute('target', () => input(prefetched.target, () => source(ruleId, { kind: 'readTarget' }) as Promise<TargetSnapshot>));
		};
		const readBsl = async (): Promise<DependencySnapshot> => {
			const snapshot = await read();
			if (typeof snapshot.text !== 'string') { throw new SourceDataError('sourceReadFailed', 'Нет текста BSL-модуля.'); }
			return snapshot as DependencySnapshot;
		};
		const getBslAnalysis = () => bslAnalysis.getOrCompute('bsl', () => readBsl().then(snapshot => analyzeBsl(snapshot, token)));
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
		function analyzeBslLayout(selection: { readonly section: 'blocks' }): Promise<BslLayoutBlocksResult>;
		function analyzeBslLayout(selection: { readonly section: 'queries' }): Promise<BslLayoutQueriesResult>;
		function analyzeBslLayout(selection: BslLayoutSelection): Promise<BslLayoutResult>;
		function analyzeBslLayout(input: BslLayoutSelection): Promise<BslLayoutResult> {
			return track((async () => {
				assertActive();
				const selection = normalizeBslLayoutSelection(input);
				if (target.sourceKind !== 'bsl') {
					throw new SourceDataError('unsupportedSource', 'Анализ BSL доступен только для модуля.');
				}
				if (requiresWorker()) {
					return freezeSnapshot({ status: 'skipped' as const, section: selection.section, reason: 'worker-required' as const });
				}
				layoutAnalysis ??= targetBslLayout(assertTargetActive);
				const analyze = layoutAnalysis;
				const result = await trackAnalysis('Анализ BSL доступен только для модуля.',
					() => analyze(selection, getBslAnalysis, getQueryAnalysis));
				assertActive();
				return result;
			})());
		}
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
				metadata.remember(result);
				return result;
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
				return related.getOrCompute(uri, () =>
					(source(ruleId, { kind: 'readRelated', uri }) as Promise<DependencySnapshot>).then(freezeSnapshot));
			})());
		}
		const moduleAnalysis = async (moduleUri: string) => {
			const module = await readRelated(moduleUri, { optional: true });
			assertActive();
			return module ? formBsl ??= analyzeBsl(module, token) : undefined;
		};
		const getModuleFacts = async (moduleUri: string) => {
			const analysis = await moduleAnalysis(moduleUri);
			return formModule ??= formModuleFacts(analysis, assertTargetActive);
		};
		const readIndex = async (uri: string, identity?: ProviderIdentity) => {
			// Every consumer registers the current saved dependency, even on a worker index hit.
			assertActive();
			const module = await readRelated(uri, { optional: true });
			assertActive();
			if (!module) { return undefined; }
			const resolved = canonical(uri);
			if (target.sourceKind === 'bsl' && resolved === targetUri) {
				if (moduleCalls) { return moduleCalls; }
				const analysis = await getBslAnalysis();
				return providerCache(project.key, identity, resolved, module, assertActive,
					() => commonMethodSnapshot(analysis, assertActive), providerDigests);
			}
			return providerCache(project.key, identity, resolved, module, assertActive,
				() => commonMethodSnapshot(analyzeBsl(module, token), assertActive), providerDigests);
		};
		const readMethods = async (uri: string, identity?: ProviderIdentity) => (await readIndex(uri, identity))?.methods;
		const used = () => ({
			usedInputs: [...usedInputs], usedRelatedUris: [...usedRelatedUris],
			...(usedQueryReads.size && { usedQueryReads: [...usedQueryReads] }),
			...(usedMetadataReads.size && { usedMetadataReads: [...usedMetadataReads] }), ...(usedRoleUris.size && { usedRoleUris: [...usedRoleUris] }),
			...(usedCommonModuleFlags && { usedCommonModuleFlags })
		});
		const base = { ruleId, definitionRevision, settingsRevision: settings.revision, sourceVersion };
		try {
			assertActive();
			const rule = load(ref);
			const revision9 = (comparePlatformToolsVersions(rule.minPlatformToolsVersion, '0.9.40-rev9') ?? -1) >= 0;
			const ruleMetadata = metadata.forRule(ruleId, usedMetadataReads, usedRoleUris, assertActive, track, revision9);
			const readCommonFlags = () => track((async () => {
				assertActive();
				if (moduleInfo().kind !== 'common') { return undefined; }
				usedCommonModuleFlags = true;
				const { flags } = await commonModuleFlags.getOrCompute('flags', () =>
					(source(ruleId, { kind: 'readCommonModuleFlags' }) as Promise<CommonModuleFlagsRead>).then(freezeSnapshot));
				if (!revision9 && (!flags || [flags.clientManagedApplication, flags.clientOrdinaryApplication, flags.server,
					flags.externalConnection].includes(undefined))) {
					throw new SourceDataError('ruleApiMigrationRequired', 'Обновите скрипт правила для работы с неполными флагами общего модуля в 0.9.40-rev9.');
				}
				return flags;
			})());
			const routes = (uri:string, form: typeof target.form): BslCallRouteServices => ({
						scope: form ? { kind: 'form', own: form.own } : { kind: 'bsl', module: moduleInfo() },
						uri, metadata: ruleMetadata, readCommonFlags, readMethods, check: assertActive,
						readFormContext: async names => {
							usedInputs.add('target');
							const dynamic = names.length > 0 && (await getModuleFacts(uri)).dynamicAttributes === true;
							assertActive();
							const reply = await source(ruleId, { kind: 'readFormParts', selection: {
								// No selected receivers: read only ownership (an empty names filter skips the entire section).
								select: [names.length ? { section: 'callArguments', filter: { names } } as FormPartSelection : { section: 'callArguments' }],
							}, ...(dynamic && { dynamicContext: true }) }) as FormPartsReply;
							assertActive();
							return { projection: reply.parts.find(p => p.section === 'callArguments')?.projection, dynamic };
						},
			});
			const readFormRoots = async (names: readonly string[], dynamic: boolean) => {
				const reply = await source(ruleId, {kind:'readFormParts', selection:{
					select:[{section:'callArguments', filter:{names}} as FormPartSelection],
				}, ...(dynamic && {dynamicContext:true})}) as FormPartsReply;
				assertActive();
				return { projection:reply.parts.find(p => p.section==='callArguments')?.projection, dynamic };
			};
			const context: RuleContext = {
				project, target, sourceVersion, settings: freezeSnapshot(settings), cancellation,
				checkCancellation, moduleInfo, createBranchTracker, unwrapQueryGroups,
				readCommonModuleFlags: readCommonFlags,
				read: () => track(read()),
				analyzeForm: options => track((async () => {
					assertActive();
					if (target.sourceKind !== 'form' || !target.form) {
						throw new SourceDataError('unsupportedSource', 'Анализ формы доступен только для цели form.');
					}
					const selection = normalizeFormSelection(options);
					const moduleUri = target.form.moduleUri;
					const plan = await planAssignments(selection, async () => {
						const analysis = await moduleAnalysis(moduleUri);
						return formAssignments ??= assignmentFacts(analysis, assertActive, () => getModuleCalls(analysis));
					}, assertActive);
					const calls = await planCalls(plan.selection, async () => {
						const analysis = await moduleAnalysis(moduleUri);
						return getModuleCalls(analysis);
					}, assertActive, target.form.own);
					const common = createCommonLookup(ruleMetadata, readMethods);
					const dynamic = (calls.needsContext || plan.needsContext) && (await getModuleFacts(moduleUri)).dynamicAttributes === true;
					const needsRead = selectionNeedsRead(calls.selection);
					if (needsRead) { usedInputs.add('target'); }
					const facts = needsRead ? await source(ruleId, { kind: 'readFormParts', selection: calls.selection, ...(dynamic && { dynamicContext: true }) }) as FormPartsReply : emptyFormParts(calls.selection);
					assertActive();
					return freezeSnapshot(await analyzeFormParts(facts, { sourceKey: target.sourceKey, targetKey: target.targetKey,
						uri: targetUri, version: sourceVersion, format: target.format }, {
						check: assertActive, metadata: ruleMetadata, moduleFacts: () => getModuleFacts(moduleUri),
						assignments: { plan, moduleUri, dynamicAttributes: dynamic },
						calls: { plan: calls, moduleUri, dynamic, common },
					}));
				})()),
				analyzeBsl: () => trackAnalysis('Анализ BSL доступен только для модуля.', getBslAnalysis),
				analyzeBslCalls: options => track((async () => {
					assertActive();
					const selection = normalizeBslCallsSelection(options);
					if (target.sourceKind !== 'bsl' && target.sourceKind !== 'form') {
						throw new SourceDataError('unsupportedSource', 'Анализ вызовов доступен только для формы или модуля BSL.');
					}
					if (requiresWorker()) { return freezeSnapshot({ status: 'skipped', reason: 'worker-required' } as const); }
					const form = target.form;
					if (target.sourceKind === 'bsl' ? moduleInfo().kind === 'form' : !form) {
						return freezeSnapshot({ status: 'skipped', reason: 'not-applicable' } as const);
					}
					if (emptyBslCallsSelection(selection)) { return freezeSnapshot({ status: 'ready', complete: true, records: [], providers: [] } as const); }
					const uri = form?.moduleUri ?? targetUri;
					if (!form) { usedInputs.add('target'); }
					const analysis = form ? await moduleAnalysis(uri) : await getBslAnalysis();
					assertActive();
					if (!analysis) { return freezeSnapshot({ status: 'skipped', reason: 'incomplete' } as const); }
					if (analysis.status === 'skipped') { return analysis; }
					const facts = getModuleCalls(analysis);
					const result = await projectBslCalls(selection, facts, routes(uri,form));
					assertActive();
					return freezeSnapshot(result);
				})()),
				analyzeBslExports: input => track((async () => {
					assertActive();
					const selection = normalizeBslExportsSelection(input, assertActive);
					if (requiresWorker()) { return freezeSnapshot({status:'skipped',reason:'worker-required'} as const); }
					if (target.sourceKind !== 'bsl') { return freezeSnapshot({status:'skipped',reason:'not-applicable'} as const); }
					if (!selection.requests.length) { return freezeSnapshot({status:'ready',records:[]} as const); }
					usedInputs.add('target');
					const analysis = await getBslAnalysis();
					assertActive();
					if (analysis.status === 'skipped') { return analysis; }
					layoutAnalysis ??= targetBslLayout(assertTargetActive);
					flow ??= flowIndex(analysis.model,layoutAnalysis.indexFor(analysis.model),assertTargetActive,getScopes);
					prospective ??= prospectiveCallScope(flow, assertTargetActive, getCallerIndex(analysis));
					return projectBslExports(selection, prospective, {
						module:moduleInfo(),metadata:ruleMetadata,readCommonFlags,readIndex,check:assertActive,
						readFormContext: names => readFormRoots(names,
							(formModule ??= formModuleFacts(analysis, assertTargetActive)).dynamicAttributes === true),
					});
				})()),
				analyzeBslFlow: input => track((async ():Promise<BslFlowResult> => {
					assertActive(); const s=normalizeBslFlowSelection(input), section=s.section, form=target.form;
					if (requiresWorker()) { return freezeSnapshot({status:'skipped',section,reason:'worker-required'} as const); }
					if (target.sourceKind!=='bsl' && (s.section!=='calls' || target.sourceKind!=='form' || !form) ||
						s.section==='calls' && target.sourceKind==='bsl' && moduleInfo().kind==='form') { return freezeSnapshot({status:'skipped',section,reason:'not-applicable'} as const); }
					const uri=form?.moduleUri??targetUri;
					if (emptyFlow(s)) { const base={status:'ready' as const,uri,sourceVersion,records:[]};
						return freezeSnapshot(section==='calls' ? {...base,section,providers:[],complete:true} :
							section==='localPatterns' ? {...base,section,localNames:[]} : {...base,section}); }
					if (!form) { usedInputs.add('target'); }
					const analysis=form ? await moduleAnalysis(uri) : await getBslAnalysis(); assertActive();
					if (!analysis || analysis.status==='skipped') { return freezeSnapshot({status:'skipped',section,reason:analysis?.reason??'incomplete'} as const); }
					if (s.section === 'mutations') {
						// No selected declaration: don't prepare scopes, calls or the statement index for this rule.
						const methods = new Set(s.methodNames.map(n => n.toLowerCase()));
						const found = analysis.model.bodies.some(body => {
							assertActive(); return 'name' in body && methods.has(body.name.text.toLowerCase());
						});
						if (!found) { return freezeSnapshot({status:'ready',section:s.section,uri,sourceVersion:analysis.model.sourceVersion,records:[]} as const); }
					}
					layoutAnalysis ??= targetBslLayout(assertTargetActive);
					flow ??= flowIndex(analysis.model,layoutAnalysis.indexFor(analysis.model),assertTargetActive,getScopes);
					const index = flow;
					const getLocalFacts = () => localFacts ??= createLocalValueFacts(index, !form && moduleInfo().kind==='common', assertTargetActive);
					const result=await projectFlow(s,index,()=>getModuleCalls(analysis),routes(uri,form),getLocalFacts,getQueryAnalysis);
					assertActive(); return freezeSnapshot(result);
				})()),
				analyzeBslLayout,
				analyzeBslNames: options => track((async () => {
					assertActive();
					const selection = normalizeBslNamesSelection(options);
					if (target.sourceKind !== 'bsl') {
						throw new SourceDataError('unsupportedSource', 'Анализ BSL доступен только для модуля.');
					}
					if (requiresWorker()) {
						return freezeSnapshot({ status:'skipped' as const, section:selection.section, reason:'worker-required' });
					}
					const empty = emptyNames(selection);
					if (empty) { return empty; }
					const result = await trackAnalysis('Анализ BSL доступен только для модуля.', async () => {
						const analysis = await getBslAnalysis();
						assertActive();
						namingAnalysis ??= targetNamingAnalysis(assertTargetActive, getScopes);
						return namingAnalysis(analysis, selection);
					});
					assertActive();
					return result;
				})()),
				analyzeWords: words => track((async () => {
					assertActive();
					const input = normalizeWords(words);
					if (requiresWorker()) {
						return freezeSnapshot({ status:'skipped' as const, reason:'worker-required' });
					}
					const result = await targetWords(input, assertActive);
					assertActive();
					return result;
				})()),
				analyzeQueries: () => trackAnalysis(unsupportedQuery, getQueryAnalysis),
				analyzeQuerySemantics: semantics,
				metadata: ruleMetadata,
				readRelated,
				readConfiguration: () => {
					usedInputs.add('configuration');
					return track(configuration.getOrCompute('configuration', () => input(prefetched.configuration,
						() => source(ruleId, { kind: 'readConfiguration' }) as Promise<ConfigurationProperties>)));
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
				...used() });
		} catch (error) {
			await Promise.allSettled(pending);
			const resolved = token.isCancellationRequested || cancellation.isCancellationRequested
				? new SourceDataError('cancelled', 'Операция отменена.') : sourceError(error, 'ruleCheckFailed');
			results.push({ ...base, status: errorStatus(resolved.code), issues: [],
				...(resolved.code === 'staleSource' || resolved.code === 'dirtySource' ? used() : { usedInputs: [], usedRelatedUris: [] }),
				errorStack: error instanceof Error ? error.stack : undefined,
				error: { code: resolved.code, message: resolved.message, projectKey: project.key, targetKey: target.targetKey, ruleId } });
		}
	}
	return results;
}
