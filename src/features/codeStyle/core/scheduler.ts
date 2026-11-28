import * as vscode from 'vscode';
import { logger } from '../../../shared/logger';
import { projectKeyOf } from './identity';
import type { ScanPair, ScanResult, ScanScope, SourceKind } from './types';
import { ScanPlanner } from './scanPlanner';
import { RuleRegistry } from './ruleRegistry';
import { IssueStore } from './issueStore';

const log = logger.scope('code-style');
/** Bound concurrent plans; their enumeration and target workers share the planner's FIFO permits. */
const MAX_ACTIVE_JOBS = 2;
interface Job {
	scope: ScanScope;
	remainingScope?: ScanScope;
	readonly sequence: number;
	readonly runId: string;
	readonly background: boolean;
	readonly projectGeneration: number;
	readonly ruleSources: Map<string, vscode.CancellationTokenSource>;
	readonly source: vscode.CancellationTokenSource;
	readonly resolve: (result: ScanResult) => void;
	readonly completion: Promise<ScanResult>;
}
interface Pending {
	readonly targets: Map<string, { due: number; scopes: Map<string, ScanScope> }>;
	timer?: NodeJS.Timeout;
	due?: number;
}
function domain(scope: ScanScope): string {
	const sorted = (values: readonly string[] | undefined) => values && [...new Set(values)].sort();
	return JSON.stringify([scope.mode, sorted(scope.sourceKeys), sorted(scope.sourceKinds), sorted(scope.ruleIds)]);
}
/** Merge only scopes with the same rule/kind/source restrictions. */
function mergeScopes(scopes: ScanScope[]): ScanScope {
	if (scopes.length === 1) { return scopes[0]; }
	const pairs = new Map<string, ScanPair>();
	for (const pair of scopes.flatMap((scope) => scope.pairs ?? [])) {
		pairs.set(JSON.stringify([pair.ruleId, pair.targetKey]), pair);
	}
	return { ...scopes[0], files: [...new Set(scopes.flatMap((scope) => scope.files ?? []))],
		targetKeys: [...new Set(scopes.flatMap((scope) => scope.targetKeys ?? []))],
		pairs: [...pairs.values()] };
}
function collect(groups: Map<string, ScanScope>, scope: ScanScope): void {
	const key = domain(scope), previous = groups.get(key);
	groups.set(key, previous ? mergeScopes([previous, scope]) : scope);
}
/** Debounced background scheduling with bounded multi-project execution. */
export class ScanScheduler implements vscode.Disposable {
	private readonly queue: Job[] = [];
	private readonly running = new Set<Job>();
	private readonly pending = new Map<string, Pending>();
	private readonly changed = new vscode.EventEmitter<ScanResult>();
	private sequence = 0;
	private disposed = false;
	readonly onDidChangeScanState = this.changed.event;

