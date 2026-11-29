import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { gitHeadFile } from '../../../shared/gitHead';
import { gitMarkerParent, watchGitHead, watchGitMarkerFiles } from '../../../shared/gitHeadWatch';
import { isWorkspaceTrusted, WORKSPACE_TRUST_REQUIRED } from '../../../shared/workspaceTrust';
import { keyOfPath } from '../core/identity';
import { gitLine, GitCommandError, GitUnavailableError, runGit, STATUS_TIMEOUT_MS } from './gitCommands';
import { parseGitStatus } from './gitPorcelain';
import { discoverGitRepositories } from './gitRepositories';

const STATUS_DEBOUNCE_MS = 400;
const STATUS_ARGUMENTS = [
	'--no-optional-locks', 'status', '--porcelain=v2', '--branch', '-z',
	'--untracked-files=all', '--no-renames', '--ignore-submodules=all',
] as const;

export interface GitRepository {
	readonly root: string;
	readonly key: string;
}

export interface GitChangedPath {
	readonly path: string;
	readonly exists: boolean;
}

export interface GitStatusSnapshot {
	readonly repository: GitRepository;
	readonly head: string;
	readonly branch: string;
	readonly paths: ReadonlyMap<string, GitChangedPath>;
}

type GitFailure = { readonly state: 'unavailable' | 'error'; readonly reason: string };
export type GitRepositoryState = { readonly state: 'available'; readonly repository: GitRepository } | GitFailure;
export type GitStatusResult = { readonly state: 'available'; readonly snapshot: GitStatusSnapshot } | GitFailure;

interface Resolution {
	readonly controller: AbortController;
	readonly result: Promise<GitRepositoryState>;
	pending: boolean;
}

interface RepositoryStatus {
	readonly repository: GitRepository;
	readonly controller: AbortController;
	readonly updates: vscode.EventEmitter<GitStatusResult>;
	listeners: number;
	refreshRequested: boolean;
	watchRefresh: boolean;
	watchedBranch?: string;
	headWatch?: vscode.Disposable;
	markerWatch?: vscode.Disposable;
	dataWatches?: vscode.Disposable;
	timer?: ReturnType<typeof setTimeout>;
	pending?: Promise<GitStatusResult>;
}

const cancelled: GitFailure = { state: 'error', reason: 'Получение состояния Git отменено.' };

function failure(error: unknown): GitFailure {
	const reason = error instanceof Error ? error.message : String(error);
	return { state: error instanceof GitUnavailableError ? 'unavailable' : 'error', reason };
}

async function readRepository(projectRoot: string, signal: AbortSignal): Promise<GitRepositoryState> {
	try {
		const directory = gitLine(await runGit(projectRoot, ['rev-parse', '--show-toplevel'], signal));
		if (!path.isAbsolute(directory)) { throw new Error('Git вернул некорректный путь рабочего дерева.'); }
		const root = path.resolve(directory);
		return signal.aborted ? cancelled : { state: 'available', repository: { root, key: keyOfPath(root) } };
	} catch (error) {
		if (signal.aborted) { return cancelled; }
		if (error instanceof GitCommandError && /not a git repository|must be run in a work tree/i.test(error.message)) {
			return { state: 'unavailable', reason: 'Проект находится вне рабочего дерева Git.' };
		}
		return failure(error);
	}
}

async function workingFileExists(file: string): Promise<boolean> {
	try {
		const stat = await fs.lstat(file);
		return stat.isFile() || stat.isSymbolicLink();
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === 'ENOENT' || code === 'ENOTDIR') { return false; }
		throw error;
	}
}

async function repositoryMarker(root: string) {
	try {
		return await fs.lstat(path.join(root, '.git'), { bigint: true });
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === 'ENOENT' || code === 'ENOTDIR') {
			throw new GitUnavailableError('Рабочее дерево Git изменилось. Необходимо заново определить репозиторий.');
		}
		throw error;
	}
}

async function readStatus(repository: GitRepository, signal: AbortSignal): Promise<GitStatusSnapshot> {
	const { root } = repository;
	// After removal of a nested repository, Git can silently look for a parent repository.
	const before = await repositoryMarker(root);
	const { branch, head, entries } = parseGitStatus(await runGit(root, STATUS_ARGUMENTS, signal, STATUS_TIMEOUT_MS), root);
	const paths = new Map(await Promise.all(Array.from(entries, async ([key, entry]) => [
		key, { path: entry.path, exists: !entry.possiblyDeleted || await workingFileExists(entry.path) },
	] as const)));
	const after = await repositoryMarker(root);
	if (before.dev !== after.dev || before.ino !== after.ino) {
		throw new GitUnavailableError('Рабочее дерево Git изменилось. Необходимо заново определить репозиторий.');
	}
	return { repository, branch, head, paths };
}

