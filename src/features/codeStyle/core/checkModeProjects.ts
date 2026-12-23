import * as path from 'node:path';
import * as vscode from 'vscode';
import { logger } from '../../../shared/logger';
import {
	repositoryOwner, repositorySources, type GitDiscoveryResult,
} from '../git/gitRepositories';
import type { GitRepository, GitStatusProvider, GitStatusResult } from '../git/gitStatus';
import { prepareProjectSources, sameOrUnderPathKey } from '../sources/project/projectSource';
import { resolveSettingsProject } from '../sources/project/sourceSettings';
import { ChangedTargets, gitAdmission, gitBranch, type CheckScope } from './checkScope';
import { gitCoverage } from './gitCoverage';
import { compareText, keyOfPath, projectKeyOf, retryPair } from './identity';
import type { AffectedPair, IssueStore } from './issueStore';
import { SETTINGS_GIT_SLOT, type ScanScheduler } from './scheduler';
import type { SettingsProvider } from './settings';
import type { CheckMode, CheckModeState, ProjectGitSnapshot, ProjectSettingsState, RepositoryGitState, ScanResult, ScanScope } from './types';
import type { CodeStyleError, ProjectRef } from '../contracts/targets';

export type CheckModeGit = Pick<GitStatusProvider, 'discover' | 'status' | 'watch' | 'invalidate' | 'pending' | 'dispose'>;
type DiscoveryFailure = GitDiscoveryResult['failures'][number];
interface RepositoryEntry {
	readonly repository: GitRepository;
	sourceKeys: readonly string[];
	reading: number;
	subscription?: vscode.Disposable;
	result?: GitStatusResult;
	discoveryFailure?: DiscoveryFailure;
}
interface Entry {
	readonly project: ProjectRef;
	readonly paths: ReturnType<typeof prepareProjectSources>;
	readonly mode?: CheckMode;
	readonly modeError?: string;
	readonly controller: AbortController;
	readonly repositories: Map<string, RepositoryEntry>;
	readonly afterStatus: Map<string, () => void>;
	previousRepositories?: ReadonlyMap<string, RepositoryEntry>;
	error?: CodeStyleError;
	discovery?: GitDiscoveryResult;
	topology: number;
	discovered: number;
	cycle?: Promise<void>;
	applied?: Promise<void>;
	readonly headSources: Set<string>;
	selectionChanged: boolean;
	forceScan: boolean;
	explicit: number;
	targets?: CheckModeState['changedTargetsState'];
	inventoryEpoch?: number;
	sourceRevision?: number;
}

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
const log = logger.scope('code-style');
const emptySnapshot: ProjectGitSnapshot = { repositories: [], sources: [], errors: [] };
const overlaps = (a: string, b: string): boolean => sameOrUnderPathKey(a, b) || sameOrUnderPathKey(b, a);

function blockedPaths(projectKey: string, discovery: GitDiscoveryResult | undefined): string[] {
	const markers = new Set(discovery?.repositories.map(repo => keyOfPath(path.join(repo.root, '.git'))));
	return discovery?.failures.map(failure => keyOfPath(failure.path)).filter(failed =>
		!markers.has(failed) && sameOrUnderPathKey(failed, projectKey)).sort(compareText) ?? [];
}

