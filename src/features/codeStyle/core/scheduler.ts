import * as vscode from 'vscode';
import { logger } from '../../../shared/logger';
import { createCache } from '../cache/cache';
import { projectKeyOf } from './identity';
import type { CodeStyleError, SourceKind } from '../contracts/targets';
import type { ScanPair, ScanResult, ScanScope } from './types';
import type { SavedBslFiles, SavedBslVersion } from './bslProducer';
import { ScanPlanner } from './scanPlanner';
import { RuleRegistry } from './ruleCatalog/ruleRegistry';
import { IssueStore } from './issueStore';

const log = logger.scope('code-style');
const MAX_EXPLICIT_RUNS = 16;
const DEBOUNCE_MS = 300;
// Private scheduler metadata is stripped before publishing the public ScanScope.
const settingsIntent = Symbol('settings reconciliation');
export const SETTINGS_GIT_SLOT = 'code-style:latest-settings';
const bslFile = Symbol('automatic BSL file check');
type BslObservation = SavedBslVersion & { readonly written: boolean };
type ScheduledScope = ScanScope & { [settingsIntent]?: number; [bslFile]?: ReadonlyMap<string, BslObservation> };
interface Job {
	readonly scope: ScanScope;
	remainingScope?: ScanScope;
	readonly sequence: number;
	readonly runId: string;
	readonly background: boolean;
	readonly settingsIntent?: number;
	readonly projectGeneration: number;
	readonly checkScopeRevision: number;
	readonly ruleSources: ReturnType<typeof createCache<string, vscode.CancellationTokenSource>>;
	readonly source: vscode.CancellationTokenSource;
	readonly savedBsl?: SavedBslFiles;
}
interface Pending {
	readonly targets: Map<string, { due: number; scopes: Map<string, ScheduledScope> }>;
	timer?: NodeJS.Timeout;
	due?: number;
}
type ScanPreparation = (start: () => Promise<ScanResult>) => Promise<ScanResult>;

function domain(scope: ScheduledScope): string {
	const sorted = (values: readonly string[] | undefined) => values && [...new Set(values)].sort();
	return JSON.stringify([scope[settingsIntent], scope.mode, sorted(scope.sourceKeys), sorted(scope.sourceKinds), sorted(scope.ruleIds)]);
}
/** Merge only scopes with the same rule/kind/source restrictions. */
function mergeScopes(scopes: ScheduledScope[]): ScheduledScope {
	const pairs = new Map<string, ScanPair>();
	for (const pair of scopes.flatMap((scope) => scope.pairs ?? [])) {
		pairs.set(JSON.stringify([pair.ruleId, pair.targetKey]), pair);
	}
	const observed = new Map<string, BslObservation>();
	for (const scope of scopes) {
		for (const [file, version] of scope[bslFile] ?? []) {
			const previous = observed.get(file);
			if (!previous || version.sequence > previous.sequence || version.sequence === previous.sequence && version.written) {
				observed.set(file, version);
			}
		}
	}
	for (const scope of scopes) {
		for (const file of scope.files ?? []) {
			if (!scope[bslFile]?.has(file)) { observed.delete(file); }
		}
	}
	return { ...scopes[0], files: [...new Set(scopes.flatMap((scope) => scope.files ?? []))],
		targetKeys: [...new Set(scopes.flatMap((scope) => scope.targetKeys ?? []))],
		pairs: [...pairs.values()], [bslFile]: observed.size ? observed : undefined };
}
function collect(groups: Map<string, ScheduledScope>, scope: ScheduledScope, mergePairs = false): void {
	const key = domain(scope), previous = groups.get(key);
	if (previous) { scope = mergeScopes([previous, scope]); }
	else if (mergePairs) { scope = mergeScopes([scope]); }
	groups.set(key, scope);
}
function pendingTargetId(scope: ScanScope): string {
	return JSON.stringify([scope.mode, scope.sourceKeys, scope.files, scope.pairs?.[0]?.targetKey]);
}
/** Registers runs while the planner limits their shared operations. */
export class ScanScheduler implements vscode.Disposable {
	private settingsSerial = 0;
	private readonly settingsPlans = new Map<string, { id: number; rules: readonly string[] }>();
	private readonly jobs = new Set<Job>();
	private readonly pending = new Map<string, Pending>();
	private readonly waitingForGit = new Map<ScheduledScope, ScheduledScope>();
	private readonly preparing = new Set<{ key: string; current: () => boolean }>();
	private readonly explicitSlotWaiters = new Set<() => void>();
	private readonly changed = new vscode.EventEmitter<ScanResult>();
	private sequence = 0;
	private explicitRuns = 0;
	private disposed = false;
	readonly onDidChangeScanState = this.changed.event;

