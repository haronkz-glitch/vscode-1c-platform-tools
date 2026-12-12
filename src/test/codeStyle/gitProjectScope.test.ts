import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ChangedTargets } from '../../features/codeStyle/core/checkScope';
import { CheckModeProjects, type CheckModeGit } from '../../features/codeStyle/core/checkModeProjects';
import { keyOfPath, targetKeyOf } from '../../features/codeStyle/core/identity';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import type { ScanScheduler } from '../../features/codeStyle/core/scheduler';
import type { SettingsProvider } from '../../features/codeStyle/core/settings';
import type { CheckMode, ProjectSettingsState } from '../../features/codeStyle/core/types';
import type { GitRepository, GitStatusResult } from '../../features/codeStyle/git/gitStatus';
import { BslSourceProvider } from '../../features/codeStyle/sources/bslSource';
import { filePath, fileUri, sourceRoots } from '../../features/codeStyle/sources/projectSource';
import { deferred, effective, environment, token, type Environment } from './helpers';

const repositoryOf = (root: string) => ({ key: keyOfPath(root), root });
const statusOf = (repository: GitRepository, files: readonly string[] = [], branch = 'main', head = 'a'): GitStatusResult => ({
	state: 'available', snapshot: { branch, head, repository,
		paths: new Map(files.map(file => [keyOfPath(file), { path: file, exists: true }])) },
});

