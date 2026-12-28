import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import * as workspaceProjects from '../../shared/workspaceProjects';
import { isCommandExposedToMcp } from '../../shared/mcpCommandPolicy';
import * as webviewTemplate from '../../shared/webviewTemplate';
import * as identity from '../../features/codeStyle/core/identity';
import * as settingsSelection from '../../features/codeStyle/core/settingsSelection';
import { ActionDispatcher } from '../../features/codeStyle/actions/dispatcher';
import { ActionRegistry } from '../../features/codeStyle/actions/registry';
import { settingsActions } from '../../features/codeStyle/actions/settingsActions';
import type {
	ProjectSettingsState, RuleDescriptor, RuleSettingsChange, SourceSettingsChange, SourceSettingsEntry,
	SourceSettingsState,
} from '../../features/codeStyle/core/types';
import * as issuesTreeModel from '../../features/codeStyle/presentation/issuesTreeModel';
import { IssuesTreeProvider } from '../../features/codeStyle/presentation/issuesTreeProvider';
import type { registerCodeStyleViews } from '../../features/codeStyle/presentation/registerCodeStyleViews';
import * as rulePresentation from '../../features/codeStyle/presentation/rulePresentation';
import * as ruleOptionDraft from '../../features/codeStyle/presentation/ruleOptionDraft';
import * as settingsGroupToggle from '../../features/codeStyle/presentation/settingsGroupToggle';
import * as settingsTreeItem from '../../features/codeStyle/presentation/settingsTreeItem';
import * as settingsTreeModel from '../../features/codeStyle/presentation/settingsTreeModel';
import * as sourceTree from '../../features/codeStyle/presentation/sourceSettingsTree';
import type { SettingsService, SettingsTreeEntry, SettingsTreeProvider } from '../../features/codeStyle/presentation/settingsTreeProvider';
import type { registerCodeStyleSettingsView } from '../../features/codeStyle/presentation/registerCodeStyleSettingsView';
import { CodeStyleService } from '../../features/codeStyle/service';
import { settingsProjectForSelection } from '../../features/codeStyle/sources/project/projectSource';
import * as sourceGitDecorations from '../../features/codeStyle/presentation/sourceGitDecorations';
import { UserRuleLoader } from '../../features/codeStyle/userRules/userRuleLoader';
import { UserRuleStorage } from '../../features/codeStyle/userRules/userRuleStorage';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { cleanupTestWorkspace, createTestWorkspace } from '../fixtures/helpers/testWorkspace';
import { deferred, effective, rule, token, within } from './helpers';
import { loadSubject } from './loadSubject';

const groupingKey = '1c-platform-tools.codeStyle.settings.grouping';
const touchKey = '1c-platform-tools.codeStyle.settings.touchMode';
const enableTouch = '1c-platform-tools.codeStyle.enableTouchMode';
const disableTouch = '1c-platform-tools.codeStyle.disableTouchMode';
const propertiesKey = '1c-platform-tools.codeStyle.settings.propertiesOpen';
const listId = '1c-platform-tools-code-style-settings';
const formId = '1c-platform-tools-code-style-rule-properties';
const a = path.resolve('test-settings-projects', 'A', 'Конфигурация');
const b = path.resolve('test-settings-projects', 'B', 'Конфигурация');
const folder = path.resolve('test-settings-projects');
const builtin: RuleDescriptor = { ...rule('builtin', { title: 'Встроенное правило' }), origin: 'builtin' };
const user: RuleDescriptor = { ...rule('user', { title: 'Пользовательское правило' }), origin: 'user' };
const optionSchema = {
	limit: { type: 'number', title: 'Максимум', description: 'Число строк', min: 1, max: 10, integer: true, default: 3 },
	checked: { type: 'boolean', default: true },
	severity: { type: 'string', default: '' },
	mode: { type: 'enum', choices: ['A', 'B'], default: 'A' },
} as const;
const savedOptions = { limit: 2, checked: false, severity: '  текст', mode: 'B' };
const unchecked = vscode.TreeItemCheckboxState.Unchecked;
const checked = vscode.TreeItemCheckboxState.Checked;
const enabled = (value: boolean) => ({ enabled: value, configuredEnabled: value });
type Node = SettingsTreeEntry;
type CheckboxChange = vscode.TreeCheckboxChangeEvent<Node>;
type Command = (node?: Node) => unknown;

