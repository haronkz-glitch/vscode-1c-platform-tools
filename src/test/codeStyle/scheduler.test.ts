import * as assert from 'node:assert';
import * as vscode from 'vscode';
import { ScanPlanner } from '../../features/codeStyle/core/scanPlanner';
import { ScanScheduler } from '../../features/codeStyle/core/scheduler';
import { RuleRegistry } from '../../features/codeStyle/core/ruleRegistry';
import { SourceRegistry } from '../../features/codeStyle/sources/sourceRegistry';
import { SettingsProvider } from '../../features/codeStyle/core/settings';
import { CodeStyleEngine } from '../../features/codeStyle/core/engine';
import type { ScanResult, ScanScope } from '../../features/codeStyle/core/types';
import { environment, type Environment, rule, deferred } from './helpers';
import { loadSubject } from './loadSubject';
import * as identity from '../../features/codeStyle/core/identity';
import { logger } from '../../shared/logger';
suite('Code Style: очередь', () => {
	let e: Environment;
	let scheduler: ScanScheduler;
	let Scheduler: typeof ScanScheduler;
	const timers = { setTimeout, clearTimeout, now: Date.now };
	suiteSetup(async () => {
		({ ScanScheduler: Scheduler } = await loadSubject<{ ScanScheduler: typeof ScanScheduler }>('core/scheduler.ts',
			{ vscode, '../../../shared/logger': { logger }, './identity': identity }, {
				setTimeout: (run: () => void, delay: number) => timers.setTimeout(run, delay),
				clearTimeout: (id?: NodeJS.Timeout) => timers.clearTimeout(id), Date: { now: () => timers.now() },
			}));
	});
	let rules: RuleRegistry;
	let calls: {
		scope: ScanScope;
		token: vscode.CancellationToken;
		ruleToken: (id: string) => vscode.CancellationToken;
		finish: (result: ScanResult) => void;
	}[];
	const result = (scope: ScanScope): ScanResult => ({ requested: scope, runId: 'test', projectKey: scope.projectRoot,
		actualTargets: [], pairs: [], complete: true, status: 'completed', issues: 0, errors: [] });
	setup(async () => {
		e = await environment();
		rules = new RuleRegistry();
		rules.register(rule());
		calls = [];
		class ControlledPlanner extends ScanPlanner {
			override scan(scope: ScanScope, runId: string, _sequence: number, cancellation: vscode.CancellationToken,
				ruleToken: (id: string) => vscode.CancellationToken): Promise<ScanResult> {
				const pending = deferred<ScanResult>();
				calls.push({ scope, token: cancellation, ruleToken, finish: pending.resolve });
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
	test('0046: Пустой реестр не запускает Planner', async () => {
		const empty = new RuleRegistry();
		const planner = new ScanPlanner(empty, new SourceRegistry(), new SettingsProvider(empty), new CodeStyleEngine(), e.store);
		planner.scan = async () => assert.fail('Тестовые данные');
		const queue = new ScanScheduler(planner, empty, e.store);
		try {
			assert.strictEqual((await queue.run({ projectRoot: e.root, mode: 'full' })).status, 'noApplicableRules');
		}
		finally {
			queue.dispose();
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
	test('0048: Независимый прогресс проектов и ограничение очереди', async () => {
		const a = scheduler.run({ projectRoot: e.root, mode: 'full' });
		const b = scheduler.run({ projectRoot: e.root + '-b', mode: 'full' });
		const c = scheduler.run({ projectRoot: e.root + '-c', mode: 'full' });
		assert.strictEqual(calls.length, 2);
		calls[0].finish(result(calls[0].scope));
		await a;
		await Promise.resolve();
		await Promise.resolve();
		assert.strictEqual(calls.length, 3);
		calls[1].finish(result(calls[1].scope));
		calls[2].finish(result(calls[2].scope));
		await Promise.all([b, c]);
	});
	test('0049: Чужой файл не отменяет независимую проверку', async () => {
		const pending = scheduler.run({ projectRoot: e.root, mode: 'partial', files: [e.target.uri] });
		scheduler.cancelForFile(e.target.uri + '-other');
		assert.strictEqual(calls[0].token.isCancellationRequested, false);
		calls[0].finish(result(calls[0].scope));
		assert.strictEqual((await pending).status, 'completed');
	});
	test('0048: Независимые full/partial одного проекта и наблюдаемые стадии', async () => {
		const events: string[] = [];
		const subscription = scheduler.onDidChangeScanState((state) => events.push(state.status));
		try {
			const a = scheduler.run({ projectRoot: e.root, mode: 'full' });
			const b = scheduler.run({ projectRoot: e.root, mode: 'partial', files: [e.target.uri] });
			const c = scheduler.run({ projectRoot: e.root, mode: 'partial', files: [e.target.uri + '-2'] });
			assert.strictEqual(calls.length, 2);
			assert.deepStrictEqual(e.store.query().scans.map((scan) => scan.status), ['queued', 'running', 'running']);
			assert.strictEqual(e.store.query().complete, false);
			calls[1].finish(result(calls[1].scope));
			await b;
			await Promise.resolve();
			assert.strictEqual(calls.length, 3);
			calls[2].finish(result(calls[2].scope));
			calls[0].finish(result(calls[0].scope));
			await Promise.all([a, c]);
			assert.deepStrictEqual(events.slice(0, 6), ['queued', 'running', 'queued', 'running', 'queued', 'completed']);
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
	test('0051: Отмена, dispose и поздний результат', async () => {
		let publications = 0;
		const subscription = scheduler.onDidChangeScanState(() => publications++);
		const active = scheduler.run({ projectRoot: e.root, mode: 'partial', files: [e.target.uri] });
		const other = scheduler.run({ projectRoot: e.root, mode: 'full' });
		const waiting = scheduler.run({ projectRoot: e.root, mode: 'full' });
		scheduler.cancelProject(e.project.key);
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
			assert.deepEqual(calls.slice(2).map(call => call.scope.ruleIds), [['neighbor'], ['neighbor']]);
			for (const call of calls.slice(2)) { call.finish(result(call.scope)); }
			const last = await queued;
			assert.deepEqual(last.requested.ruleIds, ids);
			assert.equal(last.complete, false);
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
		assert.deepEqual(calls[1].scope.ruleIds, ['neighbor']);
		for (const call of calls) { call.finish(result(call.scope)); }
		await Promise.all([current, queued]);
		await new Promise<void>(done => setImmediate(done));
		assert.deepEqual(calls[2].scope.ruleIds, ['changed']);
		assert.equal(calls[2].ruleToken('changed').isCancellationRequested, false);
		calls[2].finish(result(calls[2].scope));
		await added;
	});
});