suite('Code Style: Git в области проекта', () => {
	let e: Environment;
	let modes: CheckModeProjects;
	let state: ProjectSettingsState;
	let listeners: Map<string, { entered: ReturnType<typeof deferred<void>>; release: ReturnType<typeof deferred<void>> }>;
	let watcher: Map<string, (status: GitStatusResult) => void>;
	let revisions: Map<string, GitStatusResult>;
	let active: GitRepository[];
	let failures: { path: string; reason: string }[];
	let discoveryCalls: number;
	let statusCalls: string[];
	let notifications: number, cancellations: number;

	const result = (checkMode: CheckMode) => state = { ...state, checkMode };
	const ready = async () => modes.waitForBackground({ projectRoot: e.root, mode: 'full' });
	const signal = (repo: GitRepository, status: GitStatusResult) => {
		revisions.set(repo.key, status);
		watcher.get(repo.key)?.(status);
	};

	setup(async () => {
		e = await environment();
		state = { checkMode: 'changes', settings: { projectKey: e.project.key, categories: {
			style: true, metadata: true, performance: true, security: true, reliability: true, compatibility: true,
		}, enabled: true, scanOnSave: false, maxConcurrency: 1, rules: { 'test-a': effective } } };
		revisions = new Map();
		watcher = new Map();
		listeners = new Map();
		active = [];
		failures = [];
		discoveryCalls = 0;
		statusCalls = [];
		notifications = cancellations = 0;
		const git: CheckModeGit = {
			discover: async () => { discoveryCalls++; return { repositories: [...active], failures }; },
			status: async repo => {
				statusCalls.push(repo.key);
				const value = revisions.get(repo.key) ?? statusOf(repo);
				const gate = listeners.get(repo.key);
				gate?.entered.resolve();
				await gate?.release.promise;
				return value;
			},
			watch: (repo, callback) => {
				watcher.set(repo.key, callback);
				return new vscode.Disposable(() => { watcher.delete(repo.key); });
			},
			invalidate() {}, pending: () => false, dispose() {},
		};
		const scheduler = { cancelProject() { cancellations++; }, cancelForFile() {}, schedule() {}, scopeResult() {} } as unknown as ScanScheduler;
		modes = new CheckModeProjects(git, { safeRead: () => state } as unknown as SettingsProvider, e.store, scheduler, () => { notifications++; });
	});
	teardown(async () => {
		for (const gate of listeners.values()) { gate.release.resolve(); }
		modes.dispose();
		await e.cleanup();
	});

	test('ID-020-08-0022: вспомогательное XML не допускает описание объекта вне доступного Git', async () => {
		const source = sourceRoots(e.project)[0], object = path.join(e.dir, 'CommonModules', 'Thing.xml');
		const auxiliary = path.join(e.dir, 'CommonModules', 'Thing', 'Ext', 'Help.xml');
		const changes = [{ path: auxiliary, exists: true }, { path: filePath(e.target.uri)!, exists: false }];
		const selected = new ChangedTargets(e.project, changes, { key: 'inside',
			allows: file => file === keyOfPath(auxiliary) });
		assert.equal(selected.allowsFile(source, 'metadata', object), false);
		assert.deepEqual(selected.bslFiles([source.key]), []);
		const available = new ChangedTargets(e.project, changes, { key: 'all', allows: () => true });
		assert.equal(available.allowsFile(source, 'metadata', object), true);
		assert.deepEqual(available.bslFiles([source.key]), []);
	});

	test('ID-020-08-0020 ID-020-08-0023 ID-020-08-0025 ID-020-08-0028: ошибка одного Git отзывает только его пары и запрашивается адресно', async () => {
		const name = process.platform === 'win32' ? 'Подмодуль' : 'Под|модуль';
		const child = await e.write(`CommonModules/${name}/Ext/Module.bsl`);
		const repo = repositoryOf(e.dir), nested = repositoryOf(path.dirname(path.dirname(child)));
		const sibling = filePath(e.target.uri)!;
		const childUri = fileUri(child);
		const [source] = sourceRoots(e.project);
		const [target] = (await new BslSourceProvider().enumerate(e.project, { files: [childUri] }, token)).targets;
		const childKey = target.targetKey;
		active.push(repo, nested);
		revisions.set(repo.key, statusOf(repo, [sibling, child]));
		revisions.set(nested.key, statusOf(nested, [child]));
		modes.configure(e.project, state);
		await ready();
		assert.equal(modes.getState(e.project).gitState, 'available');
		assert.deepEqual(new Set(statusCalls), new Set([repo.key, nested.key]));
		assert.equal(statusCalls.length, 2);
		assert.ok(await e.store.commit(await e.ticket(), [e.issue('Доступный')]));
		assert.ok(await e.store.commit(e.store.ticket({ ...await e.ticket(2), target, sourceVersion: await persistedVersion(target.uri) }),
			[{ ...e.issue('Вложенный'), sourceKey: target.sourceKey, targetKey: childKey, location: { ...e.issue().location, uri: childUri } }]));
		signal(nested, { state: 'error', reason: 'Вложенный Git недоступен' });
		const mode = modes.getState(e.project);
		assert.equal(mode.gitState, 'partial');
		assert.equal(mode.sources[0].state, 'error');
		assert.deepEqual(e.store.query().issues.map(issue => issue.message), ['Доступный']);
		assert.deepEqual(e.store.query({ projectKey: e.project.key, uri: e.target.uri }).errors, []);
		assert.deepEqual(e.store.query({ projectKey: e.project.key, sourceKey: source.key }).errors, mode.errors);
		for (const filter of [{ uri: childUri }, { targetKey: childKey }]) {
			const query = e.store.query({ projectKey: e.project.key, ...filter });
			assert.equal(query.complete, false);
			assert.deepEqual(query.errors.map(error => [error.repositoryKey, error.sourceKey, error.message]),
				[[nested.key, source.key, 'Вложенный Git недоступен']]);
			assert.deepEqual(JSON.parse(JSON.stringify(query)).errors.map((error: typeof query.errors[number]) =>
				[error.repositoryKey, error.sourceKey, error.message]), [[nested.key, source.key, 'Вложенный Git недоступен']]);
		}
		assert.equal(targetKeyOf(source, 'bsl', child), childKey);
		const before = e.store.checkScope(e.project.key);
		notifications = cancellations = 0;
		signal(nested, { state: 'error', reason: 'Новая причина' });
		const after = e.store.checkScope(e.project.key);
		assert.equal(after.revision, before.revision);
		assert.equal(after.branchKey, before.branchKey);
		assert.deepEqual(after.changed?.bslFiles([source.key]), [e.target.uri]);
		assert.equal(notifications, 1);
		assert.equal(cancellations, 0);
		assert.equal(modes.getState(e.project).gitState, 'partial');
		assert.equal(e.store.query({ targetKey: childKey }).errors[0].message, 'Новая причина');
		signal(repo, statusOf(repo));
		revisions.set(nested.key, statusOf(nested, [child]));
		modes.recheck(e.project.key);
		await ready();
		assert.deepEqual(e.store.query({ projectKey: e.project.key }).errors, []);
		assert.equal(modes.getState(e.project).gitState, 'available');
	});

	test('ID-038-11-0001: HEAD меняет область только для detached HEAD включённого источника', async () => {
		const repo = repositoryOf(e.dir), files = [filePath(e.target.uri)!];
		active.push(repo);
		revisions.set(repo.key, statusOf(repo, files));
		modes.configure(e.project, state);
		await ready();
		const scope = () => e.store.checkScope(e.project.key);
		const initial = scope();
		notifications = cancellations = 0;
		signal(repo, statusOf(repo, files, 'main', 'b'));
		await ready();
		assert.equal(scope().revision, initial.revision);
		assert.equal(scope().branchKey, initial.branchKey);
		assert.equal(notifications, 1);
		assert.equal(cancellations, 0);

		signal(repo, statusOf(repo, files, '(detached)', 'b'));
		await ready();
		const detached = scope();
		assert.equal(detached.revision, initial.revision + 1);
		signal(repo, statusOf(repo, files, '(detached)', 'c'));
		await ready();
		assert.notEqual(scope().branchKey, detached.branchKey);
		assert.equal(scope().revision, detached.revision + 1);
		assert.deepEqual(scope().changed?.bslFiles([e.target.sourceKey]), [e.target.uri]);
		assert.equal(notifications, 3);
		assert.equal(cancellations, 2);

		e.store.sourceScope.apply(e.project.key, new Set([e.target.sourceKey]));
		const disabled = scope();
		signal(repo, statusOf(repo, files, 'other', 'c'));
		await ready();
		assert.notEqual(scope().branchKey, disabled.branchKey);
		assert.equal(scope().revision, disabled.revision);
		assert.equal(notifications, 4);
		assert.equal(cancellations, 2);
	});

	test('ID-020-08-0024 ID-020-08-0026 ID-020-08-0027 ID-020-08-0028: топология, чтение снимка и поздний status после all', async () => {
		const primary = repositoryOf(e.dir);
		failures = [{ path: e.dir, reason: 'Отказ чтения' }];
		modes.configure(e.project, state);
		await ready();
		assert.equal(modes.getState(e.project).gitState, 'error');
		assert.equal(e.store.query({ projectKey: e.project.key }).errors[0]?.message, 'Отказ чтения');
		assert.equal(discoveryCalls, 1);
		modes.getState(e.project);
		modes.getState(e.project);
		assert.equal(discoveryCalls, 1);
		failures = [];
		active = [primary];
		modes.topologyChanged(e.project.key);
		await ready();
		assert.equal(modes.getState(e.project).clean, true);
		active = [];
		modes.topologyChanged(e.project.key);
		await ready();
		assert.equal(modes.getState(e.project).gitState, 'unavailable');
		const entered = deferred<void>(), pending = deferred<void>();
		active = [primary];
		listeners.set(primary.key, { entered, release: pending });
		modes.topologyChanged(e.project.key);
		const waiting = ready();
		await entered.promise;
		modes.configure(e.project, result('all'));
		pending.resolve();
		assert.equal(await waiting, false);
		assert.deepEqual(modes.getState(e.project).repositories, []);
		assert.equal(watcher.size, 0);
	});
});
