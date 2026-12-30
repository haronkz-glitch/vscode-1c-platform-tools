import { normalizeBslExportsSelection } from '../ruleApi/bslExportsSelection';
import { projectBslExports } from '../ruleApi/targetBslExports';
import { prospectiveCallScope } from '../analysis/bsl/prospectiveCallScope';
import { createProviderMethodCache } from '../analysis/bsl/providerMethodCache';
import type { ProviderIdentity } from '../analysis/bsl/callRouting';
import type { BslCallRouteServices } from '../ruleApi/targetBslCalls';
import { memberAccessIndex } from '../analysis/bsl/memberAccesses';
import type { BslFlowResult, BslFlowSelection, BslMemberAccessesResult } from '../contracts/bslFlow';
import { normalizeBslFlowSelection, normalizeBslMemberAccessesSelection } from '../ruleApi/bslFlowSelection';
import { computeMemberAccesses, emptyFlow, projectFlow, projectMemberAccesses } from '../ruleApi/targetBslFlow';
import { createPathAssignments } from '../analysis/bsl/pathAssignments';
import { flowIndex } from '../analysis/bsl/flowIndex';
import { createLocalValueFacts } from '../analysis/bsl/localValueFacts';
import { emptyBslCallsSelection, normalizeBslCallsSelection, normalizeBslCallSitesSelection } from '../ruleApi/bslCallsSelection';
import { callSyntax } from '../analysis/bsl/callSyntax';
import type {
	BslCallsResult, BslCallsSelection, BslCallSitesResult, BslDirectCallsSelection,
	BslFlowCallsResult, BslFlowCallsSelection, BslLocalCallsSelection,
} from '../contracts/bslCalls';
import { flowCalls } from '../ruleApi/flowCalls';
import { projectBslCalls, projectCallSyntax } from '../ruleApi/targetBslCalls';
import { targetBslLayout } from '../ruleApi/targetBslLayout';
import { normalizeBslBodiesSelection, normalizeBslTokensSelection, normalizeBslVariablesSelection } from '../ruleApi/bslLayoutSelection';
import { noExtraArgs } from '../ruleApi/bslSelection';
import { normalizeWords, requiresWorker, targetNamingAnalysis, targetWords } from '../ruleApi/targetNamingAnalysis';
import { createBranchTracker } from '../analysis/bsl/branchTracker';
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
import { createModuleInfo } from '../analysis/bsl/moduleInfo';
import type { BslAnalysisResult, BslModel } from '../analysis/bsl/types';
import { analyzeQueries } from '../analysis/sdbl/analyzeQueries';
import { targetQueryResults } from '../ruleApi/queryResults';
import { normalizeQueryPackagesSelection } from '../ruleApi/querySelection';
import { targetQuerySemantics } from '../ruleApi/targetQuerySemantics';
import { unwrapGroups as unwrapExpression } from '../analysis/sdbl/syntax/queryExpressions';
import type { QueryAnalysisResult } from '../analysis/sdbl/syntax/types';
import type { QueryExpression, QueryPackagesResult, QueryPackagesSelection, SdblApi } from '../contracts/query';
import { createSourceCache } from '../cache/cache';
import { freezeSnapshot } from '../core/freezeSnapshot';
import { TargetMetadata } from '../ruleApi/metadataApi';
import type { ConfigurationProperties, DependencySnapshot, TargetSnapshot } from '../contracts/targets';
import type { BslApi, EffectiveRuleSettings, RuleContext, RuleDefinition, RuleInput } from '../contracts/rule';
import { normalizeIssues, unpackRuleResult } from './normalizeIssues';
import { errorStatus, SourceDataError, sourceError } from '../core/sourceError';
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
	let syntax: ReturnType<typeof callSyntax> | undefined;
	let moduleCalls: ReturnType<typeof callFacts> | undefined;
	let callerIndex: ReturnType<typeof createCallScopeIndex> | undefined;
	const providerDigests = new WeakMap<DependencySnapshot, string>();
	let prospective: ReturnType<typeof prospectiveCallScope> | undefined;
	let formAssignments: ReturnType<typeof assignmentFacts> | undefined;
	const querySemantics = targetQuerySemantics(token, source);
	const assertTargetActive = () => {
		if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
	};
	const getCallerIndex = (analysis: Extract<BslAnalysisResult,{status:'ready'}>) =>
		callerIndex ??= createCallScopeIndex(analysis.model, assertTargetActive);
	const getModuleCalls = (analysis: BslAnalysisResult | undefined) => moduleCalls ??= callFacts(
		analysis, assertTargetActive, analysis?.status === 'ready' ? getCallerIndex(analysis) : undefined);
	let memberIndex: ReturnType<typeof memberAccessIndex> | undefined;
	let flow: ReturnType<typeof flowIndex> | undefined;
	let paths: ReturnType<typeof createPathAssignments> | undefined;
	let scopes: ReturnType<GetVariableScopes> | undefined;
	const getScopes: GetVariableScopes = model => {
		if (scopes?.model !== model) { scopes = buildVariableScopes(model, assertTargetActive); }
		return scopes;
	};
	const layoutAnalysis = targetBslLayout(assertTargetActive);
	let queryIndex: ReturnType<typeof layoutAnalysis.indexFor> | undefined;
	const namingAnalysis = targetNamingAnalysis(assertTargetActive, getScopes);
	const getFlow = (model: BslModel) => flow ??= flowIndex(model, layoutAnalysis.indexFor(model), assertTargetActive, getScopes);
	let localFacts: ReturnType<typeof createLocalValueFacts> | undefined;
	const { moduleInfo } = createModuleInfo(project, target);
	const retryCancelled = (e: unknown) => e instanceof SourceDataError && e.code === 'cancelled';
	const configuration = createSourceCache<'configuration', Promise<ConfigurationProperties>>(retryCancelled);
	const detail = createSourceCache<'target',Promise<TargetSnapshot>>(retryCancelled);
	const memberFacts = createSourceCache<'members', { result: ReturnType<typeof computeMemberAccesses>; reads: Set<string> }>();
	const bslAnalysis = createSourceCache<'bsl',Promise<BslAnalysisResult>>(retryCancelled);
	const queryAnalysis = createSourceCache<'queries', Promise<QueryAnalysisResult>>(retryCancelled);
	const projectQueries = targetQueryResults(assertTargetActive);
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
		const getQueryAnalysis = () => queryAnalysis.getOrCompute('queries', () => getBslAnalysis().then(bsl => analyzeQueries(bsl, token)));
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
		const unsupportedBsl = 'Анализ BSL доступен только для модуля.';
		function collect<T>(extra: unknown[], prepare: () => {
			worker?: boolean;
			empty?: () => T;
			project: (analysis: Extract<BslAnalysisResult, { status: 'ready' }>) => T;
		}) {
			return track((async () => {
				assertActive();
				noExtraArgs(extra);
				const request = prepare();
				if (target.sourceKind !== 'bsl') { throw new SourceDataError('unsupportedSource', unsupportedBsl); }
				if (request.worker && requiresWorker()) { return freezeSnapshot({ status: 'skipped', reason: 'worker-required' } as const); }
				if (request.empty) { return request.empty(); }
				const result = await trackAnalysis(unsupportedBsl, async () => {
					const analysis = await getBslAnalysis();
					assertActive();
					return analysis.status === 'skipped' ? analysis : request.project(analysis);
				});
				assertActive();
				return result;
			})());
		}
		function unwrapGroups<T extends QueryExpression | null | undefined>(expression: T): T extends null | undefined ? T : QueryExpression;
		function unwrapGroups(expression: QueryExpression | null | undefined, ...extra: unknown[]) {
			assertActive();
			noExtraArgs(extra);
			return expression === null || expression === undefined ? expression : unwrapExpression(expression, assertActive);
		}
		function packages<const S extends QueryPackagesSelection>(input: S): Promise<QueryPackagesResult<S>>;
		function packages(input?: QueryPackagesSelection): Promise<QueryPackagesResult>;
		function packages(input?: unknown, ...extra: unknown[]): Promise<QueryPackagesResult> {
			return track((async (): Promise<QueryPackagesResult> => {
				assertActive();
				noExtraArgs(extra);
				const selection = normalizeQueryPackagesSelection(input);
				if (target.sourceKind !== 'bsl') { throw new SourceDataError('unsupportedSource', unsupportedQuery); }
				if (selection.needsLayout && requiresWorker()) {
					return freezeSnapshot({ status: 'skipped', reason: 'worker-required' });
				}
				const result = await trackAnalysis(unsupportedQuery, async () => {
					if (selection.needsLayout && !queryIndex) {
						const bsl = await getBslAnalysis();
						assertActive();
						if (bsl.status === 'skipped') { return bsl; }
						queryIndex ??= layoutAnalysis.indexFor(bsl.model);
					}
					const analysis = selection.semantics
						? await querySemantics(ruleId, getQueryAnalysis, usedQueryReads, selection.semantics)
						: await getQueryAnalysis();
					assertActive();
					if (selection.semantics) { metadata.remember(analysis); }
					return projectQueries(analysis, selection, selection.needsLayout ? queryIndex : undefined);
				});
				assertActive();
				return result;
			})());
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
			const ruleMetadata = metadata.forRule(ruleId, usedMetadataReads, usedRoleUris, assertActive, track);
			const readCommonFlags = (...args: unknown[]) => track((async () => {
				assertActive();
				noExtraArgs(args);
				if (moduleInfo().kind !== 'common') { return undefined; }
				usedCommonModuleFlags = true;
				const { flags } = await commonModuleFlags.getOrCompute('flags', () =>
					(source(ruleId, { kind: 'readCommonModuleFlags' }) as Promise<CommonModuleFlagsRead>).then(freezeSnapshot));
				assertActive();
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
			function checkCallSource(): void {
				if (target.sourceKind !== 'bsl' && target.sourceKind !== 'form') {
					throw new SourceDataError('unsupportedSource', 'Анализ вызовов доступен только для формы или модуля BSL.');
				}
			}
			function callSites(input?: unknown, ...extra: unknown[]): Promise<BslCallSitesResult> {
				return track((async (): Promise<BslCallSitesResult> => {
					assertActive();
					noExtraArgs(extra);
					const selection = normalizeBslCallSitesSelection(input);
					checkCallSource();
					if (requiresWorker()) { return freezeSnapshot({ status: 'skipped', reason: 'worker-required' }); }
					if (target.sourceKind !== 'bsl') { return freezeSnapshot({ status: 'skipped', reason: 'not-applicable' }); }
					if (selection.filter?.calleeNames.length === 0) { return freezeSnapshot({ status: 'ready', records: [] }); }
					usedInputs.add('target');
					const analysis = await getBslAnalysis();
					assertActive();
					if (analysis.status === 'skipped') { return analysis; }
					syntax ??= callSyntax(analysis.model, moduleInfo(), assertTargetActive);
					const result = projectCallSyntax(selection, syntax, assertActive);
					assertActive();
					return result;
				})());
			}
			function calls(input: BslLocalCallsSelection | BslDirectCallsSelection): Promise<BslCallsResult>;
			function calls(input: BslFlowCallsSelection): Promise<BslFlowCallsResult>;
			function calls(input: BslCallsSelection): Promise<BslCallsResult | BslFlowCallsResult>;
			function calls(input: BslCallsSelection, ...extra: unknown[]) {
				return track((async (): Promise<BslCallsResult | BslFlowCallsResult> => {
					assertActive();
					noExtraArgs(extra);
					const selection = normalizeBslCallsSelection(input);
					checkCallSource();
					if (requiresWorker()) { return freezeSnapshot({ status: 'skipped', reason: 'worker-required' }); }
					const form = target.form;
					if (target.sourceKind === 'bsl' ? moduleInfo().kind === 'form' : !form) {
						return freezeSnapshot({ status: 'skipped', reason: 'not-applicable' });
					}
					if (emptyBslCallsSelection(selection)) {
						return freezeSnapshot({ status: 'ready', complete: true, records: [], providers: [],
							...(selection.flow && { uri: targetUri, sourceVersion }) });
					}
					const uri = form?.moduleUri ?? targetUri;
					if (!form) { usedInputs.add('target'); }
					const analysis = form ? await moduleAnalysis(uri) : await getBslAnalysis();
					assertActive();
					if (!analysis) { return freezeSnapshot({ status: 'skipped', reason: 'incomplete' }); }
					if (analysis.status === 'skipped') { return analysis; }
					const facts = getModuleCalls(analysis);
					const services = routes(uri, form);
					const result = selection.flow
						? await flowCalls(getFlow(analysis.model), selection, facts, services)
						: await projectBslCalls(selection, facts, services);
					assertActive();
					return freezeSnapshot(result);
				})());
			}
			function analyzeFlow<S extends BslFlowSelection['section']>(input: Extract<BslFlowSelection, { section: S }> & { readonly section: S }): Promise<BslFlowResult<S>>;
			function analyzeFlow(input: BslFlowSelection): Promise<BslFlowResult>;
			function analyzeFlow(input: BslFlowSelection, ...extra: unknown[]) {
				return track((async (): Promise<BslFlowResult> => {
					assertActive();
					noExtraArgs(extra);
					const s = normalizeBslFlowSelection(input), section = s.section;
					if (requiresWorker()) { return freezeSnapshot({ status: 'skipped', section, reason: 'worker-required' }); }
					if (target.sourceKind !== 'bsl' && !(section === 'pathAssignments' && target.sourceKind === 'form' && target.form)) { return freezeSnapshot({ status: 'skipped', section, reason: 'not-applicable' }); }
					if (emptyFlow(s)) {
						const base = { status: 'ready' as const, uri: targetUri, sourceVersion, records: [] };
						return freezeSnapshot(section === 'localPatterns' ? { ...base, section, localNames: [] } : section === 'pathAssignments' ? { status:'ready' as const, section, records:[], complete:true } : { ...base, section });
					}
					const form = target.sourceKind === 'form' ? target.form : undefined;
					if (!form) { usedInputs.add('target'); }
					const analysis = form ? await moduleAnalysis(form.moduleUri) : await getBslAnalysis();
					assertActive();
					if (!analysis) { return freezeSnapshot({status:'skipped',section,reason:'incomplete'}); }
					if (analysis.status === 'skipped') { return freezeSnapshot({ ...analysis, section }); }
					if (s.section === 'pathAssignments') {
						const {model}=analysis;
						const index=paths ??= createPathAssignments(model,layoutAnalysis.indexFor(model),assertTargetActive);
						const result=index.select(s,()=>index.context(getCallerIndex(analysis),getModuleCalls(analysis),getScopes(model),s.include?.prefixMembers));
						assertActive();
						return result;
					}
					if (s.section === 'mutations') {
						const methods = s.filter?.methodNames && new Set(s.filter.methodNames.map(n => n.toLowerCase()));
						const found = analysis.model.bodies.some(body => {
							assertActive(); return 'name' in body && (!methods || methods.has(body.name.text.toLowerCase()));
						});
						if (!found) {
							return freezeSnapshot({ status: 'ready', section: s.section, uri: analysis.model.uri,
								sourceVersion: analysis.model.sourceVersion, records: [] });
						}
					}
					const index = getFlow(analysis.model);
					const getLocalFacts = () => localFacts ??= createLocalValueFacts(index, moduleInfo().kind === 'common', assertTargetActive);
					const result = await projectFlow(s, index, () => getModuleCalls(analysis), routes(targetUri, undefined), getLocalFacts, getQueryAnalysis);
					assertActive();
					return freezeSnapshot(result);
				})());
			}
			function memberAccesses(input?: unknown, ...extra: unknown[]): Promise<BslMemberAccessesResult> {
				return track((async (): Promise<BslMemberAccessesResult> => {
					assertActive();
					noExtraArgs(extra);
					const selection = normalizeBslMemberAccessesSelection(input);
					if (requiresWorker()) { return freezeSnapshot({ status: 'skipped', reason: 'worker-required' }); }
					if (target.sourceKind !== 'bsl') { return freezeSnapshot({ status: 'skipped', reason: 'not-applicable' }); }
					if (selection.filter?.access?.length === 0 || selection.filter?.names?.length === 0) {
						return freezeSnapshot({ status: 'ready', uri: targetUri, sourceVersion, records: [], incomplete: [] });
					}
					usedInputs.add('target');
					const analysis = await getBslAnalysis();
					assertActive();
					if (analysis.status === 'skipped') { return analysis; }
					const entry = memberFacts.getOrCompute('members', () => {
						const reads = new Set<string>();
						const service = metadata.forRule(ruleId, reads, new Set(), assertActive, track);
						memberIndex ??= memberAccessIndex(analysis.model, assertTargetActive);
						return { reads, result: computeMemberAccesses(memberIndex, moduleInfo(), service, assertActive) };
					});
					try {
						const facts = await entry.result;
						memberIndex = undefined;
						assertActive();
						const result = projectMemberAccesses(facts, selection, assertActive);
						assertActive();
						return result;
					} finally {
						for (const key of entry.reads) { usedMetadataReads.add(key); }
					}
				})());
			}
			const context: RuleContext = {
				project, target, sourceVersion, settings: freezeSnapshot(settings), cancellation,
				checkCancellation,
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
				bsl: Object.freeze<BslApi>({
					moduleInfo: (...args: unknown[]) => { noExtraArgs(args); return moduleInfo(); },
					readCommonModuleFlags: readCommonFlags,
					createBranchTracker: (all, resolveFlag, ...extra: unknown[]) => {
						noExtraArgs(extra);
						if (!Number.isInteger(all) || typeof resolveFlag !== 'function') {
							throw new TypeError('Для обработки директив нужны маска и функция разрешения флага.');
						}
						return createBranchTracker(all, resolveFlag);
					},
					callSites, calls, flow: analyzeFlow, memberAccesses,
					exports: (input, ...extra: unknown[]) => track((async () => {
						assertActive();
						noExtraArgs(extra);
						const selection = normalizeBslExportsSelection(input, assertActive);
						if (requiresWorker()) { return freezeSnapshot({status:'skipped',reason:'worker-required'} as const); }
						if (target.sourceKind !== 'bsl') { return freezeSnapshot({status:'skipped',reason:'not-applicable'} as const); }
						if (!selection.requests.length) { return freezeSnapshot({status:'ready',records:[]} as const); }
						usedInputs.add('target');
						const analysis = await getBslAnalysis();
						assertActive();
						if (analysis.status === 'skipped') { return analysis; }
						prospective ??= prospectiveCallScope(getFlow(analysis.model), assertTargetActive, getCallerIndex(analysis));
						const result = await projectBslExports(selection, prospective, {
							module:moduleInfo(),metadata:ruleMetadata,readCommonFlags,readIndex,check:assertActive,
							readFormContext: names => readFormRoots(names,
								(formModule ??= formModuleFacts(analysis, assertTargetActive)).dynamicAttributes === true),
						});
						assertActive();
						return result;
					})()),
					tokens: (input, ...extra: unknown[]) => collect(extra, () => {
						const selection = normalizeBslTokensSelection(input);
						return { project: analysis => layoutAnalysis.tokens(analysis.model, selection, assertActive) };
					}),
					bodies: (input, ...extra: unknown[]) => collect(extra, () => {
						const selection = normalizeBslBodiesSelection(input);
						const { filter, include } = selection;
						return {
							worker: !!(include || filter?.regions),
							empty: filter?.kinds?.length === 0 || filter?.regions?.length === 0
								? () => layoutAnalysis.emptyBodies(selection, targetUri, sourceVersion) : undefined,
							project: analysis => layoutAnalysis.bodies(analysis, selection, namingAnalysis.methods, assertActive),
						};
					}),
					variables: (input, ...extra: unknown[]) => collect(extra, () => {
						const selection = normalizeBslVariablesSelection(input);
						return {
							worker: true,
							empty: !selection.names && !selection.rhs
								? () => freezeSnapshot({ status: 'ready' as const, declarations: [], assignments: [] }) : undefined,
							project: analysis => namingAnalysis.variables(analysis, selection),
						};
					}),
					statements: (...args: unknown[]) => collect(args, () => ({ worker: true, project: a => layoutAnalysis.statements(a.model) })),
					blocks: (...args: unknown[]) => collect(args, () => ({ worker: true, project: a => layoutAnalysis.blocks(a.model) })),
					alignment: (...args: unknown[]) => collect(args, () => ({ worker: true, project: a => layoutAnalysis.alignment(a.model) })),
				}),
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
				sdbl: Object.freeze<SdblApi>({ packages, unwrapGroups }),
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
