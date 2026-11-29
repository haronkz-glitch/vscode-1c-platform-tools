import * as vscode from 'vscode';
import { logger } from '../../../shared/logger';
import { canonicalFileUri, compareText, projectKeyOf, targetCompare } from './identity';
import { filePath, projectByExplicitRoot } from '../sources/projectSource';
import { resolveScanSelection } from './scanSelection';
import { gitCoverage } from './gitCoverage';
import { SourceRegistry } from '../sources/sourceRegistry';
import { RuleRegistry } from './ruleRegistry';
import { SettingsProvider } from './settings';
import { CodeStyleEngine, type ConfigurationCache, type EnginePair, type WorkerExecution } from './engine';
import type { WorkerPool } from '../workers/workerPool';
import { IssueStore, type CommitTicket } from './issueStore';
import { ScanWorkQueue, workCancelled } from './scanWorkQueue';
import type { CommitEntry, CommitResult } from './bslBatch';
import type {
	CodeStyleError, PairResult, ProjectSettingsState, RuleDefinition, ScanResult, ScanScope,
	SourceInventory, SourceKind, SourceProvider, TargetDescriptor,
} from './types';

const log = logger.scope('code-style');
function matchesSelectors(scope: ScanScope, kind: SourceKind): boolean {
	if (scope.mode !== 'partial' || scope.targetKeys?.length) { return true; }
	if (scope.pairs?.some((pair) => pair.targetKey.includes('|' + kind + '|'))) { return true; }
	if (!scope.files?.length) { return !scope.pairs?.length; }
	if (kind === 'bsl') { return scope.files.some((uri) => filePath(uri)?.toLowerCase().endsWith('.bsl')); }
	if (kind === 'metadata') { return scope.files.some((uri) => /\.(xml|mdo)$/i.test(filePath(uri) ?? '')); }
	return true;
}
function checkRules(target: TargetDescriptor, selected: readonly RuleDefinition[], scope: ScanScope): readonly RuleDefinition[] {
	const fromFile = scope.files?.some((uri) => {
		try { return canonicalFileUri(uri) === canonicalFileUri(target.uri); } catch { return false; }
	}) ?? false;
	const direct = scope.mode === 'full' || fromFile || scope.targetKeys?.includes(target.targetKey);
	return selected.filter((rule) =>
		rule.sourceKinds.includes(target.sourceKind) &&
		((direct && (!scope.ruleIds || scope.ruleIds.includes(rule.id))) ||
			(scope.pairs?.some((pair) => pair.ruleId === rule.id && pair.targetKey === target.targetKey) ?? false))
	);
}
/** Maps a scope to descriptors once, runs independent targets, and delegates commit to Store. */
export class ScanPlanner {
	private readonly work: ScanWorkQueue;
	constructor(
		private readonly rules: RuleRegistry,
		private readonly sources: SourceRegistry,
		private readonly settings: SettingsProvider,
		private readonly engine: CodeStyleEngine,
		private readonly store: IssueStore,
		private readonly pool?: WorkerPool,
		private readonly syncSources = (key: string, state: ProjectSettingsState): void => {
			this.store.sourceScope.apply(key, state.sourceError ? undefined : new Set(state.disabledSources));
		}
	) { this.work = new ScanWorkQueue(pool); }

	dispose(): void { this.work.dispose(); }

	private async commitResults(target: TargetDescriptor, entries: readonly CommitEntry[]): Promise<CommitResult[]> {
		if (target.sourceKind === 'bsl') { return this.store.commitTarget(entries); }
		const results: CommitResult[] = [];
		for (const { ticket, issues, status, error, checkedPropertyKeys, unverifiedPropertyKeys } of entries) {
			let applied: boolean;
			if (status === 'completed') { applied = await this.store.commit(ticket, issues, checkedPropertyKeys, unverifiedPropertyKeys); }
			else if (status === 'skipped') { applied = await this.store.deactivatePair(ticket); }
			else { applied = this.store.fail(ticket, status, error); }
			results.push({ ruleId: ticket.ruleId, targetKey: target.targetKey, applied,
				status: !applied && ticket.cancellation.isCancellationRequested ? 'cancelled' :
					!applied && (status === 'skipped' || status === 'completed') ? 'stale' : status,
				issues: applied && status === 'completed' ? issues.length : 0, error });
		}
		return results;
	}