function gitCheckScope(entry: Pick<Entry, 'project' | 'paths' | 'repositories' | 'discovery'>) {
	const { key } = entry.project;
	const items = [...entry.repositories.values()].sort((a, b) => compareText(a.repository.key, b.repository.key));
	const repositories: RepositoryGitState[] = [];
	const errors: CodeStyleError[] = [];
	const traversalFailures = entry.discovery?.failures.filter(failure =>
		!items.some(item => keyOfPath(path.join(item.repository.root, '.git')) === keyOfPath(failure.path))) ?? [];
	for (const failure of traversalFailures) {
		const sources = entry.paths.roots.filter(source => overlaps(keyOfPath(failure.path), keyOfPath(source.root)));
		const error = { code: 'gitDiscoveryFailed', message: failure.reason, projectKey: key, path: failure.path };
		errors.push(...(sources.length ? sources.map(source => ({ ...error, sourceKey: source.key })) : [error]));
	}
	const available = new Set<string>();
	for (const { repository, result, sourceKeys, discoveryFailure } of items) {
		const repo = { repositoryKey: repository.key, repositoryRoot: repository.root };
		if (!result) { repositories.push({ ...repo, sourceKeys, state: 'checking' }); }
		else if (result.state === 'available') {
			const { branch, head } = result.snapshot;
			repositories.push({ ...repo, sourceKeys, state: 'available', branch, head });
			available.add(repository.key);
		} else {
			const reason = result.reason;
			repositories.push({ ...repo, sourceKeys, state: 'error', reason });
			const error = {
				...repo, code: discoveryFailure ? 'gitDiscoveryFailed' : 'gitStatusFailed',
				projectKey: key, message: reason, path: discoveryFailure?.path,
			};
			errors.push(...(sourceKeys.length ? sourceKeys.map(sourceKey => ({ ...error, sourceKey })) : [error]));
		}
	}
	const gitPending = !entry.discovery || repositories.some(repo => repo.state === 'checking');
	const sources = entry.paths.roots.map(({ key: sourceKey }) => {
		const related = repositories.filter(repo => repo.sourceKeys.includes(sourceKey));
		const failures = errors.filter(error => error.sourceKey === sourceKey);
		return {
			sourceKey, repositoryKeys: related.map(repo => repo.repositoryKey), errors: failures,
			state: failures.length ? 'error' as const :
				!entry.discovery || related.some(repo => repo.state === 'checking') ? 'checking' as const :
					related.some(repo => repo.state === 'available') ? 'available' as const : 'none' as const,
		};
	});
	const git: ProjectGitSnapshot = { repositories, sources, errors };
	const roots = items.map(item => item.repository);
	const blocked = blockedPaths(key, entry.discovery);
	const admission = {
		...gitAdmission({ roots, available, blocked }),
		sourceKeys: new Map(entry.paths.roots.map(({ key, root }) => [key, JSON.stringify([
			items.filter(item => item.sourceKeys.includes(key)).map(({ repository }) => [repository.key, available.has(repository.key)]),
			blocked.filter(file => overlaps(keyOfPath(root), file)),
		])])),
	};
	const files = items.flatMap(({ repository, result }) => result?.state === 'available' ?
		[...result.snapshot.paths.values()].filter(file => repositoryOwner(roots, keyOfPath(file.path))?.key === repository.key) : []);
	const changed = new ChangedTargets(entry.project, files, admission, entry.paths);
	const branchKey = JSON.stringify(repositories.map(gitBranch));
	return { mode: 'changes', changed, branchKey, git, gitPending } satisfies Omit<CheckScope, 'revision'>;
}

/** One applied Git selection per project. Repository processes and watches are shared by the provider. */
export class CheckModeProjects {
	private readonly entries = new Map<string, Entry>();
	private readonly resolvingScans = new Set<{ key: string; cancelled: boolean }>();
	private disposed = false;

	constructor(private readonly git: CheckModeGit, private readonly settings: SettingsProvider,
		private readonly store: Pick<IssueStore, 'sourceScope' | 'invalidateLayout' | 'applyCheckScope' | 'checkScope' | 'changedVersionUris' |
			'invalidateUri' | 'invalidateInventory' | 'bumpInventory' | 'inventoryRevision' | 'removeProject'>, private readonly scheduler: ScanScheduler,
		private readonly notify: (projectKey: string) => void) {}

