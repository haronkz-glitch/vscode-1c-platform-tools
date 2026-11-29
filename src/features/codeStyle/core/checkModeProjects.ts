import * as vscode from 'vscode';
import { sameOrUnder } from '../../../shared/projectLayout';
import type { GitRepository, GitRepositoryState, GitStatusProvider, GitStatusResult } from '../git/gitStatus';
import { resolveSettingsProject } from '../sources/sourceSettings';
import { ChangedTargets } from './checkScope';
import { keyOfPath, projectKeyOf } from './identity';
import type { IssueStore } from './issueStore';
import type { ScanScheduler } from './scheduler';
import type { SettingsProvider } from './settings';
import type { CheckMode, CheckModeState, ProjectRef, ProjectSettingsState, ScanResult, ScanScope } from './types';

export type CheckModeGit = Pick<GitStatusProvider, 'resolve' | 'status' | 'watch' | 'invalidate' | 'pending' | 'forget' | 'dispose'>;

interface Entry {
	project: ProjectRef;
	mode?: CheckMode;
	modeError?: string;
	gitState: CheckModeState['gitState'];
	reason?: string;
	repository?: GitRepository;
	subscription?: vscode.Disposable;
	resolving?: Promise<GitRepositoryState>;
	received?: GitStatusResult;
	applied?: Promise<void>;
	initial?: Promise<void>;
	resolveAgain?: boolean;
	head?: string;
	targets?: CheckModeState['changedTargetsState'];
	inventoryEpoch?: number;
	sourceRevision?: number;
	forceScan: boolean;
	selectionChanged?: boolean;
	explicitFull: number;
	fullPass: number;
	readonly afterStatus: Map<string, () => void>;
}

/** One applied Git selection per project. Repository processes and watches are shared by the provider. */
export class CheckModeProjects {
	private readonly entries = new Map<string, Entry>();
	private readonly resolvingScans = new Set<{ key: string; cancelled: boolean }>();
	private disposed = false;
	constructor(private readonly git: CheckModeGit, private readonly settings: SettingsProvider,
		private readonly store: IssueStore, private readonly scheduler: ScanScheduler,
		private readonly notify: (projectKey: string) => void) {}

