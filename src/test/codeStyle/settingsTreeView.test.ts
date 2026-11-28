import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import * as workspaceProjects from '../../shared/workspaceProjects';
import * as identity from '../../features/codeStyle/core/identity';
import type { ProjectSettingsState, RuleDescriptor, RuleSettingsChange } from '../../features/codeStyle/core/types';
import * as issuesTreeModel from '../../features/codeStyle/presentation/issuesTreeModel';
import * as rulePresentation from '../../features/codeStyle/presentation/rulePresentation';
import * as settingsTreeItem from '../../features/codeStyle/presentation/settingsTreeItem';
import * as settingsTreeModel from '../../features/codeStyle/presentation/settingsTreeModel';
import type { SettingsService, SettingsTreeProvider } from '../../features/codeStyle/presentation/settingsTreeProvider';
import type { registerCodeStyleSettingsView } from '../../features/codeStyle/presentation/registerCodeStyleSettingsView';
import { knownSettingsProject } from '../../features/codeStyle/sources/projectSource';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { deferred, effective, rule } from './helpers';
import { loadSubject } from './loadSubject';

const groupingKey = '1c-platform-tools.codeStyle.settings.grouping';
const a = path.resolve('test-settings-projects', 'A', 'Конфигурация');
const b = path.resolve('test-settings-projects', 'B', 'Конфигурация');
const folder = path.resolve('test-settings-projects');
const builtin: RuleDescriptor = { ...rule('builtin', { title: 'Встроенное правило' }), origin: 'builtin' };
const user: RuleDescriptor = { ...rule('user', { title: 'Пользовательское правило' }), origin: 'user' };
const unchecked = vscode.TreeItemCheckboxState.Unchecked;
const checked = vscode.TreeItemCheckboxState.Checked;
const enabled = (value: boolean) => ({ enabled: value, configuredEnabled: value });
type Node = settingsTreeModel.SettingsTreeNode;
type CheckboxChange = vscode.TreeCheckboxChangeEvent<Node>;
type Command = (node?: Node) => unknown;

