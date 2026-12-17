import * as assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import * as path from 'node:path';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { ChangedTargets } from '../../features/codeStyle/core/checkScope';
import { CheckModeProjects, type CheckModeGit } from '../../features/codeStyle/core/checkModeProjects';
import { keyOfPath, targetKeyOf } from '../../features/codeStyle/core/identity';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import type { ScanScheduler } from '../../features/codeStyle/core/scheduler';
import type { SettingsProvider } from '../../features/codeStyle/core/settings';
import type { CheckMode, ProjectSettingsState } from '../../features/codeStyle/core/types';
import type { GitRepository, GitStatusResult } from '../../features/codeStyle/git/gitStatus';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import { resolveScanSelection } from '../../features/codeStyle/core/scanSelection';
import { PreparedProjectSources, prepareProjectSources, filePath, fileUri, sourceRoots } from '../../features/codeStyle/sources/project/projectSource';
import { withFacts, issuedTicket, deferred, effective, environment, token, type Environment } from './helpers';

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
		const scheduler = { cancelProject() { cancellations++; }, cancelForFile() {}, schedule() {}, scopeResult() {},
			run: () => ({ status: 'completed' }), cancelled: () => ({ status: 'cancelled' }),
		} as unknown as ScanScheduler;
		modes = new CheckModeProjects(git, { safeRead: () => state } as unknown as SettingsProvider, e.store, scheduler, () => { notifications++; });
	});
	teardown(async () => {
		for (const gate of listeners.values()) { gate.release.resolve(); }
		modes.dispose();
		await e.cleanup();
	});

	test('#69: настройки используют переданные пути, новая раскладка при том же ключе заменяет их', () => {
		const paths = prepareProjectSources(e.project);
		const first = modes.configure(e.project, result('all'), false, false, paths);
		assert.equal(first.paths, paths);
		assert.equal(modes.configure(e.project, state), first);
		const dir = path.join(e.root, 'other');
		const changed = { ...e.project, layout: { ...e.project.layout, configuration: { ...e.project.layout.configuration!, dir } } };
		const next = modes.configure(changed, state);
		assert.notEqual(next, first);
		assert.equal(next.paths.roots[0].root, dir);
		assert.equal(next.paths.sourceForFile(filePath(e.target.uri)!), undefined);
	});

	test('#69: покрытие и неизвестные цели используют уже найденных владельцев без файловых проверок', () => {
		const owner = mock.method(PreparedProjectSources.prototype, 'sourceForPathKey');
		const roots = mock.method(PreparedProjectSources.prototype, 'trustedRoots');
		try {
			const selection = resolveScanSelection(e.project, { mode: 'partial', projectRoot: e.root,
				files: [e.target.uri], targetKeys: [e.target.targetKey] });
			const route = selection.select(() => true);
			assert.equal(owner.mock.callCount(), 2);
			assert.equal(selection.coverageSelectors('bsl', route)?.get(e.target.sourceKey)?.size, 1);
			assert.deepEqual(selection.missing(route.scope, []).map(error => error.sourceKey), [e.target.sourceKey, e.target.sourceKey]);
			assert.equal(owner.mock.callCount(), 2);
			assert.equal(roots.mock.callCount(), 0);
		} finally { roots.mock.restore(); owner.mock.restore(); }
	});

	for (const scanOnSave of [false, true]) {
		test('HEAD без watcher отзывает читателя скрытого входа при прежней выборке, автопроверка ' + scanOnSave, async () => {
			const repo = repositoryOf(e.dir), files = [filePath(e.target.uri)!];
			active.push(repo);
			revisions.set(repo.key, statusOf(repo, files));
			state = { ...state, settings: { ...state.settings!, scanOnSave } };
			const scheduled: unknown[][] = [];
			modes['scheduler'].schedulePairs = (...args) => { scheduled.push(args); };
			modes.configure(e.project, state);
			await ready();
			const { store, project, target } = e;
			const revision = store.checkScope(project.key).revision;
			const before = cancellations;
			const uri = fileUri(sourceRoots(project)[0].entry);
			const dependencies = [{ uri, version: await persistedVersion(uri), generation: 0, inventory: true,
				usages: [{ reason: 'content', kind: 'DefinedType' }] }] as const;
			assert.ok(await store.commit(withFacts({ ...await e.ticket(), dependencies }), [e.issue('type')]));
			assert.ok(await store.commit(await e.ticket(1, 'test-b'), [e.issue('text', 'test-b')]));
			const pending = withFacts({ ...await e.ticket(2), dependencies });
			signal(repo, statusOf(repo, files, 'main', 'next'));
			await ready();
			assert.strictEqual(store.checkScope(project.key).revision, revision);
			assert.strictEqual(cancellations, before);
			assert.deepEqual(store.getIssues().map(issue => issue.id), ['text']);
			assert.deepEqual(scheduled, scanOnSave ? [[e.root, [{ ruleId: 'test-a', targetKey: target.targetKey }], target.sourceKey]] : []);
			assert.ok(!await store.commit(pending, []));
		});
	}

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
		assert.ok(await e.store.commit(issuedTicket(e.store, { ...await e.ticket(2), target, sourceVersion: await persistedVersion(target.uri) }),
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

		e.store.applySourceScope(e.project.key, new Set([e.target.sourceKey]));
		const disabled = scope();
		signal(repo, statusOf(repo, files, 'other', 'c'));
		await ready();
		assert.notEqual(scope().branchKey, disabled.branchKey);
		assert.equal(scope().revision, disabled.revision);
		assert.equal(notifications, 4);
		assert.equal(cancellations, 2);
	});

	test('ID-042-02-0004: чистая область удаляет ошибки Git из истории без повторного разбора путей', () => {
		const { store, project: { key }, target } = e;
		const changed = new ChangedTargets(e.project, [{ path: filePath(target.uri)!, exists: true }]);
		const error = { code: 'gitDiscoveryFailed', projectKey: key, sourceKey: target.sourceKey, path: e.dir, message: 'Git' };
		const apply = (errors: typeof error[]) => store.applyCheckScope(key, { mode: 'changes', changed,
			git: { errors, repositories: [], sources: [{ sourceKey: target.sourceKey, repositoryKeys: [], state: 'none', errors }] } });
		apply([]);
		const scan = { runId: 'target', projectKey: key, requested: { projectRoot: e.root, mode: 'partial', targetKeys: [target.targetKey] },
			status: 'completed', actualTargets: [], pairs: [], complete: true, issues: 0, errors: [] } as const;
		let reads = 0;
		const source = changed.sourceForFile.bind(changed);
		changed.sourceForFile = file => { reads++; return source(file); };
		const filter = { targetKey: target.targetKey };
		assert.equal(store.currentScan(scan), scan);
		assert.equal(reads, 0);
		assert.equal(apply([error]), false);
		for (const status of ['cancelled', 'stale'] as const) {
			assert.deepEqual(store.currentScan({ ...scan, status }).errors, []);
		}
		const failed = store.currentScan(scan);
		assert.equal(failed.complete, false);
		assert.deepEqual(failed.errors, [error]);
		store.recordScan(failed);
		assert.deepEqual(store.query(filter).errors, [error]);
		assert.ok(reads > 0);
		assert.equal(apply([]), false);
		reads = 0;
		assert.deepEqual(store.query(filter).errors, []);
		assert.equal(store.currentScan(failed).complete, false);
		assert.equal(reads, 0);
	});

	test('ID-042-02-0002: разные версии одной цели не требуют stat, зависимость пропуска проверяется', async () => {
		const uri = fileUri(path.join(e.dir, 'Missing.xml'));
		assert.ok(await e.store.deactivatePair(withFacts({ ...await e.ticket(), dependencies: [{ uri, version: null, generation: 0 }] })));
		assert.ok(e.store.fail({ ...await e.ticket(2, 'test-b'), sourceVersion: 'old' }, 'error'));
		const stat = mock.method(fs, 'stat');
		try {
			const changed = await e.store.changedVersionUris(e.project.key, () => true);
			assert.deepEqual(changed.map(file => keyOfPath(filePath(file)!)), [keyOfPath(filePath(e.target.uri)!)]);
			assert.deepEqual(stat.mock.calls.filter(call => String(call.arguments[0]).startsWith(keyOfPath(e.dir)))
				.map(call => keyOfPath(String(call.arguments[0]))), [keyOfPath(filePath(uri)!)]);
		} finally { stat.mock.restore(); }
	});

	for (const change of ['all', 'remove', 'branch', 'head']) {
		test('ID-042-02-0002: смена ' + change + ' во время проверки HEAD', async () => {
			const repo = repositoryOf(e.dir), files = [filePath(e.target.uri)!];
			active.push(repo);
			revisions.set(repo.key, statusOf(repo, files));
			modes.configure(e.project, state);
			await ready();
			const uri = fileUri(path.join(e.dir, 'Missing.xml'));
			assert.ok(await e.store.commit(withFacts({ ...await e.ticket(), dependencies: [{ uri, version: null, generation: 0 }] }), [e.issue()]));
			const entered = deferred<void>(), release = deferred<void>();
			const reads: string[] = [];
			const stat = mock.method(fs, 'stat', new Proxy(fs.stat, { apply(method, receiver, args) {
				if (typeof args[0] === 'string' && keyOfPath(args[0]).startsWith(repo.key + path.sep)) {
					reads.push(path.basename(args[0]).toLowerCase());
					if (reads.length === 1) {
						entered.resolve();
						return release.promise.then(() => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); });
					}
				}
				return Reflect.apply(method, receiver, args);
			} }));
			try {
				signal(repo, statusOf(repo, files, 'main', 'b'));
				await entered.promise;
				const background = ready();
				const scan = modes.scan({ projectRoot: e.root, mode: 'full' });
				if (change === 'all') { modes.configure(e.project, result('all')); }
				else if (change === 'remove') { modes.remove(e.project.key); }
				else {
					revisions.set(repo.key, statusOf(repo, files, change === 'branch' ? 'other' : 'main', 'c'));
					await new Promise(resolve => setImmediate(resolve));
				}
				release.resolve();
				const replaced = change === 'all' || change === 'remove';
				assert.equal((await scan).status, replaced ? 'cancelled' : 'completed');
				assert.equal(await background, !replaced);
				await ready();
				assert.deepEqual(reads, replaced ? ['module.bsl'] : change === 'branch'
					? ['module.bsl', 'module.bsl', 'missing.xml'] : ['module.bsl', 'missing.xml']);
				assert.equal(e.store.fileGeneration(e.target.uri), change === 'head' ? 1 : 0);
				assert.equal(e.store.fileGeneration(uri), 0);
			} finally { release.resolve(); stat.mock.restore(); }
		});
	}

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
