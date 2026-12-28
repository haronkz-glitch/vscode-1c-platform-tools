import { applyCoverage, collect, scanOutcome, type ScanFence } from './store/scanLedger';
import { packTickets } from '../workers/storeProtocol';
import type { StoreClient } from '../workers/storeClient';
import { SettingsScanWork, settingsRuleEvidence } from './settingsScanWork';
import { settingsObservation } from './settingsObservation';
import { assignmentFlags } from '../workers/assignmentLifecycle';
import { produceBsl, runSavedBsl, type AcceptUpdate, type IssuedBslTarget, type SavedBslFiles } from './bslProducer';
import type { DispatchClient } from '../workers/dispatchClient';
import type { Revocation, ScanPlan } from '../workers/dispatcherProtocol';
import * as vscode from 'vscode';
import { logger } from '../../../shared/logger';
import { createCache } from '../cache/cache';
import { canonicalFileUri, compareText, projectKeyOf, targetCompare } from './identity';
import { filePath, projectByExplicitRoot } from '../sources/project/projectSource';
import { sourceInputs, TargetInputs } from '../sources/freshness/inputs';
import { prepareRuleSelection, resolveScanSelection, scanFileKind } from './scanSelection';
import { gitCoverage } from './gitCoverage';
import { SourceRegistry } from '../sources/sourceRegistry';
import { RuleRegistry } from './ruleCatalog/ruleRegistry';
import { SettingsProvider } from './settings';
import { CodeStyleEngine, createConfigurationCache, type EnginePair, type WorkerExecution } from '../execution/engine';
import type { WorkerPool } from '../workers/workerPool';
import { IssueStore, type CommitTicket, type CommitEntry, type CommitResult } from './issueStore';
import { ScanWorkQueue, workCancelled } from './scanWorkQueue';
import { persistedVersion } from './sourceVersion';
import type { CodeStyleError, SourceKind, TargetDescriptor } from '../contracts/targets';
import type { PairResult, ProjectSettingsState, ScanResult, ScanScope } from './types';
import type { RuleDefinition } from '../contracts/rule';
import type { SourceInventory, SourceInventoryBatches, SourceProvider, SourceSelection } from '../contracts/sourceProvider';

const log = logger.scope('code-style');
function matchesSelectors(scope: ScanScope, kind: SourceKind): boolean {
	if (scope.mode !== 'partial' || scope.targetKeys?.length) { return true; }
	if (scope.pairs?.some((pair) => pair.targetKey.includes('|' + kind + '|'))) { return true; }
	if (!scope.files?.length) { return !scope.pairs?.length; }
	if (kind === 'bsl' || kind === 'metadata' || kind === 'form') {
		return scope.files.some(uri => scanFileKind(filePath(uri) ?? '') === kind);
	}
	return true;
}
/** Maps a scope to descriptors once, runs independent targets, and delegates commit to Store. */
export class ScanPlanner {
	private readonly work: ScanWorkQueue;
	private readonly updates = new Map<AcceptUpdate, (change: Revocation) => void>();

	revokeBsl(change: Revocation) {
		for (const revoke of this.updates.values()) { revoke(change); }
	}

	updateBsl(update: Parameters<AcceptUpdate>[0], fallback: Parameters<AcceptUpdate>[1]) {
		const claims = new Map<string, number>();
		for (const accept of this.updates.keys()) {
			const ids = accept(update, missed => {
				const uncovered = missed.filter(id => {
					const remaining = claims.get(id)! - 1;
					claims.set(id, remaining);
					return !remaining;
				});
				if (uncovered.length) { fallback(uncovered); }
			});
			for (const id of ids) { claims.set(id, (claims.get(id) ?? 0) + 1); }
		}
		return new Set(claims.keys());
	}

	constructor(
		private readonly rules: RuleRegistry,
		private readonly sources: SourceRegistry,
		private readonly settings: SettingsProvider,
		private readonly engine: CodeStyleEngine,
		private readonly store: StoreClient | Pick<IssueStore, 'applySourceScope' | 'commitTarget' | 'commitMetadata' | 'checkScope' | 'currentScan' | 'sourceScope' |
			'setRuleRevisions' | 'ruleGeneration' | 'inventoryRevision' | 'projectGeneration' | 'resultRevision' |
			'confirmCoverageResolution' | 'fileGeneration' | 'ticket' | 'reconcileFull' | 'applyCoverageInventory' |
			'watchMetadataTargets' | 'retainInput' | 'invalidateBslRetryInput' | 'currentBslResult' | 'planSettingsRoutes' |
			'selectMissingBatch' | 'forgetReusedTarget' | 'releaseReuse' | 'collectReused'>,
		private readonly pool?: WorkerPool,
		private readonly syncSources = (key: string, state: ProjectSettingsState): void => {
			this.store.applySourceScope(key, state.sourceError ? undefined : new Set(state.disabledSources));
		},
		private readonly eventVersions?: () => (uri: string) => string | null | undefined,
		private readonly watching: (key: string) => boolean = () => false,
	) { this.work = new ScanWorkQueue(pool); }

	dispose(): void { this.work.dispose(); }

	private async commitResults(target: TargetDescriptor, entries: readonly CommitEntry[]): Promise<CommitResult[]> {
		if (!('commitTarget' in this.store)) { throw new Error('Не зарегистрировано назначение Store.'); }
		if (target.sourceKind === 'bsl') {
			return this.store.commitTarget(entries.map(entry => entry.status === 'skipped' && !entry.ticket.sourceVersion && target.sourceVersion
				? { ...entry, ticket: { ...entry.ticket, sourceVersion: target.sourceVersion } } : entry));
		}
		return this.store.commitMetadata(entries);
	}

	async scan(requested: ScanScope, runId: string, sequence: number, token: vscode.CancellationToken,
		cancellationForRule: (ruleId: string) => vscode.CancellationToken = () => token,
		onStart?: () => void, savedBsl?: SavedBslFiles, settingsReconcile = false): Promise<ScanResult> {
		try { return await this.runScan(requested, runId, sequence, token, cancellationForRule, onStart, savedBsl, settingsReconcile); }
		finally {
			if (this.pool?.storeClient) { this.pool.storeClient.endPlanning(runId); }
			else if (settingsReconcile) { this.store.releaseReuse(runId); }
		}
	}