	private current(entry: Entry): boolean { return this.entries.get(entry.project.key) === entry; }
	readiness(key: string): { mode?: CheckMode; working: boolean; error?: CodeStyleError } {
		const entry = this.entries.get(key);
		const resolving = [...this.resolvingScans].some(scan => scan.key === key && !scan.cancelled);
		const selection = this.store.sourceScope.snapshot(key);
		const working = !!entry && entry.mode === 'changes' && ((!entry.error && entry.discovered !== entry.topology) || entry.applied ||
			entry.explicit || entry.afterStatus.size || entry.forceScan || entry.selectionChanged || entry.headSources.size ||
			[...entry.repositories.values()].some(item => item.sourceKeys.some(source => selection.enabled(source)) &&
				(item.reading || !item.result || this.git.pending(item.repository))));
		return { mode: entry?.mode, working: resolving || !!working, error: entry?.error };
	}
	isChanges(key: string): boolean { return this.entries.get(key)?.mode === 'changes'; }
	inventoryIncludes(key: string, file: string): boolean {
		const entry = this.entries.get(key);
		if (entry?.mode !== 'changes') { return true; }
		const fileKey = keyOfPath(file);
		const owner = repositoryOwner([...entry.repositories.values()].map(item => item.repository), fileKey);
		const status = owner && entry.repositories.get(owner.key)?.result;
		return status?.state === 'available' && status.snapshot.paths.has(fileKey);
	}
	private runnable(state: ProjectSettingsState): boolean {
		return !!state.settings?.enabled && Object.values(state.settings.rules).some(rule => rule.enabled);
	}
	configure(project: ProjectRef, state: ProjectSettingsState, transition = false, layout = false, paths?: Entry['paths']): Entry {
		const previous = this.entries.get(project.key);
		if (previous && previous.project !== project && !layout) {
			paths ??= prepareProjectSources(project);
			layout = JSON.stringify([paths.roots, project.excludedRoots]) !==
				JSON.stringify([previous.paths.roots, previous.project.excludedRoots]);
		}
		if (previous && previous.mode === state.checkMode && previous.modeError === state.checkModeError && !layout) { return previous; }
		transition ||= !!previous && (previous.mode !== state.checkMode || previous.modeError !== state.checkModeError);
		if (previous || transition || layout) { this.cancelResolving(project.key); }
		if (previous) { this.release(previous); }
		const entry: Entry = {
			project, paths: paths ?? (previous?.project === project ? previous.paths : prepareProjectSources(project)), mode: state.checkMode, modeError: state.checkModeError,
			controller: new AbortController(), repositories: new Map(), topology: 0, discovered: -1,
			forceScan: transition, selectionChanged: layout, headSources: new Set(), explicit: 0,
			afterStatus: layout && previous ? previous.afterStatus : new Map(),
			previousRepositories: layout && previous?.mode === 'changes' ? previous.repositories : undefined,
		};
		this.entries.set(project.key, entry);
		const error = entry.modeError ? { code: 'invalidSettings', message: entry.modeError, projectKey: project.key } : undefined;
		if (entry.mode === 'changes') {
			this.scheduler.cancelProject(project.key);
			if (previous?.mode !== 'changes') {
				this.store.invalidateLayout(project.key, () => true);
				this.apply(entry);
			}
			void this.refresh(entry);
		} else if (this.store.applyCheckScope(project.key, { mode: entry.mode, error })) { this.scheduler.cancelProject(project.key); }
		if (error) { this.scheduler.scopeResult(project.root, [error]); }
		if (entry.mode === 'all' && transition && this.runnable(state)) { this.scheduler.schedule(project.root); }
		if (previous || transition || error) { this.notify(project.key); }
		return entry;
	}

