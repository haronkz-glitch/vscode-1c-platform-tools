import * as vscode from 'vscode';
import { logger } from '../../../shared/logger';
import { canonicalFileUri, compareText, projectKeyOf, targetCompare } from './identity';
import { filePath, projectByExplicitRoot, sourceRoots } from '../sources/projectSource';
import { SourceRegistry } from '../sources/sourceRegistry';
import { RuleRegistry } from './ruleRegistry';
import { SettingsProvider } from './settings';
import { CodeStyleEngine, type EnginePair } from './engine';
import { IssueStore, type CommitTicket } from './issueStore';
import type { CommitEntry, CommitResult } from './bslBatch';
import type {
	CodeStyleError, ConfigurationProperties, PairResult, RuleDefinition, ScanResult, ScanScope, SourceKind, SourceInventory, TargetDescriptor,
} from './types';

const log = logger.scope('code-style');
function requestedErrors(scope: ScanScope, targets: readonly TargetDescriptor[], key: string): CodeStyleError[] {
	if (scope.mode !== 'partial') { return []; }
	const foundFiles = new Set(targets.map((target) => canonicalFileUri(target.uri)));
	const foundTargets = new Set(targets.map((target) => target.targetKey));
	const errors: CodeStyleError[] = [];
	for (const uri of scope.files ?? []) {
		let normalized: string | undefined;
		try { normalized = canonicalFileUri(uri); } catch { /* Report unsupported below. */ }
		if (!normalized || !filePath(normalized)) {
			errors.push({ code: 'unsupportedSource', projectKey: key, message: 'Ожидался файловый URI: ' + uri });
		} else if (!foundFiles.has(normalized)) {
			errors.push({ code: 'unknownTarget', projectKey: key, message: 'Файл не найден в выбранных источниках: ' + uri });
		}
	}
	for (const targetKey of [...(scope.targetKeys ?? []), ...(scope.pairs ?? []).map((pair) => pair.targetKey)]) {
		if (!foundTargets.has(targetKey)) {
			errors.push({ code: 'unknownTarget', projectKey: key, targetKey,
				message: 'Цель не найдена в выбранном источнике.' });
		}
	}
	return errors;
}
function matchesSelectors(scope: ScanScope, kind: SourceKind): boolean {
	if (scope.mode !== 'partial' || scope.targetKeys?.length || scope.sourceKeys?.length) { return true; }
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
	private readonly waiting: { limit: number; start: () => void }[] = [];
	private readonly active = new Set<{ limit: number }>();
	constructor(
		private readonly rules: RuleRegistry,
		private readonly sources: SourceRegistry,
		private readonly settings: SettingsProvider,
		private readonly engine: CodeStyleEngine,
		private readonly store: IssueStore
	) {}

	private grantPermits(): void {
		while (this.waiting.length) {
			const next = this.waiting[0];
			if (this.active.size >= Math.min(next.limit, ...Array.from(this.active, (work) => work.limit))) { return; }
			this.waiting.shift();
			this.active.add(next);
			next.start();
		}
	}
	private async withPermit<T>(limit: number, work: () => Promise<T>): Promise<T> {
		let start!: () => void;
		const turn = new Promise<void>((resolve) => { start = resolve; });
		const entry = { limit, start };
		this.waiting.push(entry);
		this.grantPermits();
		await turn;
		try { return await work(); }
		finally { this.active.delete(entry); this.grantPermits(); }
	}

	private async commitResults(target: TargetDescriptor, entries: readonly CommitEntry[]): Promise<CommitResult[]> {
		if (target.sourceKind === 'bsl') { return this.store.commitTarget(entries); }
		const results: CommitResult[] = [];
		for (const { ticket, issues, status, error, checkedPropertyKeys, unverifiedPropertyKeys } of entries) {
			let applied: boolean;
			if (status === 'completed') { applied = await this.store.commit(ticket, issues, checkedPropertyKeys, unverifiedPropertyKeys); }
			else if (status === 'skipped') { applied = await this.store.deactivatePair(ticket); }
			else { applied = this.store.fail(ticket, status, error); }
			results.push({ ruleId: ticket.ruleId, targetKey: target.targetKey, applied,
				status: !applied && (status === 'skipped' || status === 'completed') ? 'stale' : status,
				issues: applied && status === 'completed' ? issues.length : 0, error });
		}
		return results;
	}

	async scan(scope: ScanScope, runId: string, sequence: number, token: vscode.CancellationToken,
		cancellationForRule: (ruleId: string) => vscode.CancellationToken = () => token): Promise<ScanResult> {
		const key = projectKeyOf(scope.projectRoot);
		const registryRevision = this.rules.registryRevision;
		const ruleDefinitionRevisions: Record<string, number> = Object.create(null);
		const result = (status: ScanResult['status'], errors: readonly CodeStyleError[] = []): ScanResult =>
			this.store.currentScan({ runId, projectKey: key, requested: scope, registryRevision, ruleDefinitionRevisions,
				actualTargets: [], pairs: [], complete: status === 'noApplicableRules', status, issues: 0, errors });
		if (token.isCancellationRequested) { return result('cancelled'); }
		if (scope.mode === 'partial' && !scope.files?.length && !scope.targetKeys?.length && !scope.pairs?.length) {
			return result('unsupported', [{
				code: 'emptyScope', projectKey: key, message: 'Для частичной проверки укажите файл, цель или пару.',
			}]);
		}
		if (this.rules.list().length === 0) { return result('noApplicableRules'); }

		// Capture settings and register the current revision BEFORE any project-resolution await.
		// Commit will also re-check the live per-rule revision inside IssueStore.
		const configured = this.settings.safeRead(scope.projectRoot);
		if (!configured.settings) {
			return result('error', [{
				code: 'invalidSettings', message: configured.error ?? 'Настройки недоступны.', projectKey: key,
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
		const relevant = registry.filter((rule) => (!requestedIds || requestedIds.includes(rule.id)) &&
			(!scope.sourceKinds || rule.sourceKinds.some((kind) => scope.sourceKinds!.includes(kind))));
		for (const rule of relevant) { ruleDefinitionRevisions[rule.id] = this.rules.revisionOf(rule.id)!; }
		this.store.setRuleRevisions(key, revisions);
		const errors: CodeStyleError[] = relevant.flatMap((rule) => configured.ruleErrors?.[rule.id] ?
			[{ code: 'invalidSettings', projectKey: key, ruleId: rule.id, message: configured.ruleErrors[rule.id] }] : []);
		const ruleEpochs = Object.fromEntries(relevant.map((rule) => [rule.id, this.store.ruleGeneration(key, rule.id)]));
		if (selected.length === 0) {
			return { ...result(errors.length ? 'error' : 'noApplicableRules', errors), ruleEpochs };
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
		if (!resolvedProject) {
			return result('unsupported', [{
				code: 'unknownProject', message: 'Проект отсутствует среди известных проектов и кандидатов.', projectKey: key,
			}]);
		}
		const project = resolvedProject;
		if (scope.sourceKeys?.length) {
			const known = new Set(sourceRoots(project).map((root) => root.key));
			const missingSources = scope.sourceKeys.filter((sourceKey) => !known.has(sourceKey));
			if (missingSources.length) {
				return result('unsupported', missingSources.map((sourceKey) => ({
					code: 'unknownSource', sourceKey, projectKey: key,
					message: 'В проекте отсутствует запрошенный источник: ' + sourceKey,
				})));
			}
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
		const allTargetKinds = scope.mode === 'partial' && scope.sourceKinds !== undefined &&
			registry.every((rule) => rule.sourceKinds.every((kind) => !matchesSelectors(scope, kind) || scope.sourceKinds!.includes(kind)));
		if (kinds.length === 0) {
			const explicit = scope.mode === 'partial' && Boolean(scope.files?.length || scope.targetKeys?.length || scope.pairs?.length);
			return { ...result(explicit ? 'unsupported' : 'noApplicableRules',
				explicit ? [{ code: 'unsupportedSource', message: 'Нет поставщика для выбранной цели.', projectKey: key }] : []),
				selectedRules };
		}
		const inventorySources = sourceRoots(project)
			.filter((source) => !scope.sourceKeys || scope.sourceKeys.includes(source.key))
			.map((source) => source.key);
		const inventories = new Map<SourceKind, SourceInventory>();
		const sourceCompleteness: Partial<Record<SourceKind, boolean>> = {};
		let enumerateComplete = true, unsupported = false;
		for (const kind of kinds) {
			if (token.isCancellationRequested) { enumerateComplete = false; sourceCompleteness[kind] = false; break; }
			const provider = this.sources.get(kind);
			if (!provider) {
				unsupported = true; enumerateComplete = false; sourceCompleteness[kind] = false;
				errors.push({ code: 'unsupportedSourceKind', sourceKind: kind,
					message: 'Поставщик не зарегистрирован: ' + kind, projectKey: key });
				continue;
			}
			try {
				const directTargets = [...(scope.targetKeys ?? []), ...(scope.pairs ?? []).map((pair) => pair.targetKey)];
				const inventory = await this.withPermit(effective.maxConcurrency, () => provider.enumerate(project, {
					files: scope.mode === 'partial' ? scope.files : undefined,
					targetKeys: scope.mode === 'partial' && directTargets.length ? [...new Set(directTargets)] : undefined,
					sourceKeys: scope.sourceKeys,
				}, token));
				inventories.set(kind, inventory);
				sourceCompleteness[kind] = inventory.complete && inventory.errors.length === 0;
				errors.push(...inventory.errors.map((error) => ({ ...error, sourceKind: kind })));
				if (!sourceCompleteness[kind]) { enumerateComplete = false; }
			} catch (error) {
				enumerateComplete = false; sourceCompleteness[kind] = false;
				errors.push({ code: 'sourceEnumerateFailed', sourceKind: kind, message: String(error), projectKey: key });
				log.error('Перечисление ' + kind + ': ' + (error instanceof Error ? error.stack ?? error.message : error));
			}
		}
		const allTargets = [...inventories.values()].flatMap((entry) => entry.targets).sort(targetCompare);
		const missing = requestedErrors(scope, allTargets, key);
		errors.push(...missing);
		const pairs: PairResult[] = [];
		const checkedTargets = new Set<string>(), applicable = new Set<string>();
		const inventoryRevision = [...inventories.entries()]
			.map(([kind, entry]) => kind + ':' + entry.revision).sort(compareText).join('|');
		let acceptedCount = 0;
		let nextIndex = 0;
		const configurations = new Map<string, Promise<ConfigurationProperties>>();

		const checkTarget = async (target: TargetDescriptor): Promise<void> => {
			if (token.isCancellationRequested) { return; }
			const rules = checkRules(target, selected, scope);
			if (rules.length === 0) { return; }
			const tickets = new Map<string, CommitTicket>();
			for (const rule of rules) {
				const { area, category, severity, revision } = effective.rules[rule.id];
				tickets.set(rule.id, this.store.ticket({
					runId, sequence, project, projectKey: key, projectGeneration: projectEpoch,
					ruleId: rule.id, settingsGeneration: ruleEpochs[rule.id], ruleDefinitionRevision: ruleDefinitionRevisions[rule.id],
					area, category, severity, target, settingsRevision: revision,
					sourceVersion: '', cancellation: cancellationForRule(rule.id),
				}));
			}
			let executed: readonly EnginePair[];
			try {
				const provider = this.sources.get(target.sourceKind)!;
				executed = (await this.engine.checkTarget(project, target, provider, rules,
					effective.rules, token, (uri) => this.store.fileGeneration(uri), cancellationForRule, configurations)).pairs;
			} catch (error) {
				const technical: CodeStyleError = {
					code: 'targetCheckFailed', sourceKind: target.sourceKind, message: String(error),
					projectKey: key, targetKey: target.targetKey,
				};
				log.error('Проверка цели: ' + (error instanceof Error ? error.stack ?? error.message : error));
				executed = rules.map(rule => ({ ruleId: rule.id, target, status: 'error', sourceVersion: '',
					dependencies: [], issues: [], error: { ...technical, ruleId: rule.id } }));
			}
			const results = await this.commitResults(target, executed.map(pair => ({ ...pair, ticket: {
				...tickets.get(pair.ruleId)!, sourceVersion: pair.sourceVersion, dependencies: pair.dependencies,
			} })));
			for (const { applied, ...pair } of results) {
				pairs.push(pair);
				if (target.sourceKind === 'bsl' || pair.status !== 'skipped') {
					applicable.add(IssueStore.pairId(key, pair.ruleId, target.targetKey));
				}
				if (applied && pair.status === 'completed') {
					checkedTargets.add(target.targetKey);
					acceptedCount += pair.issues;
				}
				if (pair.error) { errors.push({ ...pair.error, sourceKind: target.sourceKind }); }
			}
		};
		const count = Math.min(effective.maxConcurrency, allTargets.length);
		await Promise.all(Array.from({ length: count }, async () => {
			while (!token.isCancellationRequested && nextIndex < allTargets.length) {
				const target = allTargets[nextIndex++];
				await this.withPermit(effective.maxConcurrency, () => checkTarget(target));
			}
		}));
		pairs.sort((a, b) => compareText(a.targetKey, b.targetKey) || compareText(a.ruleId, b.ruleId));

		let inventoryCurrent = this.store.projectGeneration(key) === projectEpoch &&
			(scope.mode === 'partial' || this.store.inventoryRevision(key) === inventoryEpoch);
		if (!token.isCancellationRequested && inventoryCurrent) {
			const confirmed = { projectKey: key, projectGeneration: projectEpoch, inventoryGeneration: inventoryEpoch, sequence,
				ruleIds: selected.filter(rule => !cancellationForRule(rule.id).isCancellationRequested).map(rule => rule.id),
				ruleEpochs, ruleDefinitionRevisions, applicablePairs: applicable };
			if (scope.mode === 'full' && enumerateComplete) {
				inventoryCurrent = this.store.reconcileFull({ ...confirmed, kinds, sourceKeys: inventorySources });
			} else {
				for (const [kind, inventory] of inventories) {
					if (inventory.unsupportedSourceKeys?.length) {
						this.store.reconcileFull({ ...confirmed, kinds: [kind], sourceKeys: inventory.unsupportedSourceKeys });
					}
				}
			}
		}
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
		const finished = !token.isCancellationRequested && enumerateComplete && inventoryCurrent && missing.length === 0 &&
			errors.length === 0 && pairSuccessful;
		const staleOnly = !token.isCancellationRequested &&
			(!inventoryCurrent || pairs.some((pair) => pair.status === 'stale')) &&
			pairs.every((pair) => pair.status === 'stale' || pair.status === 'skipped') &&
			errors.every((error) => ['staleInventory', 'staleSource', 'dirtySource', 'staleSettings'].includes(error.code));
		let status: ScanResult['status'];
		if (token.isCancellationRequested) { status = 'cancelled'; }
		else if (staleOnly) { status = 'stale'; }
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
		return this.store.currentScan({ runId, projectKey: key, requested: scope, registryRevision, ruleDefinitionRevisions,
			selectedRules, ruleRevisions, ruleEpochs, sourceCompleteness,
			inventoryCurrent, inventoryEpoch, inventorySources, allTargetKinds,
			actualTargets: [...new Set(pairs.map((pair) => pair.targetKey))].sort(compareText), pairs,
			inventoryRevision, complete: finished, status, issues: acceptedCount, errors });
	}
}
