import { callbackEngine } from './callbackEngine';
import { sourceCalls } from './sourceCalls';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import { canonicalFileUri, stableIssueId } from '../../features/codeStyle/core/identity';
import * as assert from 'node:assert';
import * as vscode from 'vscode';
import { CodeStyleEngine, createConfigurationCache, type WorkerExecution } from '../../features/codeStyle/execution/engine';
import type { ExecuteTarget, WorkerBslReadReceipt, WorkerPair } from '../../features/codeStyle/core/requests/targetData';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import { fileUri } from '../../features/codeStyle/sources/project/projectSource';
import { RULE_CONTEXT_METHODS, type RuleDefinition } from '../../features/codeStyle/contracts/rule';
import type { RuleIssue } from '../../features/codeStyle/contracts/diagnostics';
import type { SourceProvider } from '../../features/codeStyle/contracts/sourceProvider';
import { environment, type Environment, rule, effective, token, deferred } from './helpers';
suite('Code Style: движок', () => {
	let e: Environment;
	setup(async () => { e = await environment(); });
	teardown(async () => { await e.cleanup(); });
	const run = (rules: RuleDefinition[], provider: SourceProvider = new BslSourceProvider(), cancellation = token,
		runtime?: WorkerExecution, ruleToken = (_id: string) => cancellation) =>
		callbackEngine().checkTarget(e.project, e.target, provider, rules,
			Object.fromEntries(rules.map(r => [r.id, { ...effective, area: r.area, category: r.category }])), cancellation, () => 0,
			ruleToken, createConfigurationCache(), runtime);
	const worker = (rules: RuleDefinition[], execute: WorkerExecution['pool']['execute'],
		dispatch: WorkerExecution['dispatch'] = (_token, start) => start()): WorkerExecution => ({
		runId: 'test', bindings: new Map(rules.map(({ id }) => [id, { kind: 'builtin', id, definitionRevision: 1 }])),
		pool: { execute } as WorkerExecution['pool'], dispatch,
	});
	const completed = (task: ExecuteTarget, rule: ExecuteTarget['rules'][number], usedInputs: WorkerPair['usedInputs']): WorkerPair => ({
		ruleId: rule.id, definitionRevision: rule.definitionRevision, settingsRevision: rule.settings.revision,
		sourceVersion: task.sourceVersion, status: 'completed', issues: [], usedInputs, usedRelatedUris: [],
	});

	test('#71: при отказе supportsTarget нет обращений к описаниям', async () => {
		const configurationFile = await e.write('Configuration.xml');
		const configurationVersion = await persistedVersion(fileUri(configurationFile));
		const select = rule('metadata', { sourceKinds: ['metadata'], supportsTarget: () => false });
		for (const objectFile of [await e.write('CommonModules/Test.xml'), configurationFile]) {
			const uri = fileUri(objectFile), targetVersion = await persistedVersion(uri);
			e.target = { ...e.target, sourceKind: 'metadata', uri,
				metadata: { configurationFile, configurationVersion, objectFile, targetVersion } };
			const calls = sourceCalls();
			try {
				assert.strictEqual((await run([select])).pairs[0].status, 'skipped');
				assert.deepStrictEqual([calls.roots(), calls.stat(objectFile), calls.stat(configurationFile)], [0, 0, 0]);
				assert.deepStrictEqual([calls.real(objectFile), calls.real(configurationFile)], [0, 0]);
			} finally { calls.restore(); }
		}
	});

	test('#94: отсутствие Worker или привязки не запускает check на Host', async () => {
		let checks = 0;
		const rules = ['a', 'b'].map(id => rule(id, { check() { checks++; return []; } }));
		let dispatches = 0;
		const mixed = worker(rules.slice(0, 1), async task => {
			dispatches++;
			assert.deepStrictEqual(task.rules.map(r => r.id), ['a']);
			return { pairs: [completed(task, task.rules[0], [])] };
		});
		const failed = worker(rules, async () => { throw new Error('Worker unavailable'); });
		for (const runtime of [undefined, mixed, failed]) {
			const result = await new CodeStyleEngine().checkTarget(e.project, e.target, new BslSourceProvider(), rules,
				{ a: effective, b: effective }, token, () => 0, undefined, undefined, runtime);
			assert.deepStrictEqual(result.pairs.map(pair => [pair.ruleId, pair.status, pair.error?.code]).sort(), [
				runtime === mixed ? ['a', 'completed', undefined] : ['a', 'error', 'workerFailed'],
				['b', 'error', 'workerFailed'],
			]);
		}
		assert.strictEqual(dispatches, 1);
		assert.strictEqual(checks, 0);
	});

	test('Прямой BSL-ввод включается только для Worker и поставщика с выданным планом', async () => {
		const original = new BslSourceProvider();
		const plan = original.prepareWorkerBslRead(e.project, e.target);
		const reading = { check: async (ctx: Parameters<RuleDefinition['check']>[0]) => { await ctx.read(); return []; } };
		for (const route of ['direct', 'lazy', 'missing-method', 'missing-plan', 'invalid-plan']) {
			let reads = 0, plans = 0, executions = 0;
			const provider: SourceProvider = {
				kind: 'bsl', enumerate: original.enumerate.bind(original),
				read: async (...args) => { reads++; return original.read(...args); },
				prepareWorkerBslRead: route === 'missing-method' ? undefined : (project, target) => {
					plans++;
					assert.strictEqual(project, e.project);
					assert.strictEqual(target, e.target);
					if (route === 'invalid-plan') { throw new Error('План недоступен'); }
					return route === 'missing-plan' ? undefined : plan;
				},
			};
			const rules = [rule('a', route === 'lazy' ? reading : { ...reading, prefetch: ['target'] })];
			const runtime = worker(rules, async (task, _token, _ruleToken, source) => {
				executions++;
				if (route === 'missing-method' || route === 'missing-plan') {
					assert.strictEqual(task.bslInput, undefined);
					assert.strictEqual(task.rules[0].prefetchBslTarget, undefined);
					assert.ok(task.prefetched.target?.ok);
					assert.ok(await source('a', { kind: 'readTarget' }));
					return { pairs: task.rules.map(ref => completed(task, ref, ['target'])) };
				}
				assert.deepStrictEqual(task.bslInput, { ...plan, prefetchTarget: route === 'direct' });
				assert.strictEqual(task.rules[0].prefetchBslTarget, route === 'direct' ? true : undefined);
				assert.strictEqual(task.prefetched.target, undefined);
				return { pairs: task.rules.map(ref => completed(task, ref, ['target'])),
					bslRead: { state: 'read', uri: task.target.uri, version: task.sourceVersion } };
			});
			const result = await run(rules, provider, token, runtime);
			const direct = route === 'direct' || route === 'lazy';
			assert.strictEqual(plans, route === 'missing-method' ? 0 : 1, route);
			assert.strictEqual(reads, direct || route === 'invalid-plan' ? 0 : 1, route);
			assert.strictEqual(executions, route === 'invalid-plan' ? 0 : 1, route);
			assert.deepStrictEqual(result.pairs.map(pair => pair.error?.code),
				rules.map(() => route === 'invalid-plan' ? 'workerFailed' : undefined), route);
			assert.deepStrictEqual(result.pairs.map(pair => pair.status),
				rules.map(() => route === 'invalid-plan' ? 'error' : 'completed'), route);
		}
	});

	test('После ожидания dispatch несохранённый ввод обнаруживает финальная сверка', async () => {
		const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(e.target.uri));
		const queued = deferred<void>(), release = deferred<void>();
		const rules = [rule('a', { prefetch: ['target'] })];
		let executed = false;
		const runtime = worker(rules, async task => {
			executed = true;
			return { pairs: [completed(task, task.rules[0], ['target'])],
				bslRead: { state: 'read', uri: task.target.uri, version: task.sourceVersion } };
		}, async (_token, start) => {
			queued.resolve();
			await release.promise;
			return start();
		});
		const runPromise = run(rules, new BslSourceProvider(), token, runtime);
		try {
			await Promise.race([queued.promise, runPromise.then(result => assert.fail(JSON.stringify(result)))]);
			const edit = new vscode.WorkspaceEdit();
			edit.insert(document.uri, new vscode.Position(0, 0), '// unsaved');
			assert.ok(await vscode.workspace.applyEdit(edit));
			release.resolve();
			assert.equal((await runPromise).pairs[0].status, 'completed');
			assert.strictEqual(executed, true);
			await assert.rejects(persistedVersion(e.target.uri), { code: 'dirtySource' });
		} finally {
			release.resolve();
			await runPromise;
			if (document.isDirty) { await document.save(); }
		}
	});

	test('В dispatch prefetch учитывает только активные правила', async () => {
		const hinted = new vscode.CancellationTokenSource();
		const rules = [rule('hinted', { prefetch: ['target'] }), rule('live')];
		const runtime = worker(rules, async task => {
			assert.strictEqual(task.bslInput?.prefetchTarget, false);
			assert.deepStrictEqual(task.rules.map(ref => ref.id), ['live']);
			assert.strictEqual(task.rules[0].prefetchBslTarget, undefined);
			return { pairs: task.rules.map(ref => completed(task, ref, [])), bslRead: { state: 'unused' } };
		}, (_token, start) => {
			hinted.cancel();
			return start();
		});
		try {
			const result = await run(rules, new BslSourceProvider(), token, runtime, id => id === 'hinted' ? hinted.token : token);
			assert.deepStrictEqual(result.pairs.map(pair => pair.status), ['cancelled', 'completed']);
		} finally { hinted.dispose(); }
	});

	test('ID-038-07-0002: общая отмена после последнего правила, подписки освобождены при исключении', async () => {
		const a = new vscode.CancellationTokenSource(), b = new vscode.CancellationTokenSource();
		let subscriptions = 0;
		const watch = (source: vscode.CancellationTokenSource): vscode.CancellationToken => ({
			get isCancellationRequested() { return source.token.isCancellationRequested; },
			onCancellationRequested: listener => {
				subscriptions++;
				const subscription = source.token.onCancellationRequested(listener);
				return new vscode.Disposable(() => { subscriptions--; subscription.dispose(); });
			},
		});
		const first = watch(a), second = watch(b);
		const rules = [rule('a'), rule('b')];
		const flags: boolean[] = [];
		const runtime = worker(rules, async (_, target) => {
			a.cancel();
			flags.push(target.isCancellationRequested);
			b.cancel();
			flags.push(target.isCancellationRequested);
			throw new Error('Ошибка выполнения');
		});
		try {
			const result = await run(rules, undefined, token, runtime, id => id === 'a' ? first : second);
			assert.deepStrictEqual(flags, [false, true]);
			assert.deepStrictEqual(result.pairs.map(pair => pair.status), ['cancelled', 'cancelled']);
			assert.strictEqual(subscriptions, 0);
		} finally { a.dispose(); b.dispose(); }
	});
	test('Неудачное или пропущенное чтение не подтверждает usedInputs пары', async () => {
		for (const state of ['failed', 'unused'] as const) {
			const rules = [rule('a'), rule('b'), rule('c')];
			const runtime = worker(rules, async task => {
				const bslRead: WorkerBslReadReceipt = state === 'failed'
					? { state, uri: task.target.uri, version: task.sourceVersion, code: 'sourceReadFailed' } : { state };
				const [a, b, c] = task.rules;
				return { pairs: [completed(task, a, ['target']), { ...completed(task, b, ['target']), status: 'skipped' },
					completed(task, c, [])], bslRead };
			});
			const result = await run(rules, new BslSourceProvider(), token, runtime);
			assert.deepStrictEqual(result.pairs.map(pair => pair.status), ['error', 'error', 'completed']);
			assert.deepStrictEqual(result.pairs.map(pair => pair.error?.code), ['workerFailed', 'workerFailed', undefined]);
		}
	});
	test('0031: Предварительный отбор без чтения', async () => {
		let reads = 0;
		const provider = new BslSourceProvider();
		const result = await run([rule('test-b'), rule('test-a'), rule('test-c', { supportsTarget: () => false, check: () => assert.fail('Тестовые данные') })], { ...provider, kind: 'bsl', enumerate: provider.enumerate.bind(provider), read: async () => { reads++; throw new Error('Тестовые данные'); } });
		assert.deepStrictEqual(result.pairs.map(p => [p.ruleId, p.status]), [['test-c', 'skipped'], ['test-a', 'completed'], ['test-b', 'completed']]);
		assert.strictEqual(reads, 0);
	});
	test('0032: Разделяемое чтение и изоляция ошибки', async () => {
		for (const fail of [false, true]) {
			let reads = 0;
			const original = new BslSourceProvider();
			const provider: SourceProvider = { kind: 'bsl', enumerate: original.enumerate.bind(original), read: async (...args) => {
					reads++;
					if (fail) {
						throw new Error('Тестовые данные');
					}
					return original.read(...args);
				} };
			const detail = async (ctx: Parameters<RuleDefinition['check']>[0]) => { await ctx.read(); return []; };
			const result = await run([rule('test-a', { check: detail }), rule('test-b', { check: detail }), rule('test-c')], provider);
			assert.strictEqual(reads, 1);
			assert.deepStrictEqual(result.pairs.map(p => p.status), fail ? ['error', 'error', 'completed'] : ['completed', 'completed', 'completed']);
			assert.ok(result.pairs.every(p => p.issues.length === 0));
		}
	});
	test('Ошибка предварительного и незавершённого чтения затрагивает только обратившиеся правила', async () => {
		let reads = 0;
		const provider: SourceProvider = { kind: 'bsl', enumerate: () => assert.fail(), read: async () => {
			reads++;
			throw new Error('Ошибка входных данных');
		} };
		const result = await run([
			rule('a', { prefetch: ['target'], check: () => [] }),
			rule('b', { check: ctx => { void ctx.read(); return []; } }),
			rule('c', { check: ctx => { void ctx.readRelated(fileUri(e.root + '-outside/file')); return []; } }),
			rule('d'),
		], provider);
		assert.equal(reads, 1);
		assert.deepStrictEqual(result.pairs.map(pair => pair.status), ['completed', 'error', 'error', 'completed']);
		assert.equal(result.pairs[1].error?.code, 'sourceReadFailed');
	});
	test('0033: Синхронные результаты и исключения', async () => {
		const result = await run([rule('test-a'), rule('test-b', { check: async () => [] }), rule('test-c', { check: () => { throw new Error('Тестовые данные'); } })]);
		assert.deepStrictEqual(result.pairs.map(p => p.status), ['completed', 'completed', 'error']);
		assert.strictEqual(result.pairs[2].error?.code, 'ruleCheckFailed');
		assert.deepStrictEqual(result.pairs[2].issues, []);
	});
	test('0034: Нормализация и стабильные идентификаторы', async () => {
		const issue = e.issue();
		const r = rule('test-a', { area: 'metadata', category: 'security', check: () => [issue, issue] });
		const first = (await run([r])).pairs[0].issues;
		const second = (await run([r])).pairs[0].issues;
		assert.strictEqual(first.length, 2);
		assert.notStrictEqual(first[0].id, first[1].id);
		assert.deepStrictEqual(first, second);
		assert.strictEqual(first[0].area, 'metadata');
		assert.strictEqual(first[0].category, 'security');
		assert.strictEqual(first[0].severity, 'warning');
		assert.strictEqual(first[0].ruleId, r.id);
		assert.deepStrictEqual(first[0].location, { ...issue.location, uri: canonicalFileUri(issue.location.uri) });
		assert.ok(first[0].sourceVersion);
	});
	test('API 2: порядок правил и ID совпадающих позиций не зависят от задержек', async () => {
		const scan = async (slow: string) => {
			const order: string[] = [];
			const definitions = ['b', 'a'].map(id => rule(id, { check: async () => {
				order.push(id);
				if (id === slow) { await new Promise<void>(resolve => setImmediate(resolve)); }
				order.push(id);
				return ['z', 'a', 'a'].map(anchor => ({ anchor, message: 'Текст', location: e.issue().location }));
			} }));
			const { pairs } = await run(definitions);
			assert.deepStrictEqual(order, ['a', 'a', 'b', 'b']);
			assert.deepStrictEqual(pairs.map(pair => pair.ruleId), ['a', 'b']);
			for (const { ruleId, issues } of pairs) {
				assert.deepStrictEqual(issues.map(issue => [issue.anchor, issue.id]), [
					['a', stableIssueId(ruleId, e.target, 'a', 0)],
					['a', stableIssueId(ruleId, e.target, 'a', 1)],
					['z', stableIssueId(ruleId, e.target, 'z', 0)],
				]);
			}
			return pairs;
		};
		assert.deepStrictEqual(await scan('a'), await scan('b'));
	});
	test('0035: Некорректные результаты отклоняются целиком', async () => {
		const good = e.issue();
		const invalid: unknown[] = [null, [good, { ...good, location: { ...good.location, range: { start: { line: -1, character: 0 }, end: { line: 0, character: 0 } } } }],
			[good, { ...good, location: { ...good.location, uri: fileUri(e.root + '-outside/Module.bsl') } }],
			[good, { ...good, sourceKey: 'foreign' }],
			[good, { ...good, fix: { kind: 'write' } }], { issues: [], checkedPropertyKeys: [false] },
			{ issues: [], unverifiedPropertyKeys: [''] },
			{ issues: [], checkedPropertyKeys: ['field'], unverifiedPropertyKeys: ['field'] },
			{ issues: [{ ...good, propertyFindings: [{ propertyKey: 'field', message: 'Bad' }] }], checkedPropertyKeys: [] },
			{ issues: [{ ...good, propertyFindings: [{ propertyKey: 'field', message: '' }] }], checkedPropertyKeys: ['field'] },
			[{ ...good, propertyDifferences: [{ propertyKey: 'field', actual: null, expected: false, message: 'field' }] }]];
		for (const answer of invalid) {
			const result = await run([rule('test-a', { check: () => answer as RuleIssue[] }), rule('test-b')]);
			assert.strictEqual(result.pairs[0].status, 'error');
			assert.deepStrictEqual(result.pairs[0].issues, []);
			assert.strictEqual(result.pairs[1].status, 'completed');
		}
	});
	test('Нормализация сохраняет проверенные координаты до запуска следующего правила', async () => {
		const start = { line: 0, character: 1 };
		let endCharacter = 2;
		const mutable = { uri: e.target.uri, range: { start, end: { line: 0, get character() { return endCharacter; } } } };
		const expected = { uri: canonicalFileUri(e.target.uri), range: { start: { line: 0, character: 1 }, end: { line: 0, character: 2 } } };
		const { pairs } = await run([
			rule('a', { check: () => [{ message: 'Снимок', location: mutable, relatedLocations: [mutable] }] }),
			rule('b', { check: () => {
				start.line = -1;
				endCharacter = -1;
				return [{ message: 'Некорректная связанная локация', location: expected, relatedLocations: [mutable] }];
			} }),
			rule('c', { check: () => [e.issue('Соседнее правило', 'c')] }),
		]);
		assert.deepStrictEqual(pairs.map(pair => pair.status), ['completed', 'error', 'completed']);
		assert.deepStrictEqual(pairs[0].issues[0].location, expected);
		assert.deepStrictEqual(pairs[0].issues[0].relatedLocations, [expected]);
		assert.strictEqual(pairs[2].issues.length, 1);
	});
	test('Структурированное замечание, проверенные поля и пропуск после чтения', async () => {
		const difference = { propertyKey: 'field', actual: true, expected: false, message: 'Поле' };
		const { pairs } = await run([
			rule('test-a', { check: () => ({ issues: [{ ...e.issue(), profileId: 'profile', profileLabel: 'Название профиля', propertyDifferences: [difference],
				propertyFindings: [{ propertyKey: 'type', message: 'Тип' }] }],
				checkedPropertyKeys: ['field', 'type'], unverifiedPropertyKeys: ['opaque'] }) }),
			rule('test-b', { check: async context => { await context.read(); return { status: 'skipped' }; } }),
		]);
		assert.deepStrictEqual(pairs.map(pair => pair.status), ['completed', 'skipped']);
		assert.deepStrictEqual(pairs[0].checkedPropertyKeys, ['field', 'type']);
		assert.deepStrictEqual(pairs[0].unverifiedPropertyKeys, ['opaque']);
		assert.deepStrictEqual(pairs[0].issues[0].propertyFindings, [{ propertyKey: 'type', message: 'Тип' }]);
		assert.strictEqual(pairs[0].issues[0].profileId, 'profile');
		assert.strictEqual(pairs[0].issues[0].profileLabel, 'Название профиля');
		assert.deepStrictEqual(pairs[0].issues[0].propertyDifferences, [difference]);
		assert.strictEqual(pairs[1].checkedPropertyKeys, undefined);
	});
	test('API 2: на BSL-цели недоступны все операции с метаданными', async () => {
		const { pairs } = await run([rule('bsl', { requires: RULE_CONTEXT_METHODS, check: async ({ metadata }) => {
			for (const result of await Promise.all([metadata.list('Role'), metadata.roleRights(), metadata.roleRights('Role.Test'),
				metadata.properties('Document.Sale'), metadata.relations('Document.Sale', 'documentPostingRegisters', 'outgoing')])) {
				assert.equal(result.status, 'skipped');
			}
			return [];
		} })]);
		assert.equal(pairs[0].status, 'completed', pairs[0].error?.message ?? 'BSL');
	});

	test('API 2: методы контекста совпадают со списком requires', async () => {
		const { pairs } = await run([rule('all', { requires: RULE_CONTEXT_METHODS, check: ctx => {
			const functions = Object.entries(ctx).filter(([, value]) => typeof value === 'function').map(([key]) => key);
			assert.ok(Object.isFrozen(ctx.metadata));
			const { supportsRoleRightsObjectKinds, ...methods } = ctx.metadata;
			assert.equal(supportsRoleRightsObjectKinds, true);
			for (const [key, method] of Object.entries(methods)) {
				assert.equal(typeof method, 'function');
				functions.push('metadata.' + key);
			}
			assert.deepStrictEqual(functions.sort(), [...RULE_CONTEXT_METHODS].sort());
			return [];
		} })]);
		assert.strictEqual(pairs[0].status, 'completed', pairs[0].error?.message ?? 'Host');
	});

	for (const phase of ['before', 'loop', 'await', 'target']) {
		test('API 2: контекст отменяет проверку без частичных замечаний, этап ' + phase, async () => {
			const source = new vscode.CancellationTokenSource();
			const entered: string[] = [];
			try {
				if (phase === 'before') { source.cancel(); }
				const { pairs } = await run([rule('a', { requires: ['checkCancellation'], check: async ctx => {
					entered.push('a');
					const { checkCancellation } = ctx;
					const issues: RuleIssue[] = [];
					for (let i = 0; i < 3; i++) {
						if (i === 1) {
							source.cancel();
							if (phase === 'await') { await Promise.resolve(); }
						}
						try { checkCancellation(); }
						catch (error) {
							entered.push(ctx.cancellation.isCancellationRequested ? (error as { code: string }).code : 'inactive');
							throw error;
						}
						issues.push(e.issue());
					}
					return issues;
				} }), rule('b', { check: () => { entered.push('b'); return [e.issue()]; } })], undefined,
				phase === 'target' ? source.token : token, undefined, id => phase !== 'target' && id === 'a' ? source.token : token);
				assert.deepStrictEqual(entered, phase === 'before' ? ['b'] : phase === 'target' ? ['a', 'cancelled'] : ['a', 'cancelled', 'b']);
				assert.deepStrictEqual(pairs.map(pair => [pair.status, pair.issues.length]),
					[['cancelled', 0], phase === 'target' ? ['cancelled', 0] : ['completed', 1]]);
			} finally { source.dispose(); }
		});
	}

	test('0032: правило получает неизменяемый контекст и не меняет снимок соседнего правила', async () => {
		const result = await run([rule('test-a', { check: async (ctx) => {
			assert.ok(Object.isFrozen(ctx));
			assert.ok(Object.isFrozen(ctx.target));
			assert.ok(Object.isFrozen(ctx.settings.options));
			assert.throws(() => ctx.project.layout.extensions.push(ctx.project.layout.configuration!));
			const snapshot = await ctx.read();
			assert.throws(() => { (snapshot as { text: string }).text = ''; });
			return [];
		} }), rule('test-b', { check: async (ctx) => {
			assert.ok((await ctx.read()).text);
			assert.deepStrictEqual(ctx.project.layout.extensions, []);
			return [];
		} })]);
		assert.deepStrictEqual(result.pairs.map((pair) => pair.status), ['completed', 'completed']);
	});
	test('ID-042-08-0002: отмена при ожидании пустых зависимостей не затрагивает соседнюю пару', async () => {
		const first = new vscode.CancellationTokenSource();
		const rules = [rule('a'), rule('b')];
		const runtime = worker(rules, async task => ({
			get pairs() {
				queueMicrotask(() => first.cancel());
				return task.rules.map(ref => completed(task, ref, []));
			},
		}));
		try {
			const { pairs } = await run(rules, undefined, token, runtime, id => id === 'a' ? first.token : token);
			assert.deepStrictEqual(pairs.map(pair => [pair.ruleId, pair.status, pair.dependencies]),
				[['a', 'cancelled', []], ['b', 'completed', []]]);
		} finally { first.dispose(); }
	});

	test('0036: Связанные файлы и отмена', async () => {
		const uri = fileUri(await e.write('Related.bsl', 'Тестовые данные'));
		const result = await run([rule('test-a', { check: async (ctx) => { assert.strictEqual((await ctx.readRelated(uri)).text, 'Тестовые данные'); return []; } })]);
		assert.strictEqual(result.pairs[0].dependencies[0].uri, canonicalFileUri(uri));
		assert.ok(result.pairs[0].dependencies[0].version);
		assert.strictEqual((await run([rule('test-a', { check: async (ctx) => { await ctx.readRelated(fileUri(e.root + '-outside/file')); return []; } })])).pairs[0].status, 'error');
		const started = deferred<void>();
		const finish = deferred<void>();
		const source = new vscode.CancellationTokenSource();
		try {
			const pending = run([rule('test-a', { check: async () => { started.resolve(); await finish.promise; return [e.issue()]; } })], undefined, source.token);
			await started.promise;
			source.cancel();
			finish.resolve();
			assert.strictEqual((await pending).pairs[0].status, 'cancelled');
		}
		finally {
			source.dispose();
		}
	});
});