	private refresh(entry: Entry): Promise<void> {
		if (!entry.cycle) {
			entry.error = undefined;
			entry.cycle = this.refreshStatus(entry).catch(error => this.failed(entry, error)).finally(() => {
				entry.cycle = undefined;
				if (this.current(entry) && !entry.error) { this.finish(entry); }
			});
		}
		return entry.cycle;
	}
	private async refreshStatus(entry: Entry): Promise<void> {
		while (this.current(entry)) {
			const topology = entry.topology;
			if (topology !== entry.discovered) {
				let discovery: GitDiscoveryResult;
				try {
					discovery = await this.git.discover(entry.project, entry.paths.roots, entry.controller.signal, entry.paths);
				} catch (error) {
					discovery = { repositories: [], failures: [{ path: entry.project.root, reason: messageOf(error) }] };
				}
				if (!this.current(entry)) { return; }
				if (topology !== entry.topology) { continue; }
				entry.discovery = discovery;
				entry.discovered = topology;
				this.updateRepositories(entry, discovery);
				this.apply(entry);
			}
			await this.readStatuses(entry, [...entry.repositories.values()]);
			if (!this.current(entry)) { return; }
			if (topology === entry.topology && ![...entry.repositories.values()].some(item => this.git.pending(item.repository))) {
				await entry.applied;
				if (topology === entry.topology) { return; }
			}
		}
	}
	private updateRepositories(entry: Entry, discovery: GitDiscoveryResult): void {
		const roots = new Set(discovery.repositories.map(repository => repository.key));
		const failures = new Map(discovery.failures.map(error => [keyOfPath(error.path), error]));
		const blocked = blockedPaths(entry.project.key, discovery);
		const relevant = repositorySources(entry.project, entry.paths.roots, discovery.repositories, blocked, entry.paths);
		for (const [key, old] of entry.repositories) {
			if (!roots.has(key)) { old.subscription?.dispose(); entry.repositories.delete(key); }
		}
		for (const repository of discovery.repositories) {
			let item = entry.repositories.get(repository.key);
			if (!item) {
				const result = entry.previousRepositories?.get(repository.key)?.result;
				const added: RepositoryEntry = { repository, sourceKeys: [], reading: 0, result };
				entry.repositories.set(repository.key, added);
				item = added;
			}
			if (!item.subscription) {
				const observed = item;
				try { item.subscription = this.git.watch(repository, result => this.receive(entry, observed, result)); }
				catch (error) { log.warn('Наблюдение за Git: ' + messageOf(error)); }
			}
			item.sourceKeys = [...(relevant.get(repository.key) ?? [])].sort(compareText);
			item.discoveryFailure = failures.get(keyOfPath(path.join(repository.root, '.git')));
			if (item.discoveryFailure) { item.result = { state: 'error', reason: item.discoveryFailure.reason }; }
		}
		entry.previousRepositories = undefined;
	}
	private async readStatuses(entry: Entry, items: readonly RepositoryEntry[]): Promise<void> {
		await Promise.all(items.map(async item => {
			item.reading++;
			try { this.receive(entry, item, await this.git.status(item.repository)); }
			catch (error) { this.receive(entry, item, { state: 'error', reason: messageOf(error) }); }
			finally { item.reading--; }
		}));
	}
	private receive(entry: Entry, item: RepositoryEntry, result: GitStatusResult): void {
		if (!this.current(entry) || entry.repositories.get(item.repository.key) !== item ||
			item.result === result || entry.discovered !== entry.topology) { return; }
		const previous = item.result;
		if (result.state === 'available') {
			item.discoveryFailure = undefined;
			const selection = this.store.sourceScope.snapshot(entry.project.key);
			if (previous?.state === 'available' && previous.snapshot.head !== result.snapshot.head &&
				entry.paths.roots.some(source => selection.enabled(source.key))) {
				for (const key of item.sourceKeys) { entry.headSources.add(key); }
				if (this.store.checkScope(entry.project.key).changed?.hasCandidates(key => selection.enabled(key))) {
					this.store.bumpInventory(entry.project.key);
				}
			}
		}
		item.result = result;
		entry.error = undefined;
		this.apply(entry);
		if (!entry.cycle) { this.finish(entry); }
	}

