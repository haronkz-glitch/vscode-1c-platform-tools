import * as assert from 'node:assert';
import * as vscode from 'vscode';
import { ScanPlanner } from '../../features/codeStyle/core/scanPlanner';
import { ScanScheduler } from '../../features/codeStyle/core/scheduler';
import { CheckModeProjects, type CheckModeGit } from '../../features/codeStyle/core/checkModeProjects';
import { RuleRegistry } from '../../features/codeStyle/core/ruleCatalog/ruleRegistry';
import { SourceRegistry } from '../../features/codeStyle/sources/sourceRegistry';
import { SettingsProvider } from '../../features/codeStyle/core/settings';
import { CodeStyleEngine } from '../../features/codeStyle/execution/engine';
import type { ScanResult, ScanScope } from '../../features/codeStyle/core/types';
import type { SavedBslFiles } from '../../features/codeStyle/core/bslProducer';
import { environment, type Environment, rule, deferred } from './helpers';
import * as cache from '../../features/codeStyle/cache/cache';
import { loadSubject } from './loadSubject';
import * as identity from '../../features/codeStyle/core/identity';
import { logger } from '../../shared/logger';
suite('Code Style: очередь', () => {
	let e: Environment;
	let scheduler: ScanScheduler;
	let Scheduler: typeof ScanScheduler;
	const disposed: vscode.CancellationToken[] = [];
	class TrackedSource extends vscode.CancellationTokenSource {
		override dispose() { disposed.push(this.token); super.dispose(); }
	}
	const timers = { setTimeout, clearTimeout, now: Date.now };
	suiteSetup(async () => {
		({ ScanScheduler: Scheduler } = await loadSubject<{ ScanScheduler: typeof ScanScheduler }>('core/scheduler.ts',
			{ vscode: { ...vscode, CancellationTokenSource: TrackedSource }, '../../../shared/logger': { logger }, '../cache/cache': cache, './identity': identity }, {
				setTimeout: (run: () => void, delay: number) => timers.setTimeout(run, delay),
				clearTimeout: (id?: NodeJS.Timeout) => timers.clearTimeout(id), Date: { now: () => timers.now() },
			}));
	});
	let rules: RuleRegistry;
	let calls: {
		scope: ScanScope;
		token: vscode.CancellationToken;
		ruleToken: (id: string) => vscode.CancellationToken;
		start: () => void;
		savedBsl?: SavedBslFiles;
		finish: (result: ScanResult) => void;
	}[];
	const result = (scope: ScanScope): ScanResult => ({ requested: scope, runId: 'test', projectKey: scope.projectRoot,
		actualTargets: [], pairs: [], complete: true, status: 'completed', issues: 0, errors: [] });
	setup(async () => {
		e = await environment();
		rules = new RuleRegistry();
		rules.register(rule());
		calls = [];
		disposed.length = 0;
		class ControlledPlanner extends ScanPlanner {
			override scan(scope: ScanScope, runId: string, _sequence: number, cancellation: vscode.CancellationToken,
				ruleToken: (id: string) => vscode.CancellationToken, start: () => void, savedBsl?: SavedBslFiles): Promise<ScanResult> {
				const pending = deferred<ScanResult>();
				calls.push({ scope, token: cancellation, ruleToken, start, savedBsl, finish: pending.resolve });
				return pending.promise.then((finished) => ({ ...finished, projectKey: e.project.key, runId }));
			}
		}
		const planner = new ControlledPlanner(rules, new SourceRegistry(), new SettingsProvider(rules), new CodeStyleEngine(), e.store);
		scheduler = new Scheduler(planner, rules, e.store);
	});
	teardown(async () => {
		scheduler.dispose();
		for (const call of calls) {
			call.finish(result(call.scope));
		}
		await e.cleanup();
	});
	test('0046: Пустой реестр пропускает Planner, отключённое правило доходит до отбора', async () => {
		const empty = new RuleRegistry();
		const planner = new ScanPlanner(empty, new SourceRegistry(), new SettingsProvider(empty), new CodeStyleEngine(), e.store);
		const planned: ScanScope[] = [];
		planner.scan = async scope => { planned.push(scope); return result(scope); };
		const queue = new ScanScheduler(planner, empty, e.store);
		const states: string[] = [];
		const sub = queue.onDidChangeScanState(scan => states.push(scan.status));
		try {
			const full = { projectRoot: e.root, mode: 'full' } as const;
			for (const scope of [full, { ...full, sourceKeys: [] }]) {
				assert.strictEqual((await queue.run(scope)).status, 'noApplicableRules');
				assert.deepStrictEqual(states.splice(0), ['queued', 'noApplicableRules']);
			}
			assert.deepStrictEqual(planned, []);
			empty.register(rule('off', { defaultEnabled: false }));
			await queue.run(full);
			assert.deepStrictEqual(planned, [full]);
		}
		finally {
			sub.dispose();
			queue.dispose();
			planner.dispose();
		}
	});
	function clock() {
		let time = 0;
		timers.now = () => time;
		const callbacks = new Map<number, () => void>();
		let next = 0;
		timers.setTimeout = ((callback: () => void) => { callbacks.set(++next, callback); return next; }) as unknown as typeof setTimeout;
		timers.clearTimeout = ((id: number) => { callbacks.delete(id); }) as unknown as typeof clearTimeout;
		return { callbacks, advance: (delay: number) => { time += delay; },
			fire: () => {
				assert.strictEqual(callbacks.size, 1);
				const [id, callback] = [...callbacks.entries()][0];
				callbacks.delete(id);
				callback();
			},
			restore: () => { Object.assign(timers, { now: Date.now, setTimeout, clearTimeout }); } };
	}
	test('0047: Объединение событий debounce', async () => {
		const time = clock();
		try {
			scheduler.schedule(e.root, e.target.uri);
			scheduler.schedule(e.root, e.target.uri);
			scheduler.schedule(e.root, e.target.uri + '-next');
			time.advance(300);
			time.fire();
			assert.strictEqual(calls.length, 1);
			assert.deepStrictEqual(calls[0].scope.files, [e.target.uri, e.target.uri + '-next']);
			calls[0].finish(result(calls[0].scope));
			await Promise.resolve();
		}
		finally {
			time.restore();
		}
	});
	test('#136: повтор продлевает только A и сохраняет последний объект пары на первой позиции', () => {
		const time = clock();
		try {
			const a = { targetKey: 'A', ruleId: 'a' }, b = { targetKey: 'A', ruleId: 'b' };
			const other = { targetKey: 'B', ruleId: 'x' }, last = { ...a }, c = { targetKey: 'A', ruleId: 'c' };
			identity.originalBslUris.set(last, e.target.uri);
			scheduler.schedulePairs(e.root, [a, other, b, last]);
			time.advance(200);
			scheduler.schedulePairs(e.root, [c]);
			time.advance(100);
			time.fire();
			assert.deepStrictEqual(calls.map(call => call.scope), [{ projectRoot: e.root, mode: 'partial', pairs: [other] }]);
			time.advance(200);
			time.fire();
			assert.deepStrictEqual(calls.map(call => call.scope.pairs), [[other], [last, b, c]]);
			const actual = calls[1].scope.pairs![0];
			assert.strictEqual(actual, last);
			assert.strictEqual(identity.originalBslUris.get(actual), e.target.uri);
			assert.strictEqual(calls[1].scope.sourceKeys, undefined);
		} finally { time.restore(); }
	});
	test('#136: одна пачка выпускает Z и A вместе через 300 мс от входа после адресной отмены', () => {
		const time = clock();
		try {
			const z = { targetKey: 'Z', ruleId: 'test-a' }, a = { ...z, targetKey: 'A' };
			scheduler.schedulePairs(e.root, [a], 'drop');
			const pairs = [z, { targetKey: 'Z', ruleId: 'test-b' }, a];
			Object.defineProperty(pairs, 2, { get: () => { time.advance(1); return a; } });
			scheduler.schedulePairs(e.root, pairs, 'keep');
			scheduler.cancelRules(e.project.key, ['test-b']);
			scheduler.cancelSources(e.project.key, ['drop']);
			time.advance(299);
			time.fire();
			assert.deepStrictEqual(calls.map(({ scope }) => [scope.sourceKeys, scope.pairs]), [[['keep'], [z, a]]]);
			assert.strictEqual(time.callbacks.size, 0);
		} finally { time.restore(); }
	});
	for (const second of ['b', 'a']) {
		test('#136: повтор пачки a,' + second + ' отделён от новой одиночной пары', async () => {
			const time = clock();
			try {
				const a = { targetKey: 'A', ruleId: 'a' }, next = { ...a, ruleId: second }, c = { ...a, ruleId: 'c' };
				scheduler.schedulePairs(e.root, [a, next], 'source');
				time.advance(300);
				time.fire();
				calls[0].finish({ ...result(calls[0].scope), complete: false, status: 'error',
					errors: [{ code: 'sourceInventoryChanged', message: 'Снимок дерева изменился' }] });
				await new Promise<void>(done => setImmediate(done));
				time.advance(200);
				scheduler.schedulePairs(e.root, [c], 'source');
				time.advance(100);
				time.fire();
				const expected = second === 'a' ? [next] : [a, next];
				assert.deepStrictEqual(calls.map(({ scope }) => [scope.pairs, scope.files, scope.targetKeys, scope.sourceKeys]),
					[0, 1].map(() => [expected, [], [], ['source']]));
				time.advance(200);
				time.fire();
				assert.deepStrictEqual(calls.slice(2).map(call => call.scope),
					[{ projectRoot: e.root, mode: 'partial', pairs: [c], sourceKeys: ['source'] }]);
			} finally { time.restore(); }
		});
	}
	test('#85: подтверждение записи повышает ожидающую проверку в рамках прежнего debounce', () => {
		const time = clock(), { uri, sourceKey } = e.target;
		const observation = { generation: 0, version: 'v1', sequence: 4, written: false };
		try {
			scheduler.scheduleBslFile(e.root, uri, undefined, sourceKey, observation);
			const timer = [...time.callbacks.keys()];
			time.advance(200);
			scheduler.confirmBslSave(e.root, uri, sourceKey, 1, 'v1');
			scheduler.confirmBslSave(e.root, uri, sourceKey, 0, 'v1');
			assert.deepStrictEqual([...time.callbacks.keys()], timer);
			time.advance(100);
			time.fire();
			assert.equal(calls.length, 1);
			assert.deepEqual(calls[0].savedBsl?.files.get(uri), { ...observation, written: true });
		} finally { time.restore(); }
	});
	test('#85: новая запись замещает остаток правил предыдущей версии и сохраняет явную область', () => {
		const time = clock(), { uri, sourceKey } = e.target;
		try {
			scheduler.scheduleBslFile(e.root, uri, ['test-b'], sourceKey,
				{ generation: 0, version: 'v1', sequence: 1, written: true });
			scheduler.schedule(e.root, uri, ['test-a'], ['bsl'], [sourceKey]);
			scheduler.scheduleBslFile(e.root, uri, undefined, sourceKey,
				{ generation: 0, version: 'v2', sequence: 2, written: true });
			time.advance(300);
			time.fire();
			assert.deepStrictEqual(calls.map(call => [call.scope.ruleIds, call.savedBsl?.files.get(uri)?.version]),
				[[['test-a'], undefined], [undefined, 'v2']]);
		} finally { time.restore(); }
	});
	test('отключение фоновой проверки отменяет запрос, ожидающий Git после debounce', async () => {
		const time = clock(), gate = deferred<boolean>();
		const schedulerWithGit = new Scheduler(scheduler['planner'], rules, e.store, () => gate.promise);
		try {
			schedulerWithGit.schedule(e.root, e.target.uri);
			time.advance(300);
			time.fire();
			assert.equal(calls.length, 0);
			schedulerWithGit.cancelProject(e.project.key, true);
			gate.resolve(true);
			await Promise.resolve();
			assert.equal(calls.length, 0);
			schedulerWithGit.scheduleSources(e.root, [e.target.sourceKey]);
			time.advance(300);
			time.fire();
			schedulerWithGit.cancelProject(e.project.key, 'oldScope');
			await Promise.resolve();
			assert.deepEqual(calls.map(call => call.scope.sourceKeys), [[e.target.sourceKey]]);
		} finally { gate.resolve(true); schedulerWithGit.dispose(); time.restore(); }
	});
	for (const outcome of ['ready', 'failed', 'notReady', 'cancelled']) {
		test('ID-038-02-0003: ожидание Git после отмены части правил, ' + outcome, async () => {
			const time = clock();
			let resolve!: (ready: boolean) => void, reject!: () => void;
			const waiting = new Promise<boolean>((done, fail) => { resolve = done; reject = fail; });
			rules.register(rule('test-b'));
			const queue = new Scheduler(scheduler['planner'], rules, e.store, () => waiting);
			const events: ScanResult[] = [];
			queue.onDidChangeScanState(scan => events.push(scan));
			try {
				queue.schedule(e.root, e.target.uri, ['test-a', 'test-b']);
				time.advance(300);
				time.fire();
				queue.cancelRules(e.project.key, ['test-a']);
				assert.equal(queue.hasWork(e.project.key), true);
				if (outcome === 'cancelled') { queue.cancelRules(e.project.key, ['test-b']); }
				if (outcome === 'failed' || outcome === 'cancelled') { reject(); }
				else { resolve(outcome === 'ready'); }
				await Promise.resolve();
				assert.equal(queue.hasWork(e.project.key), outcome === 'ready');
				assert.deepEqual(calls.map(call => call.scope.ruleIds), outcome === 'ready' ? [['test-b']] : []);
				if (outcome === 'failed') {
					assert.deepEqual(events.map(event => [event.requested.ruleIds, event.errors[0]?.code]),
						[[['test-b'], 'gitStatusUnavailable']]);
				} else if (outcome !== 'ready') { assert.deepEqual(events, []); }
			} finally { queue.dispose(); time.restore(); }
		});
	}
	test('016: debounce удаляет пары, файлы и часть пакетной проверки отключённых источников', () => {
		const time = clock();
		try {
			scheduler.scheduleSources(e.root, ['keep', 'drop']);
			scheduler.schedule(e.root, e.target.uri, undefined, ['bsl'], ['drop']);
			scheduler.schedulePairs(e.root, [{ ruleId: 'test-a', targetKey: e.target.targetKey }], 'drop');
			scheduler.cancelSources(e.project.key, ['drop']);
			time.advance(300);
			time.fire();
			assert.deepEqual(calls.map(call => call.scope), [{ projectRoot: e.root, mode: 'full', sourceKeys: ['keep'] }]);
		} finally { time.restore(); }
	});
	test('Сохранение при первом обходе повторяет полный фоновой запрос, если снимок дерева изменился', async () => {
		const time = clock();
		try {
			scheduler.schedule(e.root);
			time.advance(300);
			time.fire();
			e.store.bumpInventory(e.project.key);
			scheduler.schedule(e.root, e.target.uri);
			calls[0].finish({ ...result(calls[0].scope), complete: false, status: 'error',
				errors: [{ code: 'sourceInventoryChanged', message: 'Снимок дерева изменился' }] });
			await new Promise<void>(done => setImmediate(done));
			time.advance(300);
			time.fire();
			assert.deepStrictEqual(calls.map(call => call.scope.mode).sort(), ['full', 'full', 'partial']);
			for (const call of calls.slice(1)) {
				call.finish({ ...result(call.scope), complete: false, status: 'error',
					errors: [{ code: 'metadataTreeFailed', message: 'Ошибка чтения' }] });
			}
			await new Promise<void>(done => setImmediate(done));
			assert.strictEqual(time.callbacks.size, 0);
		} finally { time.restore(); }
	});
	test('Пересечение двух сохранений повторяет только непроверенный файл, отключение отменяет повтор', async () => {
		const time = clock();
		try {
			const first = e.target.uri, second = first + '-other';
			scheduler.schedule(e.root, first);
			time.advance(300);
			time.fire();
			scheduler.schedule(e.root, second);
			time.advance(300);
			time.fire();
			const inventoryChanged = (scope: ScanScope): ScanResult => ({ ...result(scope), complete: false,
				status: 'error', errors: [{ code: 'sourceInventoryChanged', message: 'Снимок дерева изменился' }] });
			calls[0].finish(inventoryChanged(calls[0].scope));
			calls[1].finish(result(calls[1].scope));
			await new Promise<void>(done => setImmediate(done));
			time.advance(300);
			time.fire();
			assert.deepStrictEqual(calls.map(call => call.scope.files), [[first], [second], [first]]);
			scheduler.cancelProject(e.project.key, true);
			calls[2].finish(inventoryChanged(calls[2].scope));
			await new Promise<void>(done => setImmediate(done));
			assert.strictEqual(time.callbacks.size, 0);
		} finally { time.restore(); }
	});
	test('Отмена из подписчика terminal снимает повтор фоновой проверки', async () => {
		const time = clock();
		const terminal = deferred<void>();
		const sub = scheduler.onDidChangeScanState(scan => {
			if (!scan.errors.some(error => error.code === 'sourceInventoryChanged')) { return; }
			scheduler.cancelProject(e.project.key, true);
			terminal.resolve();
		});
		try {
			scheduler.schedule(e.root);
			time.advance(300);
			time.fire();
			calls[0].start();
			calls[0].finish({ ...result(calls[0].scope), complete: false, status: 'error',
				errors: [{ code: 'sourceInventoryChanged', message: 'Снимок дерева изменился' }] });
			await terminal.promise;
			assert.strictEqual(time.callbacks.size, 0);
			assert.strictEqual(calls.length, 1);
		} finally {
			sub.dispose();
			scheduler.cancelProject(e.project.key, true);
			time.restore();
		}
	});
	test('0047: Постоянные изменения одной цели не откладывают другую и не расширяют выбор правил', () => {
		const time = clock();
		try {
			const x = e.target.uri, y = x + '-y', z = x + '-z';
			scheduler.schedule(e.root, x, ['test-a']);
			scheduler.schedule(e.root, y, ['test-b']);
			scheduler.schedule(e.root, z, ['test-a']);
			time.advance(250);
			scheduler.schedule(e.root, z, ['test-a']);
			time.advance(50);
			time.fire();
			assert.deepStrictEqual(calls.map(({ scope }) => [scope.files, scope.ruleIds]),
				[[[x], ['test-a']], [[y], ['test-b']]]);
			assert.strictEqual(time.callbacks.size, 1);
		} finally { time.restore(); }
	});
	test('0048: Межпроектные планы регистрируются сразу, незавершённых явных запусков не больше 16', async () => {
		const pending = Array.from({ length: 16 }, (_, i) => scheduler.run({ projectRoot: e.root + '-' + i, mode: 'full' }));
		try {
			assert.strictEqual(calls.length, 16);
			for (const call of calls.slice(0, 5)) { call.start(); }
			const busy = await scheduler.run({ projectRoot: e.root + '-busy', mode: 'full' });
			assert.strictEqual(busy.errors[0]?.code, 'scanQueueFull');
			assert.strictEqual(calls.length, 16);
			calls[0].finish(result(calls[0].scope));
			await pending[0];
			pending.push(scheduler.run({ projectRoot: e.root + '-next', mode: 'full' }));
			assert.strictEqual(calls.length, 17);
		} finally {
			for (const call of calls) { call.finish(result(call.scope)); }
			await Promise.all(pending);
		}
	});
	test('ID-020-08-0011: адресная перепроверка ожидает слот и отбрасывает устаревший запрос', async () => {
		const pending = Array.from({ length: 16 }, (_, i) => scheduler.run({ projectRoot: e.root + '-busy-' + i, mode: 'full' }));
		const scope = { projectRoot: e.root, mode: 'full', ruleIds: ['test-a'] } as const;
		let stale = false;
		const obsolete = scheduler.run(scope, () => !stale);
		const current = scheduler.run(scope, () => true);
		try {
			assert.strictEqual(calls.length, 16);
			stale = true;
			calls[0].finish(result(calls[0].scope));
			await pending[0];
			assert.strictEqual((await obsolete).status, 'cancelled');
			assert.strictEqual(calls.length, 17);
			assert.deepStrictEqual(calls[16].scope, scope);
			calls[16].finish(result(calls[16].scope));
			assert.strictEqual((await current).status, 'completed');
		} finally {
			scheduler.dispose();
			for (const call of calls) { call.finish(result(call.scope)); }
			await Promise.all([...pending, obsolete, current]);
		}
	});
	test('ID-020-08-0011 ID-020-08-0026: адресный changes после ожидания очереди использует новый Git status', async () => {
		const repository = { root: e.dir, key: identity.keyOfPath(e.dir) };
		const entered = deferred<void>(), release = deferred<void>();
		const file = vscode.Uri.parse(e.target.uri).fsPath;
		let slow = false;
		const git: CheckModeGit = {
			discover: async () => ({ repositories: [repository], failures: [] }),
			status: async () => {
				if (slow) { entered.resolve(); await release.promise; }
				return { state: 'available', snapshot: { repository, head: 'a', branch: 'main',
					paths: slow ? new Map() : new Map([[identity.keyOfPath(file), { path: file, exists: true }]]) } };
			},
			watch: () => new vscode.Disposable(() => undefined), pending: () => false, invalidate() {}, dispose() {},
		};
		const settings = new SettingsProvider(rules);
		const read = settings.safeRead.bind(settings);
		settings.safeRead = root => {
			const state = read(root);
			return { ...state, checkMode: 'changes', settings: state.settings && { ...state.settings, scanOnSave: false } };
		};
		const modes = new CheckModeProjects(git, settings, e.store, scheduler, () => {});
		const scope = { projectRoot: e.root, mode: 'full', ruleIds: ['test-a'] } as const;
		const pending = Array.from({ length: 16 }, (_, i) => scheduler.run({ projectRoot: e.root + '-busy-' + i, mode: 'full' }));
		const queued = deferred<void>();
		const sub = scheduler.onDidChangeScanState(scan => {
			if (scan.status === 'queued' && scan.requested.projectRoot === e.root) { queued.resolve(); }
		});
		let selected: Promise<ScanResult> | undefined;
		try {
			modes.configure(e.project, settings.safeRead(e.root));
			await modes.waitForBackground(scope);
			selected = modes.scan(scope, () => true);
			await new Promise<void>(resolve => setImmediate(resolve));
			slow = true;
			modes.topologyChanged(e.project.key);
			await entered.promise;
			calls[0].finish(result(calls[0].scope));
			await pending[0];
			assert.strictEqual(calls.length, 16);
			release.resolve();
			await queued.promise;
			assert.strictEqual(calls.length, 17);
			assert.deepStrictEqual(calls[16].scope, scope);
			assert.strictEqual(modes.getState(e.project).clean, true);
			calls[16].finish(result(calls[16].scope));
			assert.strictEqual((await selected).status, 'completed');
		} finally {
			sub.dispose();
			release.resolve();
			modes.dispose();
			scheduler.dispose();
			for (const call of calls) { call.finish(result(call.scope)); }
			await Promise.all([...pending, selected]);
		}
	});
	test('0049: Чужой файл не отменяет независимую проверку', async () => {
		const pending = scheduler.run({ projectRoot: e.root, mode: 'partial', files: [e.target.uri] });
		scheduler.cancelForFile(e.target.uri + '-other');
		assert.strictEqual(calls[0].token.isCancellationRequested, false);
		calls[0].finish(result(calls[0].scope));
		assert.strictEqual((await pending).status, 'completed');
	});
	test('0048: Независимые full/partial одного проекта и наблюдаемые стадии', async () => {
		const events: ScanResult[] = [];
		const subscription = scheduler.onDidChangeScanState(state => events.push(state));
		try {
			const a = scheduler.run({ projectRoot: e.root, mode: 'full' });
			const b = scheduler.run({ projectRoot: e.root, mode: 'partial', files: [e.target.uri] });
			const c = scheduler.run({ projectRoot: e.root, mode: 'partial', files: [e.target.uri + '-2'] });
			assert.strictEqual(calls.length, 3);
			assert.deepStrictEqual(events.map(scan => scan.status), ['queued', 'queued', 'queued']);
			calls[0].start();
			calls[1].start();
			assert.deepStrictEqual(e.store.query().scans.map((scan) => scan.status), ['queued', 'running', 'running']);
			assert.strictEqual(e.store.query().complete, false);
			calls[1].finish(result(calls[1].scope));
			const second = await b;
			calls[2].start();
			calls[2].finish(result(calls[2].scope));
			calls[0].finish(result(calls[0].scope));
			for (const scan of [second, ...await Promise.all([a, c])]) {
				assert.deepStrictEqual(events.filter(event => event.runId === scan.runId).map(event => event.status),
					['queued', 'running', 'completed']);
			}
		} finally { subscription.dispose(); }
	});
	test('0055: Настройки отменяют только выбранное правило активного обхода', async () => {
		rules.register(rule('test-b'));
		const scan = scheduler.run({ projectRoot: e.root, mode: 'full' });
		const a = calls[0].ruleToken('test-a'), b = calls[0].ruleToken('test-b');
		scheduler.cancelRules(e.project.key, ['test-a']);
		assert.ok(a.isCancellationRequested);
		assert.strictEqual(b.isCancellationRequested, false);
		assert.strictEqual(calls[0].token.isCancellationRequested, false);
		calls[0].finish(result(calls[0].scope));
		await scan;
	});
	test('#57: ранняя отмена правила, отмена задания и новый запуск', async () => {
		rules.register(rule('test-b'));
		const scope = { projectRoot: e.root, mode: 'full' } as const;
		const run = scheduler.run(scope);
		scheduler.cancelRules(e.project.key, ['test-a']);
		const a = calls[0].ruleToken('test-a'), b = calls[0].ruleToken('test-b');
		assert.strictEqual(calls[0].ruleToken('test-a'), a);
		assert.strictEqual(calls[0].ruleToken('test-b'), b);
		assert.ok(a.isCancellationRequested && !b.isCancellationRequested);
		scheduler.cancelProject(e.project.key);
		assert.ok(b.isCancellationRequested);
		calls[0].finish(result(scope));
		await run;
		assert.deepStrictEqual(disposed, [a, b, calls[0].token]);
		const next = scheduler.run(scope);
		const fresh = calls[1].ruleToken('test-a');
		assert.notStrictEqual(fresh, a);
		assert.ok(!fresh.isCancellationRequested);
		calls[1].finish(result(scope));
		await next;
		assert.deepStrictEqual(disposed.slice(3), [fresh, calls[1].token]);
	});
	test('0051: Отмена, dispose и поздний результат', async () => {
		let publications = 0;
		const subscription = scheduler.onDidChangeScanState(() => publications++);
		const active = scheduler.run({ projectRoot: e.root, mode: 'partial', files: [e.target.uri] });
		const other = scheduler.run({ projectRoot: e.root, mode: 'full' });
		const waiting = scheduler.run({ projectRoot: e.root, mode: 'full' });
		calls[0].start();
		calls[1].start();
		scheduler.cancelProject(e.project.key);
		calls[2].finish(result(calls[2].scope));
		assert.strictEqual((await waiting).status, 'cancelled');
		assert.ok(calls[0].token.isCancellationRequested);
		scheduler.dispose();
		const before = publications;
		calls[0].finish(result(calls[0].scope));
		calls[1].finish(result(calls[1].scope));
		await Promise.all([active, other]);
		assert.strictEqual(publications, before);
		assert.strictEqual((await scheduler.run({ projectRoot: e.root, mode: 'full' })).status, 'cancelled');
		subscription.dispose();
	});
	test('0018: изменение определения сохраняет соседнее правило в работе, очереди и debounce другого проекта', async () => {
		rules.addUserRules([rule('changed'), rule('neighbor')]);
		const ids = ['changed', 'neighbor'];
		const time = clock();
		const active = scheduler.run({ projectRoot: e.root, mode: 'full', ruleIds: ids });
		const other = scheduler.run({ projectRoot: e.root + '-another', mode: 'full', ruleIds: ids });
		const queued = scheduler.run({ projectRoot: e.root + '-queued', mode: 'full', ruleIds: ids });
		try {
			scheduler.schedule(e.root + '-deferred', undefined, ids);
			rules.updateUserRule(rule('changed'));
			scheduler.cancelRules(undefined, ['changed']);
			for (const call of calls) {
				assert.ok(call.ruleToken('changed').isCancellationRequested);
				assert.equal(call.ruleToken('neighbor').isCancellationRequested, false);
				assert.equal(call.token.isCancellationRequested, false);
			}
			time.advance(300);
			time.fire();
			calls[0].finish(result(calls[0].scope));
			calls[1].finish(result(calls[1].scope));
			await Promise.all([active, other]);
			await new Promise<void>(done => setImmediate(done));
			assert.deepEqual(calls.slice(2).map(call => call.scope.ruleIds), [ids, ['neighbor']]);
			for (const call of calls.slice(2)) { call.finish(result(call.scope)); }
			const last = await queued;
			assert.deepEqual(last.requested.ruleIds, ids);
		} finally { time.restore(); }
	});
	test('0018: обработчик отмены может добавить работу после ограничения старой очереди', async () => {
		rules.addUserRules([rule('changed'), rule('neighbor')]);
		const current = scheduler.run({ projectRoot: e.root, mode: 'full', ruleIds: ['changed'] });
		const other = e.root + '-other';
		let added: Promise<ScanResult> | undefined;
		calls[0].ruleToken('changed').onCancellationRequested(() => {
			added = scheduler.run({ projectRoot: other, mode: 'full', ruleIds: ['changed'] });
		});
		let changed = false;
		scheduler.onDidChangeScanState(event => {
			if (event.status !== 'queued' || changed) { return; }
			changed = true;
			rules.updateUserRule(rule('changed'));
			scheduler.cancelRules(undefined, ['changed']);
		});
		const queued = scheduler.run({ projectRoot: other, mode: 'full', ruleIds: ['changed', 'neighbor'] });
		assert.deepEqual(calls[2].scope.ruleIds, ['neighbor']);
		for (const call of calls) { call.finish(result(call.scope)); }
		await Promise.all([current, queued]);
		assert.deepEqual(calls[1].scope.ruleIds, ['changed']);
		assert.equal(calls[1].ruleToken('changed').isCancellationRequested, false);
		await added;
	});
	test('012-02: Инвалидация проекта завершает наблюдаемый запуск без восстановления записи Store', async () => {
		const states: ScanResult[] = [];
		const sub = scheduler.onDidChangeScanState(scan => states.push(scan));
		try {
			const run = scheduler.run({ projectRoot: e.root, mode: 'full' });
			calls[0].start();
			scheduler.cancelProject(e.project.key);
			e.store.removeProject(e.project.key);
			calls[0].finish(result(calls[0].scope));
			const scan = await run;
			assert.strictEqual(scan.status, 'cancelled');
			assert.deepStrictEqual(states.map(state => [state.runId, state.status]),
				['queued', 'running', 'cancelled'].map(status => [scan.runId, status]));
			assert.deepStrictEqual(e.store.query().scans, []);
		} finally { sub.dispose(); }
	});
	test('012-02: Отмена в queued не запускает Planner и публикует один terminal', async () => {
		const states: string[] = [];
		const sub = scheduler.onDidChangeScanState(scan => {
			states.push(scan.status);
			if (scan.status === 'queued') { scheduler.cancelProject(e.project.key); }
		});
		try {
			assert.strictEqual((await scheduler.run({ projectRoot: e.root, mode: 'full' })).status, 'cancelled');
			assert.deepStrictEqual(calls, []);
			assert.deepStrictEqual(states, ['queued', 'cancelled']);
		} finally { sub.dispose(); }
	});
});