async function gitDataPath(root: string, name: string, signal: AbortSignal): Promise<string> {
	return path.resolve(root, gitLine(await runGit(root, ['rev-parse', '--git-path', name], signal)));
}

async function symbolicHead(root: string, signal: AbortSignal): Promise<string | undefined> {
	try {
		return gitLine(await runGit(root, ['symbolic-ref', '-q', 'HEAD'], signal));
	} catch (error) {
		if (error instanceof GitCommandError && error.exitCode === 1) { return undefined; }
		throw error;
	}
}

/** Watch the first missing directory too, as Git can create it when it writes a nested ref. */
async function watchGitFile(file: string, onChange: (parentChanged: boolean) => void): Promise<vscode.Disposable> {
	let child = file;
	let directory = path.dirname(child);
	for (;;) {
		try {
			if ((await fs.stat(directory)).isDirectory()) { break; }
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
		}
		child = directory;
		directory = path.dirname(child);
		if (child === directory) { throw new Error('Каталог данных Git недоступен.'); }
	}
	const childKey = keyOfPath(child);
	const changed = (uri: vscode.Uri) => {
		if (keyOfPath(uri.fsPath) === childKey) { onChange(child !== file); }
	};
	const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(directory), '*'));
	return vscode.Disposable.from(watcher, watcher.onDidCreate(changed), watcher.onDidChange(changed), watcher.onDidDelete(changed));
}

export class GitStatusProvider implements vscode.Disposable {
	readonly discover = discoverGitRepositories;
	private readonly resolutions = new Map<string, Resolution>();
	private readonly repositories = new Map<string, RepositoryStatus>();
	private readonly inFlight = new Map<string, Promise<GitStatusResult>>();
	private disposed = false;

	resolve(projectRoot: string, refresh = false): Promise<GitRepositoryState> {
		if (this.disposed) { return Promise.resolve(cancelled); }
		if (!isWorkspaceTrusted()) { return Promise.resolve({ state: 'unavailable', reason: WORKSPACE_TRUST_REQUIRED }); }
		const key = keyOfPath(projectRoot);
		const current = this.resolutions.get(key);
		if (current && (!refresh || current.pending)) { return current.result; }
		const controller = new AbortController();
		const resolution: Resolution = {
			controller,
			pending: true,
			result: readRepository(projectRoot, controller.signal).finally(() => { resolution.pending = false; }),
		};
		this.resolutions.set(key, resolution);
		return resolution.result;
	}

	forget(projectRoot: string): void {
		const key = keyOfPath(projectRoot);
		this.resolutions.get(key)?.controller.abort();
		this.resolutions.delete(key);
	}

	status(repository: GitRepository): Promise<GitStatusResult> {
		return this.disposed ? Promise.resolve(cancelled) : this.request(this.entry(repository));
	}

	pending(repository: GitRepository): boolean {
		const entry = this.repositories.get(repository.key);
		return !!(entry?.pending || entry?.refreshRequested);
	}