	private current(entry: Entry): boolean { return this.entries.get(entry.project.key) === entry; }
	isChanges(key: string): boolean { return this.entries.get(key)?.mode === 'changes'; }
	inventoryIncludes(key: string, file: string): boolean {
		const entry = this.entries.get(key);
		return entry?.mode !== 'changes' || (entry.received?.state === 'available' && entry.received.snapshot.paths.has(keyOfPath(file)));
	}
	ownsGitFile(key: string, file: string): boolean {
		const repo = this.entries.get(key)?.repository;
		return !!repo && sameOrUnder(file, repo.root);
	}
	private runnable(state: ProjectSettingsState): boolean {
		return !!state.settings?.enabled && Object.values(state.settings.rules).some(rule => rule.enabled);
	}
	configure(project: ProjectRef, state: ProjectSettingsState, transition = false, layout = false): Entry {
		const previous = this.entries.get(project.key);
		if (previous && previous.mode === state.checkMode && previous.modeError === state.checkModeError && !layout) { return previous; }
		transition ||= !!previous && (previous.mode !== state.checkMode || previous.modeError !== state.checkModeError);
		if (previous || transition || layout) { this.cancelResolving(project.key); }
		previous?.subscription?.dispose();
		if (layout) { this.git.forget(project.root); }
		const entry: Entry = { project, mode: state.checkMode, modeError: state.checkModeError, gitState: 'checking',
			forceScan: transition, selectionChanged: layout, head: layout ? previous?.head : undefined,
			explicitFull: 0, fullPass: 0, afterStatus: layout && previous ? previous.afterStatus : new Map() };
		this.entries.set(project.key, entry);
		const error = entry.modeError ? { code: 'invalidSettings', message: entry.modeError, projectKey: project.key } : undefined;
		if (entry.mode === 'changes') {
			// Fence old tickets now. The confirmed selection below prunes only pairs outside the new scope.
			this.scheduler.cancelProject(project.key);
			this.store.invalidateLayout(project.key, () => true);
		} else if (this.store.applyCheckScope(project.key, { mode: entry.mode, error })) { this.scheduler.cancelProject(project.key); }
		if (error) { this.scheduler.scopeResult(project.root, error); }
		if (entry.mode === 'changes') { this.retry(entry); }
		else if (entry.mode === 'all' && transition && this.runnable(state)) { this.scheduler.schedule(project.root); }
		if (previous || transition || error) { this.notify(project.key); }
		return entry;
	}
	private async resolve(entry: Entry, fresh = false): Promise<GitRepositoryState> {
		const request = this.git.resolve(entry.project.root, fresh);
		entry.resolving = request;
		const result = await request;
		if (!this.current(entry) || request !== entry.resolving) { return result; }
		if (entry.mode !== 'changes') {
			entry.gitState = result.state;
			entry.reason = result.state === 'available' ? undefined : result.reason;
			return result;
		}
		if (result.state !== 'available') {
			entry.subscription?.dispose(); entry.subscription = undefined; entry.repository = undefined;
			this.receive(entry, result);
		} else if (entry.repository?.key !== result.repository.key) {
			entry.subscription?.dispose();
			entry.repository = result.repository;
			const repository = result.repository;
			entry.subscription = this.git.watch(repository, status => {
				if (this.current(entry) && entry.repository === repository) { this.receive(entry, status); }
			});
		}
		return result;
	}
	private async refresh(entry: Entry, fresh = false): Promise<void> {
		const resolved = await this.resolve(entry, fresh);
		if (!this.current(entry) || resolved.state !== 'available' || resolved.repository.key !== entry.repository?.key) { return; }
		const repository = entry.repository;
		const status = await this.git.status(repository);
		if (!this.current(entry) || entry.repository !== repository) { return; }
		// watch() delivers successful and failed reads before status() resolves.
		if (!entry.received) { this.receive(entry, status); }
		await entry.applied;
	}
	private failed(entry: Entry, result: { state: 'unavailable' | 'error'; reason: string }): void {
		const { key, root } = entry.project;
		entry.gitState = result.state; entry.reason = result.reason; entry.targets = undefined;
		const error = { code: 'gitStatusFailed', message: result.reason, projectKey: key };
		if (this.store.applyCheckScope(key, { mode: 'changes', error })) {
			this.scheduler.cancelProject(key);
			this.scheduler.scopeResult(root, error);
			this.notify(key);
		}
	}
	private receive(entry: Entry, result: GitStatusResult): void {
		entry.received = result;
		const applying = this.apply(entry, result).catch(error => {
			if (this.current(entry) && entry.received === result) {
				this.failed(entry, { state: 'error', reason: error instanceof Error ? error.message : String(error) });
			}
		});
		entry.applied = applying;
		void applying.then(() => { if (entry.applied === applying) { entry.applied = undefined; } });
	}
	private async apply(entry: Entry, result: GitStatusResult): Promise<void> {
		if (result.state !== 'available') { this.failed(entry, result); return; }
		const { key, root } = entry.project;
		const { head, branch, repository, paths } = result.snapshot;
		const changed = new ChangedTargets(entry.project, paths.values());
		const previous = this.store.checkScope(key);
		const empty = !changed.hasCandidates(source => this.store.sourceScope.snapshot(key).enabled(source));
		const branchKey = JSON.stringify([repository.key, branch, branch === '(detached)' ? head : undefined]);
		const selectionChanged = this.store.applyCheckScope(key, { mode: 'changes', changed, branchKey });
		if (selectionChanged) { this.scheduler.cancelProject(key, 'oldScope'); entry.targets = undefined; entry.selectionChanged = true; }
		const oldHead = entry.head;
		entry.gitState = 'available'; entry.reason = undefined;
		let stale = false;
		if (!empty && oldHead !== undefined && (oldHead !== head || previous.branchKey !== branchKey)) {
			const uris = await this.store.changedVersionUris(key);
			if (!this.current(entry) || entry.received !== result) { return; }
			for (const uri of uris) { this.store.invalidateUri(uri); this.scheduler.cancelForFile(uri); }
			stale = uris.length > 0;
			if (stale) { this.store.bumpInventory(key); }
		}
		entry.head = head;
		const state = this.settings.safeRead(root);
		const pending = [...entry.afterStatus.values()];
		entry.afterStatus.clear();
		const force = entry.forceScan;
		entry.forceScan = false;
		const full = force || entry.selectionChanged || stale;
		entry.selectionChanged = false;
		if (full && empty && !state.sourceError && !state.error) {
			entry.fullPass++;
			this.scheduler.scopeResult(root);
		} else if (full && this.runnable(state) && !entry.explicitFull && (force || state.settings!.scanOnSave)) {
			entry.fullPass++;
			this.scheduler.schedule(root);
		} else if (!empty && this.runnable(state) && !entry.explicitFull) { for (const schedule of pending) { schedule(); } }
		if (full || !previous.changed || previous.changed.pathCount !== changed.pathCount) { this.notify(key); }
	}
	signal(key: string, id?: string, schedule?: () => void): boolean {
		const entry = this.entries.get(key);
		if (entry?.mode !== 'changes') { return false; }
		if (schedule && id) { entry.afterStatus.set(id, schedule); }
		if (entry.repository) { this.git.invalidate(entry.repository); }
		else { this.retry(entry); }
		return true;
	}
	/** A second signal can arrive between scheduling a confirmed scope and the scheduler's debounce. */
	waitForBackground(scope: ScanScope): Promise<boolean> | undefined {
		const entry = this.entries.get(projectKeyOf(scope.projectRoot));
		if (entry?.mode !== 'changes') { return; }
		const pending = entry.repository && this.git.pending(entry.repository) ? this.git.status(entry.repository) : entry.initial;
		if (!pending && !entry.applied) { return; }
		const before = entry.fullPass;
		return Promise.resolve(pending).then(() => entry.applied).then(() =>
			this.current(entry) && entry.gitState === 'available' && entry.fullPass === before);
	}
	private retry(entry: Entry, resolveAgain = false): void {
		if (entry.initial) { entry.resolveAgain ||= resolveAgain; return; }
		entry.initial = this.refresh(entry, true);
		void entry.initial.finally(() => {
			entry.initial = undefined;
			if (this.current(entry) && entry.resolveAgain) { entry.resolveAgain = false; this.retry(entry); }
		});
	}
	recheck(key?: string): void {
		for (const entry of this.entries.values()) {
			if (key && key !== entry.project.key) { continue; }
			if (entry.mode === 'changes') { this.retry(entry, true); }
			else { this.git.forget(entry.project.root); this.notify(entry.project.key); }
		}
	}
	async getState(project: ProjectRef): Promise<CheckModeState> {
		const state = this.settings.safeRead(project.root);
		const entry = this.configure(project, state);
		if (entry.mode === 'changes') { await entry.initial; }
		else { await this.resolve(entry); }
		if (!this.current(entry)) {
			if (this.disposed || !this.entries.has(project.key)) { throw new Error('Проект Code Style недоступен.'); }
			return this.getState(this.entries.get(project.key)!.project);
		}
		const scope = this.store.checkScope(project.key);
		return { projectKey: project.key, mode: entry.mode, modeError: entry.modeError, gitState: entry.gitState,
			reason: entry.reason, clean: scope.changed && scope.changed.pathCount === 0,
			changedTargetsState: this.runnable(state) && entry.inventoryEpoch === this.store.inventoryRevision(project.key) &&
				entry.sourceRevision === this.store.sourceScope.snapshot(project.key).revision ? entry.targets : undefined };
	}
	scanResult(result: ScanResult): void {
		const entry = this.entries.get(result.projectKey), request = result.requested;
		if (entry?.mode !== 'changes' || !result.complete || request.mode !== 'full' || request.sourceKeys ||
			request.sourceKinds || request.ruleIds || result.inventoryTargetCount === undefined) { return; }
		const state = this.settings.safeRead(entry.project.root);
		const targets = this.runnable(state) ? result.inventoryTargetCount ? 'nonempty' : 'empty' : undefined;
		entry.inventoryEpoch = this.store.inventoryRevision(result.projectKey);
		entry.sourceRevision = this.store.sourceScope.snapshot(result.projectKey).revision;
		if (entry.targets !== targets) { entry.targets = targets; this.notify(result.projectKey); }
	}
	async scan(scope: ScanScope): Promise<ScanResult> {
		const key = projectKeyOf(scope.projectRoot), old = this.entries.get(key);
		const settings = this.settings.safeRead(scope.projectRoot);
		if (settings.checkMode === 'all' && (!old || old.mode === 'all')) { return this.scheduler.run(scope); }
		let project = old?.project;
		if (!project) {
			const pending = { key, cancelled: false };
			this.resolvingScans.add(pending);
			try { project = await resolveSettingsProject(scope.projectRoot).catch(() => undefined); }
			finally { this.resolvingScans.delete(pending); }
			if (this.disposed || pending.cancelled) { return this.scheduler.cancelled(scope); }
		}
		if (!project) { return this.scheduler.run(scope); }
		const entry = this.configure(project, this.settings.safeRead(project.root));
		if (entry.mode === 'changes') {
			const full = scope.mode === 'full' && !scope.ruleIds && !scope.sourceKinds && !scope.sourceKeys;
			if (full) { entry.explicitFull++; }
			try {
				if (entry.initial) { await entry.initial; }
				else { await this.refresh(entry, true); }
			} finally { if (full) { entry.explicitFull--; } }
		}
		return this.current(entry) ? this.scheduler.run(scope) : this.scheduler.cancelled(scope);
	}
	private cancelResolving(key: string): void {
		for (const scan of this.resolvingScans) { if (scan.key === key) { scan.cancelled = true; } }
	}
	remove(key: string): void {
		this.cancelResolving(key);
		const entry = this.entries.get(key);
		if (!entry) { return; }
		this.entries.delete(key);
		entry.subscription?.dispose();
		this.git.forget(entry.project.root);
	}
	dispose(): void {
		this.disposed = true;
		for (const key of this.entries.keys()) { this.remove(key); }
		this.git.dispose();
	}
}