	private apply(entry: Entry): void {
		const { key } = entry.project;
		const scope = gitCheckScope(entry);
		const previous = this.store.checkScope(key);
		if (this.store.applyCheckScope(key, scope)) {
			this.scheduler.cancelProject(key, 'oldScope');
			entry.selectionChanged = true;
			entry.targets = undefined;
		}
		if (previous.changed?.pathCount !== scope.changed.pathCount || previous.gitPending !== scope.gitPending ||
			JSON.stringify(previous.git) !== JSON.stringify(scope.git)) { this.notify(key); }
	}
	private finish(entry: Entry): void {
		if (entry.applied) { return; }
		const { key, root } = entry.project;
		const applying = this.settle(entry, key, root).catch(error => this.failed(entry, error));
		entry.applied = applying;
		void applying.finally(() => {
			entry.applied = undefined;
			if (this.current(entry) && !entry.cycle && (entry.headSources.size || entry.selectionChanged || entry.afterStatus.size)) {
				this.finish(entry);
			}
		});
	}
	private failed(entry: Entry, failure: unknown): void {
		const message = messageOf(failure);
		log.warn('Обновление области Git: ' + message);
		if (!this.current(entry)) { return; }
		entry.error = { code: 'gitStatusFailed', message, projectKey: entry.project.key };
		entry.headSources.clear();
		entry.selectionChanged = entry.forceScan = false;
		if (entry.afterStatus.has(SETTINGS_GIT_SLOT)) { this.scheduler.cancelSettings(entry.project.key); }
		entry.afterStatus.clear();
	}
	private async settle(entry: Entry, key: string, root: string): Promise<void> {
		const changedHead = new Set(entry.headSources);
		entry.headSources.clear();
		if (changedHead.size) {
			const revision = this.store.checkScope(key).revision;
			const uris = await this.store.changedVersionUris(key, () =>
				this.current(entry) && revision === this.store.checkScope(key).revision);
			if (!this.current(entry)) { return; }
			if (revision !== this.store.checkScope(key).revision) {
				for (const source of changedHead) { entry.headSources.add(source); }
				return;
			}
			const affected: AffectedPair[] = [];
			for (const uri of uris) {
				affected.push(...this.store.invalidateUri(uri));
				this.scheduler.cancelForFile(uri);
			}
			for (const source of entry.paths.roots) {
				if (changedHead.has(source.key)) { affected.push(...this.store.invalidateInventory(vscode.Uri.file(source.entry).toString())); }
			}
			for (const pair of affected) {
				if (pair.projectKey !== key) { continue; }
				const { targetKey, ruleId, sourceKey, targetUri, sourceKind } = pair;
				entry.afterStatus.set(JSON.stringify(['head', targetKey, ruleId]), () => {
					const state = this.settings.safeRead(root);
					const file = vscode.Uri.parse(targetUri).fsPath;
					const source = entry.paths.sourceForFile(file);
					if (!entry.explicit && this.runnable(state) && state.settings?.scanOnSave && state.settings.rules[ruleId]?.enabled &&
						source?.key === sourceKey && this.store.sourceScope.snapshot(key).enabled(sourceKey) &&
						this.store.checkScope(key).changed?.allowsFile(source, sourceKind, file)) {
						this.scheduler.schedulePairs(root, [retryPair(pair)], sourceKey);
					}
				});
			}
		}
		if (entry.cycle || this.store.checkScope(key).gitPending) { return; }
		const state = this.settings.safeRead(root);
		const scope = this.store.checkScope(key);
		const enabled = (sourceKey: string) => this.store.sourceScope.snapshot(key).enabled(sourceKey);
		const empty = !scope.changed?.hasCandidates(enabled);
		const settingsDeferred = entry.afterStatus.has(SETTINGS_GIT_SLOT);
		const pending = [...entry.afterStatus.values()];
		entry.afterStatus.clear();
		const force = entry.forceScan;
		entry.forceScan = false;
		const full = force || entry.selectionChanged;
		entry.selectionChanged = false;
		if (full && !entry.explicit && empty && !state.sourceError && !state.error) {
			if (settingsDeferred) { this.scheduler.cancelSettings(key); }
			const coverage = gitCoverage(scope, enabled);
			this.scheduler.scopeResult(root, coverage.errors, coverage.available);
		} else if (full && !entry.explicit && this.runnable(state) && (force || state.settings!.scanOnSave)) {
			if (settingsDeferred) { this.scheduler.cancelSettings(key); }
			this.scheduler.schedule(root);
		} else { for (const schedule of pending) { schedule(); } }
	}