	constructor(
		private readonly planner: ScanPlanner,
		private readonly registry: RuleRegistry,
		private readonly store: Pick<IssueStore, 'checkScope' | 'recordScan' | 'inventoryRevision' | 'ruleGeneration' | 'projectGeneration' | 'currentScan'> & { abandonRun?(runId: string): void; discardRun?(runId: string): void },
		private readonly waitForBackground?: (scope: ScanScope) => Promise<boolean> | undefined,
	) {}
	hasWork(key: string): boolean {
		return this.settingsPlans.has(key) || this.pending.has(key) ||
			[...this.waitingForGit.values()].some(scope => projectKeyOf(scope.projectRoot) === key) ||
			[...this.preparing].some(run => run.key === key && run.current()) ||
			[...this.jobs].some(job => projectKeyOf(job.scope.projectRoot) === key && !job.source.token.isCancellationRequested);
	}
	private shortResult(scope: ScanScope, status: ScanResult['status'], runId?: string): ScanResult {
		const key = projectKeyOf(scope.projectRoot), checkScope = this.store.checkScope(key);
		return { requested: scope, runId: runId ?? 'code-style-' + (++this.sequence),
			projectKey: key, checkMode: checkScope.mode, checkScopeRevision: checkScope.revision, actualTargets: [], pairs: [],
			...(status === 'noApplicableRules' && { inventorySources: [] }),
			registryRevision: this.registry.registryRevision, ruleDefinitionRevisions: {},
			complete: status === 'noApplicableRules', status, issues: 0, errors: [] };
	}
	private publish(result: ScanResult, projectGeneration?: number): void {
		if (this.disposed || !this.store.recordScan(result, projectGeneration)) { this.store.discardRun?.(result.runId); return; }
		try { this.changed.fire(result); }
		catch (error) { log.warn('Подписчик сканирования: ' + String(error)); }
	}
	run(scope: ScanScope, current?: () => boolean, prepare?: ScanPreparation): Promise<ScanResult> {
		if (current) { return this.runWhenAvailable(scope, current, prepare); }
		if (this.disposed) { return Promise.resolve(this.cancelled(scope)); }
		if (this.explicitRuns >= MAX_EXPLICIT_RUNS) {
			const busy = { ...this.shortResult(scope, 'error'),
				errors: [{ code: 'scanQueueFull', message: 'Очередь явных проверок переполнена.' }] };
			this.publish(busy);
			return Promise.resolve(busy);
		}
		this.explicitRuns++;
		return this.start(scope, false);
	}
	private async runWhenAvailable(scope: ScanScope, current: () => boolean, prepare?: ScanPreparation): Promise<ScanResult> {
		const work = { key: projectKeyOf(scope.projectRoot), current };
		this.preparing.add(work);
		try { return await this.prepareWhenAvailable(scope, current, prepare); }
		finally { this.preparing.delete(work); }
	}
	private async prepareWhenAvailable(scope: ScanScope, current: () => boolean, prepare?: ScanPreparation): Promise<ScanResult> {
		while (!this.disposed && current() && this.explicitRuns >= MAX_EXPLICIT_RUNS) {
			await new Promise<void>(resume => this.explicitSlotWaiters.add(resume));
		}
		if (this.disposed || !current()) { return this.cancelled(scope); }
		this.explicitRuns++;
		let started = false;
		const start = () => {
			if (this.disposed || !current()) { return Promise.resolve(this.cancelled(scope)); }
			const run = this.start(scope, false);
			started = true;
			return run;
		};
		try { return await (prepare ? prepare(start) : start()); }
		finally { if (!started) { this.releaseExplicitSlot(); } }
	}
	private releaseExplicitSlot(): void {
		this.explicitRuns--;
		this.wakeExplicitWaiters();
	}
	private wakeExplicitWaiters(): void {
		for (const resume of this.explicitSlotWaiters) { resume(); }
		this.explicitSlotWaiters.clear();
	}
	cancelled(scope: ScanScope): ScanResult { return this.shortResult(scope, 'cancelled'); }
	scopeResult(root: string, errors: readonly CodeStyleError[] = [], available = false): void {
		const result = this.shortResult({ projectRoot: root, mode: 'full' }, errors.length ? available ? 'partial' : 'error' : 'completed');
		this.publish({ ...result, errors, complete: !errors.length,
			inventorySources: [], inventoryTargetCount: 0,
			inventoryEpoch: this.store.inventoryRevision(result.projectKey),
			ruleEpochs: Object.fromEntries(this.registry.list().map(rule => [rule.id, this.store.ruleGeneration(result.projectKey, rule.id)])),
			ruleDefinitionRevisions: Object.fromEntries(this.registry.list().map(rule => [rule.id, this.registry.revisionOf(rule.id)!])) });
	}
	private start(scheduled: ScheduledScope, background: boolean): Promise<ScanResult> {
		const { [bslFile]: automatic, [settingsIntent]: intent, ...request } = scheduled;
		const scope = automatic || intent !== undefined ? request : scheduled;
		if (intent !== undefined && this.settingsPlans.get(projectKeyOf(scope.projectRoot))?.id !== intent) {
			return Promise.resolve(this.cancelled(scope));
		}
		const saved = automatic && new Map([...automatic].filter(([, observation]) => observation.written));
		if (this.disposed) { return Promise.resolve(this.shortResult(scope, 'cancelled')); }
		const sequence = ++this.sequence;
		const job: Job = { scope, sequence, settingsIntent: intent, runId: 'code-style-' + sequence, background,
			projectGeneration: this.store.projectGeneration(projectKeyOf(scope.projectRoot)),
			checkScopeRevision: this.store.checkScope(projectKeyOf(scope.projectRoot)).revision,
			ruleSources: createCache<string, vscode.CancellationTokenSource>(() => new vscode.CancellationTokenSource()),
			source: new vscode.CancellationTokenSource(),
			savedBsl: saved?.size ? { files: saved, cancelled: new Set() } : undefined };
		this.jobs.add(job);
		this.publish(this.shortResult(scope, 'queued', job.runId), job.projectGeneration);
		return this.execute(job);
	}
	private async execute(job: Job): Promise<ScanResult> {
		const token = job.source.token;
		const cancelRules = token.onCancellationRequested(() => {
			for (const source of job.ruleSources.values()) { source.cancel(); }
		});
		const execution = job.remainingScope ?? job.scope;
		let terminal: ScanResult;
		try {
			if (token.isCancellationRequested) { terminal = this.shortResult(job.scope, 'cancelled', job.runId); }
			else if (this.registry.size === 0 && this.store.checkScope(projectKeyOf(execution.projectRoot)).mode === 'all' &&
				execution.mode === 'full' && !execution.sourceKeys?.length) {
				terminal = this.shortResult(job.scope, 'noApplicableRules', job.runId);
			}
			else {
				terminal = this.store.currentScan(await this.planner.scan(execution, job.runId, job.sequence, token, id => {
					if (token.isCancellationRequested) { return token; }
					return job.ruleSources.getOrCompute(id).token;
				}, () => this.publish(this.shortResult(job.scope, 'running', job.runId), job.projectGeneration), job.savedBsl, job.settingsIntent !== undefined));
			}
		} catch (error) {
			this.store.abandonRun?.(job.runId);
			log.error('Планирование: ' + (error instanceof Error ? error.stack ?? error.message : error));
			terminal = { ...this.shortResult(job.scope, 'error', job.runId),
				errors: [{ code: 'scanFailed', message: String(error) }] };
		} finally {
			this.jobs.delete(job);
			if (!job.background) { this.releaseExplicitSlot(); }
			cancelRules.dispose();
			for (const source of job.ruleSources.values()) { source.dispose(); }
			job.source.dispose();
		}
		const settingsKey = projectKeyOf(job.scope.projectRoot);
		const currentPlan = this.settingsPlans.get(settingsKey);
		if (currentPlan && currentPlan.id === job.settingsIntent) {
			if (job.background && !token.isCancellationRequested &&
				terminal.errors.some(error => error.code === 'sourceInventoryChanged')) {
				this.scheduleScope({ ...job.scope, [settingsIntent]: currentPlan.id });
			} else { this.settingsPlans.delete(settingsKey); }
		}
		if (execution !== job.scope) {
			terminal = { ...terminal, requested: job.scope, complete: false,
				status: terminal.status === 'error' || terminal.status === 'cancelled' ? terminal.status : 'stale' };
		}
		if (token.isCancellationRequested) { terminal = { ...terminal, status: 'cancelled', complete: false }; }
		if (this.store.projectGeneration(terminal.projectKey) !== job.projectGeneration) {
			this.store.discardRun?.(job.runId);
			const cancelled = this.shortResult(job.scope, 'cancelled', job.runId);
			if (!this.disposed && cancelled.checkScopeRevision === job.checkScopeRevision) {
				// Finish observers of a removed project without restoring its Store record.
				this.changed.fire(cancelled);
			}
			return cancelled;
		}
		// Terminal subscribers may cancel the queued background retry.
		if (job.background && job.settingsIntent === undefined && !token.isCancellationRequested &&
			terminal.errors.some(error => error.code === 'sourceInventoryChanged')) {
			this.retry(job);
		}
		this.publish(terminal, job.projectGeneration);
		return terminal;
	}
	private flushAt(key: string, pending: Pending, due: number): void {
		if (pending.due === due) { return; }
		clearTimeout(pending.timer);
		pending.due = due;
		pending.timer = setTimeout(() => {
			const ready = new Map<string, ScheduledScope[]>();
			const now = Date.now();
			let nextDue = Infinity;
			for (const [id, target] of pending.targets) {
				if (target.due > now) { nextDue = Math.min(nextDue, target.due); continue; }
				pending.targets.delete(id);
				for (const [group, scope] of target.scopes) {
					const scopes = ready.get(group);
					if (scopes) { scopes.push(scope); }
					else { ready.set(group, [scope]); }
				}
			}
			pending.due = undefined;
			if (pending.targets.size) { this.flushAt(key, pending, nextDue); }
			else { this.pending.delete(key); }
			for (const scopes of ready.values()) {
				this.startBackground(scopes.length === 1 ? scopes[0] : mergeScopes(scopes));
			}
		}, Math.max(0, due - Date.now()));
	}
	private startBackground(scope: ScheduledScope): void {
		const waiting = this.waitForBackground?.(scope);
		if (!waiting) { void this.start(scope, true); return; }
		this.waitingForGit.set(scope, scope);
		const takeCurrent = () => {
			const current = this.waitingForGit.get(scope);
			this.waitingForGit.delete(scope);
			return current;
		};
		void waiting.then(ready => {
			const current = takeCurrent();
			if (current && ready) { void this.start(current, true); }
			else if (current) { this.dropSettingsWait(current); }
		}, error => {
			const current = takeCurrent();
			if (!current) { return; }
			this.dropSettingsWait(current);
			this.publish({ ...this.shortResult(current, 'error'),
				errors: [{ code: 'gitStatusUnavailable', projectKey: projectKeyOf(current.projectRoot), message: String(error) }] });
		});
	}
	private dropSettingsWait(scope: ScheduledScope): void {
		const key = projectKeyOf(scope.projectRoot);
		if (scope[settingsIntent] !== undefined && this.settingsPlans.get(key)?.id === scope[settingsIntent]) {
			this.settingsPlans.delete(key);
		}
	}