suite('Code Style: представление настроек', () => {
	let register: typeof registerCodeStyleSettingsView;
	let subscriptions: vscode.Disposable[];
	let provider: SettingsTreeProvider;
	let selected: string | undefined;
	let snapshot: workspaceProjects.WorkspaceProjectsSnapshot;
	let projectsChanged: vscode.EventEmitter<void>;
	let currentChanged: vscode.EventEmitter<workspaceProjects.CurrentProjectChange>;
	let settingsChanged: vscode.EventEmitter<{ projectKey: string }>;
	let rulesChanged: vscode.EventEmitter<{ kind: 'added'; ruleIds: string[] }>;
	let activateCheckbox: (event: CheckboxChange) => unknown;
	let commands: Map<string, Command>;
	let memento: Map<string, unknown>;
	let contexts: Map<string, unknown>;
	let reads: string[];
	let writes: Array<{ root: string; changes: readonly RuleSettingsChange[] }>;
	let errors: string[];
	let rejectWrite: boolean;
	let service: SettingsService;
	let context: vscode.ExtensionContext;
	const view = { description: undefined as string | undefined, message: undefined as string | undefined,
		onDidChangeCheckboxState: (listener: (event: CheckboxChange) => unknown) => {
			activateCheckbox = listener;
			return new vscode.Disposable(() => undefined);
		}, dispose: () => undefined };
	const findGroup = (key: string) => provider.getChildren().find((node): node is settingsTreeModel.SettingsGroupNode =>
		node.kind === 'group' && node.key === key)!;
	const findRule = (id: string) => provider.getChildren().flatMap(node => node.kind === 'group' ? node.children : [])
		.find(node => node.rule.id === id)!;
	const stateOf = (node: Node) => {
		const checkbox = provider.getTreeItem(node).checkboxState;
		return typeof checkbox === 'object' ? checkbox.state : checkbox;
	};
	const changeProject = (current: string | undefined) => {
		const previous = selected;
		selected = current;
		currentChanged.fire({ previous, current });
	};
	const toggles = (node: Node, state: vscode.TreeItemCheckboxState) => activateCheckbox({ items: [[node, state]] });

	interface Pick {
		items: readonly vscode.QuickPickItem[];
		options: vscode.QuickPickOptions;
		token: vscode.CancellationToken;
		resolve(item?: vscode.QuickPickItem): void;
	}
	let picks: Pick[];
	let rules: RuleDescriptor[];
	let states: Map<string, ProjectSettingsState>;
	const start = (api = service) => { subscriptions = register(context, api); };
	const select = async (index: number) => {
		const pick = picks.at(-1)!;
		pick.resolve(pick.items[index]);
		await new Promise<void>(resolve => setImmediate(resolve));
	};

	suiteSetup(async () => {
		const api = {
			...vscode, window: {
				createTreeView: (id: string, options: { treeDataProvider: SettingsTreeProvider; manageCheckboxStateManually?: boolean }) => {
					assert.equal(id, '1c-platform-tools-code-style-settings');
					assert.equal(options.manageCheckboxStateManually, true);
					provider = options.treeDataProvider;
					return view;
				},
				showErrorMessage: (message: string) => { errors.push(message); return Promise.resolve(); },
				showQuickPick: (items: readonly vscode.QuickPickItem[], options: vscode.QuickPickOptions, token: vscode.CancellationToken) => {
					const result = deferred<vscode.QuickPickItem | undefined>();
					const subscription = token.onCancellationRequested(() => result.resolve(undefined));
					picks.push({ items, options, token, resolve: result.resolve });
					return result.promise.finally(() => subscription.dispose());
				},
			}, commands: {
				registerCommand: (id: string, action: Command) => {
					commands.set(id, action);
					return new vscode.Disposable(() => commands.delete(id));
				},
				executeCommand: (action: string, key: string, value: unknown) => {
					assert.equal(action, 'setContext');
					contexts.set(key, value);
					return Promise.resolve();
				},
			},
		};
		const treeProvider = await loadSubject('presentation/settingsTreeProvider.ts', {
			vscode: api,
			'../../../shared/workspaceProjects': {
				...workspaceProjects,
				currentRoot: () => workspaceProjects.projectOverride() ?? selected,
				projectsSnapshot: () => snapshot,
				onDidChangeProjects: (listener: () => void) => projectsChanged.event(listener),
				onDidChangeCurrentProject: (listener: () => void) => currentChanged.event(listener),
			},
			'../core/identity': identity, '../sources/projectSource': { knownSettingsProject },
			'./settingsTreeItem': settingsTreeItem, './settingsTreeModel': settingsTreeModel,
		});
		({ registerCodeStyleSettingsView: register } = await loadSubject<{
			registerCodeStyleSettingsView: typeof registerCodeStyleSettingsView;
		}>('presentation/registerCodeStyleSettingsView.ts', {
			vscode: api, './issuesTreeModel': issuesTreeModel, './rulePresentation': rulePresentation,
			'./settingsTreeProvider': treeProvider,
		}));
	});

	setup(() => {
		subscriptions = [];
		selected = a;
		snapshot = { complete: true, projects: [a, b].map(root => ({
			root, name: 'Конфигурация', folder, subProject: false,
		})), candidates: [] };
		projectsChanged = new vscode.EventEmitter();
		currentChanged = new vscode.EventEmitter();
		settingsChanged = new vscode.EventEmitter();
		rulesChanged = new vscode.EventEmitter();
		picks = []; reads = []; writes = []; errors = []; rejectWrite = false;
		commands = new Map(); contexts = new Map();
		memento = new Map([['1c-platform-tools.codeStyle.grouping', 'category']]);
		context = createMockExtensionContext(a);
		context.workspaceState.get = <T>(key: string) => memento.get(key) as T;
		context.workspaceState.update = async (key, value) => { memento.set(key, value); };
		rules = [builtin, user];
		states = new Map([a, b].map(root => [root, { settings: {
			projectKey: identity.projectKeyOf(root), enabled: true, scanOnSave: false, maxConcurrency: 8,
			categories: { style: true, metadata: true, performance: true, security: true, reliability: true, compatibility: true },
			rules: { builtin: effective, user: { ...effective, ...enabled(root === b) } },
		} }]));
		service = {
			getSettingsState: root => { reads.push(root); return states.get(root)!; },
			listRules: () => rules,
			onDidChangeRules: rulesChanged.event,
			onDidChangeSettings: settingsChanged.event,
			updateRuleSettings: async (root, changes) => {
				writes.push({ root, changes });
				if (rejectWrite) { throw new Error('доступ запрещён'); }
				const { settings } = states.get(root)!;
				const next = { ...settings!, rules: { ...settings!.rules } };
				for (const { ruleId, patch } of changes) {
					next.rules[ruleId] = { ...next.rules[ruleId], ...patch, ...(patch.enabled === undefined ? {} : enabled(patch.enabled)) };
				}
				states.set(root, { settings: next });
			},
		};
	});

	teardown(() => {
		for (const disposable of [...subscriptions, projectsChanged, currentChanged, settingsChanged, rulesChanged]) {
			disposable.dispose();
		}
	});

	test('пакетная запись свёрнутой группы, индивидуальная галочка, повторное чтение при отказе', async () => {
		start();
		const group = findGroup('warning');
		assert.equal(provider.getTreeItem(group).label, 'Предупреждения (1/2)');
		assert.equal(provider.getTreeItem(group).collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
		assert.equal(stateOf(group), unchecked);
		await toggles(group, checked);
		assert.deepEqual(writes, [{ root: a, changes: [
			{ ruleId: builtin.id, patch: { enabled: true } }, { ruleId: user.id, patch: { enabled: true } },
		] }]);
		assert.equal(stateOf(findGroup('warning')), checked);
		await toggles(findGroup('warning'), unchecked);
		assert.equal(writes.length, 2);
		assert.equal(provider.getTreeItem(findGroup('warning')).label, 'Предупреждения (0/2)');
		await toggles(findRule(user.id), checked);
		assert.deepEqual(writes[2], { root: a, changes: [{ ruleId: user.id, patch: { enabled: true } }] });
		assert.equal(provider.getTreeItem(findGroup('warning')).label, 'Предупреждения (1/2)');
		await commands.get('1c-platform-tools.codeStyle.groupBySettingsArea')!();
		assert.equal(contexts.get(groupingKey), 'area');
		assert.equal(memento.get(groupingKey), 'area');
		assert.equal(memento.get('1c-platform-tools.codeStyle.grouping'), 'category');
		assert.equal(writes.length, 3);
		assert.equal(provider.getTreeItem(findGroup('bsl')).label, 'Код BSL (1/2)');
		for (const sub of subscriptions) { sub.dispose(); }
		start();
		assert.equal(provider.getTreeItem(findGroup('bsl')).label, 'Код BSL (1/2)');
		rejectWrite = true;
		await toggles(findRule(user.id), unchecked);
		assert.equal(stateOf(findRule(user.id)), checked);
		assert.match(errors.at(-1)!, /Не удалось сохранить.*доступ запрещён/);
	});

	test('штатный проект и события обновляют дерево, при недоступных настройках запись закрыта', async () => {
		workspaceProjects.runWithProject(b, () => start());
		assert.deepEqual(reads, [a]);
		const before = provider.getChildren();
		settingsChanged.fire({ projectKey: identity.projectKeyOf(b) });
		assert.deepEqual(reads, [a]);
		assert.strictEqual(provider.getChildren(), before);
		const first = view.description;
		assert.equal(stateOf(findRule(user.id)), unchecked);
		changeProject(b);
		assert.notEqual(view.description, first);
		assert.equal(stateOf(findRule(user.id)), checked);
		changeProject(a);
		assert.equal(stateOf(findRule(user.id)), unchecked);
		const current = states.get(a)!;
		const old = findRule(user.id);
		states.set(a, { ...current, ruleErrors: { user: 'Недопустимая область' } });
		settingsChanged.fire({ projectKey: identity.projectKeyOf(a) });
		assert.deepEqual(provider.getChildren(), []);
		assert.match(view.message!, /Некорректные настройки.*Недопустимая область/);
		await toggles(old, checked);
		assert.deepEqual(writes, []);
		states.set(a, current);
		settingsChanged.fire({ projectKey: identity.projectKeyOf(a) });
		assert.equal(view.message, undefined);
		rules = [builtin];
		rulesChanged.fire({ kind: 'added', ruleIds: [builtin.id] });
		assert.equal(findRule(user.id), undefined);
		snapshot = { complete: true, projects: [], candidates: [{
			root: b, name: 'Конфигурация', displayName: 'Конфигурация без packagedef', folder, kind: 'folder',
			configuration: { dir: b, name: 'Конфигурация', format: 'designer', isExtension: false },
		}] };
		changeProject(b);
		assert.equal(view.description, 'Конфигурация без packagedef');
		assert.equal(stateOf(findRule(builtin.id)), checked);
		snapshot = { complete: false, projects: [], candidates: [] };
		projectsChanged.fire();
		assert.deepEqual(provider.getChildren(), []);
		assert.match(view.message!, /Обнаружение проектов/);
		changeProject(undefined);
		snapshot = { ...snapshot, complete: true };
		projectsChanged.fire();
		assert.equal(view.description, undefined);
		assert.match(view.message!, /Выберите проект/);
		assert.deepEqual(writes, []);
	});

	test('QuickPick отражает права и отмену, выбор сохраняется только для захваченного правила', async () => {
		start();
		const edit = commands.get('1c-platform-tools.projects.editCodeStyleRuleSettings')!;
		const readonly = edit(findRule(builtin.id));
		assert.match(picks[0].options.title!, /Встроенное правило.*Конфигурация/);
		assert.deepEqual(picks[0].items.map(item => item.description), [
			'Код BSL (только просмотр)', 'Стиль (только просмотр)', 'Предупреждение',
		]);
		await select(0);
		await readonly;
		assert.equal(picks.length, 1);

		const canceled = edit(findRule(user.id));
		await select(0);
		assert.deepEqual(picks.at(-1)!.items.map(item => item.label), ['Код BSL', 'Метаданные', 'Формы', 'Запросы', 'Роли и права']);
		const oldPick = picks.at(-1)!;
		changeProject(b);
		assert.equal(oldPick.token.isCancellationRequested, true);
		await canceled;
		const escape = edit(findRule(user.id));
		picks.at(-1)!.resolve();
		await escape;
		assert.deepEqual(writes, []);

		for (const [ruleId, field, value, patch] of [
			[builtin.id, 2, 3, { severity: 'hint' }],
			[user.id, 0, 2, { area: 'forms' }],
			[user.id, 1, 4, { category: 'reliability' }],
		] as const) {
			const opened = edit(findRule(ruleId));
			await select(field);
			assert.equal(picks.at(-1)!.items.length, field === 2 ? 4 : field === 0 ? 5 : 6);
			assert.equal(picks.at(-1)!.items.filter(item => item.description === 'текущее значение').length, 1);
			await select(value);
			await opened;
			assert.deepEqual(writes.at(-1), { root: b, changes: [{ ruleId, patch }] });
		}
		const reopened = edit(findRule(builtin.id));
		assert.equal(picks.at(-1)!.items[2].description, 'Подсказка');
		picks.at(-1)!.resolve();
		await reopened;
		assert.equal(writes.length, 3);
	});
});