	watch(repository: GitRepository, onStatus: (result: GitStatusResult) => void): vscode.Disposable {
		if (this.disposed) { return new vscode.Disposable(() => undefined); }
		const entry = this.entry(repository);
		if (entry.listeners++ === 0) {
			const invalidate = () => {
				entry.watchRefresh = true;
				this.invalidate(repository);
			};
			entry.headWatch = watchGitHead(repository.root, invalidate);
			const marker = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(repository.root, '.git'));
			entry.markerWatch = vscode.Disposable.from(marker, marker.onDidChange(invalidate), marker.onDidCreate(invalidate),
				marker.onDidDelete(invalidate));
		}
		const subscription = entry.updates.event(onStatus);
		return new vscode.Disposable(() => {
			subscription.dispose();
			if (--entry.listeners === 0) { this.release(entry); }
		});
	}

	invalidate(repository: GitRepository): void {
		const entry = this.repositories.get(repository.key);
		if (!entry?.listeners) { return; }
		entry.refreshRequested = true;
		if (entry.pending) { return; }
		clearTimeout(entry.timer);
		entry.timer = setTimeout(() => { void this.request(entry); }, STATUS_DEBOUNCE_MS);
	}

	dispose(): void {
		if (this.disposed) { return; }
		this.disposed = true;
		for (const resolution of this.resolutions.values()) { resolution.controller.abort(); }
		this.resolutions.clear();
		for (const entry of this.repositories.values()) { this.release(entry); }
	}

	private entry(repository: GitRepository): RepositoryStatus {
		let entry = this.repositories.get(repository.key);
		if (!entry) {
			entry = {
				repository, controller: new AbortController(), updates: new vscode.EventEmitter(),
				listeners: 0, refreshRequested: false, watchRefresh: true,
			};
			this.repositories.set(repository.key, entry);
		}
		return entry;
	}

	private release(entry: RepositoryStatus): void {
		if (this.repositories.get(entry.repository.key) === entry) { this.repositories.delete(entry.repository.key); }
		clearTimeout(entry.timer);
		entry.controller.abort();
		entry.markerWatch?.dispose();
		entry.headWatch?.dispose();
		entry.dataWatches?.dispose();
		entry.updates.dispose();
	}

	private request(entry: RepositoryStatus): Promise<GitStatusResult> {
		clearTimeout(entry.timer);
		if (!entry.pending) {
			entry.pending = this.refresh(entry).then(result => {
				entry.pending = undefined;
				if (entry.listeners === 0) { this.release(entry); }
				else if (entry.refreshRequested && !entry.controller.signal.aborted) { return this.request(entry); }
				return result;
			});
		}
		return entry.pending;
	}

	private async refresh(entry: RepositoryStatus): Promise<GitStatusResult> {
		let result: GitStatusResult;
		const signal = entry.controller.signal;
		do {
			entry.refreshRequested = false;
			result = await this.read(entry);
			if (signal.aborted) { return cancelled; }
			if (!entry.refreshRequested) { entry.updates.fire(result); }
		} while (entry.refreshRequested);
		return result;
	}

	private async read(entry: RepositoryStatus): Promise<GitStatusResult> {
		const { key } = entry.repository;
		for (let previous = this.inFlight.get(key); previous; previous = this.inFlight.get(key)) {
			await previous;
		}
		if (entry.controller.signal.aborted) { return cancelled; }
		const reading = this.readWithWatches(entry).catch(error => {
			entry.watchRefresh = true;
			return failure(error);
		}).finally(() => { this.inFlight.delete(key); });
		this.inFlight.set(key, reading);
		return reading;
	}

	private async readWithWatches(entry: RepositoryStatus): Promise<GitStatusResult> {
		const { repository, controller: { signal } } = entry;
		const resolved = await readRepository(repository.root, signal);
		if (resolved.state !== 'available') { return resolved; }
		if (resolved.repository.key !== repository.key) {
			throw new Error('Git вернул другой корень рабочего дерева: ' + resolved.repository.root);
		}
		if (entry.listeners && entry.watchRefresh) { await this.updateWatches(entry); }
		const snapshot = await readStatus(repository, signal);
		if (entry.listeners && !entry.refreshRequested && snapshot.branch !== entry.watchedBranch) {
			await this.updateWatches(entry);
			entry.refreshRequested ||= snapshot.branch !== entry.watchedBranch;
		}
		return { state: 'available', snapshot };
	}

	private async updateWatches(entry: RepositoryStatus): Promise<void> {
		const { repository, controller: { signal } } = entry;
		entry.watchRefresh = false;
		const watches: vscode.Disposable[] = [];
		try {
			const root = repository.root;
			const [index, packedRefs, ref, config, worktreeConfig, exclude] = await Promise.all([
				gitDataPath(root, 'index', signal), gitDataPath(root, 'packed-refs', signal), symbolicHead(root, signal),
				gitDataPath(root, 'config', signal), gitDataPath(root, 'config.worktree', signal),
				gitDataPath(root, 'info/exclude', signal),
			]);
			const files = [index, packedRefs, config, worktreeConfig, exclude];
			if (ref) { files.push(await gitDataPath(root, ref, signal)); }
			const head = gitHeadFile(root);
			const groupedHead = head && gitMarkerParent(head) ? head : undefined;
			if (groupedHead) { files.push(groupedHead); }
			const directories = new Map<string, string[]>();
			const changed = (parentChanged: boolean) => {
				if (parentChanged) { entry.watchRefresh = true; }
				this.invalidate(repository);
			};
			for (const file of new Set(files)) {
				signal.throwIfAborted();
				const parent = gitMarkerParent(file);
				if (parent) {
					const group = directories.get(parent) ?? [];
					group.push(file);
					directories.set(parent, group);
				} else { watches.push(await watchGitFile(file, changed)); }
			}
			for (const [parent, group] of directories) {
				watches.push(watchGitMarkerFiles(parent, group, changed));
			}
			signal.throwIfAborted();
			entry.dataWatches?.dispose();
			entry.dataWatches = vscode.Disposable.from(...watches);
			entry.headWatch?.dispose();
			entry.headWatch = groupedHead ? undefined : watchGitHead(root, () => {
				entry.watchRefresh = true;
				this.invalidate(repository);
			});
			entry.watchedBranch = ref?.replace(/^refs\/heads\//, '') ?? '(detached)';
		} catch (error) {
			for (const watch of watches) { watch.dispose(); }
			entry.watchRefresh = true;
			throw error;
		}
	}
}