	async scan(requested: ScanScope, runId: string, sequence: number, token: vscode.CancellationToken,
		cancellationForRule: (ruleId: string) => vscode.CancellationToken = () => token,
		onStart?: () => void): Promise<ScanResult> {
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
		this.store.setRuleRevisions(key, revisions);
		const coverage = gitCoverage(check, sourceKey => snapshot.enabled(sourceKey), requested);
		const gitStatus = coverage.errors.length ? coverage.available ? 'partial' : 'error' : undefined;
		const errors: CodeStyleError[] = [...coverage.errors, ...relevant.flatMap((rule) => configured.ruleErrors?.[rule.id] ?
			[{ code: 'invalidSettings', projectKey: key, ruleId: rule.id, message: configured.ruleErrors[rule.id] }] : [])];
		const ruleEpochs = Object.fromEntries(relevant.map((rule) => [rule.id, this.store.ruleGeneration(key, rule.id)]));
		if (!selected.length && scope.sourceKeys === undefined && (scope.mode === 'full' || !snapshot.disabled?.size)) {
			return { ...result(gitStatus ?? (errors.length ? 'error' : 'noApplicableRules'), errors), ruleEpochs };
		}
		const inventoryEpoch = this.store.inventoryRevision(key);
		const projectEpoch = this.store.projectGeneration(key);

		let resolvedProject: Awaited<ReturnType<typeof projectByExplicitRoot>>;
		try { resolvedProject = await projectByExplicitRoot(scope.projectRoot); }
		catch (error) {
			log.error('Разрешение проекта: ' + (error instanceof Error ? error.stack ?? error.message : String(error)));
			return result('error', [{
				code: 'projectResolveFailed', message: error instanceof Error ? error.message : String(error),
				projectKey: key,
			}]);
		}
		if (token.isCancellationRequested) { return result('cancelled'); }
		if (sourceScope.snapshot(key).revision !== snapshot.revision || this.store.projectGeneration(key) !== projectEpoch) {
			return result('stale');
		}
		if (!resolvedProject) {
			return result('unsupported', [{
				code: 'unknownProject', message: 'Проект отсутствует среди известных проектов и кандидатов.', projectKey: key,
			}]);
		}
		const project = resolvedProject;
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
		const inventories = new Map<SourceKind, SourceInventory>();
		const sourceCompleteness: Partial<Record<SourceKind, boolean>> = {};
		const pairs: PairResult[] = [];
		const checkedTargets = new Set<string>();
		let acceptedCount = 0, inventoryTargetCount = 0;
		let unsupported = false, cancelled = false, started = false;
		const configurations: ConfigurationCache = new Map();
		let hostTargets = 0;
		const runWork = <T>(kind: SourceKind, workToken: vscode.CancellationToken, callback: () => Promise<T>): Promise<T> =>
			this.work.run(runId, kind, effective.maxConcurrency, workToken, async () => {
				if (!started) { started = true; onStart?.(); }
				if (workToken.isCancellationRequested) { throw workCancelled; }
				return callback();
			});

		const executeTarget = async (provider: SourceProvider, target: TargetDescriptor,
			rules: readonly RuleDefinition[], targetToken: vscode.CancellationToken): Promise<readonly EnginePair[]> => {
			try {
				const execution: WorkerExecution | undefined = this.pool && {
					runId, bindings, pool: this.pool,
					dispatch: (targetToken, execute) => this.work.ready(target.sourceKind, targetToken, execute),
					onHostExecution: () => { hostTargets++; },
				};
				return (await this.engine.checkTarget(project, target, provider, rules,
					effective.rules, targetToken, uri => this.store.fileGeneration(uri), cancellationForRule, configurations, execution)).pairs;
			} catch (error) {
				const technical: CodeStyleError = {
					code: 'targetCheckFailed', sourceKind: target.sourceKind, message: String(error),
					projectKey: key, targetKey: target.targetKey,
				};
				log.error('Проверка цели: ' + (error instanceof Error ? error.stack ?? error.message : error));
				return rules.map(rule => ({ ruleId: rule.id, target, status: 'error', sourceVersion: '',
					dependencies: [], issues: [], error: { ...technical, ruleId: rule.id } }));
			}
		};
		const checkTarget = async (provider: SourceProvider, target: TargetDescriptor, applicable: Set<string>,
			targetToken: vscode.CancellationToken): Promise<void> => {
			if (!current(target.sourceKey)) { return; }
			const rules = checkRules(target, selected, scope);
			if (rules.length === 0) { return; }
			const tickets = new Map<string, CommitTicket>();
			for (const rule of rules) {
				const { area, category, severity, revision } = effective.rules[rule.id];
				tickets.set(rule.id, this.store.ticket({
					runId, sequence, project, projectKey: key, projectGeneration: projectEpoch,
					ruleId: rule.id, settingsGeneration: ruleEpochs[rule.id], ruleDefinitionRevision: ruleDefinitionRevisions[rule.id],
					area, category, severity, target, settingsRevision: revision,
					sourceScopeGeneration: snapshot.generation(target.sourceKey),
					sourceVersion: '', cancellation: cancellationForRule(rule.id),
				}));
			}
			const executed = await executeTarget(provider, target, rules, targetToken);
			if (!current(target.sourceKey)) { return; }
			const results = await this.commitResults(target, executed.map(pair => ({ ...pair, ticket: {
				...tickets.get(pair.ruleId)!, sourceVersion: pair.sourceVersion, dependencies: pair.dependencies,
			} })));
			for (const { applied, ...pair } of results) {
				pairs.push({ ...pair, sourceKey: target.sourceKey });
				if (target.sourceKind === 'bsl' || pair.status !== 'skipped') {
					applicable.add(IssueStore.pairId(key, pair.ruleId, target.targetKey));
				}
				if (applied && pair.status === 'completed') {
					checkedTargets.add(target.targetKey);
					acceptedCount += pair.issues;
				}
				if (pair.error) { errors.push({ ...pair.error, sourceKey: target.sourceKey, sourceKind: target.sourceKind }); }
			}
		};

		const isInventoryCurrent = () => this.store.projectGeneration(key) === projectEpoch &&
			(scope.mode === 'partial' || this.store.inventoryRevision(key) === inventoryEpoch);
		let reconciled = true;
		const reconcile = (kind: SourceKind, sourceKeys: readonly string[], applicablePairs: ReadonlySet<string>): boolean =>
			this.store.reconcileFull({ projectKey: key, projectGeneration: projectEpoch, inventoryGeneration: inventoryEpoch, sequence,
				ruleIds: selected.filter(rule => !cancellationForRule(rule.id).isCancellationRequested).map(rule => rule.id),
				ruleEpochs, ruleDefinitionRevisions, applicablePairs, kinds: [kind], sourceKeys: sourceKeys.filter(key => allowed.has(key) && current(key)) });
		const routeError = (kind: SourceKind, code: string, error: unknown, target?: TargetDescriptor): void => {
			sourceCompleteness[kind] = false;
			if (error === workCancelled) { cancelled = true; return; }
			errors.push({ code, sourceKind: kind, projectKey: key, targetKey: target?.targetKey, sourceKey: target?.sourceKey, message: String(error) });
			log.error('Проверка ' + kind + ': ' + (error instanceof Error ? error.stack ?? error.message : error));
		};
		const sourceTokens = new Map<string, ReturnType<typeof sourceScope.watch>>();
		let metadataTargets: vscode.Disposable | undefined;
		const targetToken = (sourceKey: string): vscode.CancellationToken => {
			let linked = sourceTokens.get(sourceKey);
			if (!linked) {
				linked = sourceScope.watch(key, [sourceKey], snapshot, token);
				sourceTokens.set(sourceKey, linked);
			}
			return linked.token;
		};
		const routes = await Promise.allSettled(kinds.map(async (kind) => {
			sourceCompleteness[kind] = false;
			if (token.isCancellationRequested) { return; }
			const route = () => selection.select(key => current(key) && (!changed || changed.hasSource(key, kind)));
			let remaining = changed ? route() : initial;
			if (changed && !remaining.sourceKeys.length) {
				sourceCompleteness[kind] = true;
				return;
			}
			const provider = this.sources.get(kind);
			if (!provider) {
				unsupported = true;
				errors.push({ code: 'unsupportedSourceKind', sourceKind: kind,
					message: 'Поставщик не зарегистрирован: ' + kind, projectKey: key });
				return;
			}
			let inventory: SourceInventory | undefined;
			while (remaining.sourceKeys.length && !token.isCancellationRequested) {
				const enumeration = sourceScope.watch(key, remaining.sourceKeys, snapshot, token);
				try {
					const { files, targetKeys, pairs, mode } = remaining.scope;
					const direct = [...new Set([...(targetKeys ?? []), ...(pairs ?? []).map(pair => pair.targetKey)])];
					const response = await runWork(kind, enumeration.token, () => provider.enumerate(project, {
						files: mode === 'partial' ? files : kind === 'bsl' ? changed?.bslFiles(remaining.sourceKeys) : undefined,
						targetKeys: mode === 'partial' && direct.length ? direct : undefined,
						sourceKeys: remaining.sourceKeys,
						allowsTarget: changed && (target => changed.allows(target)),
					}, enumeration.token));
					if (!enumeration.token.isCancellationRequested) { inventory = response; break; }
				} catch (error) {
					if (!enumeration.token.isCancellationRequested) { routeError(kind, 'sourceEnumerateFailed', error); return; }
				} finally { enumeration.dispose(); }
				// Retry only the interrupted kind with surviving generations from the original request.
				remaining = route();
			}
			if (!inventory) { return; }
			inventories.set(kind, inventory);
			errors.push(...inventory.errors.map((error) => ({ ...error, sourceKind: kind })));
			const targets = inventory.targets.filter(target => target.projectKey === key && allowed.has(target.sourceKey) &&
				current(target.sourceKey) && (!changed || changed.allows(target))).sort(targetCompare);
			if (changed && kind === 'metadata') { metadataTargets = this.store.watchMetadataTargets(targets); }
			inventoryTargetCount += targets.length;
			const applicable = new Set<string>();
			let next = 0, failed = false;
			const consumers = await Promise.allSettled(Array.from({ length: Math.min(effective.maxConcurrency, targets.length) }, async () => {
				while (!token.isCancellationRequested && !cancelled && next < targets.length) {
					const target = targets[next++];
					if (!current(target.sourceKey)) { continue; }
					const linked = targetToken(target.sourceKey);
					try { await runWork(kind, linked, () => checkTarget(provider, target, applicable, linked)); }
					catch (error) {
						if (!current(target.sourceKey) && !token.isCancellationRequested) { continue; }
						routeError(kind, 'targetCheckFailed', error, target);
						failed = true;
						return;
					}
				}
			}));
			for (const outcome of consumers) {
				if (outcome.status === 'fulfilled') { continue; }
				routeError(kind, 'targetCheckFailed', outcome.reason);
				failed = true;
			}
			if (failed || cancelled || token.isCancellationRequested) { return; }
			sourceCompleteness[kind] = inventory.complete && inventory.errors.length === 0;
			if (!isInventoryCurrent()) { return; }
			if (scope.mode === 'full' && sourceCompleteness[kind]) {
				if (!reconcile(kind, remaining.sourceKeys, applicable)) { reconciled = false; }
			} else if (inventory.unsupportedSourceKeys?.length) {
				reconcile(kind, inventory.unsupportedSourceKeys, applicable);
			}
		}));
		metadataTargets?.dispose();
		for (const linked of sourceTokens.values()) { linked.dispose(); }
		for (const [index, outcome] of routes.entries()) {
			if (outcome.status === 'rejected') { routeError(kinds[index], 'sourceScanFailed', outcome.reason); }
		}
		if (hostTargets) { log.debug(`Запуск ${runId}: выполнено целей в Extension Host — ${hostTargets}.`); }
		const missing = scope.mode === 'partial' && !token.isCancellationRequested && !cancelled
			? selection.missing(snapshot.revision === sourceScope.snapshot(key).revision ? scope : selection.select(current).scope,
				[...inventories.values()].flatMap((entry) => entry.targets.filter(target => allowed.has(target.sourceKey) && current(target.sourceKey)))) : [];
		errors.push(...missing);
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
		const pairSuccessful = pairs.every((pair) => pair.status === 'completed' || pair.status === 'skipped');
		const allSkipped = pairs.every((pair) => pair.status === 'skipped');
		cancelled ||= token.isCancellationRequested;
		const finished = !cancelled && enumerateComplete && inventoryCurrent && missing.length === 0 &&
			errors.length === 0 && pairSuccessful;
		const staleOnly = !cancelled &&
			(!inventoryCurrent || pairs.some((pair) => pair.status === 'stale')) &&
			pairs.every((pair) => pair.status === 'stale' || pair.status === 'skipped') &&
			errors.every((error) => ['staleInventory', 'staleSource', 'dirtySource', 'staleSettings'].includes(error.code));
		let status: ScanResult['status'];
		if (cancelled) { status = 'cancelled'; }
		else if (staleOnly) { status = 'stale'; }
		else if (gitStatus) { status = gitStatus; }
		else if (unsupported && inventories.size === 0) { status = 'unsupported'; }
		else if (missing.length > 0 && checkedTargets.size === 0) { status = 'unsupported'; }
		else if (finished && allSkipped) { status = 'noApplicableRules'; }
		else if (pairs.some((pair) => pair.status === 'unsupported') &&
			pairs.every((pair) => pair.status === 'unsupported' || pair.status === 'skipped')) {
			status = 'unsupported';
		}
		else if (finished) { status = 'completed'; }
		else if (pairs.length && pairs.every((pair) => pair.status === 'cancelled' || pair.status === 'skipped')) {
			status = 'cancelled';
		}
		else if (checkedTargets.size > 0) { status = 'partial'; }
		else if (pairs.some((pair) => pair.status === 'stale')) { status = 'stale'; }
		else { status = 'error'; }
		return this.store.currentScan({ runId, projectKey: key, requested, registryRevision, ruleDefinitionRevisions,
			checkMode, checkScopeRevision, inventoryTargetCount,
			selectedRules, ruleRevisions, ruleEpochs, sourceCompleteness,
			sourceScopeRevision, sourceGenerations: Object.fromEntries(inventorySources.map(key => [key, snapshot.generation(key)])),
			inventoryCurrent, inventoryEpoch, inventorySources, allTargetKinds,
			actualTargets: [...new Set(pairs.map((pair) => pair.targetKey))].sort(compareText), pairs,
			inventoryRevision, complete: finished, status, issues: acceptedCount, errors });
	}
}
