import * as assert from 'node:assert';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import fs, { unlink, writeFile } from 'node:fs/promises';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { loadSubject } from './loadSubject';
import { environment, type Environment, rule, token, deferred } from './helpers';
import { ScanPlanner } from '../../features/codeStyle/core/scanPlanner';
import { ScanScheduler } from '../../features/codeStyle/core/scheduler';
import * as scanWorkQueue from '../../features/codeStyle/core/scanWorkQueue';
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
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import type { ScanResult, ScanScope, SourceInventory, SourceKind, TargetDescriptor } from '../../features/codeStyle/core/types';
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
			'./scanWorkQueue': scanWorkQueue,
		});
		planner = new subject.ScanPlanner(rules, sources, new SettingsProvider(rules), new CodeStyleEngine(), e.store);
	});
	teardown(async () => { planner.dispose(); await e.cleanup(); });

	function configuredPlanner(maxConcurrency: number, engine = new CodeStyleEngine()): ScanPlanner {
		const settings = new SettingsProvider(rules);
		settings.safeRead = root => ({ settings: { ...settings.read(root), maxConcurrency } });
		return new (planner.constructor as typeof ScanPlanner)(rules, sources, settings, engine, e.store);
	}

	async function workerRule(id: string, body: string, prefetch?: readonly ('target' | 'configuration')[]) {
		const definition = rule(id, { prefetch, check: () => assert.fail('Проверка должна выполняться в Worker') });
		const script = `module.exports = {apiVersion: 1, rule: {...${JSON.stringify(definition)},
			async check(ctx) { ${body} }
		}};`;
		const path = await e.write(id + '.cjs', script);
		rules.addUserRules([definition], new Map([[id, {
			kind: 'module', path, fingerprint: createHash('sha256').update(script).digest('hex'),
		}]]));
		return path;
	}
	function workerPlanner(maxConcurrency?: number) {
		const pool = new WorkerPool(fixturePath('../../../out/codeStyle/worker.js'), 1);
		const settings = new SettingsProvider(rules);
		if (maxConcurrency !== undefined) { settings.safeRead = root => ({ settings: { ...settings.read(root), maxConcurrency } }); }
		const subject = new (planner.constructor as typeof ScanPlanner)(rules, sources, settings, new CodeStyleEngine(), e.store, pool);
		const scan = (ruleIds: string[], forRule = (_id: string) => token) => subject.scan(
			{ projectRoot: e.root, files: [e.target.uri], mode: 'partial', ruleIds }, 'worker', 1, token, forRule);
		return { scan, pool, dispose: () => { subject.dispose(); return pool.dispose(); } };
	}
	test('ID-013-08-0020: предикаты и отмена дают полный пакет вместе с одной worker-парой', async () => {
		rules.addUserRules([
			rule('skip', { prefetch: ['target'], supportsTarget: () => false }),
			rule('broken', { prefetch: ['target'], supportsTarget: () => { throw Error('predicate'); } }),
			rule('stopped', { prefetch: ['target'] }),
		]);
		let reads = 0;
		sources.get('bsl')!.read = async () => { reads++; throw Error('unexpected read'); };
		await workerRule('worker', "if (!require('node:worker_threads').threadId) throw Error('host'); return [];");
		const subject = workerPlanner(), stopped = new vscode.CancellationTokenSource();
		stopped.cancel();
		try {
			const result = await subject.scan(['skip', 'broken', 'stopped', 'worker'], id => id === 'stopped' ? stopped.token : token);
			assert.deepStrictEqual(result.pairs.map(p => [p.ruleId, p.status]), [
				['broken', 'error'], ['skip', 'skipped'], ['stopped', 'cancelled'], ['worker', 'completed'],
			], JSON.stringify(result.errors));
			assert.ok(result.errors.some(e => e.code === 'supportsTargetFailed'));
			assert.strictEqual(reads, 0);
		} finally { stopped.dispose(); await subject.dispose(); }
	});
	test('ID-013-06-0003: адресная отмена на ленивом чтении сохраняет снимок соседнего правила', async () => {
		for (const id of ['reader-a', 'reader-b']) { await workerRule(id, 'await ctx.read(); return [];'); }
		sources.get('bsl')!.read = async () => assert.fail('Ожидалось чтение в Worker');
		const reading = deferred<void>(), resume = deferred<void>();
		const original = vscode.workspace.decode;
		const decode = mock.method(vscode.workspace, 'decode', async (...args: Parameters<typeof original>) => {
			reading.resolve();
			await resume.promise;
			return original(...args);
		});
		const subject = workerPlanner(1), cancel = new vscode.CancellationTokenSource();
		const scan = subject.scan(['reader-a', 'reader-b'], id => id === 'reader-a' ? cancel.token : token);
		try {
			await Promise.race([reading.promise, scan.then(result => assert.fail(JSON.stringify(result.errors)))]);
			cancel.cancel(); resume.resolve();
			const result = await scan;
			assert.deepStrictEqual(result.pairs.map(p => [p.ruleId, p.status]), [['reader-a', 'cancelled'], ['reader-b', 'completed']]);
			assert.strictEqual(decode.mock.callCount(), 1);
		} finally { resume.resolve(); cancel.dispose(); decode.mock.restore(); await subject.dispose(); }
	});
	test('Отмена единственного host-правила во время prefetch оставляет соседнюю проверку в Worker', async () => {
		rules.addUserRules([rule('host-rule')]);
		await workerRule('worker-rule', "if (!require('node:worker_threads').threadId) throw Error('host'); return [];", ['target']);
		const provider = sources.get('bsl')!, read = provider.read.bind(provider);
		const entered = deferred<void>(), resume = deferred<void>(), cancel = new vscode.CancellationTokenSource();
		provider.read = async (...args) => { entered.resolve(); await resume.promise; return read(...args); };
		const subject = workerPlanner();
		try {
			const scan = subject.scan(['host-rule', 'worker-rule'], id => id === 'host-rule' ? cancel.token : token);
			await Promise.race([entered.promise, scan.then(result => assert.fail(JSON.stringify(result.errors)))]);
			cancel.cancel();
			resume.resolve();
			assert.deepStrictEqual((await scan).pairs.map(p => [p.ruleId, p.status]),
				[['host-rule', 'cancelled'], ['worker-rule', 'completed']]);
		} finally { resume.resolve(); cancel.dispose(); await subject.dispose(); }
	});
	test('Произвольное исключение одного скрипта сохраняет результат соседнего правила', async () => {
		await workerRule('broken', 'throw Object.create(null);');
		await workerRule('neighbor', 'return [];');
		const subject = workerPlanner();
		try {
			const result = await subject.scan(['broken', 'neighbor']);
			assert.deepStrictEqual(result.pairs.map(p => [p.ruleId, p.status, p.error?.code]),
				[['broken', 'error', 'ruleCheckFailed'], ['neighbor', 'completed', undefined]]);
		} finally { await subject.dispose(); }
	});
	test('ID-013-03-0009: ошибка prefetch влияет только на правило, запросившее снимок', async () => {
		await workerRule('descriptor', 'return [];', ['target']);
		await workerRule('reader', 'await ctx.read(); return [];');
		sources.get('bsl')!.read = async () => assert.fail('Ожидалось чтение в Worker');
		const decode = mock.method(vscode.workspace, 'decode', async () => { throw new Error('decode failed'); });
		const subject = workerPlanner();
		try {
			const result = await subject.scan(['descriptor', 'reader']);
			assert.deepStrictEqual(result.pairs.map(p => [p.ruleId, p.status]), [['descriptor', 'completed'], ['reader', 'error']],
				JSON.stringify(result.errors));
			assert.strictEqual(decode.mock.callCount(), 1);
		} finally { decode.mock.restore(); await subject.dispose(); }
	});
	test('ID-013-08-0020: кеш связанного файла сохраняет исходное поколение для каждого потребителя', async () => {
		await writeFile(vscode.Uri.parse(e.target.uri).fsPath, '\uFEFFПроцедура Тест()\nКонецПроцедуры');
		const uri = projects.fileUri(await e.write('Related.xml', '<object/>'));
		const other = projects.fileUri(await e.write('Other.xml', '<other/>'));
		const location = { uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } };
		for (const id of ['reader-a', 'reader-b']) {
			await workerRule(id, `await ctx.readRelated(ctx.target.uri); await ctx.readRelated(${JSON.stringify(uri)}); return [];`);
		}
		for (const [id, file] of [['location-a', uri], ['location-b', other]]) {
			await workerRule(id, `await ctx.read(); return [{message: "Location", location: ${JSON.stringify({ ...location, uri: file })}}];`);
		}
		await workerRule('independent', 'return [];');
		const commit = e.store.commitTarget.bind(e.store), subject = workerPlanner();
		e.store.commitTarget = async entries => {
			assert.strictEqual(entries.length, 5);
			for (const { ticket } of entries) {
				const source = ticket.ruleId === 'location-b' ? other : uri;
				const expected = ticket.ruleId === 'independent' ? [] : [[identity.canonicalFileUri(source), 0]];
				assert.deepStrictEqual(ticket.dependencies.map(d => [d.uri, d.generation]), expected);
			}
			await writeFile(vscode.Uri.parse(uri).fsPath, '<changed/>');
			e.store.invalidateUri(uri);
			return commit(entries);
		};
		try {
			const result = await subject.scan(['reader-a', 'reader-b', 'location-a', 'location-b', 'independent']);
			assert.deepStrictEqual(result.pairs.map(p => [p.ruleId, p.status]), [
				['independent', 'completed'], ['location-a', 'stale'], ['location-b', 'completed'], ['reader-a', 'stale'], ['reader-b', 'stale'],
			], JSON.stringify(result.errors));
		} finally { await subject.dispose(); }
	});
	for (const removed of [false, true]) {
		test('Файл ' + (removed ? 'удалён' : 'изменён') + ' между enumerate и прямым чтением', async () => {
			await workerRule('reader', 'await ctx.read(); return [];', ['target']);
			await workerRule('descriptor', 'return [];');
			const provider = sources.get('bsl')!;
			const enumerate = provider.enumerate.bind(provider);
			provider.enumerate = async (...args) => {
				const inventory = await enumerate(...args);
				const file = vscode.Uri.parse(e.target.uri).fsPath;
				if (removed) { await unlink(file); }
				else { await writeFile(file, '\uFEFFИзменившийся BSL-модуль'); }
				return inventory;
			};
			const subject = workerPlanner();
			const execute = mock.method(subject.pool, 'execute');
			try {
				const result = await subject.scan(['reader', 'descriptor']);
				assert.strictEqual(execute.mock.callCount(), 1);
				const [call] = execute.mock.calls;
				const task = call.arguments[0];
				assert.ok(task.bslInput);
				assert.strictEqual(task.sourceVersion, e.target.sourceVersion);
				assert.strictEqual((await call.result)?.bslRead?.state, removed ? 'failed' : 'read');
				assert.deepStrictEqual(result.pairs.map(pair => pair.status), ['stale', 'stale']);
			} finally { execute.mock.restore(); await subject.dispose(); }
		});
	}
	test('Dirty во время финального stat отклоняет пакет с прочитанным Worker-снимком', async () => {
		const uri = vscode.Uri.parse(e.target.uri);
		await writeFile(uri.fsPath, '\uFEFFПерем Тест;');
		const document = await vscode.workspace.openTextDocument(uri);
		await workerRule('reader', 'await ctx.read(); return [];', ['target']);
		const checking = new AsyncLocalStorage<boolean>();
		const commit = e.store.commitTarget.bind(e.store);
		e.store.commitTarget = entries => {
			assert.strictEqual(entries[0].status, 'completed');
			return checking.run(true, () => commit(entries));
		};
		const entered = deferred<void>(), release = deferred<void>(), fileKey = identity.keyOfPath(uri.fsPath);
		const stat = mock.method(fs, 'stat', new Proxy(fs.stat, { apply(method, receiver, args) {
			if (checking.getStore() && typeof args[0] === 'string' && identity.keyOfPath(args[0]) === fileKey) {
				entered.resolve();
				return release.promise.then(() => Reflect.apply(method, receiver, args));
			}
			return Reflect.apply(method, receiver, args);
		} }));
		const subject = workerPlanner();
		const scan = subject.scan(['reader']);
		try {
			await Promise.race([entered.promise, scan.then(result => assert.fail(JSON.stringify(result.errors)))]);
			const edit = new vscode.WorkspaceEdit();
			edit.insert(uri, new vscode.Position(0, 0), '// unsaved');
			assert.ok(await vscode.workspace.applyEdit(edit));
			release.resolve();
			assert.deepStrictEqual((await scan).pairs.map(pair => pair.status), ['stale']);
			assert.deepStrictEqual(e.store.getPairStates(), []);
		} finally {
			release.resolve();
			await Promise.allSettled([scan]);
			stat.mock.restore();
			if (document.isDirty) { await document.save(); }
			await subject.dispose();
		}
	});
	test('ID-013-04-0006: изменившийся модуль получает ошибку, соседнее правило продолжает работу', async () => {
		const path = await workerRule('changed', 'return [];');
		await workerRule('neighbor', 'return [];');
		await writeFile(path, 'throw Error("Changed content must never run");');
		const subject = workerPlanner();
		try {
			const result = await subject.scan(['changed', 'neighbor']);
			assert.deepStrictEqual(result.pairs.map(p => [p.ruleId, p.status]), [['changed', 'error'], ['neighbor', 'completed']]);
			assert.deepStrictEqual(result.errors.map(e => e.code), ['userRuleVersionMismatch']);
		} finally { await subject.dispose(); }
	});
	async function metadataTarget(name = 'Test.xml'): Promise<TargetDescriptor> {
		const file = await e.write(name, '<object/>');
		return { ...e.target, sourceKind: 'metadata', uri: projects.fileUri(file),
			targetKey: identity.targetKeyOf({ key: e.target.sourceKey }, 'metadata', file) };
	}
	const inventory = (targets: readonly TargetDescriptor[]): SourceInventory => ({
		targets, complete: true, revision: 'fixture', errors: [],
	});
	const issueRule = (kind: SourceKind) => rule('issue-' + kind, { sourceKinds: [kind],
		check: ({ target }) => [{ message: kind, location: { ...e.issue().location, uri: target.uri } }],
	});
	function registerMetadata(enumerate: () => Promise<SourceInventory>): void {
		rules.register(issueRule('metadata'));
		sources.register({ kind: 'metadata', enumerate, read: async () => assert.fail('Правило не читает содержимое XML') });
	}

	test('ID-013-06-0004: адресная отмена при приёме metadata-пары сохраняет соседа', async () => {
		const xml = await metadataTarget(), cancelled = new vscode.CancellationTokenSource();
		registerMetadata(async () => inventory([xml]));
		rules.register(rule('second', { sourceKinds: ['metadata'] }));
		const commit = e.store.commit.bind(e.store);
		e.store.commit = (...args) => {
			if (args[0].ruleId === 'issue-metadata') { cancelled.cancel(); }
			return commit(...args);
		};
		try {
			const scan = await planner.scan({ projectRoot: e.root, mode: 'full', sourceKinds: ['metadata'] },
				'cancel-commit', 1, token, id => id === 'issue-metadata' ? cancelled.token : token);
			assert.deepStrictEqual(scan.pairs.map(p => [p.ruleId, p.status]), [['issue-metadata', 'cancelled'], ['second', 'completed']]);
			assert.deepStrictEqual(e.store.getIssues({ ruleId: 'issue-metadata' }), []);
		} finally { cancelled.dispose(); }
	});

	for (const heldKind of ['bsl', 'metadata'] as const) {
		test('ID-012-06-0003: результат другого вида принят до конца перечисления ' + heldKind, async () => {
			const metadata = await metadataTarget();
			const started = deferred<void>(), release = deferred<void>(), committed = deferred<void>();
			const held = async () => { started.resolve(); await release.promise; };
			registerMetadata(async () => {
				if (heldKind === 'metadata') { await held(); }
				return inventory([metadata]);
			});
			rules.register(issueRule('bsl'));
			const provider = sources.get('bsl')!;
			const enumerate = provider.enumerate.bind(provider);
			provider.enumerate = async (...args) => {
				if (heldKind === 'bsl') { await held(); }
				return enumerate(...args);
			};
			const readyKind = heldKind === 'bsl' ? 'metadata' : 'bsl';
			const subscription = e.store.onDidChange(event => {
				if (event.reason === 'commit' && event.ruleIds.includes('issue-' + readyKind)) { committed.resolve(); }
			});
			const subject = configuredPlanner(2);
			const run = subject.scan({ projectRoot: e.root, mode: 'full' }, 'independent', 1, token);
			try {
				await started.promise;
				await committed.promise;
				assert.equal(e.store.getIssues({ ruleId: 'issue-' + readyKind, status: 'current' }).length, 1);
				assert.equal(e.store.getIssues({ ruleId: 'issue-' + heldKind, status: 'current' }).length, 0);
				release.resolve();
				const result = await run;
				assert.equal(result.complete, true, JSON.stringify(result.errors));
				assert.deepEqual(result.sourceCompleteness, { bsl: true, metadata: true });
				assert.equal(result.issues, 2);
			} finally { release.resolve(); await run; subscription.dispose(); subject.dispose(); }
		});
	}
	test('ID-012-06-0003: исключение перечисления сохраняет результат соседнего вида', async () => {
		rules.register(issueRule('bsl'));
		const dependency = projects.fileUri(await e.write('Related.xml', '<object/>'));
		rules.register(rule('both-kinds', { sourceKinds: ['bsl', 'metadata'], check: async context => {
			await context.readRelated(dependency);
			return [];
		} }));
		registerMetadata(async () => { throw new Error('enumeration failed'); });
		const scan = await planner.scan({ projectRoot: e.root, mode: 'full' }, 'failed-enumerate', 1, token);
		assert.equal(scan.status, 'partial');
		assert.deepEqual(scan.sourceCompleteness, { bsl: true, metadata: false });
		assert.deepEqual(scan.errors.map(error => [error.code, error.sourceKind]), [['sourceEnumerateFailed', 'metadata']]);
		assert.deepEqual(scan.actualTargets, [e.target.targetKey]);
		assert.equal(e.store.getIssues({ ruleId: 'issue-bsl', status: 'current' }).length, 1);
		e.store.recordScan(scan);
		for (const filter of [{ uri: e.target.uri }, { targetKey: e.target.targetKey }, { uri: e.target.uri, ruleId: 'both-kinds' }]) {
			const summary = e.store.query(filter);
			assert.deepEqual(summary.errors, []);
			assert.equal(summary.complete, true);
		}
		for (const filter of [{}, { uri: dependency }, { uri: dependency + '.unknown' }, { ruleId: 'both-kinds' }]) {
			const summary = e.store.query(filter);
			assert.deepEqual(summary.errors.map(error => error.code), ['sourceEnumerateFailed']);
			assert.equal(summary.complete, false);
		}
	});
	for (const directKind of ['bsl', 'metadata'] as const) {
		test('ID-012-06-0007: сводка прямой цели с зависимыми парами того же и другого вида — ' + directKind, async () => {
			const secondBsl = projects.fileUri(await e.write('Second.bsl'));
			const mainXml = await metadataTarget(), secondXml = await metadataTarget('Second.xml');
			registerMetadata(async () => inventory([mainXml, secondXml]));
			const main = identity.canonicalFileUri(directKind === 'bsl' ? e.target.uri : mainXml.uri);
			const second = identity.canonicalFileUri(directKind === 'bsl' ? secondBsl : secondXml.uri);
			rules.register(rule('read-neighbor', { sourceKinds: ['bsl', 'metadata'], check: async ({ target, readRelated }) => {
				if (target.sourceKind !== directKind) { await readRelated(second); }
				else if (identity.canonicalFileUri(target.uri) === second) { await readRelated(main); }
				return [];
			} }));
			const scope = { projectRoot: e.root, mode: 'full' } as const;
			const seed = await planner.scan(scope, 'scan-1', 1, token);
			assert.ok(seed.complete, JSON.stringify(seed.errors));
			e.store.recordScan(seed);
			const otherKind = directKind === 'bsl' ? 'metadata' : 'bsl';
			sources.get(otherKind)!.enumerate = async () => { throw new Error('inventory unavailable'); };
			const scan = await planner.scan(scope, 'scan-2', 2, token);
			e.store.recordScan(scan);
			const direct = e.store.query({ uri: main });
			assert.ok(direct.pairStates.some(state => state.uri === main));
			assert.ok(direct.pairStates.some(state => state.uri === second));
			assert.deepEqual(direct.errors, []);
			assert.ok(direct.complete);
			const mixed = e.store.query({ uri: second });
			assert.deepEqual(mixed.errors.map(error => error.sourceKind), [otherKind]);
			assert.equal(mixed.complete, false);
		});
	}
	test('ID-012-06-0004: обе очереди публикуют результаты до исчерпания соседней', async () => {
		const bslCount = 12, metadataCount = 4;
		await Promise.all(Array.from({ length: bslCount - 1 }, (_, i) => e.write('Module-' + i + '.bsl')));
		const metadata = await Promise.all(Array.from({ length: metadataCount }, (_, i) => metadataTarget('Object-' + i + '.xml')));
		registerMetadata(async () => inventory(metadata));
		rules.register(issueRule('bsl'));
		const subject = configuredPlanner(1);
		const published: string[] = [];
		const sub = e.store.onDidChange(event => {
			if (event.reason === 'commit') { published.push(...event.ruleIds); }
		});
		try {
			const run = await subject.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['issue-bsl', 'issue-metadata'] },
				'mixed-backlogs', 1, token);
			assert.equal(run.status, 'completed', JSON.stringify(run.errors));
			assert.equal(run.issues, bslCount + metadataCount);
			assert.equal(published.filter(id => id === 'issue-bsl').length, bslCount);
			assert.equal(published.filter(id => id === 'issue-metadata').length, metadataCount);
			assert.ok(published.indexOf('issue-bsl') < published.lastIndexOf('issue-metadata'));
			assert.ok(published.indexOf('issue-metadata') < published.lastIndexOf('issue-bsl'));
		} finally { sub.dispose(); subject.dispose(); }
	});
	test('ID-012-06-0005: два незавершённых BSL-запуска уступают метаданным освободившийся слот', async () => {
		await e.write('Second.bsl');
		const metadata = await metadataTarget();
		registerMetadata(async () => inventory([metadata]));
		const entered = deferred<void>();
		const gates = Array.from({ length: 4 }, () => deferred<void>());
		let active = 0;
		for (const id of ['hold-one', 'hold-two']) {
			rules.register(rule(id, { check: async () => {
				const gate = gates[active++];
				if (active === gates.length) { entered.resolve(); }
				await gate.promise;
				return [];
			} }));
		}
		const scheduler = new ScanScheduler(configuredPlanner(4), rules, e.store);
		const terminals: ScanResult[] = [];
		const sub = scheduler.onDidChangeScanState(scan => {
			if (scan.status !== 'queued' && scan.status !== 'running') { terminals.push(scan); }
		});
		const scope = { projectRoot: e.root, mode: 'full' } as const;
		const pending = ['hold-one', 'hold-two'].map(id => scheduler.run({ ...scope, ruleIds: [id] }));
		try {
			await entered.promise;
			const metaRun = scheduler.run({ ...scope, sourceKinds: ['metadata'] });
			pending.push(metaRun);
			gates[0].resolve();
			const scan = await metaRun;
			assert.equal(scan.status, 'completed', JSON.stringify(scan.errors));
			assert.deepEqual(terminals.map(x => x.runId), [scan.runId]);
			assert.equal(e.store.getIssues({ ruleId: 'issue-metadata', status: 'current' }).length, 1);
		} finally {
			gates.forEach(gate => gate.resolve());
			await Promise.all(pending);
			sub.dispose();
			scheduler.dispose();
		}
	});
	test('ID-012-06-0006: число операций в очереди ограничено потребителями, быстрые цели уступают цикл событий', async () => {
		const targets = Array.from({ length: 1000 }, (_, i) => ({ ...e.target, targetKey: e.target.targetKey + '-' + i }));
		sources.get('bsl')!.enumerate = async () => inventory(targets);
		const engine = new CodeStyleEngine();
		let checks = 0, checksAtYield = -1;
		const yielded = deferred<void>();
		engine.checkTarget = async (_project, target, _provider, rules) => {
			if (++checks === 1) { setImmediate(() => { checksAtYield = checks; yielded.resolve(); }); }
			return { pairs: rules.map(rule => ({ target, ruleId: rule.id, status: 'skipped', sourceVersion: '', dependencies: [], issues: [] })),
				sourceVersion: '' };
		};
		const original = scanWorkQueue.ScanWorkQueue.prototype.run;
		let inFlight = 0, peak = 0;
		scanWorkQueue.ScanWorkQueue.prototype.run = function<T>(runId: string, kind: SourceKind, limit: number,
			cancel: vscode.CancellationToken, callback: () => Promise<T>): Promise<T> {
			peak = Math.max(peak, ++inFlight);
			return original.bind(this)<T>(runId, kind, limit, cancel, callback).finally(() => { inFlight--; });
		};
		const subject = configuredPlanner(8, engine);
		try {
			const scan = await subject.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['test-a'] }, 'bounded', 1, token);
			await yielded.promise;
			assert.equal(scan.pairs.length, targets.length);
			assert.equal(peak, 8);
			assert.equal(inFlight, 0);
			assert.equal(checksAtYield, 8);
		} finally {
			scanWorkQueue.ScanWorkQueue.prototype.run = original;
			subject.dispose();
		}
	});
	test('ID-012-06-0007: точные пары и sourceKeys не расширяют запрошенные цели и правила', async () => {
		const secondUri = projects.fileUri(await e.write('Second.bsl'));
		const { targets: [second] } = await sources.get('bsl')!.enumerate(e.project, { files: [secondUri] }, token);
		const requested: ScanScope = { projectRoot: e.root, mode: 'partial', sourceKeys: [e.target.sourceKey], sourceKinds: ['bsl'],
			pairs: [{ ruleId: 'test-a', targetKey: e.target.targetKey }, { ruleId: 'test-b', targetKey: second.targetKey }] };
		const scan = await planner.scan(requested, 'pairs-with-source', 1, token);
		assert.ok(scan.complete);
		assert.deepEqual(scan.pairs.map(({ ruleId, targetKey }) => [ruleId, targetKey]).sort(),
			[['test-a', e.target.targetKey], ['test-b', second.targetKey]]);
		const unknown = await planner.scan({ ...requested, sourceKeys: ['unknown-source'] }, 'unknown-source', 2, token);
		assert.equal(unknown.status, 'unsupported');
		assert.equal(unknown.errors[0]?.code, 'unknownSource');
		assert.deepEqual(unknown.actualTargets, []);
	});
	test('ID-012-06-0007: полный inventory очищает только свой вид при ошибке соседнего', async () => {
		const metadata = await metadataTarget();
		registerMetadata(async () => inventory([metadata]));
		rules.register(issueRule('bsl'));
		const scope = { projectRoot: e.root, mode: 'full' } as const;
		assert.equal((await planner.scan(scope, 'seed-both', 1, token)).issues, 2);
		sources.get('bsl')!.enumerate = async () => { throw new Error('inventory unavailable'); };
		sources.get('metadata')!.enumerate = async () => inventory([]);
		const scan = await planner.scan(scope, 'clean-metadata', 2, token);
		assert.equal(scan.complete, false);
		assert.deepEqual(scan.sourceCompleteness, { bsl: false, metadata: true });
		assert.equal(e.store.getIssues({ ruleId: 'issue-metadata', status: 'current' }).length, 0);
		assert.equal(e.store.getIssues({ ruleId: 'issue-bsl', status: 'current' }).length, 1);
	});
	test('ID-012-06-0016: два debounce-плана обрабатывают собственные файлы, noApplicableRules обходит занятый слот', async () => {
		const files = await Promise.all(['First.bsl', 'Second.bsl'].map(async file => projects.fileUri(await e.write(file))));
		const entered = deferred<void>(), hold = deferred<void>();
		rules.register(rule('hold-slot', { check: async () => { entered.resolve(); await hold.promise; return []; } }));
		const scheduler = new ScanScheduler(configuredPlanner(1), rules, e.store);
		const statuses = new Map<string, ScanResult['status'][]>();
		const reserved = files.map(() => deferred<void>());
		const finished = files.map(() => deferred<ScanResult>());
		const sub = scheduler.onDidChangeScanState(scan => {
			const states = statuses.get(scan.runId) ?? [];
			states.push(scan.status);
			statuses.set(scan.runId, states);
			if (!scan.requested.ruleIds?.includes('test-a')) { return; }
			const index = files.indexOf(scan.requested.files?.[0] ?? '');
			if (index < 0) { return; }
			if (scan.status === 'queued') { reserved[index].resolve(); }
			else if (scan.status !== 'running') { finished[index].resolve(scan); }
		});
		const active = scheduler.run({ projectRoot: e.root, mode: 'partial', files: [e.target.uri], ruleIds: ['hold-slot'] });
		try {
			await entered.promise;
			scheduler.schedule(e.root, files[0], ['test-a']);
			await reserved[0].promise;
			scheduler.schedule(e.root, files[1], ['test-a']);
			await reserved[1].promise;
			const empty = await scheduler.run({ projectRoot: e.root, mode: 'full', ruleIds: ['absent'] });
			assert.deepEqual(statuses.get(empty.runId), ['queued', 'noApplicableRules']);
			hold.resolve();
			const scans = await Promise.all(finished.map(pending => pending.promise));
			assert.equal(new Set(scans.map(scan => scan.runId)).size, 2);
			for (const [index, scan] of scans.entries()) {
				assert.deepEqual(scan.requested.files, [files[index]]);
				assert.equal(scan.complete, true);
				assert.equal(scan.pairs.length, 1);
				assert.deepEqual(statuses.get(scan.runId), ['queued', 'running', 'completed']);
				assert.equal(e.store.getPairStates({ uri: files[index], ruleId: 'test-a' }).length, 1);
			}
		} finally {
			hold.resolve();
			sub.dispose();
			scheduler.dispose();
			await active;
		}
	});
	test('ID-012-06-0016: ошибка приёма цели ждёт соседний маршрут и запрещает очистку неполного вида', async () => {
		const metadata = await metadataTarget();
		const entered = deferred<void>(), release = deferred<void>(), failed = deferred<void>();
		registerMetadata(async () => { entered.resolve(); await release.promise; return inventory([metadata]); });
		const commit = e.store.commitTarget.bind(e.store);
		e.store.commitTarget = async () => { failed.resolve(); throw new Error('commit failed'); };
		const reconcile = e.store.reconcileFull.bind(e.store);
		const reconciled: SourceKind[] = [];
		e.store.reconcileFull = input => { reconciled.push(...input.kinds); return reconcile(input); };
		const subject = configuredPlanner(2);
		let terminal = false;
		const run = subject.scan({ projectRoot: e.root, mode: 'full' }, 'route-error', 1, token)
			.then(result => { terminal = true; return result; });
		try {
			await Promise.all([entered.promise, failed.promise]);
			await new Promise<void>(done => setImmediate(done));
			assert.equal(terminal, false);
			assert.deepEqual(reconciled, []);
			release.resolve();
			const scan = await run;
			assert.equal(scan.status, 'partial');
			assert.deepEqual(scan.sourceCompleteness, { bsl: false, metadata: true });
			assert.deepEqual(reconciled, ['metadata']);
			assert.deepEqual(scan.actualTargets, [metadata.targetKey]);
			assert.ok(scan.errors.some(error => error.code === 'targetCheckFailed' && error.sourceKind === 'bsl' &&
				error.targetKey === e.target.targetKey));
		} finally {
			release.resolve();
			await run;
			e.store.reconcileFull = reconcile;
			e.store.commitTarget = commit;
			subject.dispose();
		}
	});
	test('ID-012-06-0016: общая отмена ожидает активные операции, поздний пакет не принимается', async () => {
		await e.write('Second.bsl');
		const metadata = await metadataTarget();
		const meta = deferred<void>(), bsl = deferred<void>(), releaseMeta = deferred<void>(), releaseBsl = deferred<void>();
		registerMetadata(async () => { meta.resolve(); await releaseMeta.promise; return inventory([metadata]); });
		let checked = 0;
		rules.register(rule('cancel-bsl', { check: async ({ target }) => {
			checked++;
			bsl.resolve();
			await releaseBsl.promise;
			return [{ message: 'late', location: { ...e.issue().location, uri: target.uri } }];
		} }));
		const source = new vscode.CancellationTokenSource();
		const subject = configuredPlanner(2);
		let terminal = false;
		const run = subject.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['cancel-bsl', 'issue-metadata'] },
			'cancel-route', 1, source.token).then(scan => { terminal = true; return scan; });
		try {
			await Promise.all([meta.promise, bsl.promise]);
			source.cancel();
			releaseBsl.resolve();
			await new Promise<void>(done => setImmediate(done));
			assert.equal(terminal, false);
			releaseMeta.resolve();
			const scan = await run;
			assert.equal(scan.status, 'cancelled');
			assert.equal(scan.complete, false);
			assert.equal(checked, 1);
			assert.ok(scan.errors.every(error => error.code !== 'sourceEnumerateFailed'));
			assert.deepEqual(e.store.getIssues({ status: 'current' }), []);
		} finally {
			source.cancel();
			releaseBsl.resolve();
			releaseMeta.resolve();
			await run;
			source.dispose();
			subject.dispose();
		}
	});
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
