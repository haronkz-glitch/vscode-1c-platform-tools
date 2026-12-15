import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { compareText, keyOfPath } from '../core/identity';
import type { ProjectRef, SourceRef } from '../contracts/targets';
import { prepareProjectSources, sameOrUnderPathKey } from '../sources/project/projectSource';
import { gitLine, runGit } from './gitCommands';
import type { GitRepository } from './gitStatus';

export interface GitDiscoveryResult {
	readonly repositories: readonly GitRepository[];
	readonly failures: readonly { path: string; reason: string }[];
}

export function repositoryOwner<T extends GitRepository>(repositories: Iterable<T>, fileKey: string): T | undefined {
	let owner: T | undefined;
	for (const repository of repositories) {
		if ((!owner || repository.key.length > owner.key.length) && sameOrUnderPathKey(fileKey, repository.key)) {
			owner = repository;
		}
	}
	return owner;
}

export function repositorySources(project: ProjectRef, sources: readonly SourceRef[], repositories: readonly GitRepository[],
	blockedPaths: readonly string[] = [], paths = prepareProjectSources(project), sourceRoots = sources.map(source => keyOfPath(source.root))) {
	const result = new Map<string, Set<string>>(repositories.map(repository => [repository.key, new Set<string>()]));
	const attribute = (file: string, repository?: GitRepository) => {
		const source = paths.sourceForPathKey(file);
		if (repository && source && !paths.excludedDirectory(file) &&
			!blockedPaths.some(blocked => sameOrUnderPathKey(file, blocked))) {
			result.get(repository.key)!.add(source.key);
		}
	};
	for (const root of sourceRoots) { attribute(root, repositoryOwner(repositories, root)); }
	for (const repository of repositories) { attribute(repository.key, repository); }
	return result;
}

export async function confirmRepository(repository: GitRepository, signal: AbortSignal): Promise<void> {
	const root = gitLine(await runGit(repository.root, ['rev-parse', '--show-toplevel'], signal));
	if (!path.isAbsolute(root) || keyOfPath(root) !== repository.key) {
		throw new Error('Git вернул другой корень рабочего дерева: ' + root);
	}
}

export async function discoverGitRepositories(project: ProjectRef, sources: readonly SourceRef[],
	signal: AbortSignal, paths = prepareProjectSources(project)): Promise<GitDiscoveryResult> {
	const roots = new Map<string, GitRepository>();
	const failures: { path: string; reason: string }[] = [];
	const failure = (file: string, error: unknown) => {
		signal.throwIfAborted();
		failures.push({ path: file, reason: error instanceof Error ? error.message : String(error) });
	};
	const found = (root: string) => {
		const key = keyOfPath(root);
		roots.set(key, { root, key });
	};
	for (let root = project.root; ; root = path.dirname(root)) {
		signal.throwIfAborted();
		const marker = path.join(root, '.git');
		try {
			await fs.lstat(marker);
			found(root);
			break;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== 'ENOENT' && code !== 'ENOTDIR') { failure(root, error); break; }
		}
		if (root === path.dirname(root)) { break; }
	}
	const pending = [project.root];
	const sourceRoots = sources.map(source => keyOfPath(source.root));
	while (pending.length) {
		signal.throwIfAborted();
		const directory = pending.pop()!;
		const key = keyOfPath(directory);
		if (paths.isExcludedRoot(key) || paths.excludedDirectory(directory)) { continue; }
		// Roots outside every source can only serve as ancestors of a source.
		if (!sourceRoots.some(root => sameOrUnderPathKey(key, root) || sameOrUnderPathKey(root, key))) { continue; }
		try {
			for (const item of await fs.readdir(directory, { withFileTypes: true })) {
				if (keyOfPath(path.join(directory, item.name)) === path.join(key, '.git')) { found(directory); }
				else if (item.isDirectory()) { pending.push(path.join(directory, item.name)); }
			}
		} catch (error) { failure(directory, error); }
	}
	const candidates = [...roots.values()].sort((a, b) => compareText(a.key, b.key));
	const blocked = failures.map(failure => keyOfPath(failure.path)).filter(root => sameOrUnderPathKey(root, project.key));
	const relevant = repositorySources(project, sources, candidates, blocked, paths, sourceRoots);
	const repositories = candidates.filter(repository => relevant.get(repository.key)?.size);
	await Promise.all(repositories.map(async repository => {
		try { await confirmRepository(repository, signal); }
		catch (error) { failure(path.join(repository.root, '.git'), error); }
	}));
	signal.throwIfAborted();
	return { repositories, failures: failures.sort((a, b) => compareText(a.path, b.path)) };
}