	signal(key: string, id?: string, schedule?: () => void, file?: string, directory = false): boolean {
		const entry = this.entries.get(key);
		if (entry?.mode !== 'changes') { return false; }
		const repos = [...entry.repositories.values()].map(item => item.repository);
		const fileKey = file && keyOfPath(file);
		const owner = fileKey ? repositoryOwner(repos, fileKey) : undefined;
		const affected = repos.filter(repo => !fileKey || repo === owner || (directory && sameOrUnderPathKey(repo.key, fileKey)));
		for (const repo of affected) { this.git.invalidate(repo); }
		if (schedule && id) {
			if (affected.some(repo => this.git.pending(repo)) || entry.cycle || entry.applied) { entry.afterStatus.set(id, schedule); }
			else { schedule(); }
		}
		return true;
	}
	topologyChanged(key: string): boolean {
		const entry = this.entries.get(key);
		if (entry?.mode !== 'changes') { return false; }
		entry.topology++;
		for (const { repository } of entry.repositories.values()) { this.git.invalidate(repository); }
		void this.refresh(entry);
		return true;
	}
	directoryRemoved(key: string, file: string): void {
		const entry = this.entries.get(key);
		const directory = keyOfPath(file);
		if (entry?.mode === 'changes' && ([...entry.repositories.keys()].some(root => sameOrUnderPathKey(root, directory)) ||
			entry.discovery?.failures.some(failure => sameOrUnderPathKey(keyOfPath(failure.path), directory)))) {
			this.topologyChanged(key);
		}
	}
	/** A second signal can arrive between scheduling a confirmed scope and the scheduler's debounce. */
	waitForBackground(scope: ScanScope): Promise<boolean> | undefined {
		const entry = this.entries.get(projectKeyOf(scope.projectRoot));
		if (entry?.mode !== 'changes') { return; }
		const pending = [...entry.repositories.values()].filter(item => this.git.pending(item.repository));
		if (!entry.cycle && !entry.applied && !pending.length) { return; }
		return Promise.resolve(entry.cycle ?? this.readStatuses(entry, pending)).then(() => entry.applied)
			.then(() => this.current(entry) && !this.store.checkScope(entry.project.key).gitPending);
	}
	recheck(key?: string, rediscover = false): void {
		for (const entry of this.entries.values()) {
			if (entry.mode !== 'changes' || (key && key !== entry.project.key)) { continue; }
			if (rediscover || entry.discovery?.failures.length) { this.topologyChanged(entry.project.key); }
			else {
				for (const { repository } of entry.repositories.values()) {
					if (this.git.pending(repository)) { this.git.invalidate(repository); }
				}
				void this.refresh(entry);
			}
		}
	}
	getState(project: ProjectRef, paths?: Entry['paths']): CheckModeState {
		const state = this.settings.safeRead(project.root);
		const entry = this.configure(project, state, false, false, paths);
		const scope = this.store.checkScope(project.key);
		const git = entry.mode === 'changes' ? scope.git ?? emptySnapshot : emptySnapshot;
		const available = git.repositories.some(repo => repo.state === 'available');
		const gitState = scope.gitPending ? 'checking' : git.errors.length ? (available ? 'partial' : 'error') :
			available ? 'available' : 'unavailable';
		return { ...git, projectKey: project.key, mode: entry.mode, modeError: entry.modeError, gitState,
			reason: git.errors.map(error => error.message).filter((message, index, all) => all.indexOf(message) === index).join('\n') || undefined,
			clean: gitState === 'available' ? scope.changed?.pathCount === 0 : undefined,
			changedTargetsState: gitState === 'available' && this.runnable(state) &&
				entry.inventoryEpoch === this.store.inventoryRevision(project.key) &&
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
	scan(scope: ScanScope, current?: () => boolean): Promise<ScanResult> {
		return current
			? this.scheduler.run(scope, current, start => this.prepareScan(scope, start, current))
			: this.prepareScan(scope, () => this.scheduler.run(scope));
	}
	private async prepareScan(scope: ScanScope, start: () => Promise<ScanResult>, current?: () => boolean): Promise<ScanResult> {
		const key = projectKeyOf(scope.projectRoot);
		while (!this.disposed && (!current || current())) {
			const old = this.entries.get(key);
			const settings = this.settings.safeRead(scope.projectRoot);
			if (settings.checkMode === 'all' && (!old || old.mode === 'all')) { return start(); }
			let project = old?.project;
			if (!project) {
				const pending = { key, cancelled: false };
				this.resolvingScans.add(pending);
				try { project = await resolveSettingsProject(scope.projectRoot).catch(() => undefined); }
				finally { this.resolvingScans.delete(pending); }
				if (this.disposed) { break; }
				if (pending.cancelled) {
					if (current && this.entries.has(key)) { continue; }
					break;
				}
			}
			if (!project) { return start(); }
			const entry = this.configure(project, this.settings.safeRead(project.root));
			if (entry.mode === 'changes') {
				entry.explicit++;
				try {
					if (!entry.cycle) { this.topologyChanged(key); }
					do {
						await entry.cycle;
						await entry.applied;
					} while (current?.() && this.current(entry) && entry.cycle);
				} finally { entry.explicit--; }
			}
			if (this.current(entry)) { return start(); }
			if (!current || !this.entries.has(key)) { break; }
		}
		return this.scheduler.cancelled(scope);
	}
	private cancelResolving(key: string): void {
		for (const scan of this.resolvingScans) { if (scan.key === key) { scan.cancelled = true; } }
	}
	private release(entry: Entry): void {
		entry.controller.abort();
		for (const { subscription } of entry.repositories.values()) { subscription?.dispose(); }
	}
	remove(key: string): void {
		this.cancelResolving(key);
		const entry = this.entries.get(key);
		if (!entry) { return; }
		this.entries.delete(key);
		this.release(entry);
	}
	removeAbsent(present: ReadonlySet<string>): void {
		for (const key of this.entries.keys()) {
			if (present.has(key)) { continue; }
			this.remove(key);
			this.scheduler.cancelProject(key);
			this.store.removeProject(key);
		}
	}
	dispose(): void {
		this.disposed = true;
		for (const key of this.entries.keys()) { this.remove(key); }
		this.git.dispose();
	}
}
