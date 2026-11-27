import * as assert from 'node:assert';
import * as vscode from 'vscode';
import { loadSubject } from './loadSubject';
import { environment, type Environment, rule, token, deferred } from './helpers';
import { ScanPlanner } from '../../features/codeStyle/core/scanPlanner';
import { RuleRegistry } from '../../features/codeStyle/core/ruleRegistry';
import { SourceRegistry } from '../../features/codeStyle/sources/sourceRegistry';
import { SettingsProvider } from '../../features/codeStyle/core/settings';
import { CodeStyleEngine } from '../../features/codeStyle/core/engine';
import { IssueStore } from '../../features/codeStyle/core/issueStore';
import * as identity from '../../features/codeStyle/core/identity';
import * as projects from '../../features/codeStyle/sources/projectSource';
import { logger } from '../../shared/logger';
import { BslSourceProvider } from '../../features/codeStyle/sources/bslSource';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
suite('Code Style: Planner', () => {
	let e: Environment;
	let rules: RuleRegistry;
	let sources: SourceRegistry;
	let planner: ScanPlanner;
	setup(async () => {
		e = await environment();
		rules = new RuleRegistry();
		rules.register(rule());
		rules.register(rule('test-b'));
		sources = new SourceRegistry();
		sources.register(new BslSourceProvider());
		const subject = await loadSubject<{
			ScanPlanner: typeof ScanPlanner;
		}>('core/scanPlanner.ts', {
			vscode, '../../../shared/logger': { logger }, './identity': identity,
			'../sources/projectSource': { ...projects, projectByExplicitRoot: async (root: string) => root === e.root ? e.project : undefined },
			'../sources/sourceRegistry': { SourceRegistry }, './ruleRegistry': { RuleRegistry }, './settings': { SettingsProvider },
			'./engine': { CodeStyleEngine }, './issueStore': { IssueStore },
		});
		planner = new subject.ScanPlanner(rules, sources, new SettingsProvider(rules), new CodeStyleEngine(), e.store);
	});
	teardown(async () => { await e.cleanup(); });
	test('0044: Ожидающая или активная точная пара другого правила не меняет полноту', async () => {
		const full = await planner.scan({ projectRoot: e.root, mode: 'full' }, 'scan-1', 1, token);
		e.store.recordScan(full);
		const targetKey = e.target.targetKey;
		for (const status of ['queued', 'running'] as const) {
			e.store.recordScan({ runId: 'scan-2', projectKey: e.project.key, status,
				requested: { projectRoot: e.root, mode: 'partial', pairs: [{ targetKey, ruleId: 'test-b' }] },
				complete: false, actualTargets: [], pairs: [], issues: 0, errors: [] });
			const a = e.store.query({ ruleId: 'test-a' });
			assert.strictEqual(a.complete, true);
			assert.deepStrictEqual(a.scans.map((scan) => scan.runId), [full.runId]);
			assert.strictEqual(e.store.query({ ruleId: 'test-b' }).complete, false);
		}
	});
	test('0044: Ошибка соседней цели не входит в сводку успешного файла', async () => {
		const broken = projects.fileUri(await e.write('Broken.bsl'));
		const ruleId = 'test-file-error';
		rules.register(rule(ruleId, { check: ({ target }) => {
			if (identity.canonicalFileUri(target.uri) === identity.canonicalFileUri(broken)) { throw new Error('broken'); }
			return [];
		} }));
		const result = await planner.scan({ projectRoot: e.root, mode: 'full', ruleIds: [ruleId] }, 'scan-1', 1, token);
		assert.strictEqual(result.status, 'partial');
		e.store.recordScan(result);
		for (const target of [{ uri: e.target.uri }, { targetKey: e.target.targetKey }]) {
			const summary = e.store.query({ ...target, ruleId });
			assert.deepStrictEqual(summary.errors, []);
			assert.strictEqual(summary.complete, true);
		}
		assert.ok(e.store.query({ uri: broken, ruleId }).errors.length);
	});
	test('0044: Проверенный watcher-ом файл имеет полную сводку в пределах вида источника', async () => {
		const scope = { mode: 'partial' as const, projectRoot: e.root, files: [e.target.uri], sourceKinds: ['bsl'] as const };
		const run = await planner.scan(scope, 'scan-1', 1, token);
		e.store.recordScan(run);
		assert.strictEqual(e.store.query({ uri: e.target.uri }).complete, true);
		assert.strictEqual(e.store.query({ projectKey: e.project.key }).complete, false);
		rules.register(rule('test-query', { sourceKinds: ['query'] }));
		const second = projects.fileUri(await e.write('Second.bsl'));
		e.store.recordScan(await planner.scan({ ...scope, files: [second] }, 'scan-2', 2, token));
		assert.strictEqual(e.store.query({ uri: second }).complete, false);
	});
	test('0044: Инвалидация скрытой фильтром current пары сохраняет неполную сводку', async () => {
		const result = await planner.scan({ projectRoot: e.root, mode: 'full' }, 'scan-1', 1, token);
		e.store.recordScan(result);
		assert.strictEqual(e.store.query({ uri: e.target.uri, status: 'current' }).complete, true);
		e.store.invalidateUri(e.target.uri);
		const stale = e.store.query({ uri: e.target.uri, status: 'current' });
		assert.deepStrictEqual(stale.pairStates, []);
		assert.strictEqual(stale.complete, false);
	});
	test('0045: Изменение постороннего inventory во время адресной проверки сохраняет её полноту', async () => {
		const ruleId = 'test-inventory';
		rules.register(rule(ruleId, { check: () => { e.store.bumpInventory(e.project.key); return []; } }));
		const result = await planner.scan({ projectRoot: e.root, mode: 'partial', files: [e.target.uri],
			ruleIds: [ruleId] }, 'scan-1', 1, token);
		assert.strictEqual(result.status, 'completed');
		assert.strictEqual(result.complete, true);
		e.store.recordScan(result);
		e.store.bumpInventory(e.project.key);
		assert.strictEqual(e.store.query({ uri: e.target.uri, ruleId }).complete, true);
	});
	test('0045: full и partial по файлу, цели и паре сохраняют запрошенную область', async () => {
		const base = { projectRoot: e.root };
		const scopes = [{ ...base, mode: 'full' as const }, { ...base, mode: 'partial' as const, files: [e.target.uri] },
			{ ...base, mode: 'partial' as const, targetKeys: [e.target.targetKey] },
			{ ...base, mode: 'partial' as const, pairs: [{ ruleId: 'test-a', targetKey: e.target.targetKey }] }];
		for (const [index, scope] of scopes.entries()) {
			const result = await planner.scan(scope, 'test-' + index, index + 1, token);
			assert.strictEqual(result.status, 'completed');
			assert.deepStrictEqual(result.actualTargets, [e.target.targetKey]);
			assert.strictEqual(result.pairs.length, index === 3 ? 1 : 2);
			assert.deepStrictEqual(result.requested, scope);
		}
		const missing = await planner.scan({ ...base, mode: 'full', ruleIds: ['missing'] }, 'missing', 5, token);
		assert.strictEqual(missing.status, 'noApplicableRules');
	});
	test('0048: Planner ограничивает параллельные цели снимком maxConcurrency', async () => {
		await e.write('Second.bsl');
		await e.write('Third.bsl');
		const gates = new Map<string, ReturnType<typeof deferred<void>>>();
		let nextStarted = deferred<void>();
		const twoStarted = deferred<void>();
		const thirdStarted = deferred<void>();
		let active = 0;
		let maximum = 0;
		const controlledRules = new RuleRegistry();
		controlledRules.register(rule('test-a', { check: async (ctx) => {
				const gate = deferred<void>();
				gates.set(ctx.target.uri, gate);
				nextStarted.resolve();
				active++;
				maximum = Math.max(maximum, active);
				if (gates.size === 2) {
					twoStarted.resolve();
				}
				if (gates.size === 3) {
					thirdStarted.resolve();
				}
				await gate.promise;
				active--;
				return [];
			} }));
		const settings = new SettingsProvider(controlledRules);
		const original = settings.read.bind(settings);
		let concurrency = 2;
		settings.safeRead = root => ({ settings: { ...original(root), maxConcurrency: concurrency } });
		const controlled = new (planner.constructor as typeof ScanPlanner)(controlledRules, sources, settings, new CodeStyleEngine(), e.store);
		const pending = controlled.scan({ projectRoot: e.root, mode: 'full' }, 'concurrency', 1, token);
		await twoStarted.promise;
		assert.strictEqual(gates.size, 2);
		concurrency = 1;
		[...gates.values()][0].resolve();
		await thirdStarted.promise;
		for (const gate of gates.values()) {
			gate.resolve();
		}
		assert.strictEqual((await pending).status, 'completed');
		assert.strictEqual(maximum, 2);
		gates.clear();
		maximum = 0;
		nextStarted = deferred<void>();
		const nextRun = controlled.scan({ projectRoot: e.root, mode: 'full' }, 'concurrency-one', 2, token);
		for (let count = 1; count <= 3; count++) {
			await nextStarted.promise;
			assert.strictEqual(gates.size, count);
			nextStarted = deferred<void>();
			[...gates.values()][count - 1].resolve();
		}
		assert.strictEqual((await nextRun).status, 'completed');
		assert.strictEqual(maximum, 1);
	});
	test('0045: Пустой partial не перечисляет проект; all-skipped возвращает noApplicableRules', async () => {
		const provider = sources.get('bsl')!;
		const enumerate = provider.enumerate.bind(provider);
		let enumerations = 0;
		provider.enumerate = (...args) => { enumerations++; return enumerate(...args); };
		const empty = await planner.scan({ projectRoot: e.root, mode: 'partial', files: [] }, 'empty', 1, token);
		assert.strictEqual(empty.complete, false);
		assert.strictEqual(enumerations, 0);
		rules.register(rule('test-skip', { supportsTarget: () => false, check: () => assert.fail('skipped') }));
		const skipped = await planner.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['test-skip'] }, 'skip', 2, token);
		assert.deepStrictEqual(skipped.pairs.map((pair) => pair.status), ['skipped']);
		assert.deepStrictEqual(skipped.actualTargets, [e.target.targetKey]);
		assert.strictEqual(skipped.status, 'noApplicableRules');
		assert.strictEqual(skipped.complete, true);
	});
	test('0048: Общий лимит целей и FIFO между full и partial одного проекта', async () => {
		for (let i = 0; i < 4; i++) { await e.write(i + '.bsl'); }
		const started = deferred<void>(), release = deferred<void>();
		const order: string[] = [];
		let active = 0, maxActive = 0;
		const controlled = new RuleRegistry();
		for (const id of ['test-full', 'test-file']) {
			controlled.register(rule(id, { check: async () => {
				active++;
				maxActive = Math.max(maxActive, active);
				order.push(id);
				if (order.length === 1) { started.resolve(); await release.promise; }
				active--;
				return [];
			} }));
		}
		const settings = new SettingsProvider(controlled);
		settings.safeRead = (root) => ({ settings: { ...settings.read(root), maxConcurrency: 1 } });
		const shared = new (planner.constructor as typeof ScanPlanner)(controlled, sources, settings, new CodeStyleEngine(), e.store);
		const full = shared.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['test-full'] }, 'full-1', 1, token);
		await started.promise;
		const partial = shared.scan({ projectRoot: e.root, mode: 'partial', files: [e.target.uri], ruleIds: ['test-file'] }, 'partial-2', 2, token);
		await new Promise<void>((done) => setImmediate(done));
		release.resolve();
		const results = await Promise.all([full, partial]);
		assert.ok(results.every((scan) => scan.complete));
		assert.strictEqual(maxActive, 1);
		assert.ok(order.indexOf('test-file') > 0 && order.indexOf('test-file') < order.lastIndexOf('test-full'));
	});
	test('0050: ошибка одного поставщика сохраняет успешные пары и непосещённые замечания', async () => {
		rules.register(rule('test-metadata', { area: 'metadata', sourceKinds: ['metadata'] }));
		const revision = new SettingsProvider(rules).read(e.root).rules['test-metadata'].revision;
		e.store.setRuleRevisions(e.project.key, { 'test-metadata': revision });
		const target = { ...e.target, sourceKind: 'metadata' as const, targetKey: 'unvisited',
			uri: projects.fileUri(await e.write('Unvisited.xml')) };
		const ticket = e.store.ticket({ ...await e.ticket(), ruleId: 'test-metadata', target,
			settingsRevision: revision, sourceVersion: await persistedVersion(target.uri) });
		assert.ok(await e.store.commit(ticket, [{ ...e.issue('old', 'test-metadata'), targetKey: target.targetKey }]));
		let unsupportedSourceKeys: string[] = [];
		sources.register({ kind: 'metadata', enumerate: async () => ({ targets: [], complete: false, revision: '',
			unsupportedSourceKeys, errors: [{ code: 'runtime', message: 'Ошибка внешнего источника' }] }),
			read: async () => assert.fail('Нет целей') });
		const result = await planner.scan({ projectRoot: e.root, mode: 'full' }, 'partial', 1, token);
		assert.strictEqual(result.complete, false);
		assert.ok(['partial', 'error', 'unsupported'].includes(result.status));
		assert.ok(result.pairs.filter(p => p.status === 'completed').length >= 2);
		assert.ok(result.errors.some(error => error.code === 'runtime'));
		assert.deepStrictEqual(e.store.getIssues({ targetKey: target.targetKey }).map((issue) => issue.id), ['old']);
		unsupportedSourceKeys = [target.sourceKey];
		await planner.scan({ projectRoot: e.root, mode: 'full' }, 'unsupported', 2, token);
		assert.deepStrictEqual(e.store.getPairStates({ targetKey: target.targetKey }), []);
	});
	test('0054: Ошибка настроек одного правила сохраняет независимые проверки и учитывает scope', async () => {
		const settings = new SettingsProvider(rules);
		const effective = settings.read(e.root);
		settings.safeRead = () => ({ settings: { ...effective, rules: { 'test-b': effective.rules['test-b'] } },
			ruleErrors: { 'test-a': 'Некорректное значение опции' } });
		const controlled = new (planner.constructor as typeof ScanPlanner)(rules, sources, settings, new CodeStyleEngine(), e.store);
		const all = await controlled.scan({ projectRoot: e.root, mode: 'full' }, 'settings-1', 1, token);
		assert.strictEqual(all.status, 'partial');
		assert.deepStrictEqual(all.errors.map((error) => [error.ruleId, error.code]), [['test-a', 'invalidSettings']]);
		assert.deepStrictEqual(all.pairs.map((pair) => [pair.ruleId, pair.status]), [['test-b', 'completed']]);
		e.store.recordScan(all);
		assert.strictEqual(e.store.query({ projectKey: e.project.key }).complete, false);
		assert.strictEqual(e.store.query({ projectKey: e.project.key, ruleId: 'test-b' }).complete, true);
		const onlyB = await controlled.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['test-b'] }, 'settings-2', 2, token);
		assert.strictEqual(onlyB.status, 'completed');
	});
});
