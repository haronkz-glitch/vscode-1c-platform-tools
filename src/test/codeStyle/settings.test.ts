import * as assert from 'node:assert';
import * as vscode from 'vscode';
import { SettingsProvider } from '../../features/codeStyle/core/settings';
import { RuleRegistry } from '../../features/codeStyle/core/ruleRegistry';
import * as types from '../../features/codeStyle/core/types';
import * as identity from '../../features/codeStyle/core/identity';
import { knownSettingsProject, sourceRoots } from '../../features/codeStyle/sources/projectSource';
import { describeSources } from '../../features/codeStyle/sources/sourceSettings';
import { logger } from '../../shared/logger';
import { environment, type Environment, rule } from './helpers';
import { loadSubject } from './loadSubject';
suite('Code Style: настройки', () => {
	let e: Environment;
	let restore: typeof vscode.workspace.getConfiguration;
	let values: Record<string, unknown>;
	let settings: SettingsProvider;
	let Provider: typeof SettingsProvider;
	let writes: number;
	let rejectWrite: boolean;
	let rules: RuleRegistry;
	suiteSetup(async () => {
		({ SettingsProvider: Provider } = await loadSubject<{ SettingsProvider: typeof SettingsProvider }>('core/settings.ts', {
			vscode, '../../../shared/logger': { logger }, './types': types, './identity': identity,
			'../sources/sourceSettings': { resolveSettingsProject: async (root: string) => {
				if (root !== e.root) { throw new Error('Проект отсутствует'); }
				return e.project;
			} },
			'../sources/projectSource': { sourceRoots, knownSettingsProject: (root: string) => knownSettingsProject(root, {
				complete: true, projects: [{ root: e.root, folder: e.root, name: 'Проект', subProject: false }],
				candidates: [{ root: e.dir, folder: e.root, name: 'Кандидат', kind: 'extraConfiguration',
					configuration: e.project.layout.configuration! }],
			}) },
		}));
	});
	setup(async () => {
		e = await environment();
		values = {};
		writes = 0;
		rejectWrite = false;
		restore = vscode.workspace.getConfiguration;
		vscode.workspace.getConfiguration = ((section: string, scope?: vscode.ConfigurationScope | null) => {
			if (section !== '1c-platform-tools') {
				return restore(section, scope);
			}
			return {
				...restore(section, scope),
				get: (key: string, fallback?: unknown) => Object.hasOwn(values, key) ? values[key] : fallback,
				update: async (key: string, value: unknown, target: vscode.ConfigurationTarget) => {
					assert.ok(['codeStyle.projectRules', 'codeStyle.projectDisabledSources', 'codeStyle.projectCheckModes'].includes(key));
					assert.strictEqual(target, vscode.ConfigurationTarget.Global);
					writes++;
					await Promise.resolve();
					if (rejectWrite) { throw new Error('Отказ записи'); }
					values[key] = value;
				},
			} as vscode.WorkspaceConfiguration;
		}) as typeof restore;
		rules = new RuleRegistry();
		rules.register(rule('test-a', { options: { limit: { type: 'number', default: 2, min: 1, max: 8 } } }));
		rules.register(rule('test-b', { defaultEnabled: false }));
		settings = new Provider(rules);
	});
	teardown(async () => { vscode.workspace.getConfiguration = restore; await e.cleanup(); });
	test('Режим проекта восстанавливается после невалидной настройки и разделяет очередь записи с правилами и источниками', async () => {
		const name = 'codeStyle.projectCheckModes', key = e.project.key, other = identity.projectKeyOf(e.dir);
		const noop = async () => {};
		assert.equal(settings.safeRead(e.root).checkMode, 'all');
		values[name] = { [key]: 'bad', [other]: 'changes' };
		assert.match(settings.safeRead(e.root).checkModeError!, /projectCheckModes/);
		const revision = settings.revisionFor(e.root, 'test-a');
		await Promise.all([
			settings.updateCheckMode(e.root, 'changes', noop, noop),
			settings.updateSourceSettings(e.root, [{ sourceKey: e.target.sourceKey, enabled: false }], noop),
			settings.updateRuleSettings(e.root, [{ ruleId: 'test-b', patch: { enabled: true } }]),
			settings.updateCheckMode(e.root, 'changes', noop, noop),
		]);
		assert.equal(writes, 3);
		assert.equal(new Provider(rules).safeRead(e.root).checkMode, 'changes');
		assert.equal(settings.revisionFor(e.root, 'test-a'), revision);
		rejectWrite = true;
		await assert.rejects(settings.updateCheckMode(e.root, 'all', noop, noop), /Отказ записи/);
		assert.equal(settings.safeRead(e.root).checkMode, 'changes');
		rejectWrite = false;
		await settings.updateCheckMode(e.root, 'all', noop, noop);
		assert.deepEqual(values[name], { [other]: 'changes' });
		await assert.rejects(settings.updateCheckMode(e.dir, 'all', noop, noop), /Проект/);
		await assert.rejects(settings.updateCheckMode(e.root, 'x' as types.CheckMode, noop, noop), /режим/);
	});
	test('Область проверки сохраняет буквальные ключи и отсутствующие источники, общая очередь не теряет изменения', async () => {
		const key = 'codeStyle.projectDisabledSources', project = e.project.key, sourceKey = e.target.sourceKey;
		const missing = sourceKey + '.old', other = 'C:/a.b';
		values[key] = { [other]: null, [project]: [missing] };
		const applied: (readonly string[] | undefined)[] = [];
		const apply = (_: types.ProjectRef, state: types.ProjectSettingsState) => { applied.push(state.disabledSources); };
		await Promise.all([
			settings.updateSourceSettings(e.root, [{ sourceKey, enabled: false }], apply),
			settings.updateRuleSettings(e.root, [{ ruleId: 'test-a', patch: { severity: 'hint' } }]),
			settings.updateSourceSettings(e.root, [{ sourceKey, enabled: false }], apply),
			settings.updateSourceSettings(e.root, [], apply),
		]);
		assert.strictEqual(writes, 2);
		assert.deepStrictEqual(values[key], { [other]: null, [project]: [missing, sourceKey] });
		const reread = new Provider(rules).safeRead(e.root);
		assert.deepStrictEqual(applied.at(-1), reread.disabledSources);
		assert.ok(Object.isFrozen(reread.disabledSources));
		assert.strictEqual(reread.settings?.rules['test-a'].severity, 'hint');
		const enable = { sourceKey, enabled: true };
		for (const bad of [enable, { sourceKey: 'foreign', enabled: true }, { sourceKey, enabled: 1 }]) {
			await assert.rejects(settings.updateSourceSettings(e.root, [enable, bad as types.SourceSettingsChange], apply));
		}
		await assert.rejects(settings.updateSourceSettings(e.dir, [], apply), /Проект/);
		assert.strictEqual(writes, 2);
		rejectWrite = true;
		await assert.rejects(settings.updateSourceSettings(e.root, [enable], apply), /Отказ записи/);
		assert.deepStrictEqual(settings.safeRead(e.root).disabledSources, [missing, sourceKey]);
		rejectWrite = false;
		await settings.updateSourceSettings(e.root, [enable], apply);
		assert.deepStrictEqual(values[key], { [other]: null, [project]: [missing] });
		for (const bad of [null, {}, [sourceKey, sourceKey], ['  '], [1]]) {
			values[key] = { [project]: bad };
			assert.match(settings.safeRead(e.root).sourceError!, /projectDisabledSources/);
			assert.deepStrictEqual(settings.safeRead(e.dir).disabledSources, []);
			await assert.rejects(settings.updateSourceSettings(e.root, [enable], apply));
		}
	});
	test('Листья раскладки различают владельцев, тестовые объекты и прочие конфигурации', () => {
		const project = e.project, base = project.layout.configuration!;
		const config = (dir: string, name: string, isExtension: boolean) =>
			({ ...base, dir: e.root + '/' + dir, name, isExtension });
		const external = (kind: 'processor' | 'report', name: string) => ({
			kind, name, file: 'Entry', dir: e.root + '/' + kind, format: 'designer' as const,
		});
		const custom = { ...project, excludedRoots: [e.root + '/child'], layout: { ...project.layout,
			others: [config('other', '', false), config('child', 'Вложенный', false)],
			extensions: [config('one', 'Общее', true)], testExtensions: [config('two', 'Общее', true)],
			testProcessors: [external('report', 'Отчёт'), external('processor', 'Обработка')] } };
		const sourceKey = e.target.sourceKey;
		const { sources } = describeSources(custom, [sourceKey]);
		assert.strictEqual(sources.length, 6);
		assert.deepStrictEqual(sources.filter(s => s.primary || !s.enabled).map(s => s.sourceKey), [sourceKey]);
		assert.deepStrictEqual(sources.filter(s => s.kind === 'extension').map(s => s.name), ['Общее', 'Общее']);
		assert.strictEqual(new Set(sources.map(s => s.sourceKey)).size, 6);
		assert.deepStrictEqual(sources.filter(s => !s.primary && s.kind === 'configuration').map(s => s.name), ['other']);
		assert.deepStrictEqual(sources.filter(s => s.kind === 'processor' || s.kind === 'report').map(s => s.name).sort(), ['Обработка', 'Отчёт']);
		assert.ok(describeSources({ ...custom, layout: { ...custom.layout, configuration: undefined } }, []).sources.every(s => !s.primary));
	});
	test('0052: Настройки читаются с URI проекта', () => {
		const scopes: string[] = [];
		const original = vscode.workspace.getConfiguration;
		vscode.workspace.getConfiguration = ((section: string, scope?: vscode.ConfigurationScope | null) => {
			scopes.push((scope as vscode.Uri).fsPath);
			return original(section, scope);
		}) as typeof original;
		const first = settings.read(e.root);
		const second = settings.read(e.dir);
		assert.notStrictEqual(first.projectKey, second.projectKey);
		assert.deepStrictEqual(scopes, [e.root, e.dir].map(root => vscode.Uri.file(root).fsPath));
	});
	test('0053: Приоритет категории над правилом', () => {
		assert.strictEqual(settings.read(e.root).rules['test-b'].enabled, false);
		values['codeStyle.categories'] = { style: false };
		values['codeStyle.rules'] = { 'test-a': { enabled: true }, unknown: { enabled: true } };
		const read = settings.read(e.root);
		assert.strictEqual(read.rules['test-a'].enabled, false);
		assert.strictEqual(read.rules.unknown, undefined);
	});
	test('0054: Валидация severity и опций', () => {
		values['codeStyle.rules'] = { 'test-a': { severity: 'error', options: { limit: 5 } } };
		const read = settings.read(e.root).rules['test-a'];
		assert.strictEqual(read.severity, 'error');
		assert.strictEqual(read.options.limit, 5);
		for (const override of [{ severity: 'off' }, { options: { limit: '2' } }, { options: { limit: 9 } }, { options: { unknown: true } }]) {
			values['codeStyle.rules'] = { 'test-a': override };
			assert.throws(() => settings.read(e.root));
			assert.ok(settings.safeRead(e.root).error);
		}
	});
	test('0055: Независимые ревизии и неизменяемый снимок', () => {
		const before = settings.read(e.root);
		for (const value of [before, before.categories, before.rules, before.rules['test-a'], before.rules['test-a'].options]) {
			assert.ok(Object.isFrozen(value));
		}
		values['codeStyle.rules'] = { 'test-a': { severity: 'hint' } };
		const after = settings.read(e.root);
		assert.notStrictEqual(before.rules['test-a'].revision, after.rules['test-a'].revision);
		assert.strictEqual(before.rules['test-b'].revision, after.rules['test-b'].revision);
		assert.strictEqual(before.rules['test-a'].severity, 'warning');
	});
	test('0054: ошибка параметра одного правила сохраняет снимок остальных', () => {
		values['codeStyle.rules'] = { 'test-a': { severity: 'off' }, 'test-b': { enabled: true } };
		const result = settings.safeRead(e.root);
		assert.ok(result.ruleErrors?.['test-a']);
		assert.deepStrictEqual(Object.keys(result.settings!.rules), ['test-b']);
		assert.strictEqual(result.settings?.rules['test-b'].enabled, true);
	});
	test('0054: идентификатор и имя опции constructor получают объявленные значения', () => {
		const registry = new RuleRegistry();
		registry.register(rule('constructor', { options: { constructor: { type: 'number' as const, default: 10 } } }));
		const provider = new SettingsProvider(registry);
		const result = provider.read(e.root).rules['constructor'];
		assert.strictEqual(result.options['constructor'], 10);
		assert.strictEqual(provider.revisionFor(e.root, 'constructor'), result.revision);
	});
	test('0056: Включение и ограничение concurrency', () => {
		assert.strictEqual(settings.read(e.root).maxConcurrency, 8);
		values['codeStyle.scanOnSave'] = false;
		assert.strictEqual(settings.read(e.root).rules['test-a'].enabled, true);
		values['codeStyle.enabled'] = false;
		assert.strictEqual(settings.read(e.root).rules['test-a'].enabled, false);
		for (const value of [0, 9, 1.5, '2']) {
			values['codeStyle.maxConcurrency'] = value;
			assert.throws(() => settings.read(e.root));
		}
	});
	test('Проектные переопределения сохраняются по корням и объединяют быстрые изменения полей', async () => {
		rules.addUserRules([rule('user-test')]);
		const a = e.project.key, b = identity.projectKeyOf(e.dir);
		const old = { [a]: { removed: { severity: 'error' } } };
		values['codeStyle.projectRules'] = old;
		values['codeStyle.rules'] = { 'test-a': { enabled: false, severity: 'error', options: { limit: 4 } } };
		assert.strictEqual(settings.read(e.root).rules['test-a'].configuredEnabled, false);
		await Promise.all([
			settings.updateRuleSettings(e.root, [{ ruleId: 'test-a', patch: { enabled: true } },
				{ ruleId: 'user-test', patch: { area: 'forms', category: 'security' } }]),
			settings.updateRuleSettings(e.dir, [{ ruleId: 'test-a', patch: { enabled: false } }]),
			settings.updateRuleSettings(e.root, [{ ruleId: 'test-a', patch: { severity: 'hint' } }]),
		]);
		await settings.updateRuleSettings(e.root, [{ ruleId: 'test-a', patch: {} }]);
		assert.strictEqual(writes, 3);
		assert.deepStrictEqual(values['codeStyle.projectRules'], {
			[a]: { removed: { severity: 'error' }, 'test-a': { enabled: true, severity: 'hint' },
				'user-test': { area: 'forms', category: 'security' } },
			[b]: { 'test-a': { enabled: false } },
		});
		assert.deepStrictEqual(old, { [a]: { removed: { severity: 'error' } } });
		const reopened = new Provider(rules);
		const first = reopened.read(e.root), second = reopened.read(e.dir);
		assert.strictEqual(first.rules['test-a'].options.limit, 4);
		assert.strictEqual(first.rules['test-a'].severity, 'hint');
		assert.strictEqual(second.rules['test-a'].enabled, false);
		assert.strictEqual(second.rules['test-a'].severity, 'error');
		assert.strictEqual(first.rules.removed, undefined);
		assert.deepStrictEqual(rules.select(first, { areas: ['forms'], categories: ['security'], kinds: ['bsl'] }).map(r => r.id), ['user-test']);
		assert.strictEqual(second.rules['user-test'].area, 'bsl');
		values['codeStyle.categories'] = { style: false, security: true };
		assert.strictEqual(reopened.read(e.root).rules['user-test'].enabled, true);
		values['codeStyle.categories'] = { security: false };
		const blocked = reopened.read(e.root).rules['user-test'];
		assert.strictEqual(blocked.configuredEnabled, true);
		assert.strictEqual(blocked.enabled, false);
		await reopened.updateRuleSettings(e.root, [{ ruleId: 'user-test', patch: { enabled: false } }]);
		assert.strictEqual(reopened.read(e.root).rules['user-test'].configuredEnabled, false);
		assert.strictEqual(reopened.revisionFor(e.root, 'user-test'), blocked.revision);
	});
	test('Некорректный пакет отклоняется целиком, ошибки сохранения и чтения видны вызывающему', async () => {
		const good = { ruleId: 'test-b', patch: { enabled: true } };
		for (const invalid of [
			good, { ruleId: 'removed', patch: {} },
			...[{ area: 'bsl' }, { category: 'style' }, { enabled: null }, { severity: 'info' }, { options: {} }]
				.map(patch => ({ ruleId: 'test-a', patch })),
		]) {
			await assert.rejects(settings.updateRuleSettings(e.root, [good, invalid as types.RuleSettingsChange]));
		}
		rules.addUserRules([rule('user-test')]);
		for (const patch of [{ area: 'bad' }, { category: 'bad' }]) {
			await assert.rejects(settings.updateRuleSettings(e.root, [{ ruleId: 'user-test', patch: patch as types.RuleSettingsPatch }]));
		}
		await assert.rejects(settings.updateRuleSettings(e.target.sourceRoot + '-unknown', [good]), /Проект/);
		assert.strictEqual(writes, 0);
		rejectWrite = true;
		await assert.rejects(settings.updateRuleSettings(e.root, [good]), /Отказ записи/);
		assert.strictEqual(settings.read(e.root).rules['test-b'].configuredEnabled, false);
		rejectWrite = false;
		await settings.updateRuleSettings(e.root, [good]);
		assert.strictEqual(settings.read(e.root).rules['test-b'].configuredEnabled, true);
		const bad = { [e.project.key]: { 'test-a': { area: 'forms' } } };
		values['codeStyle.projectRules'] = bad;
		const state = settings.safeRead(e.root);
		assert.match(state.ruleErrors?.['test-a'] ?? '', /встроенного/);
		assert.strictEqual(state.settings?.rules['test-b'].configuredEnabled, false);
		await assert.rejects(settings.updateRuleSettings(e.root, [good]));
		assert.strictEqual(values['codeStyle.projectRules'], bad);
		values['codeStyle.projectRules'] = null;
		assert.strictEqual(settings.safeRead(e.root).settings, undefined);
		assert.match(settings.safeRead(e.root).error ?? '', /projectRules/);
		assert.strictEqual(writes, 2);
	});
});
