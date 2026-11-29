import * as assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import * as identity from '../../features/codeStyle/core/identity';
import { GitStatusProvider, type GitRepository, type GitStatusResult } from '../../features/codeStyle/git/gitStatus';
import * as gitCommands from '../../features/codeStyle/git/gitCommands';
import * as gitRepositories from '../../features/codeStyle/git/gitRepositories';
import * as gitPorcelain from '../../features/codeStyle/git/gitPorcelain';
import * as workspaceTrust from '../../shared/workspaceTrust';
import { gitHeadFile } from '../../shared/gitHead';
import { deferred } from './helpers';
import { loadSubject } from './loadSubject';

const exec = promisify(execFile);
const oid = 'a'.repeat(40);
const header = `# branch.oid ${oid}\0# branch.head main\0`;
const ordinary = (xy: string, file: string) => `1 ${xy} N... 100644 100644 100644 ${oid} ${oid} ${file}\0`;

async function git(root: string, ...args: string[]): Promise<string> {
	const { stdout } = await exec('git', ['-C', root, ...args], { windowsHide: true });
	return stdout.trimEnd();
}

async function init(root: string): Promise<void> {
	await git(root, 'init', '-b', 'main');
	await git(root, 'config', 'user.name', 'Code Style');
	await git(root, 'config', 'user.email', 'code-style@example.invalid');
	await git(root, 'config', 'commit.gpgsign', 'false');
}

function snapshot(read: GitStatusResult) {
	assert.equal(read.state, 'available', read.state === 'available' ? '' : read.reason);
	return read.snapshot;
}

async function repository(provider: GitStatusProvider, root: string): Promise<GitRepository> {
	const resolved = await provider.resolve(root);
	assert.equal(resolved.state, 'available', resolved.state === 'available' ? '' : resolved.reason);
	return resolved.repository;
}