	/** Only the settings lane is replaced. File saves, explicit scans and other projects keep their slots. */
	replaceSettings(root: string, added: readonly string[], enabled: ReadonlySet<string>,
		afterStatus: (enqueue: () => void) => void): void {
		const key = projectKeyOf(root), previous = this.settingsPlans.get(key);
		const rules = [...new Set([...(previous?.rules ?? []), ...added])].filter(id => enabled.has(id));
		this.cancelSettings(key);
		if (!rules.length || this.disposed) { return; }
		const plan = { id: ++this.settingsSerial, rules };
		this.settingsPlans.set(key, plan);
		afterStatus(() => {
			if (this.settingsPlans.get(key) !== plan) { return; }
			this.scheduleScope({ projectRoot: root, mode: 'full', ruleIds: rules, [settingsIntent]: plan.id });
		});
	}
	cancelSettings(key: string): void {
		if (!this.settingsPlans.delete(key)) { return; }
		const pending = this.pending.get(key);
		if (pending) {
			for (const [targetId, target] of pending.targets) {
				for (const [id, scope] of target.scopes) { if (scope[settingsIntent] !== undefined) { target.scopes.delete(id); } }
				if (!target.scopes.size) { pending.targets.delete(targetId); }
			}
			if (!pending.targets.size) { clearTimeout(pending.timer); this.pending.delete(key); }
		}
		for (const scope of this.waitingForGit.keys()) {
			if (scope[settingsIntent] !== undefined && projectKeyOf(scope.projectRoot) === key) { this.waitingForGit.delete(scope); }
		}
		for (const job of this.jobs) {
			if (job.settingsIntent !== undefined && projectKeyOf(job.scope.projectRoot) === key) { job.source.cancel(); }
		}
	}
	private retry(job: Job): void {
		const scope = job.remainingScope ?? job.scope;
		this.scheduleScope(job.savedBsl ? { ...scope, [bslFile]: new Map([...job.savedBsl.files].map(([uri, observation]) =>
			[uri, { ...observation, written: true }])) } : scope);
	}
	private scheduleScope(scope: ScheduledScope, pairsDue?: number): void {
		if (this.disposed || this.registry.size === 0) { return; }
		const key = projectKeyOf(scope.projectRoot);
		const entry: Pending = this.pending.get(key) ?? { targets: new Map() };
		const id = pendingTargetId(scope);
		const target = entry.targets.get(id) ?? { due: 0, scopes: new Map<string, ScheduledScope>() };
		for (const [uri, observation] of scope[bslFile] ?? []) {
			const older: string[] = [];
			for (const [group, existing] of target.scopes) {
				const previous = existing[bslFile]?.get(uri);
				if (!previous) { continue; }
				if (previous.sequence > observation.sequence) { return; }
				if (previous.sequence < observation.sequence) { older.push(group); }
			}
			for (const group of older) { target.scopes.delete(group); }
		}
		target.due = pairsDue ?? Date.now() + DEBOUNCE_MS;
		// A merged batch has files: [] on retry, but its initial pending key must omit files.
		collect(target.scopes, scope, pairsDue !== undefined && (scope.pairs?.length ?? 0) > 1);
		entry.targets.set(id, target);
		this.pending.set(key, entry);
		this.flushAt(key, entry, Math.min(entry.due ?? Infinity, target.due));
	}
	revokeBsl(targetKey: string, reason: 'dirtySource' | 'staleSource') {
		this.planner.revokeBsl?.({ kind: 'target', targetKey, reason });
	}
	updateBsl(...args: Parameters<ScanPlanner['updateBsl']>) {
		return this.planner.updateBsl?.(...args);
	}
	schedule(root: string, uri?: string, ruleIds?: readonly string[], sourceKinds?: readonly SourceKind[], sourceKeys?: readonly string[]): void {
		this.scheduleScope({ projectRoot: root, mode: uri ? 'partial' : 'full',
			files: uri ? [uri] : undefined, ruleIds, sourceKinds, ...(sourceKeys && { sourceKeys }) });
	}
	scheduleBslFile(root: string, uri: string, ruleIds: readonly string[] | undefined, sourceKey: string, observation: BslObservation): void {
		this.scheduleScope({ projectRoot: root, mode: 'partial', files: [uri], ruleIds, sourceKinds: ['bsl'],
			sourceKeys: [sourceKey], [bslFile]: new Map([[uri, observation]]) });
	}
	confirmBslSave(root: string, uri: string, sourceKey: string, generation: number, version: string): void {
		const id = pendingTargetId({ projectRoot: root, mode: 'partial', files: [uri], sourceKeys: [sourceKey] });
		const scopes = this.pending.get(projectKeyOf(root))?.targets.get(id)?.scopes;
		if (!scopes) { return; }
		for (const [group, scope] of scopes) {
			const observed = scope[bslFile]?.get(uri);
			if (observed && !observed.written && observed.version === version && observed.generation === generation) {
				scopes.set(group, { ...scope, [bslFile]: new Map([[uri, { ...observed, written: true }]]) });
			}
		}
	}
	/** Re-enumerate only one source; full cleanup is restricted to that sourceKey. */
	scheduleSource(root: string, sourceKey: string, kind?: SourceKind): void {
		this.scheduleScope({ projectRoot: root, mode: 'full', sourceKeys: [sourceKey], sourceKinds: kind ? [kind] : undefined });
	}
	scheduleSources(root: string, sourceKeys: readonly string[]): void {
		if (sourceKeys.length) { this.scheduleScope({ projectRoot: root, mode: 'full', sourceKeys }); }
	}
	/** Keep exact dependency pairs instead of forming ruleIds × targetKeys. */
	schedulePairs(root: string, pairs: readonly ScanPair[], sourceKey?: string): void {
		const due = Date.now() + DEBOUNCE_MS;
		const groups = new Map<string, ScanPair[]>();
		for (const pair of pairs) {
			const group = groups.get(pair.targetKey);
			if (group) { group.push(pair); }
			else { groups.set(pair.targetKey, [pair]); }
		}
		for (const group of groups.values()) {
			this.scheduleScope({ projectRoot: root, mode: 'partial', pairs: group, ...(sourceKey && { sourceKeys: [sourceKey] }) }, due);
		}
	}
	/** Active operations receive cancellation directly from the project's SourceScope. */
	cancelSources(projectKey: string, sourceKeys: readonly string[]): void {
		const pending = this.pending.get(projectKey);
		if (!pending || !sourceKeys.length) { return; }
		const disabled = new Set(sourceKeys);
		for (const [id, target] of pending.targets) {
			for (const [group, scope] of [...target.scopes]) {
				if (!scope.sourceKeys?.some(key => disabled.has(key))) { continue; }
				target.scopes.delete(group);
				const remaining = scope.sourceKeys.filter(key => !disabled.has(key));
				if (remaining.length) { collect(target.scopes, { ...scope, sourceKeys: remaining }); }
			}
			if (!target.scopes.size) { pending.targets.delete(id); }
		}
		if (!pending.targets.size) { clearTimeout(pending.timer); this.pending.delete(projectKey); }
	}
	cancelForFile(uri: string): void {
		// Mixed scopes must keep independent work; IssueStore invalidates only affected pairs.
		const matches = (job: Job): boolean => job.scope.mode === 'partial' &&
			job.scope.files?.length === 1 && job.scope.files[0] === uri &&
			!job.scope.targetKeys?.length && !job.scope.pairs?.length;
		for (const job of [...this.jobs]) {
			if (matches(job)) { job.source.cancel(); }
			else if (job.savedBsl?.files.has(uri)) {
				job.savedBsl.cancelled.add(uri);
				job.savedBsl.revoke?.(uri);
			}
		}
	}
	cancelRules(projectKey: string | undefined, ruleIds: readonly string[]): void {
		const cancelled = new Set(ruleIds);
		const remaining = (scope: ScheduledScope): ScheduledScope | undefined => {
			const direct = scope.mode === 'full' || scope.files?.length || scope.targetKeys?.length;
			const ids = direct ? (scope.ruleIds ?? this.registry.list().map((rule) => rule.id)) : [];
			const ruleIds = ids.filter((id) => !cancelled.has(id));
			const pairs = scope.pairs?.filter((pair) => !cancelled.has(pair.ruleId));
			return ruleIds.length || pairs?.length ? { ...scope, ruleIds, pairs } : undefined;
		};
		for (const [key, pending] of this.pending) {
			if (projectKey !== undefined && key !== projectKey) { continue; }
			for (const [id, target] of pending.targets) {
				const next = [...target.scopes.values()].map(remaining);
				target.scopes.clear();
				for (const scope of next) {
					if (scope) { collect(target.scopes, scope); }
				}
				if (!target.scopes.size) { pending.targets.delete(id); }
			}
			if (!pending.targets.size) { clearTimeout(pending.timer); this.pending.delete(key); }
		}
		for (const [original, scope] of this.waitingForGit) {
			if (projectKey !== undefined && projectKeyOf(scope.projectRoot) !== projectKey) { continue; }
			const next = remaining(scope);
			if (next) { this.waitingForGit.set(original, next); }
			else { this.waitingForGit.delete(original); }
		}
		const stop: Job[] = [], mixed: Job[] = [];
		for (const job of this.jobs) {
			if (projectKey !== undefined && projectKeyOf(job.scope.projectRoot) !== projectKey) { continue; }
			const scope = job.remainingScope ?? job.scope;
			if (scope.ruleIds && !scope.ruleIds.some(id => cancelled.has(id)) && !scope.pairs?.some(pair => cancelled.has(pair.ruleId))) {
				continue;
			}
			const next = remaining(scope);
			if (!next) { stop.push(job); continue; }
			job.remainingScope = next;
			mixed.push(job);
		}
		// Cancellation listeners may immediately register another job.
		for (const job of stop) { job.source.cancel(); }
		for (const job of mixed) {
			for (const id of cancelled) { job.ruleSources.getOrCompute(id).cancel(); }
			this.planner.revokeBsl?.({ kind: 'rules', runId: job.runId, ids: [...cancelled] });
		}
	}
	cancelProject(projectKey: string, backgroundOnly: boolean | 'oldScope' = false): void {
		// Requests waiting for a new Git selection have not entered the old scope.
		if (backgroundOnly !== 'oldScope') {
			this.cancelSettings(projectKey);
			clearTimeout(this.pending.get(projectKey)?.timer);
			this.pending.delete(projectKey);
			for (const scope of this.waitingForGit.keys()) {
				if (projectKeyOf(scope.projectRoot) === projectKey) { this.waitingForGit.delete(scope); }
			}
		}
		const matches = (job: Job): boolean => (backgroundOnly !== true || job.background) && projectKeyOf(job.scope.projectRoot) === projectKey;
		for (const job of [...this.jobs]) {
			if (!matches(job) || job.source.token.isCancellationRequested) { continue; }
			job.source.cancel();
			if (backgroundOnly === 'oldScope') {
				const plan = this.settingsPlans.get(projectKey);
				if (job.settingsIntent === undefined) { this.retry(job); }
				else if (plan?.id === job.settingsIntent) {
					this.replaceSettings(job.scope.projectRoot, plan.rules, new Set(plan.rules), enqueue => enqueue());
				}
			}
		}
	}
	dispose(): void {
		if (this.disposed) { return; }
		this.disposed = true;
		this.wakeExplicitWaiters();
		for (const pending of this.pending.values()) {
			if (pending.timer) { clearTimeout(pending.timer); }
		}
		this.settingsPlans.clear();
		this.pending.clear();
		this.waitingForGit.clear();
		this.preparing.clear();
		for (const job of this.jobs) { job.source.cancel(); }
		this.planner.dispose();
		this.changed.dispose();
	}
}