	constructor(
		private readonly planner: ScanPlanner,
		private readonly registry: RuleRegistry,
		private readonly store: IssueStore
	) {}
	private shortResult(scope: ScanScope, status: ScanResult['status'], runId?: string): ScanResult {
		return { requested: scope, runId: runId ?? 'code-style-' + (++this.sequence),
			projectKey: projectKeyOf(scope.projectRoot), actualTargets: [], pairs: [],
			registryRevision: this.registry.registryRevision, ruleDefinitionRevisions: {},
			complete: status === 'noApplicableRules', status, issues: 0, errors: [] };
	}
	private publish(result: ScanResult, projectGeneration?: number): void {
		if (this.disposed || !this.store.recordScan(result, projectGeneration)) { return; }
		try { this.changed.fire(result); }
		catch (error) { log.warn('Подписчик сканирования: ' + String(error)); }
	}
	run(scope: ScanScope): Promise<ScanResult> { return this.enqueue(scope, false); }
	private enqueue(scope: ScanScope, background: boolean): Promise<ScanResult> {
		if (this.disposed) { return Promise.resolve(this.shortResult(scope, 'cancelled')); }
		if (this.registry.list().length === 0) {
			const empty = this.shortResult(scope, 'noApplicableRules');
			this.publish(empty);
			return Promise.resolve(empty);
		}
		if (background) {
			const waiting = this.queue.find((job) => job.background && !job.source.token.isCancellationRequested && !job.remainingScope &&
				projectKeyOf(job.scope.projectRoot) === projectKeyOf(scope.projectRoot) &&
				domain(job.scope) === domain(scope));
			if (waiting) {
				waiting.scope = mergeScopes([waiting.scope, scope]);
				this.publish(this.shortResult(waiting.scope, 'queued', waiting.runId), waiting.projectGeneration);
				return waiting.completion;
			}
		}
		if (!background && this.queue.filter((job) => !job.background).length >= 16) {
			const busy = { ...this.shortResult(scope, 'error'),
				errors: [{ code: 'scanQueueFull', message: 'Очередь явных проверок переполнена.' }] };
			this.publish(busy);
			return Promise.resolve(busy);
		}
		let settle!: (result: ScanResult) => void;
		const completion = new Promise<ScanResult>((resolve) => { settle = resolve; });
		const sequence = ++this.sequence;
		const job: Job = { scope, sequence, runId: 'code-style-' + sequence, background,
			projectGeneration: this.store.projectGeneration(projectKeyOf(scope.projectRoot)),
			ruleSources: new Map(), source: new vscode.CancellationTokenSource(), resolve: settle, completion };
		this.queue.push(job);
		this.publish(this.shortResult(scope, 'queued', job.runId), job.projectGeneration);
		this.pump();
		return completion;
	}
	private pump(): void {
		if (this.disposed) { return; }
		while (this.running.size < MAX_ACTIVE_JOBS && this.queue.length) {
			const job = this.queue.shift()!;
			this.running.add(job);
			this.publish(this.shortResult(job.scope, 'running', job.runId), job.projectGeneration);
			const cancelRules = job.source.token.onCancellationRequested(() => {
				for (const source of job.ruleSources.values()) { source.cancel(); }
			});
			const execution = job.remainingScope ?? job.scope;
			void this.planner.scan(execution, job.runId, job.sequence, job.source.token, (id) => {
				if (job.source.token.isCancellationRequested) { return job.source.token; }
				let source = job.ruleSources.get(id);
				if (!source) { source = new vscode.CancellationTokenSource(); job.ruleSources.set(id, source); }
				return source.token;
			})
				.catch((error: unknown): ScanResult => {
					log.error('Планирование: ' + (error instanceof Error ? error.stack ?? error.message : error));
					return { ...this.shortResult(job.scope, 'error', job.runId),
						errors: [{ code: 'scanFailed', message: String(error) }] };
				})
				.then((result) => {
					let terminal = this.store.currentScan(result);
					if (execution !== job.scope) {
						terminal = { ...terminal, requested: job.scope, complete: false,
							status: terminal.status === 'error' || terminal.status === 'cancelled' ? terminal.status : 'stale' };
					}
					if (job.source.token.isCancellationRequested) { terminal = { ...terminal, status: 'cancelled', complete: false }; }
					this.publish(terminal, job.projectGeneration);
					if (job.background && !job.source.token.isCancellationRequested &&
						terminal.errors.some(error => error.code === 'sourceInventoryChanged')) {
						this.scheduleScope(job.remainingScope ?? job.scope);
					}
					job.resolve(terminal);
				})
				.finally(() => {
					this.running.delete(job);
					cancelRules.dispose();
					for (const source of job.ruleSources.values()) { source.dispose(); }
					job.source.dispose();
					this.pump();
				});
		}
	}
	private flushAt(key: string, pending: Pending, due: number): void {
		if (pending.due === due) { return; }
		clearTimeout(pending.timer);
		pending.due = due;
		pending.timer = setTimeout(() => {
			const ready = new Map<string, ScanScope[]>();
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
			for (const scopes of ready.values()) { void this.enqueue(mergeScopes(scopes), true); }
		}, Math.max(0, due - Date.now()));
	}
	private scheduleScope(scope: ScanScope): void {
		if (this.disposed || this.registry.list().length === 0) { return; }
		const key = projectKeyOf(scope.projectRoot);
		const entry: Pending = this.pending.get(key) ?? { targets: new Map() };
		const id = JSON.stringify([scope.mode, scope.sourceKeys, scope.files, scope.pairs?.[0]?.targetKey]);
		const target = entry.targets.get(id) ?? { due: 0, scopes: new Map<string, ScanScope>() };
		target.due = Date.now() + 300;
		collect(target.scopes, scope);
		entry.targets.set(id, target);
		this.pending.set(key, entry);
		this.flushAt(key, entry, Math.min(entry.due ?? Infinity, target.due));
	}
	schedule(root: string, uri?: string, ruleIds?: readonly string[], sourceKinds?: readonly SourceKind[]): void {
		this.scheduleScope({ projectRoot: root, mode: uri ? 'partial' : 'full',
			files: uri ? [uri] : undefined, ruleIds, sourceKinds });
	}
	/** Re-enumerate only one source; full cleanup is restricted to that sourceKey. */
	scheduleSource(root: string, sourceKey: string, kind?: SourceKind): void {
		this.scheduleScope({ projectRoot: root, mode: 'full', sourceKeys: [sourceKey], sourceKinds: kind ? [kind] : undefined });
	}
	/** Keep exact dependency pairs instead of forming ruleIds × targetKeys. */
	schedulePairs(root: string, pairs: readonly ScanPair[]): void {
		for (const pair of pairs) { this.scheduleScope({ projectRoot: root, mode: 'partial', pairs: [pair] }); }
	}
	private cancelQueued(matches: (job: Job) => boolean): void {
		const cancelled = this.queue.filter(matches);
		for (const job of cancelled) { this.queue.splice(this.queue.indexOf(job), 1); }
		for (const job of cancelled) {
			job.source.cancel();
			const result = this.shortResult(job.scope, 'cancelled', job.runId);
			this.publish(result, job.projectGeneration);
			job.resolve(result);
			for (const source of job.ruleSources.values()) { source.dispose(); }
			job.source.dispose();
		}
	}
	cancelForFile(uri: string): void {
		// Mixed scopes must keep independent work; IssueStore invalidates only affected pairs.
		const matches = (job: Job): boolean => job.scope.mode === 'partial' &&
			job.scope.files?.length === 1 && job.scope.files[0] === uri &&
			!job.scope.targetKeys?.length && !job.scope.pairs?.length;
		this.cancelQueued(matches);
		for (const job of this.running) { if (matches(job)) { job.source.cancel(); } }
		this.pump();
	}
	cancelRules(projectKey: string | undefined, ruleIds: readonly string[]): void {
		const cancelled = new Set(ruleIds);
		const remaining = (scope: ScanScope): ScanScope | undefined => {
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
		const stop = new Set<Job>(), mixed: Job[] = [];
		for (const job of [...this.queue, ...this.running]) {
			if (projectKey !== undefined && projectKeyOf(job.scope.projectRoot) !== projectKey) { continue; }
			const scope = job.remainingScope ?? job.scope;
			if (scope.ruleIds && !scope.ruleIds.some(id => cancelled.has(id)) && !scope.pairs?.some(pair => cancelled.has(pair.ruleId))) {
				continue;
			}
			const next = remaining(scope);
			if (!next) { stop.add(job); continue; }
			job.remainingScope = next;
			if (this.running.has(job)) { mixed.push(job); }
		}
		// Cancellation listeners may immediately enqueue another job. Restrict the old queue first.
		this.cancelQueued(job => stop.has(job));
		for (const job of stop) { if (this.running.has(job)) { job.source.cancel(); } }
		for (const job of mixed) {
			for (const id of cancelled) {
				let source = job.ruleSources.get(id);
				if (!source) { source = new vscode.CancellationTokenSource(); job.ruleSources.set(id, source); }
				source.cancel();
			}
		}
	}
	cancelProject(projectKey: string, backgroundOnly = false): void {
		clearTimeout(this.pending.get(projectKey)?.timer);
		this.pending.delete(projectKey);
		const matches = (job: Job): boolean => (!backgroundOnly || job.background) && projectKeyOf(job.scope.projectRoot) === projectKey;
		this.cancelQueued(matches);
		for (const job of this.running) { if (matches(job)) { job.source.cancel(); } }
		this.pump();
	}
	dispose(): void {
		if (this.disposed) { return; }
		this.disposed = true;
		for (const pending of this.pending.values()) {
			if (pending.timer) { clearTimeout(pending.timer); }
		}
		this.pending.clear();
		for (const job of this.queue) {
			job.source.cancel();
			job.resolve(this.shortResult(job.scope, 'cancelled', job.runId));
			for (const source of job.ruleSources.values()) { source.dispose(); }
			job.source.dispose();
		}
		this.queue.length = 0;
		for (const job of this.running) { job.source.cancel(); }
		this.changed.dispose();
	}
}