suite('Code Style: Git status', function () {
	this.timeout(15_000);
	let tmp: string;
	let provider: GitStatusProvider;

	setup(async () => {
		tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'code-style-git-'));
		provider = new GitStatusProvider();
	});
	teardown(async () => {
		provider.dispose();
		workspaceTrust.setWorkspaceTrustProbe();
		await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 });
	});

	test('разбирает NUL, пробельные символы, конфликт и оба признака XY', () => {
		const ambiguous = '  имя\t файла.bsl';
		const merged = `u UD N... 100644 100644 000000 100644 ${oid} ${oid} ${'0'.repeat(40)} раздел/спор.bsl\0`;
		const parsed = gitPorcelain.parseGitStatus(header + '# branch.upstream origin/main\0# branch.ab +1 -2\0# stash 2\0' +
			ordinary('D.', ambiguous) + `? ${ambiguous}\0` + ordinary('.D', 'missing.bsl') +
			merged + '! игнорируется.bsl\0? новый\nфайл.bsl\0', tmp);
		assert.equal(parsed.branch, 'main');
		assert.equal(parsed.head, oid);
		assert.deepEqual([...parsed.entries.values()], [
			{ path: path.join(tmp, ambiguous), possiblyDeleted: true },
			{ path: path.join(tmp, 'missing.bsl'), possiblyDeleted: true },
			{ path: path.join(tmp, 'раздел', 'спор.bsl'), possiblyDeleted: true },
			{ path: path.join(tmp, 'новый\nфайл.bsl'), possiblyDeleted: false },
		]);
		for (const malformed of ['', header + '? ', header + '? \0', header + '? ../outside.bsl\0',
			header + '2 R. invalid\0', header + '1 .M short.bsl\0', header + '# stash broken\0',
			header + header, '# branch.oid (initial)\0']) {
			assert.throws(() => gitPorcelain.parseGitStatus(malformed, tmp), /Некорректный вывод/);
		}
	});

	test('ID-020-08-0022: рабочая копия, индекс, новые каталоги, удаления и переименование в реальном Git', async () => {
		await init(tmp);
		const relative = (file: string) => path.relative(tmp, file).split(path.sep).join('/');
		const sub = path.join(tmp, 'Проект с пробелом');
		await fs.mkdir(sub);
		const files = ['изменённый.bsl', 'удалённый.bsl', 'старое имя.bsl', 'воссозданный.bsl'];
		for (const file of files) { await fs.writeFile(path.join(sub, file), 'initial\n'); }
		await fs.writeFile(path.join(tmp, '.gitignore'), '*.ignored\n');
		const repo = await repository(provider, sub);
		assert.equal(repo.key, identity.keyOfPath(tmp));
		assert.equal(snapshot(await provider.status(repo)).head, '(initial)');
		await git(tmp, 'add', '.');
		assert.equal(snapshot(await provider.status(repo)).paths.size, files.length + 1);
		await git(tmp, 'commit', '-m', 'initial');
		assert.equal(snapshot(await provider.status(repo)).paths.size, 0);

		const [changed, deleted, old, recreated] = files.map(file => path.join(sub, file));
		const moved = path.join(sub, 'новое имя.bsl');
		await fs.writeFile(changed, 'staged\n');
		await git(tmp, 'add', '--', relative(changed));
		await fs.appendFile(changed, 'unstaged\n');
		await fs.unlink(deleted);
		await git(tmp, 'mv', relative(old), relative(moved));
		await git(tmp, 'rm', '--cached', '--', relative(recreated));
		const untracked = path.join(sub, 'новый каталог', 'новый файл.bsl');
		await fs.mkdir(path.dirname(untracked));
		await fs.writeFile(untracked, 'new');
		await fs.writeFile(path.join(sub, 'не участвует.ignored'), 'ignored');
		const statuses = snapshot(await provider.status(repo)).paths;
		const changedPaths = [
			[changed, true], [deleted, false], [old, false], [moved, true],
			[recreated, true], [untracked, true],
		] as const;
		assert.deepEqual(new Map([...statuses].map(([key, value]) => [key, value.exists])),
			new Map(changedPaths.map(([file, exists]) => [identity.keyOfPath(file), exists])));
		await git(tmp, 'commit', '-m', 'staged only');
		assert.equal(snapshot(await provider.status(repo)).paths.get(identity.keyOfPath(changed))?.exists, true);
		await git(tmp, 'restore', '--', relative(changed));
		assert.equal(snapshot(await provider.status(repo)).paths.has(identity.keyOfPath(changed)), false);
	});

	test('конфликт с рабочим файлом остаётся кандидатом', async () => {
		await init(tmp);
		const file = path.join(tmp, 'Module.bsl');
		await fs.writeFile(file, 'base\n');
		await git(tmp, 'add', '.');
		await git(tmp, 'commit', '-m', 'base');
		await git(tmp, 'checkout', '-b', 'other');
		await fs.writeFile(file, 'other\n');
		await git(tmp, 'commit', '-am', 'other');
		await git(tmp, 'checkout', 'main');
		await fs.writeFile(file, 'main\n');
		await git(tmp, 'commit', '-am', 'main');
		await assert.rejects(git(tmp, 'merge', 'other'));
		const repo = await repository(provider, tmp);
		assert.deepEqual([...snapshot(await provider.status(repo)).paths.values()], [{ path: file, exists: true }]);
	});

	test('ID-020-08-0021 ID-020-08-0025: linked worktree с квадратными скобками получает общий Git ref', async () => {
		const main = path.join(tmp, 'main [каталог]');
		const linked = path.join(tmp, 'linked [каталог]');
		const cfg = vscode.workspace.getConfiguration('files');
		const previous = cfg.inspect<Record<string, boolean>>('watcherExclude')?.globalValue;
		const nativeWatch = process.platform === 'win32';
		let watch: vscode.Disposable | undefined;
		try {
			if (nativeWatch) { await cfg.update('watcherExclude', { ...previous, '**/.git/**': true }, vscode.ConfigurationTarget.Global); }
			await fs.mkdir(main);
			await init(main);
			await git(main, 'commit', '--allow-empty', '-m', 'initial');
			await git(main, 'worktree', 'add', '-b', 'linked-branch', linked);
			const repo = await repository(provider, linked);
			assert.notEqual(repo.key, identity.keyOfPath(main));
			const file = path.join(linked, 'Новый модуль.bsl');
			await fs.writeFile(file, 'new');
			await git(linked, 'add', '.');
			let initialHead: string | undefined;
			const observed = deferred<void>(), refUpdated = deferred<void>();
			watch = provider.watch(repo, status => {
				if (status.state === 'available' && initialHead) {
					if (status.snapshot.head !== initialHead && status.snapshot.paths.size === 0) { observed.resolve(); }
					if (status.snapshot.head === initialHead && status.snapshot.paths.size === 1) { refUpdated.resolve(); }
				}
			});
			const initial = snapshot(await provider.status(repo));
			initialHead = initial.head;
			assert.equal(initial.paths.size, 1);
			await git(linked, 'commit', '-m', 'linked commit');
			await observed.promise;
			await git(linked, 'update-ref', 'refs/heads/linked-branch', initialHead);
			await refUpdated.promise;
			await git(linked, 'checkout', '--detach');
			assert.equal(snapshot(await provider.status(repo)).branch, '(detached)');
		} finally {
			watch?.dispose();
			if (nativeWatch) { await cfg.update('watcherExclude', previous, vscode.ConfigurationTarget.Global); }
		}
	});

	test('недоверенная область и отсутствие репозитория отличаются от пустого статуса', async () => {
		workspaceTrust.setWorkspaceTrustProbe(() => false);
		assert.deepEqual(await provider.resolve(tmp), { state: 'unavailable', reason: workspaceTrust.WORKSPACE_TRUST_REQUIRED });
		workspaceTrust.setWorkspaceTrustProbe(() => true);
		assert.equal((await provider.resolve(tmp)).state, 'unavailable');
		await init(tmp);
		assert.equal((await provider.resolve(tmp)).state, 'unavailable');
		assert.equal((await provider.resolve(tmp, true)).state, 'available');
	});

	test('исчезновение вложенного репозитория не подменяет его статус статусом родительского', async () => {
		await init(tmp);
		const nested = path.join(tmp, 'nested');
		await fs.mkdir(nested);
		await init(nested);
		const repo = await repository(provider, nested);
		assert.equal(repo.key, identity.keyOfPath(nested));
		await fs.rename(path.join(nested, '.git'), path.join(tmp, 'former-git'));
		assert.equal((await provider.status(repo)).state, 'error');
		const parent = await provider.resolve(nested, true);
		assert.equal(parent.state, 'available');
		assert.equal(parent.repository.key, identity.keyOfPath(tmp));
	});

	test('ID-020-08-0019 ID-020-08-0024 ID-020-08-0027: объединяет подписки, отбрасывает отложенный статус, отменяет последнюю подписку', async () => {
		await fs.mkdir(path.join(tmp, '.git'));
		const first = deferred<void>();
		const second = deferred<void>();
		const third = deferred<void>();
		const gates = [deferred<string>(), deferred<string>(), deferred<string>()];
		const started = [first, second, third];
		const signals: AbortSignal[] = [];
		const runGit: typeof gitCommands.runGit = async (_root, args, signal) => {
			if (args[0] === 'symbolic-ref') { return 'refs/heads/main\n'; }
			if (args.includes('--show-toplevel')) { return _root + '\n'; }
			if (args[0] === 'rev-parse') { return `${args[2]}\n`; }
			const index = signals.push(signal) - 1;
			const gate = gates[index];
			assert.ok(gate, 'Все status должны поместиться в три волны.');
			signal.addEventListener('abort', () => { gate.resolve(''); }, { once: true });
			started[index].resolve();
			return gate.promise;
		};
		const subject = await loadSubject<typeof import('../../features/codeStyle/git/gitStatus')>('git/gitStatus.ts', {
			'node:fs/promises': fs, 'node:path': path, vscode,
			'../../../shared/gitHead': { gitHeadFile },
			'../../../shared/gitHeadWatch': {
				gitMarkerParent: () => undefined, watchGitHead: () => new vscode.Disposable(() => undefined),
			},
			'../../../shared/workspaceTrust': workspaceTrust,
			'../core/identity': identity,
			'./gitCommands': { ...gitCommands, runGit }, './gitPorcelain': gitPorcelain, './gitRepositories': gitRepositories,
		});
		const managed = new subject.GitStatusProvider();
		const repo = { key: identity.keyOfPath(tmp), root: tmp };
		const published: GitStatusResult[] = [];
		try {
			const one = managed.watch(repo, value => published.push(value));
			const two = managed.watch(repo, value => published.push(value));
			const pending = managed.status(repo);
			await first.promise;
			managed.invalidate(repo);
			managed.invalidate(repo);
			assert.equal(managed.status(repo), pending);
			gates[0].resolve(header + '? obsolete.bsl\0');
			await second.promise;
			assert.equal(published.length, 0);
			gates[1].resolve(header + '? current.bsl\0');
			assert.deepEqual([...snapshot(await pending).paths.keys()], [identity.keyOfPath(path.join(tmp, 'current.bsl'))]);
			assert.equal(published.length, 2);
			one.dispose();
			managed.invalidate(repo);
			managed.invalidate(repo);
			await third.promise;
			two.dispose();
			assert.equal(signals[2].aborted, true);
			await gates[2].promise;
			assert.equal(published.length, 2);
		} finally {
			managed.dispose();
		}
	});
});