suite('Code Style: представление настроек', () => {
	let register: typeof registerCodeStyleSettingsView;
	let registerViews: typeof registerCodeStyleViews;
	let settingsPrototype: SettingsTreeProvider;
	let issues: IssuesTreeProvider;
	let subscriptions: vscode.Disposable[];
	let provider: SettingsTreeProvider;
	let selected: string | undefined;
	let snapshot: workspaceProjects.WorkspaceProjectsSnapshot;
	let projectsChanged: vscode.EventEmitter<void>;
	let layoutChanged: vscode.EventEmitter<void>;
	let currentChanged: vscode.EventEmitter<workspaceProjects.CurrentProjectChange>;
	let settingsChanged: vscode.EventEmitter<{ projectKey: string }>;
	let rulesChanged: vscode.EventEmitter<{ kind: 'added' | 'removed' | 'updated'; ruleIds: string[] }>;
	let activateCheckbox: (event: CheckboxChange) => unknown;
	let commands: Map<string, Command>;
	let memento: Map<string, unknown>;
	let contexts: Map<string, unknown>;
	let reads: string[];
	let writes: Array<{ root: string; changes: readonly RuleSettingsChange[] }>;
	let sourceWrites: Array<{ root: string; changes: readonly SourceSettingsChange[] }>;
	let sourceSelections: (readonly settingsSelection.SourceCondition[])[];
	let ruleSelections: Parameters<SettingsService['updateRuleSelection']>[];
	let sources: Map<string, SourceSettingsEntry[]>;
	let errors: string[];
	let rejectWrite: boolean;
	let service: SettingsService;
	let context: vscode.ExtensionContext;
	const view = { description: undefined as string | undefined, message: undefined as string | undefined,
		onDidChangeCheckboxState: (listener: (event: CheckboxChange) => unknown) => {
			activateCheckbox = listener;
			return new vscode.Disposable(() => undefined);
		}, dispose: () => undefined };
	const ruleGroups = () => provider.getChildren(provider.getChildren().find(node => node.kind === 'rules')!);
	const findGroup = (key: string) => ruleGroups().find((node): node is settingsTreeModel.SettingsGroupNode =>
		node.kind === 'group' && node.key === key)!;
	const findRule = (id: string) => ruleGroups().flatMap(node => node.kind === 'group' ? node.children : [])
		.find(node => node.rule.id === id)!;
	const modeNode = () => provider.getChildren().find((node): node is settingsTreeModel.CheckModeNode => node.kind === 'checkMode')!;
	const scope = () => provider.getChildren().find((node): node is sourceTree.ScopeSection => node.kind === 'scope')!;
	const sourceGroup = (kind: SourceSettingsEntry['kind']) => scope().children
		.find((node): node is sourceTree.SourceGroup => node.kind === 'sourceGroup' && node.sourceKind === kind)!;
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
	const rowFor = (parent: settingsGroupToggle.GroupToggle['parent']) => {
		const [row, ...children] = provider.getChildren(parent);
		assert.equal(row.kind, 'groupToggle');
		assert.deepEqual(children, parent.children);
		assert.strictEqual(row.parent, parent);
		return row;
	};
	const waitForSources = async (change?: () => unknown) => {
		const previous = change && scope();
		const loaded = () => scope() !== previous && scope()?.enabledCount !== undefined;
		if (loaded()) { return; }
		const ready = deferred<void>();
		const listener = provider.onDidChangeTreeData(() => {
			if (loaded()) { ready.resolve(); }
		});
		try {
			await change?.();
			await within(ready.promise);
		} finally { listener.dispose(); }
	};

	interface FormState {
		type: 'state'; sessionId: number; projectName: string; ruleTitle: string; origin: string;
		dirty: boolean; saving: boolean; error?: string; invalid: boolean; editId: number;
		fields: { key: string; value: string; saved: string; editable: boolean; options: { label: string; value: string }[] }[];
		options: { key: string; label: string; description?: string; type: string; min?: number; max?: number; integer?: boolean;
			value: string | number | boolean; saved: string | number | boolean; choices?: readonly string[]; error?: string }[];
	}
	let form: vscode.WebviewViewProvider;
	let latest: FormState;
	let receive: (message: unknown) => Promise<void>;
	let focus: string[];
	let warnings: string[];
	let discard: boolean;
	let rules: RuleDescriptor[];
	let states: Map<string, ProjectSettingsState>;
	const start = (api = service) => { subscriptions = register(context, api); };
	const edit = (node: Node) => commands.get('1c-platform-tools.projects.editCodeStyleRuleSettings')!(node);
	const send = (type: string, data = {}) => receive({ type, sessionId: latest.sessionId, ...data });
	const change = (key: string, value: string) => send('change', { key, value });
	const option = (key: string, value: unknown, valueAsNumber?: number | null) =>
		send('optionChange', valueAsNumber === undefined ? { key, value } : { key, value, valueAsNumber });
	const addOptions = (descriptor = builtin) => {
		rules = rules.map(rule => rule.id === descriptor.id ? { ...rule, options: optionSchema } : rule);
		for (const root of [a, b]) {
			const settings = states.get(root)!.settings!;
			states.set(root, { settings: { ...settings, rules: { ...settings.rules, [descriptor.id]: {
				...settings.rules[descriptor.id], options: { ...savedOptions, limit: root === a ? 2 : 10 },
			} } } });
		}
	};
	const mount = async () => {
		const disposed = new vscode.EventEmitter<void>();
		const webview = {
			onDidReceiveMessage: (listener: typeof receive) => {
				receive = listener;
				return new vscode.Disposable(() => undefined);
			},
			postMessage: (state: FormState) => { latest = state; return Promise.resolve(true); },
			asWebviewUri: (uri: vscode.Uri) => uri, cspSource: 'vscode-resource:',
		};
		await form.resolveWebviewView({ webview, onDidDispose: disposed.event } as unknown as vscode.WebviewView,
			{ state: undefined }, token);
		await receive({ type: 'ready' });
		return () => { disposed.fire(); disposed.dispose(); };
	};

	suiteSetup(async () => {
		const api = {
			...vscode, window: {
				createTreeView: (id: string, options: { treeDataProvider: SettingsTreeProvider | IssuesTreeProvider; manageCheckboxStateManually?: boolean }) => {
					if (options.treeDataProvider instanceof IssuesTreeProvider) {
						assert.equal(id, '1c-platform-tools-code-style-issues');
						issues = options.treeDataProvider;
						const subscribe = () => new vscode.Disposable(() => undefined);
						return { visible: true, onDidChangeVisibility: subscribe, onDidExpandElement: subscribe,
							onDidCollapseElement: subscribe, dispose: () => undefined };
					}
					assert.equal(id, '1c-platform-tools-code-style-settings');
					assert.equal(options.manageCheckboxStateManually, true);
					provider = options.treeDataProvider;
					return view;
				},
				registerFileDecorationProvider: () => new vscode.Disposable(() => undefined),
				showErrorMessage: (message: string) => { errors.push(message); return Promise.resolve(); },
				registerWebviewViewProvider: (id: string, registered: vscode.WebviewViewProvider) => {
					assert.equal(id, formId);
					form = registered;
					return new vscode.Disposable(() => undefined);
				},
				showWarningMessage: async (message: string, options: vscode.MessageOptions, action: string) => {
					assert.deepEqual(options, { modal: true });
					assert.equal(action, 'Не сохранять');
					warnings.push(message);
					return discard ? action : undefined;
				},
			}, commands: {
				registerCommand: (id: string, action: Command) => {
					commands.set(id, action);
					return new vscode.Disposable(() => commands.delete(id));
				},
				executeCommand: (action: string, key: string, value: unknown) => {
					if (action === 'setContext') { contexts.set(key, value); } else { focus.push(action); }
					return Promise.resolve();
				},
			},
		};
		const treeProvider = await loadSubject<{ SettingsTreeProvider: typeof SettingsTreeProvider }>('presentation/settingsTreeProvider.ts', {
			vscode: api,
			'../../../shared/workspaceProjects': {
				...workspaceProjects,
				currentRoot: () => workspaceProjects.projectOverride() ?? selected,
				projectsSnapshot: () => snapshot,
				onDidChangeProjects: (listener: () => void) => projectsChanged.event(listener),
				onDidChangeCurrentProject: (listener: () => void) => currentChanged.event(listener),
			},
			'../core/identity': identity, '../core/settingsSelection': {
				...settingsSelection,
				sourceChanges: (selection: ReturnType<typeof settingsSelection.sourceSelection>, conditions: readonly settingsSelection.SourceCondition[]) => {
					sourceSelections.push(conditions);
					return settingsSelection.sourceChanges(selection, conditions);
				},
			},
			'../sources/project/projectSource': { settingsProjectForSelection },
			'../../../shared/projectLayoutWatch': { onDidChangeProjectLayout: (listener: () => void) => layoutChanged.event(listener) },
			'./settingsTreeItem': settingsTreeItem, './settingsTreeModel': settingsTreeModel, './sourceSettingsTree': sourceTree,
			'./settingsGroupToggle': settingsGroupToggle,
		});
		const formProvider = await loadSubject('presentation/ruleSettingsView.ts', {
			vscode: api, './issuesTreeModel': issuesTreeModel, './rulePresentation': rulePresentation, './ruleOptionDraft': ruleOptionDraft,
			'../../../shared/webviewTemplate': webviewTemplate,
		});
		settingsPrototype = treeProvider.SettingsTreeProvider.prototype;
		const treeGrouping = await loadSubject('presentation/treeGrouping.ts', { vscode: api });
		({ registerCodeStyleSettingsView: register } = await loadSubject<{
			registerCodeStyleSettingsView: typeof registerCodeStyleSettingsView;
		}>('presentation/registerCodeStyleSettingsView.ts', {
			vscode: api, './ruleSettingsView': formProvider, './settingsTreeProvider': treeProvider, './sourceGitDecorations': sourceGitDecorations,
			'./treeGrouping': treeGrouping,
		}));
		({ registerCodeStyleViews: registerViews } = await loadSubject<{
			registerCodeStyleViews: typeof registerCodeStyleViews;
		}>('presentation/registerCodeStyleViews.ts', {
			vscode: api, './treeGrouping': treeGrouping, './issuesTreeProvider': { IssuesTreeProvider },
			'../registerCodeStyleFeature': { getCodeStyleService: () => undefined },
			'./registerCodeStyleSettingsView': { registerCodeStyleSettingsView: register },
		}));
	});

	setup(() => {
		subscriptions = [];
		selected = a;
		snapshot = { complete: true, projects: [a, b].map(root => ({
			root, name: 'Конфигурация', folder, subProject: false,
		})), candidates: [] };
		projectsChanged = new vscode.EventEmitter();
		layoutChanged = new vscode.EventEmitter();
		currentChanged = new vscode.EventEmitter();
		settingsChanged = new vscode.EventEmitter();
		rulesChanged = new vscode.EventEmitter();
		focus = []; warnings = []; discard = false;
		reads = []; writes = []; errors = []; rejectWrite = false;
		sourceWrites = [];
		sourceSelections = []; ruleSelections = [];
		const kinds = ['configuration', 'extension', 'extension', 'processor', 'processor', 'report', 'report'] as const;
		sources = new Map([a, b].map(root => [root, kinds.map((kind, index) => {
			const dir = path.join(root, kind, String(index));
			return { projectKey: identity.projectKeyOf(root), sourceKey: dir, root: dir, entry: path.join(dir, 'entry.xml'),
				kind, primary: index === 0, enabled: true, name: kind === 'extension' ? 'Совпадение' : kind + index, format: 'designer' };
		})]));
		commands = new Map(); contexts = new Map();
		memento = new Map([['1c-platform-tools.codeStyle.grouping', 'category']]);
		context = createMockExtensionContext(a, fixturePath('..', '..', '..'));
		context.workspaceState.get = <T>(key: string) => memento.get(key) as T;
		context.workspaceState.update = async (key, value) => { memento.set(key, value); };
		rules = [builtin, user];
		states = new Map([a, b].map(root => [root, { settings: {
			projectKey: identity.projectKeyOf(root), enabled: true, scanOnSave: false, maxConcurrency: 8,
			categories: { style: true, metadata: true, performance: true, security: true, reliability: true, compatibility: true },
			rules: { builtin: effective, user: { ...effective, ...enabled(root === b) } },
		} }]));
		let ruleWrites = Promise.resolve();
		service = {
			updateRuleSelection: (root, conditions) => {
				ruleSelections.push([root, conditions]);
				const operation = ruleWrites.then(() => settingsSelection.applyRuleSelection(identity.projectKeyOf(root), conditions,
					() => service.getSettingsState(root), changes => service.updateRuleSettings(root, changes))).then(() => {});
				ruleWrites = operation.catch(() => {});
				return operation;
			},
			getCheckModeState: async root => ({ projectKey: identity.projectKeyOf(root), mode: states.get(root)?.checkMode ?? 'all',
				gitState: 'available', repositories: [], sources: [], errors: [] }),
			updateCheckMode: async (root, mode) => { states.set(root, { ...states.get(root), checkMode: mode }); },
			getSettingsState: root => { reads.push(root); return states.get(root)!; },
			listRules: () => rules,
			getSourceSettingsState: async root => ({ projectKey: identity.projectKeyOf(root), sources: sources.get(root)! }),
			updateSourceSettings: async (root, changes) => {
				sourceWrites.push({ root, changes });
				if (rejectWrite) { throw new Error('доступ запрещён'); }
				const values = new Map(changes.map(change => [change.sourceKey, change.enabled]));
				sources.set(root, sources.get(root)!.map(source => ({ ...source, enabled: values.get(source.sourceKey) ?? source.enabled })));
			},
			onDidChangeRules: rulesChanged.event,
			onDidChangeSettings: settingsChanged.event,
			updateRuleSettings: async (root, changes) => {
				writes.push({ root, changes });
				if (rejectWrite) { throw new Error('доступ запрещён'); }
				const state = states.get(root)!;
				const { settings } = state;
				const next = { ...settings!, rules: { ...settings!.rules } };
				for (const { ruleId, patch } of changes) {
					next.rules[ruleId] = { ...next.rules[ruleId], ...patch, options: { ...next.rules[ruleId].options, ...patch.options },
						...(patch.enabled === undefined ? {} : enabled(patch.enabled)) };
				}
				states.set(root, { ...state, settings: next });
			},
		};
	});

	for (const initial of [false, true]) {
		test('096 A1: последний клик после задержанной записи, исходно ' + initial, async () => {
			const state = states.get(a)!;
			states.set(a, { ...state, settings: { ...state.settings!, rules: { ...state.settings!.rules,
				user: { ...state.settings!.rules.user, ...enabled(initial) } } } });
			start();
			const node = findRule('user');
			const pending = deferred<void>();
			const original = service.updateRuleSettings;
			let n = 0;
			service.updateRuleSettings = async (root, changes) => {
				if (++n === 1) { await pending.promise; }
				return original(root, changes);
			};
			const first = toggles(node, initial ? vscode.TreeItemCheckboxState.Unchecked : vscode.TreeItemCheckboxState.Checked);
			const last = toggles(node, initial ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked);
			pending.resolve();
			await Promise.all([first, last]);
			assert.deepEqual(writes.map(write => write.changes[0].patch.enabled), [!initial, initial]);
			assert.equal(states.get(a)?.settings?.rules.user.configuredEnabled, initial);
		});
	}

	teardown(() => {
		for (const disposable of [...subscriptions, projectsChanged, layoutChanged, currentChanged, settingsChanged, rulesChanged]) {
			disposable.dispose();
		}
	});

	test('038-10-0003: все команды группировки независимы, регистрация только восстанавливает выбор', async () => {
		const issuesKey = '1c-platform-tools.codeStyle.grouping';
		memento.set(groupingKey, 'unknown');
		const issueChange = mock.method(IssuesTreeProvider.prototype, 'setGrouping');
		const settingsChange = mock.method(settingsPrototype, 'setGrouping');
		const update = mock.method(context.workspaceState, 'update');
		try {
			const restore = (issueMode: string, settingsMode: string) => {
				contexts.clear();
				subscriptions = registerViews(context);
				assert.deepEqual([issues['mode'], provider['mode']], [issueMode, settingsMode]);
				assert.deepEqual([contexts.get(issuesKey), contexts.get(groupingKey)], [issueMode, settingsMode]);
				assert.deepEqual([issueChange.mock.callCount(), settingsChange.mock.callCount(), update.mock.callCount()], [0, 0, 0]);
			};
			restore('category', 'severity');
			for (const [prefix, key, other] of [['', issuesKey, groupingKey], ['Settings', groupingKey, issuesKey]]) {
				const unchanged = memento.get(other);
				for (const suffix of ['', 'Active']) {
					for (const name of (prefix ? ['Severity', 'Area', 'Category'] : ['Severity', 'Category', 'Area'])) {
						const mode = name.toLowerCase();
						const pending = commands.get('1c-platform-tools.codeStyle.groupBy' + prefix + name + suffix)!();
						assert.equal(prefix ? provider['mode'] : issues['mode'], mode);
						assert.equal(contexts.get(key), mode);
						assert.equal(memento.get(key), mode);
						assert.equal(memento.get(other), unchanged);
						await pending;
					}
				}
			}
			assert.deepEqual([issueChange.mock.callCount(), settingsChange.mock.callCount(), update.mock.callCount()], [6, 6, 12]);
			for (const sub of subscriptions) { sub.dispose(); }
			for (const spy of [issueChange, settingsChange, update]) { spy.mock.resetCalls(); }
			restore('area', 'category');
			assert.deepEqual([writes, sourceWrites], [[], []]);
		} finally {
			issueChange.mock.restore();
			settingsChange.mock.restore();
			update.mock.restore();
		}
	});

	test('121 M1: в заголовке и меню настроек доступна только команда смены текущего режима', async () => {
		type Entry = { command: string; group?: string; when?: string };
		const manifest = JSON.parse(await fs.readFile(context.asAbsolutePath('package.json'), 'utf8'));
		const { commands, menus }: { commands: Entry[]; menus: Record<string, Entry[]> } = manifest.contributes;
		for (const command of [enableTouch, disableTouch]) {
			assert.equal(isCommandExposedToMcp(command), false);
			const matches = (item: Entry) => item.command === command;
			assert.equal(commands.filter(matches).length, 1);
			assert.deepEqual(menus.commandPalette.filter(matches), [{ command, when: 'false' }]);
			const when = `view == ${listId} && ${command === enableTouch ? '!' : ''}${touchKey}`;
			const actions = menus['view/title'].filter(matches);
			assert.deepEqual(actions.map(item => item.group?.split('@')[0]).sort(), ['navigation', 'touchMode']);
			assert.deepEqual(actions.map(item => item.when), [when, when]);
		}
	});

	test('121 M1: режим сохраняется один раз, восстанавливается только в своей рабочей области', async () => {
		const updates = mock.method(context.workspaceState, 'update');
		const check = (on: boolean) => {
			assert.equal(contexts.get(touchKey), on);
			assert.equal(stateOf(findGroup('warning')), on ? undefined : unchecked);
		};
		const reopen = (workspace: Map<string, unknown>) => {
			for (const sub of subscriptions) { sub.dispose(); }
			assert.ok(!commands.has(enableTouch) && !commands.has(disableTouch));
			contexts.clear();
			memento = workspace;
			start();
		};
		try {
			start();
			await waitForSources();
			check(false);
			assert.equal(updates.mock.callCount(), 0);
			const original = provider;
			const changes: unknown[] = [];
			subscriptions.push(provider.onDidChangeTreeData(() => changes.push(stateOf(findGroup('warning')))));
			await commands.get(enableTouch)!();
			await commands.get(enableTouch)!();
			check(true);
			assert.strictEqual(provider, original);
			assert.deepEqual([changes, reads], [[undefined], [a]]);
			assert.deepEqual(updates.mock.calls.map(call => call.arguments), [[touchKey, true]]);
			const saved = memento;
			reopen(new Map([[touchKey, 'true']]));
			check(false);
			reopen(saved);
			check(true);
			assert.equal(updates.mock.callCount(), 1);
			await commands.get(disableTouch)!();
			check(false);
			assert.equal(saved.get(touchKey), false);
			assert.deepEqual([writes, sourceWrites], [[], []]);
		} finally { updates.mock.restore(); }
	});

	test('121 M1: повтор во время сохранения и отказ не переключают дерево, повтор после отказа разрешён', async () => {
		const gate = deferred<void>();
		const attempts: unknown[] = [];
		const save = context.workspaceState.update;
		context.workspaceState.update = async (key, value) => {
			attempts.push([key, value]);
			if (attempts.length === 1) {
				await gate.promise;
				throw new Error('отказ хранилища');
			}
			await save(key, value);
		};
		start();
		const enable = commands.get(enableTouch)!;
		const pending = enable();
		try {
			await within(Promise.resolve(enable()));
			assert.deepEqual(attempts, [[touchKey, true]]);
			assert.deepEqual([contexts.get(touchKey), stateOf(findGroup('warning'))], [false, unchecked]);
		} finally {
			gate.resolve();
			await pending;
		}
		assert.equal(errors.length, 1);
		assert.match(errors[0], /отказ хранилища/);
		assert.deepEqual([memento.has(touchKey), contexts.get(touchKey), stateOf(findGroup('warning'))], [false, false, unchecked]);
		await enable();
		assert.deepEqual([memento.get(touchKey), contexts.get(touchKey), stateOf(findGroup('warning'))], [true, true, undefined]);
	});

	for (const [mode, key, before, after] of [
		['scope', 'all', 6, 7], ['sourceGroup', 'extensions', 2, 0],
		['severity', 'warning', 1, 2], ['category', 'style', 0, 2], ['area', 'bsl', 2, 0],
	] as const) {
		test('121 M2: отдельный выбор и пакетная запись — ' + mode, async () => {
			const parent = () => mode === 'scope' ? scope() : mode === 'sourceGroup' ? sourceGroup('extension') : findGroup(key);
			const [primary, first, second] = sources.get(a)!;
			if (mode === 'scope') { sources.get(a)![0] = { ...primary, enabled: false }; }
			const settings = states.get(a)!.settings!;
			rules.push({ ...user, id: 'neighbor' });
			states.set(a, { settings: { ...settings, rules: {
				builtin: { ...effective, configuredEnabled: before > 0, enabled: false },
				user: { ...effective, ...enabled(before === 2) },
				neighbor: { ...effective, category: 'metadata', area: 'forms', severity: 'hint' },
			} } });
			memento.set(groupingKey, mode);
			start();
			await waitForSources();
			const node = parent();
			const children = [...provider.getChildren(node)];
			const oldItem = provider.getTreeItem(node);
			const previous = after === 0 ? checked : unchecked;
			assert.equal(stateOf(node), previous);
			await commands.get(enableTouch)!();
			const item = provider.getTreeItem(node);
			assert.deepEqual([item.id, item.collapsibleState, item.command, item.checkboxState],
				[oldItem.id, oldItem.collapsibleState, undefined, undefined]);
			const row = rowFor(node);
			const toggle = provider.getTreeItem(row);
			assert.ok(toggle.id && toggle.id !== item.id);
			assert.equal(provider.getTreeItem(rowFor(node)).id, toggle.id);
			assert.deepEqual([toggle.collapsibleState, toggle.command, toggle.contextValue, provider.getChildren(row)],
				[vscode.TreeItemCollapsibleState.None, undefined, undefined, []]);
			assert.ok(toggle.accessibilityInformation?.label);
			assert.deepEqual([node.enabledCount, stateOf(row), node.children], [before, previous, children]);
			await edit(row);
			assert.equal(contexts.get(propertiesKey), false);
			assert.deepEqual([ruleSelections, sourceSelections, writes, sourceWrites], [[], [], [], []]);

			const value = after > 0;
			const next = value ? checked : unchecked;
			const sourcesChanged = mode === 'scope' || mode === 'sourceGroup';
			if (sourcesChanged) { await waitForSources(() => toggles(row, next)); }
			else { await toggles(row, next); }
			const current = parent();
			assert.deepEqual([current.enabledCount, stateOf(rowFor(current))], [after, next]);
			if (sourcesChanged) {
				assert.deepEqual(sourceSelections, [[{ group: key, enabled: value }]]);
				const changed = mode === 'scope' ? [primary] : [first, second];
				assert.deepEqual(sourceWrites, [{ root: a, changes: changed.map(({ sourceKey }) => ({ sourceKey, enabled: value })) }]);
				assert.deepEqual(sources.get(a)!.map(source => source.enabled), [true, value, value, true, true, true, true]);
				assert.deepEqual([writes, ruleSelections], [[], []]);
			} else {
				assert.deepEqual(ruleSelections, [[a, [{ [mode]: key, enabled: value }]]]);
				const ids = before === 1 ? [user.id] : [builtin.id, user.id];
				assert.deepEqual(writes, [{ root: a, changes: ids.map(ruleId => ({ ruleId, patch: { enabled: value } })) }]);
				assert.deepEqual([builtin.id, user.id, 'neighbor'].map(id => stateOf(findRule(id))), [next, next, checked]);
				assert.deepEqual([sourceWrites, sourceSelections], [[], []]);
			}
			await commands.get(disableTouch)!();
			assert.equal(stateOf(current), next);
			assert.deepEqual(provider.getChildren(current), current.children);
		});
	}

	test('121 M2: пустая группа, корень правил и сообщение не получают общий выбор, доступная ветка работает', async () => {
		memento.set(touchKey, true);
		sources.set(a, []);
		start();
		const [message] = provider.getChildren(scope());
		assert.equal(message.kind, 'message');
		assert.equal(stateOf(message), undefined);
		assert.deepEqual(provider.getChildren(message), []);
		assert.equal(stateOf(rowFor(findGroup('warning'))), unchecked);
		await waitForSources();
		assert.deepEqual(provider.getChildren(scope()), []);
		assert.deepEqual(provider.getChildren(findGroup('hint')), []);
		assert.ok(ruleGroups().every(node => node.kind === 'group'));
		assert.equal(stateOf(provider.getChildren().find(node => node.kind === 'rules')!), undefined);
	});

	test('121 M3: устаревшие строки, скрытые родители и актуальный лист в одном событии', async () => {
		memento.set(touchKey, true);
		start();
		await waitForSources();
		const first = rowFor(findGroup('warning'));
		const all = rowFor(scope());
		const extensions = rowFor(sourceGroup('extension'));
		assert.equal(new Set([first, all, extensions].map(row => provider.getTreeItem(row).id)).size, 3);
		await activateCheckbox({ items: [[first.parent, checked], [all.parent, unchecked], [extensions.parent, unchecked]] });
		assert.deepEqual([ruleSelections, sourceSelections], [[], []]);
		const settings = states.get(a)!.settings!;
		states.set(a, { settings: { ...settings, rules: { ...settings.rules, user: effective } } });
		settingsChanged.fire({ projectKey: identity.projectKeyOf(a) });
		const fresh = rowFor(findGroup('warning'));
		assert.equal(first.parent.id, fresh.parent.id);
		assert.notEqual(provider.getTreeItem(first).id, provider.getTreeItem(fresh).id);
		assert.deepEqual([fresh.parent.enabledCount, stateOf(fresh)], [2, checked]);
		await toggles(first, unchecked);
		await commands.get('1c-platform-tools.codeStyle.groupBySettingsArea')!();
		await toggles(fresh, unchecked);
		const oldProject = rowFor(findGroup('bsl'));
		changeProject(b);
		await toggles(oldProject, unchecked);
		const previous = rowFor(findGroup('bsl'));
		await commands.get(disableTouch)!();
		await toggles(previous, unchecked);
		await commands.get(enableTouch)!();
		const current = rowFor(findGroup('bsl'));
		assert.strictEqual(current.parent, previous.parent);
		assert.notEqual(provider.getTreeItem(previous).id, provider.getTreeItem(current).id);
		assert.deepEqual([ruleSelections, sourceSelections, writes, sourceWrites], [[], [], [], []]);
		await activateCheckbox({ items: [[previous, unchecked], [findRule(user.id), unchecked], [extensions, unchecked]] });
		assert.deepEqual(ruleSelections, [[b, [{ ruleIds: [user.id], enabled: false }]]]);
		assert.deepEqual(writes, [{ root: b, changes: [{ ruleId: user.id, patch: { enabled: false } }] }]);
		assert.deepEqual([sourceSelections, sourceWrites, stateOf(findRule(builtin.id))], [[], [], checked]);
		rejectWrite = true;
		const rejected = rowFor(findGroup('bsl'));
		const published = new Map<Node, ReturnType<typeof stateOf>>();
		const listener = provider.onDidChangeTreeData(() => {
			const row = provider.getChildren(findGroup('bsl')).find(node => node.kind === 'groupToggle');
			if (row) { published.set(row, stateOf(row)); }
		});
		try { await toggles(rejected, checked); }
		finally { listener.dispose(); }
		assert.equal(writes.length, 2);
		assert.match(errors.at(-1)!, /доступ запрещён/);
		const restored = rowFor(findGroup('bsl'));
		assert.notStrictEqual(restored, rejected);
		assert.equal(published.get(restored), unchecked);
	});

	test('121 M3: начатый пакет остаётся в A и не заменяет дерево B после записи', async () => {
		const gate = deferred<void>();
		const entered = deferred<void>();
		const save = service.updateRuleSettings;
		service.updateRuleSettings = async (root, changes) => {
			entered.resolve();
			await gate.promise;
			await save(root, changes);
		};
		memento.set(touchKey, true);
		start();
		await waitForSources();
		const projectA = sources.get(a)!.filter(source => source.kind === 'extension');
		const pending = activateCheckbox({ items: [
			[rowFor(findGroup('warning')), checked], [findRule(builtin.id), unchecked],
			[rowFor(sourceGroup('extension')), unchecked],
		] });
		let groupB: Node;
		try {
			await within(entered.promise);
			changeProject(b);
			await waitForSources();
			groupB = rowFor(findGroup('warning'));
		} finally {
			gate.resolve();
			await pending;
		}
		assert.deepEqual(ruleSelections, [[a, [{ severity: 'warning', enabled: true }, { ruleIds: [builtin.id], enabled: false }]]]);
		assert.deepEqual(sourceWrites, [{ root: a, changes: projectA.map(({ sourceKey }) => ({ sourceKey, enabled: false })) }]);
		assert.strictEqual(rowFor(findGroup('warning')), groupB);
		assert.equal(stateOf(rowFor(sourceGroup('extension'))), checked);
	});

	test('строка режима переключает зафиксированный проект и игнорирует повторное нажатие во время записи', async () => {
		const gate = deferred<void>(), persisted: string[] = [];
		const save = service.updateCheckMode;
		service.updateCheckMode = async (root, mode) => {
			persisted.push(root);
			await gate.promise;
			await save(root, mode);
		};
		start();
		await Promise.resolve();
		const toggle = commands.get('1c-platform-tools.codeStyle.toggleCheckMode')!;
		const node = modeNode(), item = provider.getTreeItem(node);
		assert.equal(node.mode, 'all');
		assert.equal(item.command?.command, '1c-platform-tools.codeStyle.toggleCheckMode');
		assert.deepEqual(item.command?.arguments, [node]);
		assert.equal(item.checkboxState, undefined);
		const first = toggle(node);
		await toggle(node);
		changeProject(b);
		await toggle(node);
		gate.resolve();
		await first;
		assert.deepEqual(persisted, [a]);
		assert.equal(modeNode().mode, 'all');
		assert.equal(modeNode().projectKey, identity.projectKeyOf(b));
		changeProject(a);
		await Promise.resolve();
		const current = modeNode();
		assert.equal(current.mode, 'changes');
		assert.equal(current.id, item.id);
		await toggle(current);
		assert.equal(states.get(a)?.checkMode, 'all');
	});

	test('отложенное определение Git не изменяет новый проект, ошибка записи видна в настройках', async () => {
		const delayed = deferred<Awaited<ReturnType<SettingsService['getCheckModeState']>>>();
		const api = { ...service, getCheckModeState: (root: string) => root === a ? delayed.promise : service.getCheckModeState(root),
			updateCheckMode: async () => { throw new Error('Git недоступен'); } };
		start(api);
		assert.deepEqual([modeNode().mode ?? 'all', modeNode().modeError], ['all', undefined]);
		changeProject(b);
		await Promise.resolve();
		delayed.resolve({ projectKey: identity.projectKeyOf(a), gitState: 'error', mode: 'changes', reason: 'тайм-аут',
			repositories: [], sources: [], errors: [] });
		await Promise.resolve();
		const node = modeNode();
		assert.deepEqual([node.mode, node.modeError], ['all', undefined]);
		assert.equal(node.projectKey, identity.projectKeyOf(b));
		await commands.get('1c-platform-tools.codeStyle.toggleCheckMode')!(node);
		assert.deepEqual(errors, ['Git недоступен']);
		assert.deepEqual([modeNode().mode, modeNode().modeError], ['all', undefined]);
	});

	test('ID-020-08-0015: область проверки сохраняет лист, группу и весь проект пакетно', async () => {
		start();
		assert.deepEqual(provider.getChildren().map(node => node.kind).sort(), ['checkMode', 'rules', 'scope']);
		assert.equal(stateOf(scope()), undefined);
		assert.deepEqual(scope().children.map(node => node.kind), ['message']);
		await Promise.resolve();
		assert.equal(stateOf(scope()), checked);
		const initialKeys = scope().leaves.map(node => node.source.sourceKey).sort();
		assert.deepEqual([initialKeys.length, new Set(initialKeys).size], [7, 7]);
		assert.equal(scope().children.length, 4);
		assert.equal(scope().children.filter(node => node.kind === 'source' && node.source.primary).length, 1);
		for (const kind of ['extension', 'processor', 'report'] as const) {
			assert.equal(provider.getChildren(sourceGroup(kind)).length, 2);
		}
		await edit(sourceGroup('extension').children[0]);
		assert.equal(contexts.get(propertiesKey), false);
		const [first, second] = sourceGroup('extension').children;
		assert.notEqual(provider.getTreeItem(first).description, provider.getTreeItem(second).description);
		assert.notEqual(provider.getTreeItem(first).tooltip, provider.getTreeItem(second).tooltip);
		assert.notEqual(first.id, second.id);
		await toggles(first, unchecked);
		assert.deepEqual(sourceWrites[0], { root: a, changes: [{ sourceKey: first.source.sourceKey, enabled: false }] });
		const leaf = (key: string) => scope().leaves.find(node => node.source.sourceKey === key)!;
		assert.equal(leaf(first.source.sourceKey).id, first.id);
		assert.equal(stateOf(leaf(first.source.sourceKey)), unchecked);
		assert.equal(stateOf(sourceGroup('extension')), unchecked);
		await toggles(first, checked); // Pending event from the previous tree.
		assert.equal(sourceWrites.length, 1);
		const mixed = sourceGroup('extension');
		await commands.get('1c-platform-tools.codeStyle.groupBySettingsArea')!();
		assert.strictEqual(sourceGroup('extension'), mixed);
		await toggles(mixed, checked);
		assert.deepEqual(sourceWrites[1], { root: a, changes: [{ sourceKey: first.source.sourceKey, enabled: true }] });
		await toggles(sourceGroup('extension'), unchecked);
		assert.deepEqual(sourceGroup('extension').children.map(stateOf), [unchecked, unchecked]);
		await toggles(leaf(second.source.sourceKey), checked);
		assert.equal(stateOf(leaf(second.source.sourceKey)), checked);
		await toggles(scope(), checked);
		assert.equal(stateOf(scope()), checked);
		await toggles(scope(), unchecked);
		assert.equal(stateOf(scope()), unchecked);
		assert.deepEqual(scope().leaves.map(node => node.source.sourceKey).sort(), initialKeys);
		assert.ok(scope().leaves.every(node => stateOf(node) === unchecked));
		assert.deepEqual(sourceWrites.map(write => write.changes.length), [1, 1, 2, 1, 1, 7]);
		rejectWrite = true;
		await toggles(scope(), checked);
		assert.match(errors.at(-1)!, /Не удалось сохранить.*доступ запрещён/);
		assert.deepEqual(scope().leaves.map(node => [node.source.sourceKey, stateOf(node)]).sort(), initialKeys.map(key => [key, unchecked]).sort());
		assert.deepEqual(writes, []);
		assert.equal(findGroup('bsl').enabledCount, 1);
	});

	test('#94 A5: галочка группы и MCP выбирают одинаковые источники при закрытой панели', async () => {
		const original = sources.get(a)!;
		start();
		await Promise.resolve();
		await toggles(sourceGroup('extension'), unchecked);
		assert.equal(sourceWrites.length, 1);
		const fromPanel = sourceWrites[0].changes;
		assert.deepEqual(fromPanel.map(change => change.sourceKey),
			original.filter(source => source.kind === 'extension').map(source => source.sourceKey));
		assert.ok(sources.get(a)!.find(source => source.primary)?.enabled);
		for (const sub of subscriptions) { sub.dispose(); }
		subscriptions = [];
		sources.set(a, original);
		const registry = new ActionRegistry();
		for (const action of settingsActions) { registry.register(action); }
		const dispatcher = new ActionDispatcher(registry, (_root, _effect, run) => run({
			projectRoot: a, projectKey: identity.projectKeyOf(a),
			listRules: () => service.listRules(),
			getSettingsState: () => service.getSettingsState(a),
			getCheckModeState: () => service.getCheckModeState(a),
			updateCheckMode: mode => service.updateCheckMode(a, mode),
			getSourceSettingsState: () => service.getSourceSettingsState(a),
			updateSourceSettings: changes => service.updateSourceSettings(a, changes),
			updateRuleSettings: changes => service.updateRuleSettings(a, changes),
			readIssueSnapshot: async () => assert.fail('Настройки не читают замечания'),
		}), effect => effect === 'read' || effect === 'settingsWrite');
		const inspected = await dispatcher.dispatch('getSettings', { action: 'getSettings', section: 'sources' }, a);
		assert.ok(inspected.success, JSON.stringify(inspected.error));
		const changed = await dispatcher.dispatch('setSources', {
			action: 'setSources', changes: [{ group: 'extensions', enabled: false }],
		}, a);
		assert.ok(changed.success, JSON.stringify(changed.error));
		assert.deepEqual(changed.data, { projectKey: identity.projectKeyOf(a), selectedCount: 2, changedCount: 2 });
		assert.deepEqual(sourceWrites.slice(1), [{ root: a, changes: fromPanel }]);
		assert.ok(sources.get(a)!.find(source => source.primary)?.enabled);
	});

	test('раскладка без основной конфигурации, пустые группы, изменения через сервис и ошибки чтения', async () => {
		const [main, extension] = sources.get(a)!;
		start();
		await Promise.resolve();
		sources.set(a, [{ ...main, primary: false }, { ...extension, enabled: false }]);
		layoutChanged.fire();
		await Promise.resolve();
		assert.equal(scope().children.length, 2);
		assert.ok(scope().leaves.every(node => !node.source.primary));
		assert.equal(stateOf(sourceGroup('extension')), unchecked);
		assert.equal(stateOf(sourceGroup('configuration')), checked);
		assert.equal(sourceGroup('configuration').children[0].source.sourceKey, main.sourceKey);
		sources.set(a, []);
		settingsChanged.fire({ projectKey: identity.projectKeyOf(a) });
		await Promise.resolve();
		assert.deepEqual(scope().children, []);
		assert.equal(stateOf(scope()), unchecked);
		await toggles(scope(), checked);
		assert.deepEqual(sourceWrites, []);
		service.getSourceSettingsState = async () => { throw new Error('ошибка раскладки'); };
		layoutChanged.fire();
		await Promise.resolve();
		const [error] = scope().children;
		assert.equal(error.kind, 'message');
		assert.match(String(provider.getTreeItem(error).label), /ошибка раскладки/);
		assert.equal(stateOf(scope()), undefined);
		assert.equal(stateOf(error), undefined);
		assert.equal(stateOf(findRule(builtin.id)), checked);
	});

	test('ID-020-08-0031: запоздалый ответ A → B → A и ответ с чужим projectKey не подменяют выбранный проект', async () => {
		const pending = deferred<SourceSettingsState>();
		const get = service.getSourceSettingsState;
		start({ ...service, getSourceSettingsState: root => {
			const result = get(root);
			if (root === a && reads.length === 1) { return pending.promise; }
			return result;
		} });
		const oldRule = findRule(builtin.id);
		changeProject(b);
		await Promise.resolve();
		const oldScope = scope();
		assert.equal(oldScope.projectKey, identity.projectKeyOf(b));
		sources.set(a, []);
		changeProject(a);
		await Promise.resolve();
		pending.resolve({ projectKey: identity.projectKeyOf(a), sources: sources.get(b)! });
		await Promise.resolve();
		assert.deepEqual(scope().leaves, []);
		await toggles(oldScope, unchecked);
		await toggles(oldRule, unchecked);
		assert.deepEqual(sourceWrites, []);
		assert.deepEqual(writes, []);
		for (const sub of subscriptions) { sub.dispose(); }
		start({ ...service, getSourceSettingsState: () => get(b) });
		await Promise.resolve();
		assert.match(String(provider.getTreeItem(scope().children[0]).label), /другого проекта/);
		assert.equal(stateOf(scope()), undefined);
	});

	test('пакетная запись свёрнутой группы, индивидуальная галочка, повторное чтение при отказе', async () => {
		start();
		const group = findGroup('warning');
		assert.equal(provider.getTreeItem(group).collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
		assert.equal(stateOf(group), unchecked);
		await toggles(group, checked);
		assert.deepEqual(writes, [{ root: a, changes: [
			{ ruleId: user.id, patch: { enabled: true } },
		] }]);
		assert.equal(stateOf(findGroup('warning')), checked);
		await toggles(findGroup('warning'), unchecked);
		assert.equal(writes.length, 2);
		assert.deepEqual(findGroup('warning').children.map(stateOf), [unchecked, unchecked]);
		await toggles(findRule(user.id), checked);
		assert.deepEqual(writes[2], { root: a, changes: [{ ruleId: user.id, patch: { enabled: true } }] });
		assert.equal(stateOf(findRule(user.id)), checked);
		await commands.get('1c-platform-tools.codeStyle.groupBySettingsArea')!();
		assert.equal(contexts.get(groupingKey), 'area');
		assert.equal(memento.get(groupingKey), 'area');
		assert.equal(memento.get('1c-platform-tools.codeStyle.grouping'), 'category');
		assert.equal(writes.length, 3);
		assert.equal(findGroup('bsl').enabledCount, 1);
		for (const sub of subscriptions) { sub.dispose(); }
		start();
		assert.deepEqual(findGroup('bsl').children.map(node => [node.rule.id, stateOf(node)]).sort(),
			[[builtin.id, unchecked], [user.id, checked]].sort());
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
		assert.deepEqual(provider.getChildren(), before);
		const first = view.message!;
		assert.ok(first);
		assert.equal(stateOf(findRule(user.id)), unchecked);
		changeProject(b);
		assert.notEqual(view.message, first);
		assert.equal(stateOf(findRule(user.id)), checked);
		changeProject(a);
		assert.equal(stateOf(findRule(user.id)), unchecked);
		const current = states.get(a)!;
		const old = findRule(user.id);
		await edit(old);
		await mount();
		states.set(a, { settings: { ...current.settings!, rules: { builtin: effective } },
			error: 'Недопустимая область', ruleErrors: { user: 'Недопустимая область' } });
		settingsChanged.fire({ projectKey: identity.projectKeyOf(a) });
		assert.equal(view.message, first);
		assert.equal(contexts.get(propertiesKey), false);
		const entry = ruleGroups().find(node => node.kind === 'message')!;
		const error = provider.getTreeItem(entry);
		assert.match(String(error.label), /user.*Недопустимая область/);
		assert.equal(error.command, undefined);
		assert.equal(error.checkboxState, undefined);
		assert.equal(error.contextValue, undefined);
		assert.deepEqual(provider.getChildren(entry), []);
		await edit(entry);
		await toggles(entry, checked);
		assert.equal(contexts.get(propertiesKey), false);
		await toggles(old, checked);
		assert.equal(writes.length, 0);
		assert.equal(findRule(user.id), undefined);
		assert.deepEqual(findGroup('warning').children.map(node => node.rule.id), [builtin.id]);
		await toggles(findGroup('warning'), unchecked);
		await toggles(findRule(builtin.id), checked);
		await edit(findRule(builtin.id));
		settingsChanged.fire({ projectKey: identity.projectKeyOf(a) });
		assert.equal(contexts.get(propertiesKey), true);
		await change('severity', 'hint');
		await send('save');
		assert.deepEqual(writes.map(write => write.changes), [
			[{ ruleId: builtin.id, patch: { enabled: false } }], [{ ruleId: builtin.id, patch: { enabled: true } }],
			[{ ruleId: builtin.id, patch: { severity: 'hint' } }],
		]);
		states.set(a, { error: 'Ошибка чтения общих настроек' });
		settingsChanged.fire({ projectKey: identity.projectKeyOf(a) });
		const groups = ruleGroups(), [message] = groups;
		assert.deepEqual(groups.map(node => node.kind), ['message']);
		assert.match(String(provider.getTreeItem(message).label), /Ошибка чтения общих настроек/);
		assert.equal(stateOf(message), undefined);
		states.set(a, current);
		settingsChanged.fire({ projectKey: identity.projectKeyOf(a) });
		assert.ok(findRule(user.id));
		assert.equal(view.message, first);
		rules = [builtin];
		rulesChanged.fire({ kind: 'added', ruleIds: [builtin.id] });
		assert.equal(findRule(user.id), undefined);
		snapshot = { complete: true, projects: [], candidates: [{
			root: b, name: 'Конфигурация', displayName: 'Конфигурация без packagedef', folder, kind: 'folder',
			configuration: { dir: b, name: 'Конфигурация', format: 'designer', isExtension: false },
		}] };
		changeProject(b);
		assert.equal(modeNode().projectKey, identity.projectKeyOf(b));
		assert.ok(view.message?.includes(snapshot.candidates[0].displayName!));
		assert.equal(stateOf(findRule(builtin.id)), checked);
		snapshot = { complete: false, projects: [], candidates: [] };
		projectsChanged.fire();
		assert.deepEqual(provider.getChildren(), []);
		const pendingMessage = view.message;
		assert.ok(pendingMessage);
		changeProject(undefined);
		snapshot = { ...snapshot, complete: true };
		projectsChanged.fire();
		assert.deepEqual(provider.getChildren(), []);
		assert.equal(view.description, undefined);
		assert.ok(view.message && view.message !== pendingMessage);
		assert.equal(writes.length, 3);
	});

	test('шестерёнка открывает три эффективных свойства, встроенному правилу сохраняется только важность', async () => {
		const settings = states.get(a)!.settings!;
		states.set(a, { settings: { ...settings, rules: { ...settings.rules, builtin: { ...effective, severity: 'error' } } } });
		start();
		assert.equal(contexts.get(propertiesKey), false);
		await edit(findGroup('error'));
		assert.equal(contexts.get(propertiesKey), false);
		await edit(findRule(builtin.id));
		assert.equal(contexts.get(propertiesKey), true);
		assert.equal(focus.at(-1), formId + '.focus');
		await mount();
		assert.equal(latest.type, 'state');
		assert.deepEqual(latest.options, []);
		assert.equal(view.message, 'Проект: ' + latest.projectName);
		assert.equal(latest.origin, 'builtin');
		assert.equal(latest.ruleTitle, builtin.title);
		assert.deepEqual(latest.fields.map(({ key, value, editable, options }) => [key, value, editable, options.length]), [
			['area', 'bsl', false, 5], ['category', 'style', false, 6], ['severity', 'error', true, 4],
		]);
		assert.deepEqual(latest.fields[2].options.map(({ value }) => value).sort(), ['error', 'hint', 'information', 'warning']);
		await change('area', 'forms');
		await change('severity', 'invalid');
		await change('enabled', 'true');
		await send('save');
		assert.equal(latest.dirty, false);
		await change('severity', 'hint');
		await change('severity', 'error');
		assert.equal(latest.dirty, false);
		await change('severity', 'hint');
		await send('save', { projectKey: b });
		assert.deepEqual(writes, []);
		await send('save');
		assert.deepEqual(writes, [{ root: a, changes: [{ ruleId: builtin.id, patch: { severity: 'hint' } }] }]);
		assert.equal(contexts.get(propertiesKey), true);
		assert.equal(latest.dirty, false);
		assert.equal(latest.fields[2].saved, 'hint');
		await send('back');
		assert.equal(contexts.get(propertiesKey), false);
		assert.equal(focus.at(-1), listId + '.focus');
		assert.deepEqual(warnings, []);
		await edit(findRule(builtin.id));
		assert.equal(latest.fields[2].value, 'hint');
		assert.equal(writes.length, 1);
	});

	test('параметры встроенного правила и важность сохраняются одним частичным patch', async () => {
		addOptions();
		start();
		await edit(findRule(builtin.id));
		await mount();
		assert.deepEqual(latest.options.map(({ key, type, saved, label }) => [key, type, saved, label]), [
			['limit', 'number', 2, 'Максимум'], ['checked', 'boolean', false, 'checked'],
			['severity', 'string', '  текст', 'severity'], ['mode', 'enum', 'B', 'mode'],
		]);
		assert.deepEqual(latest.options[3].choices, ['A', 'B']);
		assert.deepEqual([latest.options[0].min, latest.options[0].max, latest.options[0].integer, latest.options[0].description],
			[1, 10, true, 'Число строк']);
		await send('optionChange', { key: 'constructor', value: 'нет', editId: 999 });
		await send('optionChange', { key: 'checked', value: 'false', editId: 998 });
		await option('mode', 'неизвестно');
		await option('limit', 5);
		assert.equal(latest.dirty, false);
		await change('area', 'forms');
		await send('optionChange', { key: 'checked', value: true, editId: 1 });
		assert.equal(latest.editId, 1);
		assert.equal(latest.options[1].value, true);
		await option('checked', false);
		assert.equal(latest.dirty, false);
		await option('mode', 'A');
		await option('severity', '  ');
		await change('severity', 'hint');
		await option('limit', '8', 8);
		await option('limit', '2', 2);
		rejectWrite = true;
		await send('save');
		assert.match(latest.error!, /доступ запрещён/);
		assert.equal(latest.options[2].value, '  ');
		rejectWrite = false;
		await send('save');
		const patch = { severity: 'hint', options: { mode: 'A', severity: '  ' } };
		assert.deepEqual(writes.map(write => write.changes), Array(2).fill([{ ruleId: builtin.id, patch }]));
		assert.equal(latest.dirty, false);
		await send('back');
		await edit(findRule(builtin.id));
		assert.deepEqual(latest.options.map(field => field.saved), [2, false, '  ', 'A']);
		await option('severity', '');
		assert.equal(latest.options[2].value, '');
		await option('severity', '  ');
		await change('severity', 'error');
		await send('save');
		assert.deepEqual(writes[2].changes, [{ ruleId: builtin.id, patch: { severity: 'error' } }]);
	});

	test('ошибочный числовой черновик блокирует прямое сохранение и переживает скрытие формы', async () => {
		addOptions(user);
		start();
		await edit(findRule(user.id));
		const hide = await mount();
		await option('checked', true);
		for (const [text, numeric] of [['', null], ['1.5', 1.5], ['0', 0], ['11', 11], ['1e999', null], ['3', 4]] as const) {
			await option('limit', text, numeric);
			assert.equal(latest.invalid, true);
			assert.equal(latest.options[0].value, text);
			assert.match(latest.options[0].error!, /целое число.*1.*10/);
			await send('save');
			assert.deepEqual(writes, []);
		}
		await option('checked', false);
		await send('back');
		assert.equal(warnings.length, 1);
		hide();
		await mount();
		assert.equal(latest.invalid, true);
		assert.equal(latest.options[0].value, '3');
		await option('limit', '4.0', 4);
		assert.equal(latest.invalid, false);
		await send('save');
		assert.deepEqual(writes, [{ root: a, changes: [{ ruleId: user.id, patch: { options: { limit: 4 } } }] }]);
		assert.equal(latest.options[0].saved, 4);
	});

	test('ID-020-08-0013: смена проекта и схемы завершает черновик, повторное открытие использует актуальные параметры', async () => {
		addOptions();
		start();
		await edit(findRule(builtin.id));
		await mount();
		const first = latest.sessionId;
		await option('limit', '', null);
		changeProject(b);
		await edit(findRule(builtin.id));
		await send('optionChange', { sessionId: first, key: 'limit', value: '5', valueAsNumber: 5 });
		await send('save', { sessionId: first });
		assert.equal(latest.options[0].value, 10);
		assert.equal(latest.dirty, false);
		const previous = latest.sessionId;
		await option('mode', 'A');
		rules = [{ ...builtin, options: { mode: optionSchema.mode } }, user];
		rulesChanged.fire({ kind: 'updated', ruleIds: [builtin.id] });
		assert.equal(contexts.get(propertiesKey), false);
		await edit(findRule(builtin.id));
		assert.notEqual(latest.sessionId, previous);
		assert.deepEqual(latest.options.map(field => field.key), ['mode']);
		await send('save', { sessionId: previous });
		assert.deepEqual(writes, []);
	});

	test('Webview строит нативные поля, сохраняет курсор при ответе host и показывает ошибку рядом с числом', async function () {
		this.timeout(20000);
		addOptions();
		start();
		await edit(findRule(builtin.id));
		await mount();
		const dir = vscode.Uri.joinPath(context.extensionUri, 'resources', 'webview', 'codeStyle');
		const panel = vscode.window.createWebviewPanel('testRuleOptions', 'Параметры проверки', vscode.ViewColumn.Active,
			{ enableScripts: true, localResourceRoots: [dir] });
		try {
			const template = await webviewTemplate.loadWebviewTemplate(context.extensionUri, 'codeStyle/rule-settings.html');
			const asset = (name: string) => panel.webview.asWebviewUri(vscode.Uri.joinPath(dir, name)).toString();
			const html = webviewTemplate.fillWebviewTemplate(template, {
				CSP_SOURCE: panel.webview.cspSource, CSS_URI: asset('rule-settings.css'), SCRIPT_URI: asset('rule-settings.js'),
			});
			const setup = `const bridge = acquireVsCodeApi(), sent = [];
				globalThis.acquireVsCodeApi = () => ({ postMessage: message => sent.push(message) });`;
			const checks = `
				try {
					const assert = (ok, reason) => { if (!ok) throw new Error(reason); };
					const id = key => document.getElementById(key);
					const state = ${JSON.stringify(latest)};
					const publish = changes => window.dispatchEvent(new MessageEvent('message', { data: { ...state, ...changes } }));
					publish({});
					const limit = id('option-limit'), checked = id('option-checked'), severity = id('option-severity'), mode = id('option-mode');
					assert(!id('options').hidden && limit.type === 'number' && limit.min === '1' && limit.max === '10' && limit.step === '1', 'Границы и шаг');
					assert(limit.labels[0].textContent === 'Максимум' && id('option-limit-help').textContent === 'Число строк', 'Подпись и пояснение');
					assert(checked.type === 'checkbox' && !checked.checked && severity.type === 'text' && mode.tagName === 'SELECT', 'Типы контролов');
					assert(Array.from(mode.options, item => item.text).join() === 'A,B' && mode.value === 'B', 'Варианты перечисления');
					assert(id('area').disabled && !id('severity').disabled && !severity.disabled, 'Доступность полей встроенного правила');
					checked.click();
					assert(sent.at(-1).value === true && sent.at(-1).key === 'checked', 'Значение флажка');
					mode.value = 'A';
					mode.dispatchEvent(new Event('change'));
					assert(sent.at(-1).value === 'A' && sent.at(-1).key === 'mode', 'Значение перечисления');
					severity.focus();
					severity.value = ' новый текст ';
					severity.setSelectionRange(3, 3);
					severity.dispatchEvent(new Event('input'));
					const message = sent.at(-1);
					assert(message.type === 'optionChange' && message.key === 'severity' && message.value === severity.value, 'Отдельная опция, пробелы сохранены');
					publish({});
					state.options[2].value = message.value;
					publish({ editId: message.editId });
					assert(id('option-severity') === severity && document.activeElement === severity && severity.selectionStart === 3 && severity.value === message.value,
						'Ответ host сохраняет контрол, фокус, позицию и текст');
					limit.value = '';
					limit.dispatchEvent(new Event('input'));
					assert(sent.at(-1).value === '' && sent.at(-1).valueAsNumber === null, 'Пустой ввод');
					state.options[0].value = '';
					state.options[0].error = 'Введите целое число.';
					publish({ editId: sent.at(-1).editId, dirty: true, invalid: true });
					assert(limit.getAttribute('aria-invalid') === 'true' && !id('option-limit-error').hidden && id('save').disabled, 'Ошибка черновика');
					limit.value = '7';
					limit.dispatchEvent(new Event('input'));
					assert(sent.at(-1).value === '7' && sent.at(-1).valueAsNumber === 7, 'Исходный и числовой ввод');
					publish({ sessionId: 2, options: [{ key: 'rate', label: 'rate', type: 'number', value: 0.5 }] });
					assert(id('option-rate').step === 'any', 'Дробный шаг');
					publish({ sessionId: 3, options: [] });
					assert(id('options').hidden && !id('option-rate'), 'Форма правила без опций');
					bridge.postMessage({ result: 'ok' });
				} catch (error) { bridge.postMessage({ result: String(error.stack || error) }); }`;
			const result = new Promise<string>(resolve => panel.webview.onDidReceiveMessage(message => resolve(message.result)));
			panel.webview.html = html.replace('script-src ', "script-src 'nonce-test' ")
				.replace('</head>', () => `<script nonce="test">${setup}</script></head>`)
				.replace('</body>', () => `<script nonce="test">${checks}</script></body>`);
			assert.equal(await result, 'ok');
		} finally { panel.dispose(); }
	});

	const assertEditableUserFields = () => {
		assert.equal(latest.origin, 'user');
		assert.deepEqual(latest.fields.map(field => [field.key, field.editable]),
			[['area', true], ['category', true], ['severity', true]]);
	};

	test('черновик пользовательского правила переживает скрытие и ошибку, повторная запись сохраняет один patch', async () => {
		start();
		await commands.get('1c-platform-tools.codeStyle.groupBySettingsCategory')!();
		await edit(findRule(user.id));
		const hide = await mount();
		assertEditableUserFields();
		await change('area', 'forms');
		await change('category', 'security');
		hide();
		await mount();
		assert.deepEqual(latest.fields.map(field => field.value), ['forms', 'security', 'warning']);
		assert.equal(latest.dirty, true);
		const settings = states.get(a)!.settings!;
		const previousName = latest.projectName;
		snapshot = { ...snapshot, projects: snapshot.projects.filter(project => project.root === a) };
		projectsChanged.fire();
		assert.equal(latest.projectName, 'Конфигурация');
		assert.notEqual(latest.projectName, previousName);
		rules = [builtin, { ...user, title: 'Новое название' }];
		rulesChanged.fire({ kind: 'updated', ruleIds: [user.id] });
		assert.equal(latest.ruleTitle, 'Новое название');
		states.set(a, { settings: { ...settings, rules: { ...settings.rules, user: { ...effective, severity: 'hint' } } } });
		settingsChanged.fire({ projectKey: identity.projectKeyOf(a) });
		assert.deepEqual(latest.fields.map(field => field.value), ['forms', 'security', 'warning']);
		rejectWrite = true;
		await send('save');
		assert.equal(latest.dirty, true);
		assert.equal(latest.saving, false);
		assert.match(latest.error!, /доступ запрещён/);
		assert.deepEqual(latest.fields.slice(0, 2).map(field => field.value), ['forms', 'security']);
		rejectWrite = false;
		await send('save');
		const write = { root: a, changes: [{ ruleId: user.id, patch: { area: 'forms', category: 'security' } }] };
		assert.deepEqual(writes, [write, write]);
		assert.deepEqual(latest.fields.map(field => field.saved), ['forms', 'security', 'hint']);
		assert.equal(latest.error, undefined);
		assert.equal(latest.dirty, false);
		states.set(a, { settings });
		settingsChanged.fire({ projectKey: identity.projectKeyOf(a) });
		assert.deepEqual(latest.fields.map(field => field.value), ['bsl', 'style', 'warning']);
		await change('category', 'security');
		await send('save');
		await send('back');
		assert.equal(contexts.get(groupingKey), 'category');
		assert.deepEqual(findGroup('security').children.map(node => node.rule.id), [user.id]);
	});

	test('импортированное правило появляется в дереве и редактируется в обычной форме', async () => {
		const temp = await createTestWorkspace({ template: 'empty-project' });
		const root = vscode.Uri.file(temp);
		const globalStorageUri = vscode.Uri.joinPath(root, 'globalStorage');
		const registered = new CodeStyleService({ ...context, globalStorageUri, globalStoragePath: globalStorageUri.fsPath });
		const loader = new UserRuleLoader(new UserRuleStorage(globalStorageUri), registered);
		try {
			const source = vscode.Uri.joinPath(root, 'rule.cjs');
			await fs.copyFile(fixturePath('codeStyle', 'user-rule.cjs'), source.fsPath);
			const id = 'test-imported-script';
			const settings = states.get(a)!.settings!;
			states.set(a, { settings: { ...settings, rules: { [id]: effective } } });
			start({ ...service, listRules: () => registered.listRules().filter(rule => rule.id === id),
				onDidChangeRules: registered.onDidChangeRules });
			assert.equal(findRule(id), undefined);
			await loader.importScript(source);
			const node = findRule(id);
			assert.ok(node);
			assert.equal(provider.getTreeItem(node).contextValue, 'codeStyleRuleSettings');
			assert.equal(stateOf(node), checked);
			await edit(node);
			const hide = await mount();
			try {
				assertEditableUserFields();
				await change('severity', 'hint');
				await send('save');
				assert.deepEqual(writes, [{ root: a, changes: [{ ruleId: id, patch: { severity: 'hint' } }] }]);
			} finally { hide(); }
		} finally {
			loader.dispose();
			registered.dispose();
			await cleanupTestWorkspace(temp);
		}
	});

	test('отмена возврата, сброс и штатная смена проекта или состава правил завершают нужный сеанс', async () => {
		start();
		await workspaceProjects.runWithProject(b, () => edit(findRule(user.id)));
		await mount();
		const first = latest;
		await change('severity', 'hint');
		await send('back');
		assert.match(warnings[0], /Есть несохранённые изменения/);
		assert.equal(contexts.get(propertiesKey), true);
		assert.equal(latest.dirty, true);
		discard = true;
		await send('back');
		assert.equal(contexts.get(propertiesKey), false);
		await edit(findRule(user.id));
		assert.equal(latest.fields[2].value, 'warning');
		await change('area', 'forms');
		changeProject(b);
		assert.equal(contexts.get(propertiesKey), false);
		await edit(findRule(user.id));
		assert.notEqual(latest.projectName, first.projectName);
		assert.equal(latest.fields[0].value, 'bsl');
		await receive({ type: 'change', sessionId: first.sessionId, key: 'severity', value: 'error' });
		await receive({ type: 'save', sessionId: first.sessionId });
		assert.equal(latest.dirty, false);
		await change('category', 'security');
		rules = [builtin];
		rulesChanged.fire({ kind: 'removed', ruleIds: [user.id] });
		assert.equal(contexts.get(propertiesKey), false);
		await send('save');
		await edit(findRule(builtin.id));
		states.set(b, { error: 'Ошибка чтения' });
		settingsChanged.fire({ projectKey: identity.projectKeyOf(b) });
		assert.equal(contexts.get(propertiesKey), false);
		assert.deepEqual(writes, []);
	});

	test('во время записи действия заблокированы, завершение записи в A сохраняет открытый в B сеанс', async () => {
		const gate = deferred<void>();
		const update = service.updateRuleSettings;
		start({ ...service, updateRuleSettings: async (root, changes) => {
			await gate.promise;
			await update(root, changes);
		} });
		await edit(findRule(user.id));
		await mount();
		await change('severity', 'hint');
		const pending = send('save');
		assert.equal(latest.saving, true);
		await change('category', 'performance');
		await send('save');
		await send('back');
		changeProject(b);
		assert.equal(contexts.get(propertiesKey), false);
		await edit(findRule(builtin.id));
		const sessionB = latest.sessionId;
		gate.resolve();
		await pending;
		assert.equal(latest.sessionId, sessionB);
		assert.equal(latest.dirty, false);
		assert.equal(latest.fields[2].value, 'warning');
		assert.deepEqual(warnings, []);
		assert.deepEqual(writes, [{ root: a, changes: [{ ruleId: user.id, patch: { severity: 'hint' } }] }]);
	});
});
