import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import * as assert from 'node:assert';
import * as vscode from 'vscode';
import { CodeStyleEngine } from '../../features/codeStyle/core/engine';
import { BslSourceProvider } from '../../features/codeStyle/sources/bslSource';
import { fileUri } from '../../features/codeStyle/sources/projectSource';
import type { RuleDefinition, RuleIssue, SourceProvider } from '../../features/codeStyle/core/types';
import { environment, type Environment, rule, effective, token, deferred } from './helpers';
suite('Code Style: движок', () => {
	let e: Environment;
	setup(async () => { e = await environment(); });
	teardown(async () => { await e.cleanup(); });
	const run = (rules: RuleDefinition[], provider: SourceProvider = new BslSourceProvider(), cancellation = token) =>
		new CodeStyleEngine().checkTarget(e.project, e.target, provider, rules,
			Object.fromEntries(rules.map(r => [r.id, { ...effective, area: r.area, category: r.category }])), cancellation, () => 0);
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