	private async runScan(requested: ScanScope, runId: string, sequence: number, token: vscode.CancellationToken,
		cancellationForRule: (ruleId: string) => vscode.CancellationToken = () => token,
		onStart?: () => void, savedBsl?: SavedBslFiles, settingsReconcile = false): Promise<ScanResult> {
		const remote = this.pool?.storeClient;
		await remote?.ready();
		const storeGeneration = remote?.storeGeneration;
		let scope = requested;
		const key = projectKeyOf(scope.projectRoot);
		const check = this.store.checkScope(key);
		const checkMode = check.mode, checkScopeRevision = check.revision;
		const changed = check.changed;
		let sourceScopeRevision: number | undefined;
		const registryRevision = this.rules.registryRevision;
		const ruleDefinitionRevisions: Record<string, number> = Object.create(null);
		const result = (status: ScanResult['status'], errors: readonly CodeStyleError[] = []): ScanResult =>
			this.store.currentScan({ runId, projectKey: key, requested, registryRevision, ruleDefinitionRevisions,
				checkMode, checkScopeRevision, sourceScopeRevision, inventorySources: [],
				actualTargets: [], pairs: [], complete: status === 'noApplicableRules', status, issues: 0, errors });
		if (token.isCancellationRequested) { return result('cancelled'); }
		if (scope.mode === 'partial' && !scope.files?.length && !scope.targetKeys?.length && !scope.pairs?.length) {
			return result('unsupported', [{
				code: 'emptyScope', projectKey: key, message: 'Для частичной проверки укажите файл, цель или пару.',
			}]);
		}

		// Capture settings and register the current revision BEFORE any project-resolution await.
		// Commit will also re-check the live per-rule revision inside IssueStore.
		const configured = this.settings.safeRead(scope.projectRoot);
		if (check.error) { return result('error', [check.error]); }
		if (configured.checkModeError || (configured.checkMode !== undefined && configured.checkMode !== checkMode) ||
			(checkMode !== 'all' && !changed)) {
			return result('error', [{ code: configured.checkModeError ? 'invalidSettings' : 'gitStatusUnavailable',
				projectKey: key, message: configured.checkModeError ?? 'Область текущих изменений Git недоступна.' }]);
		}
		if (check.gitPending) { return result('stale'); }
		this.syncSources(key, configured);
		const sourceScope = this.store.sourceScope;
		const snapshot = sourceScope.snapshot(key);
		sourceScopeRevision = snapshot.revision;
		if (!configured.settings || configured.sourceError) {
			return result('error', [{
				code: 'invalidSettings', message: configured.sourceError ?? configured.error ?? 'Настройки недоступны.', projectKey: key,
			}]);
		}
		const effective = configured.settings;
		const dispatchSavedBsl = effective.scanOnSave && checkMode === 'all' && !changed && scope.mode === 'partial' &&
			scope.files?.length && !scope.targetKeys?.length && !scope.pairs?.length ? savedBsl : undefined;
		const registry = this.rules.list();
		const revisions = Object.fromEntries(registry.map((rule) => [rule.id, effective.rules[rule.id]?.revision]));
		const pairsOnly = scope.mode === 'partial' && (scope.pairs?.length ?? 0) > 0 &&
			!scope.files?.length && !scope.targetKeys?.length;
		const requestedIds = scope.ruleIds
			? [...new Set([...scope.ruleIds, ...(scope.pairs ?? []).map((pair) => pair.ruleId)])]
			: pairsOnly ? [...new Set((scope.pairs ?? []).map((pair) => pair.ruleId))] : undefined;
		const selected = this.rules.select(effective, { ruleIds: requestedIds, kinds: scope.sourceKinds });
		const bindings = new Map(selected.map(rule => [rule.id, this.rules.bindingOf(rule.id)!]));
		const relevant = registry.filter((rule) => (!requestedIds || requestedIds.includes(rule.id)) &&
			(!scope.sourceKinds || rule.sourceKinds.some((kind) => scope.sourceKinds!.includes(kind))));
		for (const rule of relevant) { ruleDefinitionRevisions[rule.id] = this.rules.revisionOf(rule.id)!; }
		this.store.setRuleRevisions(key, revisions, true, settingsRuleEvidence(this.rules, effective));
		const coverage = gitCoverage(check, sourceKey => snapshot.enabled(sourceKey), requested);
		const gitStatus = coverage.errors.length ? coverage.available ? 'partial' : 'error' : undefined;
		const errors: CodeStyleError[] = [...coverage.errors, ...relevant.flatMap((rule) => configured.ruleErrors?.[rule.id] ?
			[{ code: 'invalidSettings', projectKey: key, ruleId: rule.id, message: configured.ruleErrors[rule.id] }] : [])];
		const ruleEpochs = Object.fromEntries(relevant.map((rule) => [rule.id, this.store.ruleGeneration(key, rule.id)]));
		if (!selected.length && scope.sourceKeys === undefined && (scope.mode === 'full' || !snapshot.hasDisabled)) {
			return { ...result(gitStatus ?? (errors.length ? 'error' : 'noApplicableRules'), errors), ruleEpochs };
		}
		const inventoryEpoch = this.store.inventoryRevision(key);
		const projectEpoch = this.store.projectGeneration(key);
		const observedAt = 'resultRevision' in this.store ? this.store.resultRevision(key) : await this.store.resultRevisionFor(key);

		let resolvedProject: Awaited<ReturnType<typeof projectByExplicitRoot>>;
		try { resolvedProject = await projectByExplicitRoot(scope.projectRoot); }
		catch (error) {
			log.error('Разрешение проекта: ' + (error instanceof Error ? error.stack ?? error.message : String(error)));
			const failure = {
				code: 'projectResolveFailed', message: error instanceof Error ? error.message : String(error),
				projectKey: key,
			};
			if (!token.isCancellationRequested) { this.store.confirmCoverageResolution(key, projectEpoch, sequence, failure); }
			return result('error', [failure]);
		}
		if (token.isCancellationRequested) { return result('cancelled'); }
		if (sourceScope.snapshot(key).revision !== snapshot.revision || this.store.projectGeneration(key) !== projectEpoch) {
			return result('stale');
		}
		if (!resolvedProject) {
			const failure = {
				code: 'unknownProject', message: 'Проект отсутствует среди известных проектов и кандидатов.', projectKey: key,
			};
			this.store.confirmCoverageResolution(key, projectEpoch, sequence, failure);
			return result('unsupported', [failure]);
		}
		this.store.confirmCoverageResolution(key, projectEpoch, sequence);
		const project = resolvedProject;
		remote?.project(project);
		sourceInputs(project).changed = this.eventVersions?.();
		const selection = resolveScanSelection(project, requested, changed);
		if (selection.unknown.length) {
			return result('unsupported', selection.unknown.map(sourceKey => ({
				code: 'unknownSource', sourceKey, projectKey: key,
				message: 'В проекте отсутствует запрошенный источник: ' + sourceKey,
			})));
		}
		const current = (sourceKey: string) => this.store.projectGeneration(key) === projectEpoch && snapshot.enabled(sourceKey) &&
			sourceScope.snapshot(key).current(sourceKey, snapshot.generation(sourceKey));
		const initial = selection.select(current);
		const allowed = new Set(initial.sourceKeys);
		scope = initial.scope;
		if (!allowed.size || !selected.length) {
			const missing = selection.missing(allowed.size ? selection.select(() => false).scope : scope, []);
			return { ...result(gitStatus ?? (missing.length ? 'unsupported' : errors.length ? 'error' : 'noApplicableRules'), [...errors, ...missing]),
				inventoryTargetCount: changed && selected.length ? 0 : undefined, ruleEpochs };
		}
		const selectedRules = selected.map(rule => {
			const { area, category, severity } = effective.rules[rule.id];
			return { id: rule.id, area, category, severity, sourceKinds: [...rule.sourceKinds] };
		});
		const ruleRevisions = Object.fromEntries(selected.map((rule) => [
			rule.id, effective.rules[rule.id].revision,
		]));
		const kinds = [...new Set(selected.flatMap((rule) => rule.sourceKinds).filter((kind) =>
			(!scope.sourceKinds || scope.sourceKinds.includes(kind)) && matchesSelectors(scope, kind)))].sort(compareText);
		const inventorySources = initial.sourceKeys.filter(key => !changed || kinds.some(kind => changed.hasSource(key, kind)));
		const allTargetKinds = scope.mode === 'partial' && scope.sourceKinds !== undefined &&
			registry.every((rule) => rule.sourceKinds.every((kind) => !matchesSelectors(scope, kind) || scope.sourceKinds!.includes(kind)));
		if (kinds.length === 0) {
			const explicit = scope.mode === 'partial' && Boolean(scope.files?.length || scope.targetKeys?.length || scope.pairs?.length);
			return { ...result(gitStatus ?? (explicit ? 'unsupported' : 'noApplicableRules'),
				[...errors, ...(explicit && !gitStatus ? [{ code: 'unsupportedSource', message: 'Нет поставщика для выбранной цели.', projectKey: key }] : [])]),
				selectedRules };
		}
		const rulesForTarget = prepareRuleSelection(scope, selected);
		const ticketProject = IssueStore.projectSnapshot(project);
		if (remote) {
			await remote.openRun({ project: ticketProject, runId, projectKey: key, projectGeneration: projectEpoch, sequence,
				checkScopeRevision, sourceScopeRevision: snapshot.revision }, storeGeneration!);
		}
		const reuse = settingsReconcile ? new SettingsScanWork(this.store, key, runId,
			settingsObservation(project, this.watching(key)), rulesForTarget) : undefined;
		if (reuse) {
			await reuse.plan(inventorySources, kinds, selected, scope.mode === 'full' && !changed);
			if (token.isCancellationRequested) { return result('cancelled'); }
		}
		const inventories = new Map<SourceKind, SourceInventory>();
		const coveredSources = new Set<string>();
		// Inventory ownership is per source/kind. No synthetic empty inventory is fed to reconciliation.
		const coversSource = (source: string, kind: SourceKind) => !!reuse &&
			selected.filter(rule => rule.sourceKinds.includes(kind)).every(rule => !reuse.needs(source, kind, rule.id));
		const addCoveredCount = (finished: ScanResult): ScanResult => {
			if (!coveredSources.size) { return finished; }
			const saved = new Set(finished.pairs.filter(pair => {
				const target = selection.scanTarget(pair.targetKey);
				return target && coveredSources.has(JSON.stringify([target.sourceKey, target.kind]));
			}).map(pair => pair.targetKey));
			return { ...finished, inventoryTargetCount: inventoryTargetCount + saved.size };
		};
		const coverageUpdates: (() => void)[] = [];
		const sourceCompleteness: Partial<Record<SourceKind, boolean>> = {};
		const pairs: PairResult[] = [];
		const checkedTargets = new Set<string>();
		const totals = { issues: 0, errors, pairs, checkedTargets };
		const included = new Set<string>(), retain = new Map<string, string | undefined>();
		const coverageFacts: ScanFence['coverage'] = [], reconciliation: ScanFence['reconcile'] = [];
		let inventoryTargetCount = 0;
		let unsupported = false, cancelled = false, started = false;
		const configurations = createConfigurationCache();
		const markStarted = () => { if (!started) { started = true; onStart?.(); } };
		const runWork = <T>(kind: SourceKind, workToken: vscode.CancellationToken, callback: (operationId?: number) => Promise<T>, target = false): Promise<T> =>
			this.work.run(runId, kind, effective.maxConcurrency, workToken, async operationId => {
				markStarted();
				if (workToken.isCancellationRequested) { throw workCancelled; }
				return callback(operationId);
			}, target ? storeGeneration : undefined);

		const executeTarget = async (provider: SourceProvider, target: TargetDescriptor,
			rules: readonly RuleDefinition[], targetToken: vscode.CancellationToken, inputs: TargetInputs, register: WorkerExecution['register'], operationId?: number, describedBsl = false): Promise<readonly EnginePair[]> => {
			try {
				const execution: WorkerExecution | undefined = this.pool && {
					runId, bindings, operationId, pool: this.pool, register,
					describedBsl,
					dispatch: (targetToken, execute) => this.work.ready(target.sourceKind, targetToken, execute),
				};
				return (await this.engine.checkTarget(project, target, provider, rules,
					effective.rules, targetToken, inputs, cancellationForRule, configurations, execution)).pairs;
			} catch (error) {
				if (remote) { throw error; }
				const technical: CodeStyleError = {
					code: 'targetCheckFailed', sourceKind: target.sourceKind, message: String(error),
					projectKey: key, targetKey: target.targetKey,
				};
				log.error('Проверка цели: ' + (error instanceof Error ? error.stack ?? error.message : error));
				return rules.map(rule => ({ ruleId: rule.id, target, status: 'error', sourceVersion: '',
					dependencies: [], issues: [], error: { ...technical, ruleId: rule.id } }));
			}
		};
		const checkTarget = async (provider: SourceProvider, target: TargetDescriptor,
			targetToken: vscode.CancellationToken, operationId?: number, describedBsl = false): Promise<readonly CommitResult[]> => {
			if (!current(target.sourceKey)) { return []; }
			const rules = reuse ? reuse.rules(target) : rulesForTarget(target);
			if (rules.length === 0) { return []; }
			const inputs = new TargetInputs(project, target, uri => this.store.fileGeneration(uri),
				uri => this.store.retainInput(key, uri));
			const releaseTarget = this.store.retainInput(key, canonicalFileUri(target.uri));
			const inputProof = inputs.proof({ project: ticketProject, runId, sequence });
			try {
				const tickets = new Map<string, CommitTicket>();
				for (const rule of rules) {
					const { area, category, severity, revision } = effective.rules[rule.id];
					tickets.set(rule.id, this.store.ticket({
						inputProof, runId, sequence, project: ticketProject, projectKey: key, projectGeneration: projectEpoch,
						ruleId: rule.id, settingsGeneration: ruleEpochs[rule.id], ruleDefinitionRevision: ruleDefinitionRevisions[rule.id],
						area, category, severity, target, settingsRevision: revision,
						sourceScopeGeneration: snapshot.generation(target.sourceKey),
						sourceVersion: '', cancellation: cancellationForRule(rule.id),
					}));
				}
				let transferred = false;
				const serialize = (indexFor: (id: string) => number) => packTickets(tickets.values(), ticketProject, target, indexFor);
				const register: WorkerExecution['register'] = remote && ((operation, local) => {
					transferred = true;
					operation.plan = { storeGeneration: storeGeneration!, tickets: serialize(id => operation.index(id) ?? 0), local: local.map(({ target: _target, ...pair }) => pair) };
				});
				const executed = await executeTarget(provider, target, rules, targetToken, inputs, register, operationId, describedBsl);
				if (transferred) { return []; }
				if (remote && operationId !== undefined) {
					const flags = assignmentFlags(rules.length, true);
					const refresh = () => {
						if (targetToken.isCancellationRequested) { Atomics.store(flags, 0, 1); }
						rules.forEach(({ id }, index) => {
							if (cancellationForRule(id).isCancellationRequested) { Atomics.store(flags, index + 1, 1); }
						});
					};
					const subs = [...new Set([targetToken, ...rules.map(rule => cancellationForRule(rule.id))])]
						.map(token => token.onCancellationRequested(refresh));
					refresh();
					try {
						await remote.register({ type: 'register', operationId, storeGeneration: storeGeneration!,
							task: { target, runId, sourceVersion: '', targetUri: inputs.targetUri, rules: [] },
							local: executed.map(({ target: _target, ...pair }) => pair), tickets: serialize(id => rules.findIndex(rule => rule.id === id) + 1),
							flags: flags.buffer, prefetched: [], inputs: { targetUri: inputs.targetUri, configuration: inputs.configuration,
								ready: inputs.ready, files: new Map([...inputs.files].map(([uri, { generation, value }]) => [uri, { generation, value }])) } });
						return [];
					} finally { for (const sub of subs) { sub.dispose(); } }
				}
				if (!current(target.sourceKey)) { return []; }
				return await this.commitResults(target, executed.map(pair => ({ ...pair, ticket: {
					...tickets.get(pair.ruleId)!, sourceVersion: pair.sourceVersion, dependencies: pair.dependencies, projections: pair.projections,
				} })));
			} finally { inputs.dispose(); releaseTarget(); }
		};
		const recordTargetResults = (target: TargetDescriptor, results: readonly CommitResult[], applicable: Set<string>,
			rejected: Map<string, Set<string>>, batched = false): void => {
			if ('currentBslResult' in this.store) {
				collect(this.store, target, results, applicable, rejected, totals, sequence, batched);
			} else { included.add(target.targetKey); }
		};

		const isInventoryCurrent = () => this.store.projectGeneration(key) === projectEpoch &&
			(scope.mode === 'partial' || this.store.inventoryRevision(key) === inventoryEpoch);
		let reconciled = true;
		const localReconciliation: Array<() => boolean> = [];
		const localApplicable = new Set<string>();
		const routeGroups = (keys: readonly string[], kind: SourceKind) => {
			if (!reuse) { return [keys]; }
			const groups = new Map<string, string[]>();
			for (const source of keys) {
				const mask = JSON.stringify(selected.filter(rule => rule.sourceKinds.includes(kind) &&
					reuse.needs(source, kind, rule.id)).map(rule => rule.id));
				const group = groups.get(mask) ?? [];
				group.push(source); groups.set(mask, group);
			}
			return [...groups.values()];
		};
		const reconcile = (kind: SourceKind, sourceKeys: readonly string[], applicablePairs: ReadonlySet<string>): boolean => {
			// Do not prune the already-proved source × rule routes with a new, empty inventory.
			return routeGroups(sourceKeys, kind).every(group => {
				const ruleIds = selected.filter(rule => !cancellationForRule(rule.id).isCancellationRequested &&
					(!reuse || (rule.sourceKinds.includes(kind) && reuse.needs(group[0], kind, rule.id)))).map(rule => rule.id);
				const input = { projectKey: key, projectGeneration: projectEpoch, inventoryGeneration: inventoryEpoch, sequence,
					ruleIds, ruleEpochs, ruleDefinitionRevisions, kinds: [kind], sourceKeys: group.filter(key => allowed.has(key) && current(key)) };
				if (!ruleIds.length) { return true; }
				if (remote) { reconciliation.push(input); return true; }
				const local = this.store;
				if (!('reconcileFull' in local)) { throw new Error('Отсутствует маршрут Store.'); }
				if (reuse) {
					for (const id of applicablePairs) { localApplicable.add(id); }
					localReconciliation.push(() => local.reconcileFull({ ...input, applicablePairs: localApplicable }));
					return true;
				}
				return local.reconcileFull({ ...input, applicablePairs });
			});
		};
		const routeError = (kind: SourceKind, code: string, error: unknown, target?: TargetDescriptor): CodeStyleError | undefined => {
			sourceCompleteness[kind] = false;
			if (error === workCancelled) { cancelled = true; return; }
			const failure = { code, sourceKind: kind, projectKey: key, targetKey: target?.targetKey, sourceKey: target?.sourceKey, message: String(error) };
			errors.push(failure);
			log.error('Проверка ' + kind + ': ' + (error instanceof Error ? error.stack ?? error.message : error));
			return failure;
		};
		const recordCoverage = (kind: SourceKind, route: ReturnType<typeof selection.select>, targets: readonly TargetDescriptor[],
			failures: readonly CodeStyleError[], inventoryComplete: boolean, reconciled: boolean,
			rejected = new Map<string, Set<string>>()): void => {
			const input = { key, kind, projectEpoch, inventoryEpoch, observedAt, sequence, ruleEpochs, ruleRevisions,
				ruleDefinitionRevisions, selected: selectedRules, full: route.scope.mode === 'full', inventoryComplete, reconciled,
				sourceKeys: route.sourceKeys.filter(current), generations: Object.fromEntries(route.sourceKeys.map(key => [key, snapshot.generation(key)])),
				targets: targets.map(({ sourceKey, uri }) => ({ sourceKey, uri })), failures,
				cancelled: new Set(selected.filter(rule => cancellationForRule(rule.id).isCancellationRequested).map(rule => rule.id)),
				coverageSelectors: selection.coverageSelectors(kind, route),
				paths: new Map(failures.flatMap(({ targetKey }) => targetKey ? [[targetKey, selection.scanTarget(targetKey)?.file] as const] : [])) };
			const facts = reuse ? routeGroups(input.sourceKeys, kind).map(sourceKeys => ({ ...input, sourceKeys,
				selected: input.selected.filter(rule => rule.sourceKinds.includes(kind) && reuse.needs(sourceKeys[0], kind, rule.id)) })) : [input];
			for (const fact of facts) {
				if (!fact.selected.length) { continue; }
				if (remote) { coverageFacts.push(fact); }
				else { applyCoverage(this.store, fact, rejected); }
			}
		};
		const sourceTokens = createCache((sourceKey: string) => sourceScope.watch(key, [sourceKey], snapshot, token));
		let metadataTargets: vscode.Disposable | undefined;
		const targetToken = (sourceKey: string) => sourceTokens.getOrCompute(sourceKey).token;

		type BslBatchAttempt =
			| { kind: 'completed'; inventory: SourceInventory }
			| { kind: 'retry' }
			| { kind: 'cancelled'; failures: readonly CodeStyleError[] }
			| { kind: 'failed'; failures: readonly CodeStyleError[] };
		const bslError = (code: string, message: string, target?: TargetDescriptor): CodeStyleError => ({
			code, message, projectKey: key, sourceKind: 'bsl',
			...(target && { sourceKey: target.sourceKey, targetKey: target.targetKey, path: filePath(target.uri) }),
		});
		const matchesIssued = (entry: IssuedBslTarget, target: TargetDescriptor) =>
			entry.target.sourceKey === target.sourceKey && entry.generation === snapshot.generation(target.sourceKey) &&
			entry.version === target.sourceVersion;
		const markConflict = (staleByTarget: Map<string, CodeStyleError>, target: TargetDescriptor) => {
			if (!staleByTarget.has(target.targetKey)) {
				staleByTarget.set(target.targetKey, bslError('staleSource', 'Версия цели изменилась во время обхода.', target));
			}
		};
		const saves = new Map<string, (accepted?: readonly PairResult[]) => void>();
		let planId: number | undefined;
		const bslPlan = (dispatcher: DispatchClient): number => {
			if (planId !== undefined) { return planId; }
			const rules: ScanPlan['rules'] = selected.flatMap(rule => {
				const binding = bindings.get(rule.id)!;
				if (!rule.sourceKinds.includes('bsl') || binding.kind === 'unbound') { return []; }
				return [{ ...binding, settings: effective.rules[rule.id],
					...(rule.prefetch?.includes('target') && { prefetchBslTarget: true as const }) }];
			});
			planId = dispatcher.nextId();
			dispatcher.send({ type: 'plan', id: planId, plan: { project, runId, rules, limit: effective.maxConcurrency, storeGeneration } });
			return planId;
		};
		const runBslBatches = async (provider: SourceProvider, iterator: SourceInventoryBatches,
			enumerationToken: vscode.CancellationToken, issued: Map<string, IssuedBslTarget>,
			staleByTarget: Map<string, CodeStyleError>): Promise<BslBatchAttempt> => {
			let inventory: SourceInventory | undefined;
			const fatalFailures: CodeStyleError[] = [];
			const fail = (error: unknown, linked: vscode.CancellationToken, target?: TargetDescriptor) => {
				if (error === workCancelled && linked.isCancellationRequested) { return; }
				fatalFailures.push(bslError(target ? 'targetCheckFailed' : 'sourceEnumerateFailed', String(error), target));
			};
			const register = (target: TargetDescriptor): IssuedBslTarget | undefined => {
				const { sourceKey, targetKey, sourceVersion } = target;
				if (target.sourceKind !== 'bsl' || target.projectKey !== key || !sourceVersion) {
					fail('Некорректная цель в порции BSL.', enumerationToken);
					return;
				}
				if (!allowed.has(sourceKey) || !current(sourceKey)) { return; }
				const previous = issued.get(targetKey);
				if (previous) {
					if (matchesIssued(previous, target)) { return this.pool?.dispatcher ? previous : undefined; }
					markConflict(staleByTarget, previous.target);
					return;
				}
				const entry = { target, generation: snapshot.generation(sourceKey), version: sourceVersion };
				issued.set(targetKey, entry);
				return entry;
			};
			const dispatcher = this.pool?.dispatcher;
			if (dispatcher) {
				inventory = await produceBsl({
					dispatcher, iterator, issued, token: enumerationToken, updates: this.updates, markStarted,
					project, planId: bslPlan(dispatcher), saves, run: token, runId,
					revokedSources: () => [...allowed].filter(source => !current(source)),
					fail: (error, target) => fail(error, target ? targetToken(target.sourceKey) : enumerationToken, target),
					eligible: target => current(target.sourceKey) && this.store.checkScope(key).revision === checkScopeRevision
						? rulesForTarget(target).filter(rule => !cancellationForRule(rule.id).isCancellationRequested &&
							ruleEpochs[rule.id] === this.store.ruleGeneration(key, rule.id)).map(rule => rule.id) : [],
					check: async (target, operationId) => {
						const linked = targetToken(target.sourceKey);
						if (!linked.isCancellationRequested && current(target.sourceKey)) {
							// A newly saved BSL descriptor has new inputs: discard the old held pairs and use all eligible IDs.
							if (reuse && sourceInputs(project).updated.has(target)) { this.store.forgetReusedTarget(key, runId, target.targetKey); }
							return checkTarget(provider, target, linked, operationId, true);
						}
					},
					register,
					failed: () => !!fatalFailures.length,
				});
			} else {
				let batch: readonly TargetDescriptor[] = [];
				let cursor = 0, pending = 0, advancePending = false, done = false;
				let wake: (() => void) | undefined;
				const settled = () => {
					pending--;
					const resume = wake;
					wake = undefined;
					resume?.();
				};
				// Enumeration and checks share the same bounded window, including work waiting for a slot.
				do {
					while (!token.isCancellationRequested && !enumerationToken.isCancellationRequested && !fatalFailures.length &&
						pending < effective.maxConcurrency && !done && !advancePending) {
						if (cursor === batch.length) {
							advancePending = true;
							pending++;
							void runWork('bsl', enumerationToken, () => iterator.next()).then(step => {
								advancePending = false;
								if (step.done) {
									done = true;
									if (!enumerationToken.isCancellationRequested) { inventory = step.value; }
								} else { batch = step.value; cursor = 0; }
							}).catch(error => fail(error, enumerationToken)).finally(settled);
							break;
						}
						const target = batch[cursor++];
						const entry = register(target);
						if (!entry) { continue; }
						const { sourceKey } = target;
						const linked = targetToken(sourceKey);
						pending++;
						void runWork('bsl', linked, async operationId => {
							if (!linked.isCancellationRequested && current(sourceKey)) {
								entry.results = await checkTarget(provider, target, linked, operationId);
							}
						}).catch(error => fail(error, linked, target)).finally(settled);
					}
					if (!pending) { break; }
					await new Promise<void>(resolve => { wake = resolve; });
				} while (true);
				if (!done) {
					try { await iterator.return({ targets: [], errors: [], revision: '', complete: false }); }
					catch (error) { fail(error, enumerationToken); }
				}
			}
			if (token.isCancellationRequested) { return { kind: 'cancelled', failures: fatalFailures }; }
			if (fatalFailures.length) {
				// A late commit failure does not erase local diagnostics or validate the inventory.
				for (const error of inventory?.errors ?? []) { fatalFailures.push({ ...error, sourceKind: 'bsl' }); }
				return { kind: 'failed', failures: fatalFailures };
			}
			if (!inventory && enumerationToken.isCancellationRequested) { return { kind: 'retry' }; }
			if (inventory) { return { kind: 'completed', inventory }; }
			return { kind: 'failed', failures: [bslError('sourceEnumerateFailed', 'Не получен итоговый список целей BSL.')] };
		};
		const routes = await Promise.allSettled(kinds.map(async (kind) => {
			sourceCompleteness[kind] = false;
			if (token.isCancellationRequested) { return; }
			const route = () => selection.select(key => current(key) && (!changed || changed.hasSource(key, kind)) && !coversSource(key, kind));
			if (reuse) { for (const source of inventorySources) { if (coversSource(source, kind)) { coveredSources.add(JSON.stringify([source, kind])); } } }
			let remaining = changed || reuse ? route() : initial;
			if (!remaining.sourceKeys.length) {
				sourceCompleteness[kind] = true;
				return;
			}
			const provider = this.sources.get(kind);
			if (!provider) {
				unsupported = true;
				const error = { code: 'unsupportedSourceKind', sourceKind: kind,
					message: 'Поставщик не зарегистрирован: ' + kind, projectKey: key };
				errors.push(error);
				coverageUpdates.push(() => recordCoverage(kind, remaining, [], [error], false, false));
				return;
			}
			let inventory: SourceInventory | undefined;
			const applicable = new Set<string>();
			const rejected = new Map<string, Set<string>>();
			const issued = new Map<string, IssuedBslTarget>();
			const staleByTarget = new Map<string, CodeStyleError>();
			let batched = false, retried = false;
			while (remaining.sourceKeys.length && !token.isCancellationRequested) {
				const enumeration = sourceScope.watch(key, remaining.sourceKeys, snapshot, token);
				try {
					const { files, targetKeys, pairs, mode } = remaining.scope;
					const direct = [...new Set([...(targetKeys ?? []), ...(pairs ?? []).map(pair => pair.targetKey)])];
					const sourceSelection: SourceSelection = {
						files: mode === 'partial' ? files : kind === 'bsl' ? changed?.bslFiles(remaining.sourceKeys) :
							kind === 'form' ? changed?.formFiles(remaining.sourceKeys) : undefined,
						targetKeys: mode === 'partial' && direct.length ? direct : undefined,
						sourceKeys: remaining.sourceKeys,
						resolved: selection.resolved,
						changes: mode === 'full' && kind === 'metadata' ? changed?.metadataChanges() : undefined,
						allowsTarget: mode === 'full' && kind === 'metadata' && changed ? target => changed.allows(target) : undefined,
					};
					if (kind === 'bsl' && checkMode === 'all' && !changed && mode === 'full' && provider.enumerateBatches !== undefined) {
						batched = true;
						let attempt: BslBatchAttempt;
						try {
							const iterator = provider.enumerateBatches(project, sourceSelection, enumeration.token);
							attempt = await runBslBatches(provider, reuse ? reuse.batches(iterator) : iterator, enumeration.token, issued, staleByTarget);
						} catch (error) {
							const failures = error === workCancelled && enumeration.token.isCancellationRequested
								? [] : [bslError('sourceEnumerateFailed', String(error))];
							attempt = token.isCancellationRequested ? { kind: 'cancelled', failures }
								: failures.length ? { kind: 'failed', failures } : { kind: 'retry' };
						}
						switch (attempt.kind) {
							case 'completed':
								inventory = attempt.inventory;
								break;
							case 'retry':
								retried = true;
								break;
							case 'cancelled':
							case 'failed': {
								const { failures } = attempt;
								errors.push(...failures);
								const settledTargets: TargetDescriptor[] = [];
								for (const { target, results } of issued.values()) {
									if (results === undefined || !current(target.sourceKey)) { continue; }
									settledTargets.push(target);
									recordTargetResults(target, results, applicable, rejected, true);
								}
								if (attempt.kind === 'cancelled') { cancelled = true; }
								else {
									coverageUpdates.push(() => recordCoverage('bsl', remaining, settledTargets, failures, false, false, rejected));
								}
								return;
							}
						}
					} else {
						const response = await runWork(kind, enumeration.token, () => provider.enumerate(project, sourceSelection, enumeration.token));
						if (!enumeration.token.isCancellationRequested) { inventory = response; }
					}
					if (inventory) { break; }
				} catch (error) {
					if (!enumeration.token.isCancellationRequested) {
						const failure = routeError(kind, 'sourceEnumerateFailed', error);
						if (failure) { coverageUpdates.push(() => recordCoverage(kind, remaining, [], [failure], false, false)); }
						return;
					}
				} finally { enumeration.dispose(); }
				// Retry only the interrupted kind with surviving generations from the original request.
				remaining = route();
			}
			if (!inventory) { return; }
			inventories.set(kind, inventory);
			errors.push(...inventory.errors.map((error) => ({ ...error, sourceKind: kind })));
			const targets = inventory.targets.filter(target => (!batched || target.sourceKind === 'bsl') &&
				target.projectKey === key && allowed.has(target.sourceKey) &&
				current(target.sourceKey)).sort(targetCompare);
			if (changed && kind === 'metadata') { metadataTargets = this.store.watchMetadataTargets(targets); }
			inventoryTargetCount += targets.length;
			const failures = [...inventory.errors];
			if (!inventory.complete && !failures.length) {
				failures.push({ code: 'resultsUnavailable', projectKey: key, sourceKind: kind,
					message: 'Поставщик не подтвердил полный состав целей.' });
			}
			let failed = false;
			const dispatcher = this.pool?.dispatcher;
			if (batched) {
				const report = (error: CodeStyleError) => {
					failures.push(error);
					errors.push(error);
				};
				const retainErrors = ({ target, results }: IssuedBslTarget) => {
					if (remote) { retain.set(target.targetKey, current(target.sourceKey) ? target.sourceKey : undefined); }
					for (const result of results ?? []) {
						if (!result.error) { continue; }
						// Keep the rule diagnostic in the run even when currentScan drops the revoked source.
						const sourceKey = current(target.sourceKey) ? target.sourceKey : undefined;
						errors.push({ ...result.error, sourceKey, sourceKind: kind });
					}
				};
				// On retry, defer the summary until all conflicting inputs have revoked their readers.
				const deferred: { target: TargetDescriptor; results: readonly CommitResult[] }[] = [];
				// Consume matching entries once. Only missing or changed inputs need a retry observation.
				for (const target of targets) {
					const entry = issued.get(target.targetKey);
					if (!entry && reuse?.wasAccounted(target)) { continue; }
					if (!entry || entry.target.sourceKey !== target.sourceKey) {
						report(bslError('resultsUnavailable', 'Цель BSL не была проверена.', target));
						continue;
					}
					if (!matchesIssued(entry, target) && !(entry.sequence && entry.discovered === target.sourceVersion &&
						entry.generation === snapshot.generation(target.sourceKey))) { continue; }
					issued.delete(target.targetKey);
					if (staleByTarget.has(target.targetKey)) {
						retainErrors(entry);
					} else if (entry.revoked && !entry.results) {
						report(bslError(entry.revoked, 'Входные данные BSL изменились во время проверки.', entry.target));
						for (const rule of rulesForTarget(entry.target)) {
							pairs.push({ ruleId: rule.id, sourceKey: target.sourceKey, targetKey: target.targetKey, issues: 0,
								status: cancellationForRule(rule.id).isCancellationRequested ? 'cancelled' : 'stale' });
						}
					} else if (entry.results === undefined) {
						report(bslError('resultsUnavailable', 'Цель BSL не была проверена.', target));
					} else if (retried) {
						deferred.push({ target: entry.target, results: entry.results });
					} else {
						recordTargetResults(entry.target, entry.results, applicable, rejected, true);
					}
				}
				for (const entry of issued.values()) {
					retainErrors(entry);
					if (current(entry.target.sourceKey)) { markConflict(staleByTarget, entry.target); }
				}
				for (const failure of staleByTarget.values()) {
					if (failure.sourceKey && current(failure.sourceKey)) { report(failure); }
				}
				if (retried) {
					for (const { target, generation, version } of issued.values()) {
						const { sourceKey } = target;
						if (!current(sourceKey)) { continue; }
						const linked = targetToken(sourceKey);
						const live = () => !token.isCancellationRequested && !linked.isCancellationRequested &&
							current(sourceKey) && isInventoryCurrent() && this.store.checkScope(key).revision === checkScopeRevision;
						if (!live()) { continue; }
						try {
							await runWork('bsl', linked, async () => {
								if (!live()) { return; }
								let observedVersion: string | null;
								try { observedVersion = await persistedVersion(target.uri, false, true); }
								catch { return; } // An unreadable or dirty file does not prove a change.
								if (live() && observedVersion !== version) {
									this.store.invalidateBslRetryInput({ projectKey: key, projectGeneration: projectEpoch,
										inventoryGeneration: inventoryEpoch, checkScopeRevision, sequence, target,
										sourceScopeGeneration: generation, issuedVersion: version, observedVersion });
								}
							});
						} catch (error) {
							if (error !== workCancelled || !linked.isCancellationRequested) { throw error; }
						}
					}
					for (const { target, results } of deferred) {
						recordTargetResults(target, results, applicable, rejected, true);
					}
				}
			} else {
				const { descriptors } = sourceInputs(project);
				const savedVersion = (target: TargetDescriptor) => dispatchSavedBsl?.files.get(descriptors.get(target)?.uri ?? canonicalFileUri(target.uri));
				const isSaved = (target: TargetDescriptor) => savedVersion(target) !== undefined;
				const scheduled = kind === 'bsl' && dispatcher && dispatchSavedBsl ? targets.filter(isSaved) : [];
				const unscheduled = scheduled.length ? targets.filter(target => !isSaved(target)) : targets;
				let next = 0, cursor = 0, page: TargetDescriptor[] = [], reading: Promise<void> | undefined;
				// Consumers share one outstanding page. A slow target does not stall every target in the next page.
				const nextSettingsTarget = async (): Promise<TargetDescriptor | undefined> => {
					while (!token.isCancellationRequested && !cancelled) {
						if (cursor < page.length) { return page[cursor++]; }
						if (!reading) {
							if (next >= unscheduled.length) { return; }
							const chunk = unscheduled.slice(next, next + 16);
							next += chunk.length;
							reading = reuse!.missing(chunk).then(found => { page = found; cursor = 0; })
								.finally(() => { reading = undefined; });
						}
						await reading;
					}
				};
				const accept = async (target: TargetDescriptor, linked: vscode.CancellationToken, operationId?: number, describedBsl = false) => {
					recordTargetResults(target, await checkTarget(provider, target, linked, operationId, describedBsl), applicable, rejected);
				};
				const failTarget = (error: unknown, target: TargetDescriptor) => {
					if (!current(target.sourceKey) && !token.isCancellationRequested) { return false; }
					const failure = routeError(kind, 'targetCheckFailed', error, target);
					if (failure) { failures.push(failure); }
					failed = true;
					return true;
				};
				const descriptions = dispatcher && dispatchSavedBsl && scheduled.length ? runSavedBsl({
					dispatcher, project, planId: bslPlan(dispatcher), token, files: dispatchSavedBsl,
					targets: scheduled.map(target => {
						const generation = snapshot.generation(target.sourceKey);
						const saved = savedVersion(target);
						const sequence = saved?.generation === generation && saved.version === target.sourceVersion ? saved.sequence : undefined;
						return { target, generation, sequence };
					}),
					targetToken: target => targetToken(target.sourceKey),
					cancelled: target => {
						if (token.isCancellationRequested || !current(target.sourceKey)) { return; }
						for (const rule of rulesForTarget(target)) {
							pairs.push({ ruleId: rule.id, sourceKey: target.sourceKey, targetKey: target.targetKey, status: 'cancelled', issues: 0 });
						}
					},
					check: async (target, operationId, linked) => {
						try { await accept(target, linked, operationId, true); }
						catch (error) { failTarget(error, target); }
					},
				}) : undefined;
				// Keep one request waiting at Dispatcher so a Store terminal can admit it before Host handles settlement.
				const consumersCount = Math.min(effective.maxConcurrency + (remote ? 1 : 0), unscheduled.length);
				const local = Array.from({ length: consumersCount }, async () => {
					while (!token.isCancellationRequested && !cancelled) {
						const target = reuse ? await nextSettingsTarget() : unscheduled[next++];
						if (!target) { break; }
						if (!current(target.sourceKey)) { continue; }
						const linked = targetToken(target.sourceKey);
						try {
							await runWork(kind, linked, operationId => accept(target, linked, operationId), true);
						} catch (error) {
							if (failTarget(error, target)) { return; }
						}
					}
				});
				const consumers = await Promise.allSettled([...local, descriptions]);
				for (const outcome of consumers) {
					if (outcome.status === 'fulfilled') { continue; }
					const failure = routeError(kind, 'targetCheckFailed', outcome.reason);
					if (failure) { failures.push(failure); }
					failed = true;
				}
			}
			if (cancelled || token.isCancellationRequested) { return; }
			if (failed) {
				coverageUpdates.push(() => recordCoverage(kind, remaining, targets, failures, false, false, rejected));
				return;
			}
			sourceCompleteness[kind] = inventory.complete && failures.length === 0;
			if (!isInventoryCurrent()) { return; }
			const confirmedSources = sourceCompleteness[kind] ? remaining.sourceKeys : failures.length && failures.every(error => error.sourceKey)
				? remaining.sourceKeys.filter(sourceKey => !failures.some(error => error.sourceKey === sourceKey)) : [];
			let confirmed = false;
			if (scope.mode === 'full' && confirmedSources.length && reconciled) {
				confirmed = reconcile(kind, confirmedSources, applicable);
				if (!confirmed) { reconciled = false; }
			} else if (inventory.unsupportedSourceKeys?.length) {
				reconcile(kind, inventory.unsupportedSourceKeys, applicable);
			}
			coverageUpdates.push(() => {
				if (confirmed) {
					recordCoverage(kind, { ...remaining, sourceKeys: confirmedSources }, targets, [], true, true, rejected);
				}
				const other = confirmed ? remaining.sourceKeys.filter(sourceKey => !confirmedSources.includes(sourceKey)) : remaining.sourceKeys;
				if (!other.length) { return; }
				recordCoverage(kind, { ...remaining, sourceKeys: other }, targets, failures, sourceCompleteness[kind] === true, false, rejected);
			});
		}));
		if (planId !== undefined) { this.pool!.dispatcher!.send({ type: 'forget', id: planId }); }
		if (!remote) { for (const fallback of saves.values()) { fallback(); } }
		metadataTargets?.dispose();
		for (const linked of sourceTokens.values()) { linked.dispose(); }
		for (const [index, outcome] of routes.entries()) {
			if (outcome.status === 'rejected') {
				const kind = kinds[index];
				const failure = routeError(kind, 'sourceScanFailed', outcome.reason);
				if (failure) { coverageUpdates.push(() => recordCoverage(kind, initial, [], [failure], false, false)); }
			}
		}
		const missing = scope.mode === 'partial' && !token.isCancellationRequested && !cancelled
			? selection.missing(snapshot.revision === sourceScope.snapshot(key).revision ? scope : selection.select(current).scope,
				[...inventories.values()].flatMap((entry) => entry.targets.filter(target => allowed.has(target.sourceKey) && current(target.sourceKey)))) : [];
		errors.push(...missing);
		if (reuse && 'collectReused' in this.store) {
			reconciled = this.store.collectReused(key, runId, localApplicable, new Map(), totals) && reconciled;
			if (reconciled && !token.isCancellationRequested && !cancelled && isInventoryCurrent()) {
				reconciled = localReconciliation.every(apply => apply());
			}
		}
		pairs.sort((a, b) => compareText(a.targetKey, b.targetKey) || compareText(a.ruleId, b.ruleId));
		const inventoryRevision = [...inventories.entries()]
			.map(([kind, entry]) => kind + ':' + entry.revision).sort(compareText).join('|');
		const inventoryCurrent = reconciled && isInventoryCurrent();
		const enumerateComplete = kinds.every((kind) => sourceCompleteness[kind]);
		if (!inventoryCurrent) {
			errors.push({ code: 'staleInventory', message: 'Состав источников изменился во время обхода.', projectKey: key });
		}
		for (const [id, epoch] of Object.entries(ruleEpochs)) {
			if (epoch !== this.store.ruleGeneration(key, id)) {
				errors.push({ code: 'staleSettings', projectKey: key, ruleId: id, message: 'Настройки правила изменились.' });
			}
		}
		cancelled ||= token.isCancellationRequested;
		if (!cancelled && (!reuse || remote || inventoryCurrent)) { for (const update of coverageUpdates) { update(); } }
		if (remote) {
			const scan = { runId, projectKey: key, requested, registryRevision, ruleDefinitionRevisions, checkMode, checkScopeRevision,
				inventoryTargetCount, selectedRules, ruleRevisions, ruleEpochs, sourceCompleteness,
				sourceScopeRevision, sourceGenerations: Object.fromEntries(inventorySources.map(key => [key, snapshot.generation(key)])),
				inventoryCurrent, inventoryEpoch, inventorySources, allTargetKinds, inventoryRevision, pairs, errors };
			try {
				if (remote.available && storeGeneration === remote.storeGeneration) {
					const finished = await remote.fence({ scan, included, retain, coverage: coverageFacts, reconcile: reconciliation,
						outcome: { cancelled, enumerateComplete, inventoryCurrent, missing: missing.length, gitStatus, unsupported,
							inventoryCount: inventories.size } }, sequence);
					for (const [targetKey, fallback] of saves) { fallback(finished.pairs.filter(pair => pair.targetKey === targetKey)); }
					return addCoveredCount(finished);
				}
			} catch (error) { remote.abandonRun(runId); log.error(String(error)); }
			return { ...scan, status: 'error', complete: false, inventoryCurrent: false, issues: 0, actualTargets: [],
					errors: [...errors, { code: 'workerFailed', projectKey: key, message: 'Хранилище Code Style недоступно.' }] };
		}
		const { status, complete } = scanOutcome(pairs, errors, {
			cancelled, enumerateComplete, inventoryCurrent, missing: missing.length,
			gitStatus, unsupported, inventoryCount: inventories.size, checkedTargets: checkedTargets.size,
		});
		return addCoveredCount(this.store.currentScan({ runId, projectKey: key, requested, registryRevision, ruleDefinitionRevisions,
			checkMode, checkScopeRevision, inventoryTargetCount,
			selectedRules, ruleRevisions, ruleEpochs, sourceCompleteness,
			sourceScopeRevision, sourceGenerations: Object.fromEntries(inventorySources.map(key => [key, snapshot.generation(key)])),
			inventoryCurrent, inventoryEpoch, inventorySources, allTargetKinds,
			actualTargets: [...new Set(pairs.map((pair) => pair.targetKey))], pairs,
			inventoryRevision, complete, status, issues: totals.issues, errors }));
	}
}
