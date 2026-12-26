import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { keyOfPath } from '../../features/codeStyle/core/identity';
import * as repositories from '../../features/codeStyle/git/gitRepositories';
import * as commands from '../../features/codeStyle/git/gitCommands';
import * as sources from '../../features/codeStyle/sources/project/projectSource';
import type { GitStatusProvider } from '../../features/codeStyle/git/gitStatus';
import { resolveProjectLayout, invalidateProjectLayout } from '../../shared/projectLayout';
import { fixtureGitProvider, git, initGit, loadGitDiscovery, task20Project } from './task20Fixtures';

suite('Code Style: обнаружение Git в источниках', function () {
	this.timeout(20_000);
	let f: Awaited<ReturnType<typeof task20Project>>;
	let provider: GitStatusProvider;
	setup(async () => {
		f = await task20Project();
		provider = await fixtureGitProvider(f.directory);
	});
	teardown(async () => {
		provider.dispose();
		invalidateProjectLayout();
		await f.cleanup();
	});
	const project = async (root: string, excludedRoots: readonly string[] = []) => ({
		root, key: keyOfPath(root), candidate: false, layout: await resolveProjectLayout(root), excludedRoots,
	});
	const signal = () => new AbortController().signal;

	test('ID-020-08-0018 ID-020-08-0019: вложенные рабочие деревья обслуживают источники независимо от вида', async () => {
		const [extension, ...outside] = f.extensions;
		await Promise.all([initGit(f.primary), initGit(extension)]);
		const p = await project(f.parent, [f.nested]), roots = sources.sourceRoots(p);
		const result = await provider.discover(p, roots, signal());
		assert.deepStrictEqual(result.failures, []);
		assert.deepStrictEqual(result.repositories.map(repo => repo.key).sort(), [f.primary, extension].map(keyOfPath).sort());
		const statuses = await Promise.all(result.repositories.map(repo => provider.status(repo)));
		for (const [index, status] of statuses.entries()) {
			const expected = result.repositories[index];
			assert.strictEqual(status.state, 'available', expected.root);
			assert.strictEqual(status.snapshot.repository.key, expected.key, expected.root);
			assert.strictEqual(keyOfPath(status.snapshot.repository.root), keyOfPath(expected.root), expected.root);
			assert.ok(status.snapshot.paths.has(keyOfPath(f.module(expected.root))), expected.root);
		}
		const shared = path.join(f.parent, 'src');
		await initGit(shared);
		const updated = await provider.discover(p, roots, signal());
		const owners = repositories.repositorySources(p, roots, updated.repositories);
		assert.deepStrictEqual(owners.get(keyOfPath(shared)), new Set(roots.filter(source => outside.includes(source.root)).map(source => source.key)));
		if (process.platform === 'win32') {
			assert.equal(repositories.repositoryOwner(updated.repositories, keyOfPath(f.module(extension).toUpperCase()))?.key, keyOfPath(extension));
		}
	});

	test('ID-020-08-0020 ID-020-08-0024: игнорируемый Git и повреждённый маркер удерживают границу вложенного дерева', async () => {
		const [a, b] = ['a', 'b'].map(name => path.join(f.primary, 'CommonModules', name));
		await Promise.all([a, b].map(dir => fs.mkdir(dir, { recursive: true })));
		await initGit(f.primary);
		await fs.writeFile(path.join(f.primary, '.gitignore'), 'CommonModules/a/\n');
		await initGit(a);
		await fs.writeFile(path.join(b, '.git'), 'broken');
		const p = await project(f.parent), roots = sources.sourceRoots(p);
		const result = await provider.discover(p, roots, signal());
		assert.deepStrictEqual(new Set(result.repositories.map(repo => repo.key)), new Set([f.primary, a, b].map(keyOfPath)));
		assert.deepStrictEqual(result.failures.map(error => error.path), [path.join(b, '.git')]);
		assert.equal(repositories.repositoryOwner(result.repositories, keyOfPath(path.join(a, 'Module.bsl')))?.key, keyOfPath(a));
		const bad = result.repositories.find(repo => repo.key === keyOfPath(b))!;
		assert.equal((await provider.status(bad)).state, 'error');
	});

	test('ID-020-08-0021: внешний общий Git и рабочее дерево с .git-файлом определяются по своим корням', async () => {
		await initGit(f.directory);
		await git(f.directory, 'add', '.');
		await git(f.directory, 'commit', '-m', 'initial');
		const edt = f.extras[3];
		const worktree = path.join(f.primary, 'Working tree');
		await git(f.directory, 'worktree', 'add', '-b', 'extra', worktree);
		assert.equal((await fs.stat(path.join(worktree, '.git'))).isFile(), true);
		const parent = await project(f.parent), other = await project(f.standalone);
		const a = await provider.discover(parent, sources.sourceRoots(parent), signal());
		const b = await provider.discover(other, sources.sourceRoots(other), signal());
		assert.deepStrictEqual(a.failures, []);
		assert.deepStrictEqual(b.failures, []);
		assert.deepStrictEqual(new Set(a.repositories.map(repo => repo.key)), new Set([f.directory, worktree].map(keyOfPath)));
		assert.deepStrictEqual(b.repositories.map(repo => repo.key), [keyOfPath(f.directory)]);
		assert.equal(repositories.repositoryOwner(a.repositories, keyOfPath(f.module(edt)))?.key, keyOfPath(f.directory));
	});

	test('ID-020-08-0019 ID-020-08-0027 ID-020-08-0028: CLI и ошибки чтения не превращаются в подтверждённое отсутствие Git', async () => {
		const p = await project(f.parent), roots = sources.sourceRoots(p);
		assert.deepStrictEqual(await provider.discover(p, roots, signal()), { repositories: [], failures: [] });
		await initGit(f.primary);
		const blocked = f.extensions[0];
		const discoverWithFailures = await loadGitDiscovery(f.directory, {
			'node:fs/promises': { ...fs, readdir: async (file: string, options: { withFileTypes: true }) => {
				if (file === blocked) { throw new Error('Нет доступа к каталогу'); }
				return fs.readdir(file, options);
			} },
			'./gitCommands': { ...commands, runGit: async () => { throw new Error('CLI недоступен'); } },
		});
		const result = await discoverWithFailures(p, roots, signal());
		assert.equal(result.repositories.length, 1);
		assert.deepStrictEqual(new Map(result.failures.map(error => [error.path, error.reason])),
			new Map([[blocked, 'Нет доступа к каталогу'], [path.join(f.primary, '.git'), 'CLI недоступен']]));
	});
});
