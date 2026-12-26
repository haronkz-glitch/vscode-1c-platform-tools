import type { ProjectRef } from '../../features/codeStyle/contracts/targets';
import * as assert from 'node:assert';
import * as vscode from 'vscode';
import * as util from 'node:util';
import * as ruleOptionUpdate from '../../features/codeStyle/core/ruleOptionUpdate';
import * as ruleSettingsLayers from '../../features/codeStyle/core/ruleSettingsLayers';
import { SettingsProvider } from '../../features/codeStyle/core/settings';
import { RuleRegistry } from '../../features/codeStyle/core/ruleCatalog/ruleRegistry';
import { validOptionValue } from '../../features/codeStyle/core/ruleCatalog/validateRule';
import * as diagnostics from '../../features/codeStyle/contracts/diagnostics';
import type * as types from '../../features/codeStyle/core/types';
import * as identity from '../../features/codeStyle/core/identity';
import { knownSettingsProject, sourceRoots } from '../../features/codeStyle/sources/project/projectSource';
import { describeSources } from '../../features/codeStyle/sources/project/sourceSettings';
import { logger } from '../../shared/logger';
import { withFacts, deferred, environment, type Environment, rule } from './helpers';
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
			vscode, '../../../shared/logger': { logger }, '../contracts/diagnostics': diagnostics, './identity': identity, './ruleCatalog/validateRule': { validOptionValue },
			'node:util': util, './ruleOptionUpdate': ruleOptionUpdate, './ruleSettingsLayers': ruleSettingsLayers,
			'../sources/project/sourceSettings': { resolveSettingsProject: async (root: string) => {
				if (root !== e.root) { throw new Error('Проект отсутствует'); }
				return e.project;
			} },
			'../sources/project/projectSource': { sourceRoots, knownSettingsProject: (root: string) => knownSettingsProject(root, {
				complete: true, projects: [{ root: e.root, folder: e.root, name: 'Проект', subProject: false }],
				candidates: [{ root: e.dir, folder: e.dir, name: 'Кандидат', kind: 'folder',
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
				inspect: (key: string) => ({ key, globalValue: values[key] }),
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
	test('ID-042-02-0005: ленивое чтение повторяется после отказа и не запоминает определения', () => {
		let reads = 0;
		Object.defineProperty(values, 'codeStyle.enabled', { get: () => ++reads === 1 ? 'invalid' : true });
		const read = settings.revisionsFor(e.root);
		assert.equal(read('missing'), undefined);
		assert.equal(reads, 0);
		assert.throws(() => read('test-a'), /codeStyle.enabled/);
		assert.ok(read('test-b'));
		rules.addUserRules([rule('test-new')]);
		const initial = read('test-new');
		rules.updateUserRule(rule('test-new', { defaultSeverity: 'error' }));
		assert.notEqual(read('test-new'), initial);
		assert.equal(reads, 2);
	});
	test('ID-042-02-0005: фильтры пакета читают изменённые настройки перед применением', async () => {
		const { store, project } = e;
		const revisions = Object.fromEntries(rules.list().map(({ id }) => [id, settings.revisionFor(e.root, id)!]));
		store.setRuleRevisions(project.key, revisions);
		store.setRevisionResolver((root, id) => settings.revisionFor(root, id), root => settings.revisionsFor(root));
		const entries = await Promise.all(Object.entries(revisions).map(async ([id, settingsRevision]) => ({
			status: id === 'test-a' ? 'completed' as const : 'skipped' as const, issues: [],
			ticket: { ...await e.ticket(1, id), settingsRevision },
		})));
		let reads = 0;
		Object.defineProperty(values, 'codeStyle.enabled', { get: () => { reads++; return true; } });
		values['codeStyle.rules'] = { 'test-a': { severity: 'error' } };
		assert.deepStrictEqual((await store.commitTarget(entries)).map(item => [item.status, item.applied]), [['stale', false], ['skipped', true]]);
		assert.equal(reads, 1);
	});
	test('ID-042-02-0005: появление зависимости проверяет актуальность перед адресным повтором', async () => {
		const { store, project } = e;
		const settingsRevision = settings.revisionFor(e.root, 'test-a')!;
		store.setRuleRevisions(project.key, { 'test-a': settingsRevision });
		store.setRevisionResolver((root, id) => settings.revisionFor(root, id), root => settings.revisionsFor(root));
		const uri = vscode.Uri.file(await e.write('Test.xml')).toString();
		const ticket = withFacts({ ...await e.ticket(), settingsRevision, dependencies: [{ uri, version: null, generation: 0 }] });
		store.invalidateUri(uri);
		let reads = 0, retries = 0;
		Object.defineProperty(values, 'codeStyle.enabled', { get: () => ++reads < 2 });
		store.onDidChangeBeforeCommit(() => retries++);
		const [result] = await store.commitTarget([{ ticket, status: 'completed', issues: [] }]);
		assert.equal(result.status, 'stale');
		assert.equal(reads, 2);
		assert.equal(retries, 0);
	});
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
		const apply = (_: ProjectRef, state: types.ProjectSettingsState) => { applied.push(state.disabledSources); };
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
		for (const [name, changes, reason] of [
			['duplicate', [enable, enable], /Некорректное изменение источника/],
			['foreign', [enable, { sourceKey: 'foreign', enabled: true }], /Неизвестный источник Code Style.*foreign/],
			['type', [{ sourceKey, enabled: 1 }], /Некорректное изменение источника/],
		] as const) {
			await assert.rejects(settings.updateSourceSettings(e.root, changes as readonly types.SourceSettingsChange[], apply), reason, name);
			assert.strictEqual(writes, 2, name);
			assert.deepStrictEqual(values[key], { [other]: null, [project]: [missing, sourceKey] }, name);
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
		const withoutPrimary = describeSources({ ...custom, layout: { ...custom.layout, configuration: undefined } }, []).sources;
		assert.deepStrictEqual(withoutPrimary.map(s => s.sourceKey).sort(), sources.filter(s => s.sourceKey !== sourceKey).map(s => s.sourceKey).sort());
		assert.strictEqual(new Set(withoutPrimary.map(s => s.sourceKey)).size, 5);
		assert.ok(withoutPrimary.every(s => s.primary === false));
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
	test('0054: запись проверяет только правила пакета и сохраняет ошибочные записи других правил и проектов', async () => {
		rules.addUserRules([rule('user-test', { options: { flag: { type: 'boolean', default: true } } })]);
		const project = e.project.key, other = identity.projectKeyOf(e.dir);
		let reads = 0;
		const invalid = { options: new Proxy({ limit: null }, {
			ownKeys: value => { reads++; return Reflect.ownKeys(value); },
		}) };
		const name = 'codeStyle.projectRules';
		values[name] = { [project]: { 'test-a': invalid }, [other]: null };
		const before = settings.safeRead(e.root);
		assert.match(before.ruleErrors!['test-a'], /test-a.limit/);
		assert.deepStrictEqual(Object.keys(before.settings!.rules), ['test-b', 'user-test']);
		const readsBeforeWrite = reads;
		const change = { ruleId: 'user-test', patch: { enabled: false, severity: 'hint', options: { flag: false } } } as const;
		await settings.updateRuleSettings(e.root, [change]);
		assert.equal(reads, readsBeforeWrite);
		assert.deepStrictEqual(values[name], { [project]: { 'test-a': invalid, 'user-test': change.patch }, [other]: null });
		const current = settings.safeRead(e.root).settings!.rules['user-test'];
		assert.deepStrictEqual([current.options.flag, current.enabled, current.severity], [false, false, 'hint']);
		await assert.rejects(settings.updateRuleSettings(e.root, [
			{ ruleId: 'user-test', patch: { enabled: true } }, { ruleId: 'test-a', patch: { severity: 'error' } },
		]), /test-a.limit/);
		assert.equal(writes, 1);
		// Repairing this project's value still requires a valid inherited layer.
		values['codeStyle.rules'] = { 'test-a': { options: { limit: undefined } } };
		const fix = { ruleId: 'test-a', patch: { options: { limit: 3 } } };
		await assert.rejects(settings.updateRuleSettings(e.root, [fix]), /test-a.limit/);
		values['codeStyle.rules'] = {};
		await settings.updateRuleSettings(e.root, [fix]);
		assert.equal(settings.safeRead(e.root).settings!.rules['test-a'].options.limit, 3);
	});
	test('ID-039-02-0005: первая установка по сохранённому ID применяет схему отдельно для двух проектов', async () => {
		const id = 'not-installed', first = e.project.key, second = identity.projectKeyOf(e.dir);
		const inherited = { [id]: { severity: 'error', options: { limit: 3 } } };
		const projects = { [first]: { [id]: { options: { limit: 4 } } }, [second]: { [id]: { options: { limit: '4' } } } };
		values['codeStyle.rules'] = structuredClone(inherited);
		values['codeStyle.projectRules'] = structuredClone(projects);
		for (const root of [e.root, e.dir]) { assert.equal(settings.read(root).rules[id], undefined); }
		const patch = { enabled: true };
		await settings.updateRuleSettings(e.root, [{ ruleId: 'test-b', patch }]);
		rules.addUserRules([rule(id, { options: { limit: { type: 'number', default: 1 } } })]);
		const valid = settings.read(e.root).rules[id];
		assert.equal(valid.severity, 'error');
		assert.equal(valid.options.limit, 4);
		const invalid = settings.safeRead(e.dir);
		assert.match(invalid.ruleErrors![id], /not-installed\.limit/);
		assert.equal(invalid.settings!.rules[id], undefined);
		assert.ok(invalid.settings!.rules['test-b']);
		assert.deepStrictEqual(values['codeStyle.rules'], inherited);
		assert.deepStrictEqual(values['codeStyle.projectRules'], { ...projects, [first]: { ...projects[first], 'test-b': patch } });
		assert.equal(writes, 1);
	});
	test('0054: идентификатор и опции constructor/tojson читаются и сохраняются как буквальные члены', async () => {
		const registry = new RuleRegistry();
		registry.register(rule('constructor', { options: { constructor: { type: 'number' as const, default: 10 },
			tojson: { type: 'string', default: '' } } }));
		const provider = new Provider(registry);
		values['codeStyle.rules'] = { constructor: { options: { tojson: 'resource' } } };
		const result = provider.read(e.root).rules['constructor'];
		assert.deepStrictEqual(result.options, { constructor: 10, tojson: 'resource' });
		assert.strictEqual(provider.revisionFor(e.root, 'constructor'), result.revision);
		await provider.updateRuleSettings(e.root, [{ ruleId: 'constructor', patch: { options: { constructor: 0 } } }]);
		await provider.updateRuleSettings(e.root, [{ ruleId: 'constructor', patch: { options: { tojson: '' } } }]);
		assert.deepStrictEqual(provider.read(e.root).rules['constructor'].options, { constructor: 0, tojson: '' });
		assert.deepStrictEqual(values['codeStyle.projectRules'], { [e.project.key]: { constructor: { options: { constructor: 0, tojson: '' } } } });
	});
	test('0056: Включение и ограничение concurrency', () => {
		assert.strictEqual(settings.read(e.root).maxConcurrency, 12);
		for (const value of [1, 8, 12]) {
			values['codeStyle.maxConcurrency'] = value;
			assert.strictEqual(settings.read(e.root).maxConcurrency, value);
		}
		values['codeStyle.scanOnSave'] = false;
		assert.strictEqual(settings.read(e.root).rules['test-a'].enabled, true);
		values['codeStyle.enabled'] = false;
		assert.strictEqual(settings.read(e.root).rules['test-a'].enabled, false);
		for (const value of [0, 13, 1.5, '2']) {
			values['codeStyle.maxConcurrency'] = value;
			assert.throws(() => settings.read(e.root));
		}
	});
	test('ID-020-08-0007: два проекта сохраняют значения, флаги и классификацию при расширении схемы', async () => {
		const id = 'updated-rule', other = identity.projectKeyOf(e.dir);
		const previous = rule(id, { options: { count: { type: 'number', default: 2 }, title: { type: 'string', default: 'old' } } });
		rules.addUserRules([previous]);
		const a = { enabled: false, severity: 'hint', area: 'metadata', category: 'performance', options: { count: 8, title: 'A' } };
		const b = { enabled: true, severity: 'error', options: { count: 4 } };
		values['codeStyle.projectRules'] = { [e.project.key]: { [id]: a }, [other]: { [id]: b } };
		const next = { ...previous, options: { ...previous.options, title: { type: 'string' as const, default: 'new' },
			flag: { type: 'boolean' as const, default: true }, threshold: { type: 'number' as const, default: 3 },
			mode: { type: 'enum' as const, default: 'x', choices: ['x', 'y'] } } };
		await settings.replaceRuleSettings(previous, next, [e.root, e.dir], () => rules.updateUserRule(next), () => {});
		const read = (root: string) => {
			const { configuredEnabled, severity, area, category, options } = settings.read(root).rules[id];
			return { enabled: configuredEnabled, severity, area, category, options };
		};
		const added = { flag: true, threshold: 3, mode: 'x' };
		assert.deepStrictEqual(read(e.root), { ...a, options: { ...a.options, ...added } });
		assert.deepStrictEqual(read(e.dir), { ...b, area: 'bsl', category: 'style', options: { ...b.options, title: 'old', ...added } });
	});
	test('ID-020-08-0008: удаление и смена схемы согласуются по ключу и типу', () => {
		const previous = rule('changed', { options: {
			remove: { type: 'number', default: 0 }, convert: { type: 'number', default: 0 },
			rename: { type: 'enum', default: 'a', choices: ['a', 'b'] }, narrow: { type: 'number', default: 5, max: 10 },
			select: { type: 'enum', default: 'a', choices: ['a', 'b'] }, keep: { type: 'boolean', default: false },
		} });
		const next = rule('changed', { options: {
			convert: { type: 'string', default: 'three' }, rename: { type: 'string', default: 'c' },
			narrow: { type: 'number', default: 2, max: 3 }, select: { type: 'enum', default: 'a', choices: ['a'] },
			keep: { type: 'boolean', default: false }, newOption: { type: 'number', default: 9 },
		} });
		assert.deepStrictEqual(ruleOptionUpdate.reconcileRuleOptions(previous, next,
			{ remove: 1, convert: 3, rename: 'b', narrow: 6, select: 'b', keep: true }),
		{ convert: 'three', rename: 'c', narrow: 2, select: 'a', keep: true });
	});
	test('ID-020-08-0009 ID-020-08-0010 ID-020-08-0005: независимые слои, согласованное чтение и откат после первого update', async () => {
		const id = 'update-options', inherited = 'codeStyle.rules', projects = 'codeStyle.projectRules';
		const unopened = identity.projectKeyOf(e.root + '.closed');
		const previous = rule(id, { options: { limit: { type: 'number', default: 1 }, old: { type: 'boolean', default: true } } });
		const next = rule(id, { options: { limit: { type: 'number', default: 9 } } });
		rules.addUserRules([previous]);
		const raw = new Map<string, Record<string, unknown>>([
			['global', { [id]: { options: { limit: 3, old: false } }, 'test-a': { options: { limit: 'invalid' } } }],
			['workspace', { [id]: { options: { limit: 5, old: false } }, 'test-b': { enabled: true } }],
			['folder', { [id]: { options: { limit: 7, old: false } } }],
			['projects', { [unopened]: { [id]: { options: { limit: 6, old: false } }, 'test-b': { severity: 'error' } } }],
		]);
		const original = structuredClone(raw);
		const cfg = vscode.workspace.getConfiguration;
		const folderUri = vscode.workspace.workspaceFolders?.find(folder => folder.index === 0)?.uri;
		assert.ok(folderUri);
		const blocked = deferred<void>(), writingWorkspace = deferred<void>();
		let fail = true;
		const merged = (layers: string[]) => {
			const records = layers.map(layer => raw.get(layer)!);
			return { ...Object.assign({}, ...records), [id]: { options: Object.assign({},
				...records.map(record => (record[id] as { options: object }).options)) } };
		};
		vscode.workspace.getConfiguration = ((section: string, scope?: vscode.ConfigurationScope | null) => ({
			...cfg(section, scope),
			get: (key: string, fallback?: unknown) => key === projects ? raw.get('projects') :
				key === inherited ? merged(scope ? ['global', 'workspace', 'folder'] : ['global', 'workspace']) : fallback,
			inspect: (key: string) => ({ key, globalValue: raw.get(key === projects ? 'projects' : 'global'), workspaceValue: raw.get('workspace'),
				workspaceFolderValue: scope ? raw.get('folder') : undefined }),
			update: async (key: string, value: Record<string, unknown>, target: vscode.ConfigurationTarget) => {
				const layer = key === projects ? 'projects' : target === vscode.ConfigurationTarget.Global ? 'global' :
					target === vscode.ConfigurationTarget.Workspace ? 'workspace' : 'folder';
				if (layer === 'workspace' && fail) {
					writingWorkspace.resolve();
					await blocked.promise;
					throw new Error('Ошибка Workspace');
				}
				raw.set(layer, value);
			},
		})) as typeof cfg;
		const oldWorkspaceFile = Object.getOwnPropertyDescriptor(vscode.workspace, 'workspaceFile')!;
		const binding = rules.bindingOf(id);
		Object.defineProperty(vscode.workspace, 'workspaceFile', { configurable: true, value: folderUri });
		try {
			const replace = () => settings.replaceRuleSettings(previous, next, [e.root], () => rules.updateUserRule(next), () => {});
			const running = replace();
			await writingWorkspace.promise;
			assert.notDeepStrictEqual(raw.get('global'), original.get('global'));
			const during = settings.safeRead(e.root);
			assert.deepStrictEqual(during.settings?.rules[id].options, { limit: 7, old: false });
			assert.match(during.ruleErrors!['test-a'], /limit/);
			blocked.resolve();
			await assert.rejects(running, /Ошибка Workspace/);
			assert.deepStrictEqual(raw, original);
			assert.strictEqual(rules.bindingOf(id), binding);
			assert.strictEqual(rules.get(id), previous);
			assert.deepStrictEqual(settings.safeRead(e.root).settings?.rules[id].options, { limit: 7, old: false });
			fail = false;
			await replace();
			assert.deepStrictEqual(raw.get('global'), { [id]: { options: { limit: 3 } }, 'test-a': { options: { limit: 'invalid' } } });
			assert.deepStrictEqual(raw.get('workspace'), { [id]: { options: { limit: 5 } }, 'test-b': { enabled: true } });
			assert.deepStrictEqual(raw.get('folder'), { [id]: { options: { limit: 7 } } });
			assert.deepStrictEqual(raw.get('projects')?.[unopened], { [id]: { options: { limit: 6 } }, 'test-b': { severity: 'error' } });
			assert.match(settings.safeRead(e.root).ruleErrors!['test-a'], /limit/);
		} finally {
			blocked.resolve();
			Object.defineProperty(vscode.workspace, 'workspaceFile', oldWorkspaceFile);
			vscode.workspace.getConfiguration = cfg;
		}
	});
	test('ID-038-11-0002: сбой отката сохраняет определение правила и обе причины отказа', async () => {
		const id = 'failed-rollback', key = 'codeStyle.projectRules';
		const previous = rule(id, { options: { old: { type: 'boolean', default: true } } });
		const next = rule(id);
		rules.addUserRules([previous]);
		values[key] = { [e.project.key]: { [id]: { options: { old: false } } } };
		const failure = new Error('Ошибка записи');
		const config = vscode.workspace.getConfiguration;
		vscode.workspace.getConfiguration = (section, scope) => {
			const cfg = config(section, scope);
			if (section !== '1c-platform-tools') { return cfg; }
			return { ...cfg, update: async (name, value) => {
				assert.strictEqual(name, key);
				if (++writes === 1) {
					values[key] = value;
					throw failure;
				}
				throw new Error('Ошибка отката');
			} };
		};
		await assert.rejects(settings.replaceRuleSettings(previous, next, [e.root],
			() => rules.updateUserRule(next), () => assert.fail('Замена не подтверждена')), (error: Error) => {
			assert.strictEqual(error.cause, failure);
			assert.match(error.message, /Ошибка записи.*codeStyle\.projectRules.*Ошибка отката/);
			return true;
		});
		assert.strictEqual(writes, 2);
		assert.strictEqual(rules.get(id), previous);
		assert.deepStrictEqual(settings.read(e.root).rules[id].options, { old: true });
	});
	test('Частичные опции наследуются по ключам, очередь сохраняет переопределения и независимые ревизии', async () => {
		const id = 'four-options', name = 'codeStyle.projectRules';
		rules.register(rule(id, { options: {
			count: { type: 'number', default: 2, integer: true, min: 0 },
			flag: { type: 'boolean', default: true }, text: { type: 'string', default: 'x' },
			mode: { type: 'enum', default: 'a', choices: ['a', 'b'] },
		} }));
		const other = identity.projectKeyOf(e.dir);
		const original = { [other]: { [id]: { options: { count: 10 } } } };
		values[name] = original;
		values['codeStyle.rules'] = { [id]: { options: { count: 4, mode: 'b' } } };
		const save = (patch: types.RuleSettingsPatch) => settings.updateRuleSettings(e.root, [{ ruleId: id, patch }]);
		const before = settings.read(e.root), otherRevision = settings.revisionFor(e.dir, id);
		assert.deepStrictEqual(before.rules[id].options, { count: 4, flag: true, text: 'x', mode: 'b' });
		await save({ options: {} });
		assert.equal(writes, 0);
		await save({ severity: 'hint', options: {} });
		assert.deepStrictEqual(values[name], { ...original, [e.project.key]: { [id]: { severity: 'hint' } } });
		await Promise.all([save({ options: { flag: false, text: '' } }), save({ options: { count: 0 } }), save({ enabled: true })]);
		await save({ options: { count: 0, flag: false } });
		assert.equal(writes, 4);
		const reopened = new Provider(rules), after = reopened.read(e.root);
		assert.deepStrictEqual(after.rules[id].options, { count: 0, flag: false, text: '', mode: 'b' });
		assert.notEqual(after.rules[id].revision, before.rules[id].revision);
		assert.equal(after.rules['test-a'].revision, before.rules['test-a'].revision);
		assert.equal(reopened.revisionFor(e.dir, id), otherRevision);
		assert.equal(reopened.read(e.dir).rules[id].options.count, 10);
		await assert.rejects(save({ options: { count: 1.5 } }), /four-options.count/);
		await assert.rejects(save({ options: { mode: '' } }), /four-options.mode/);
		// An explicit override equal to the inherited value is saved without changing the effective revision.
		await save({ options: { mode: 'b' } });
		assert.equal(writes, 5);
		assert.equal(settings.revisionFor(e.root, id), after.rules[id].revision);
		assert.deepStrictEqual(original, { [other]: { [id]: { options: { count: 10 } } } });
		assert.deepStrictEqual(values[name], { ...original, [e.project.key]: { [id]: {
			severity: 'hint', enabled: true, options: { flag: false, text: '', count: 0, mode: 'b' },
		} } });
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
			...[{ area: 'bsl' }, { category: 'style' }, { enabled: null }, { severity: 'info' },
				...[null, [], undefined, { missing: '' }, { limit: null }, { limit: undefined }, { limit: false },
					{ limit: 9 }, { limit: '2' }, { limit: NaN }].map(options => ({ options }))]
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
		await settings.updateRuleSettings(e.root, [good]);
		assert.deepStrictEqual(values['codeStyle.projectRules'], { [e.project.key]: { ...bad[e.project.key], 'test-b': good.patch } });
		values['codeStyle.projectRules'] = null;
		assert.strictEqual(settings.safeRead(e.root).settings, undefined);
		assert.match(settings.safeRead(e.root).error ?? '', /projectRules/);
		assert.strictEqual(writes, 3);
	});
});
