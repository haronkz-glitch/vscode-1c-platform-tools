import * as assert from 'node:assert';
import { ActionRegistry } from '../../features/codeStyle/actions/registry';
import { ActionDispatcher } from '../../features/codeStyle/actions/dispatcher';
import type { ActionContext, ActionDefinition, ActionEffect, ActionResult } from '../../features/codeStyle/actions/types';
suite('Code Style: действия', () => {
	const projectRoot = 'project-root';
	const context = (root: string): ActionContext => ({
		projectRoot: root, projectKey: 'project-key', listRules: () => [], getSettingsState: () => ({}),
		readIssueSnapshot: async () => assert.fail('Неожиданное чтение нарушений'),
		getCheckModeState: async () => assert.fail('Неожиданное чтение режима'),
		getSourceSettingsState: async () => assert.fail('Неожиданное чтение источников'),
		updateCheckMode: async () => assert.fail('Неожиданная запись режима'),
		updateSourceSettings: async () => assert.fail('Неожиданная запись источников'),
		updateRuleSettings: async () => assert.fail('Неожиданная запись правил'),
	});
	const runInContext = (root: string, _effect: ActionEffect, handle: (context: ActionContext) => Promise<ActionResult>) =>
		handle(context(root));
	const action = (patch: Partial<ActionDefinition> = {}): ActionDefinition => ({ id: 'test.read', title: 'Тестовые данные', description: 'Тестовые данные',
		tool: 'codeStyle_manage', effect: 'read', inputSchema: { type: 'object' }, examples: [{}], validate: x => x,
		handle: (ctx, input) => ({ success: true, incomplete: false, data: { root: ctx.projectRoot, input } }), ...patch });
	test('0015: Валидация действий', () => {
		const r = new ActionRegistry();
		const a = action();
		r.register(a);
		assert.throws(() => r.register(action()));
		assert.throws(() => r.register(action({ id: 'invalid', title: '' })));
		assert.throws(() => r.register(action({ id: 'invalid', tool: undefined })));
		assert.throws(() => r.register(action({ id: 'invalid', tool: 'codeStyle_getIssues', effect: 'settingsWrite' })));
		assert.deepStrictEqual(r.get(a.id), a);
		assert.deepStrictEqual(r.list(), [a]);
		for (const id of [undefined, null, 1, { toString: () => 'test' }]) {
			assert.throws(() => r.register(action({ id: id as string })), /Некорректное определение/);
		}
		assert.ok(Object.isFrozen(r.get(a.id)));
	});
	test('0016: Неизвестное действие', async () => {
		for (const populated of [false, true]) {
			const registry = new ActionRegistry();
			if (populated) { registry.register(action()); }
			let entered = 0;
			const result = await new ActionDispatcher(registry, (...args) => {
				entered++;
				return runInContext(...args);
			}).dispatch('missing', {}, projectRoot);
			assert.strictEqual(result.success, false, String(populated));
			assert.strictEqual(result.incomplete, false);
			assert.strictEqual(result.error?.code, 'unknownAction');
			assert.match(result.error!.message, /missing/);
			assert.strictEqual(entered, 0);
		}
	});
	test('0017: JSON, исключения и разрешённые эффекты', async () => {
		const r = new ActionRegistry();
		r.register(action());
		const d = new ActionDispatcher(r, runInContext);
		assert.deepStrictEqual((await d.dispatch('test.read', { value: 1 }, projectRoot)).data, { root: projectRoot, input: { value: 1 } });
		assert.strictEqual((await d.dispatch('test.read', { bad: undefined }, projectRoot)).error?.code, 'actionFailed');
		assert.strictEqual((await d.dispatch('test.read', Object.assign(['ok'], { extra: true }), projectRoot)).error?.code, 'actionFailed');
		r.register(action({ id: 'test.throw', validate: () => { throw new Error('Тестовые данные'); } }));
		r.register(action({ id: 'test.handle', handle: () => { throw new Error('Тестовые данные'); } }));
		for (const id of ['test.throw', 'test.handle']) {
			const result = await d.dispatch(id, null, projectRoot);
			assert.strictEqual(result.success, false);
			assert.ok(!('stack' in result.error!));
		}
		for (const effect of ['sourceWrite', 'settingsWrite'] as const) {
			r.register(action({ id: 'test.' + effect, effect, handle: () => { assert.fail('Тестовые данные'); } }));
			assert.strictEqual((await d.dispatch('test.' + effect, null, projectRoot)).error?.code, 'forbidden');
		}
		const settings = new ActionDispatcher(r, runInContext, effect => effect !== 'sourceWrite');
		assert.strictEqual((await settings.dispatch('test.sourceWrite', null, projectRoot)).error?.code, 'forbidden');
	});
	test('0017: схема проверяется до политики, сбой политики возвращается вызывающему', async () => {
		const r = new ActionRegistry();
		const calls: string[] = [];
		r.register(action({ validate: input => {
			calls.push('schema');
			if (typeof input !== 'string') { throw new Error('Ожидалась строка'); }
			return input;
		}, handle: () => assert.fail('Обработчик вызван без разрешения') }));
		const d = new ActionDispatcher(r, runInContext, () => { calls.push('policy'); throw new Error('Сбой политики'); });
		assert.strictEqual((await d.dispatch('test.read', null, projectRoot)).error?.message, 'Ожидалась строка');
		assert.deepStrictEqual(calls, ['schema']);
		assert.deepStrictEqual((await d.dispatch('test.read', 'ok', projectRoot)).error, { code: 'actionFailed', message: 'Сбой политики' });
		assert.deepStrictEqual(calls, ['schema', 'schema', 'policy']);
	});
});
