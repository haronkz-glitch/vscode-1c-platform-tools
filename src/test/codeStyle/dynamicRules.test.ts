import { callbackEngine } from './callbackEngine';
import * as formSource from '../../features/codeStyle/sources/forms/formSource';
import * as formPaths from '../../features/codeStyle/sources/forms/formPaths';
import * as assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import * as path from 'node:path';
import { mock } from 'node:test';
import * as util from 'node:util';
import * as vscode from 'vscode';
import * as metadataFilePaths from '../../features/codeStyle/sources/project/metadataFilePaths';
import { GitStatusProvider } from '../../features/codeStyle/git/gitStatus';
import { CheckModeProjects } from '../../features/codeStyle/core/checkModeProjects';
import { CodeStyleService } from '../../features/codeStyle/service';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { DataClient } from '../../features/codeStyle/workers/dataClient';
import { StoreClient } from '../../features/codeStyle/workers/storeClient';
import type { WorkerMessage } from '../../features/codeStyle/workers/workerProtocol';
import { CodeStyleEngine } from '../../features/codeStyle/execution/engine';
import { CodeStyleEvents } from '../../features/codeStyle/core/events';
import { EventProjects } from '../../features/codeStyle/core/eventProjects';
import * as sourceVersion from '../../features/codeStyle/core/sourceVersion';
import * as settingsScanWork from '../../features/codeStyle/core/settingsScanWork';
import * as settingsObservation from '../../features/codeStyle/core/settingsObservation';
import * as settingsSelection from '../../features/codeStyle/core/settingsSelection';
import * as fileSelection from '../../features/codeStyle/core/store/fileSelection';
import * as layoutOwnership from '../../features/codeStyle/core/store/layoutOwnership';
import * as sourcePlatform from '../../features/codeStyle/core/sourcePlatform';
import * as identity from '../../features/codeStyle/core/identity';
import * as issueReadState from '../../features/codeStyle/core/issueReadState';
import { IssueStore } from '../../features/codeStyle/core/issueStore';
import * as resultsReadiness from '../../features/codeStyle/core/resultsReadiness';
import * as sourceError from '../../features/codeStyle/core/sourceError';
import { RuleRegistry } from '../../features/codeStyle/core/ruleCatalog/ruleRegistry';
import * as ruleOptionUpdate from '../../features/codeStyle/core/ruleOptionUpdate';
import * as ruleSettingsLayers from '../../features/codeStyle/core/ruleSettingsLayers';
import { ScanScheduler, SETTINGS_GIT_SLOT } from '../../features/codeStyle/core/scheduler';
import { SettingsProvider } from '../../features/codeStyle/core/settings';
import * as diagnostics from '../../features/codeStyle/contracts/diagnostics';
import type { RuleDefinition, RuleOptionDefinition } from '../../features/codeStyle/contracts/rule';
import type { RuleCheckResult } from '../../features/codeStyle/contracts/diagnostics';
import { ActionRegistry } from '../../features/codeStyle/actions/registry';
import { ActionDispatcher } from '../../features/codeStyle/actions/dispatcher';
import { registerActions } from '../../features/codeStyle/actions/registerActions';
import * as issueCursor from '../../features/codeStyle/actions/issueCursor';
import * as issuesOperations from '../../features/codeStyle/actions/issuesOperations';
import { SourceRegistry } from '../../features/codeStyle/sources/sourceRegistry';
import { BslSourceProvider, fileFingerprint } from '../../features/codeStyle/sources/bsl/bslSource';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { QueryMetadataSource } from '../../features/codeStyle/sources/metadata/queries/queryMetadataSource';
import * as projectSource from '../../features/codeStyle/sources/project/projectSource';
import * as edtBindings from '../../features/codeStyle/sources/project/edtBindings';
import * as sourceSettings from '../../features/codeStyle/sources/project/sourceSettings';
import { CodeStyleProblemsPublisher } from '../../features/codeStyle/presentation/problemsPublisher';
import { CodeStyleEditorIssueDecorations } from '../../features/codeStyle/presentation/editorIssueDecorations';
import { logger } from '../../shared/logger';
import * as trust from '../../shared/workspaceTrust';
import * as validateRule from '../../features/codeStyle/core/ruleCatalog/validateRule';
import * as layout from '../../shared/projectLayout';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { withFacts, deferred, environment, finishCleanups, rule, within, type Environment } from './helpers';
import { plannerFixture } from './plannerFixture';
import { loadSubject } from './loadSubject';

const options = { mode: { type: 'enum', default: 'a', choices: ['a', 'b'] },
	limit: { type: 'number', default: 2, min: 1, max: 8 } } satisfies Record<string, RuleOptionDefinition>;
const defaultWatcherExcludes = { '.git/objects/**': true, '.git/subtree-cache/**': true,
	'.hg/store/**': true, '*/.git/objects/**': true, '*/.git/subtree-cache/**': true, '*/.hg/store/**': true };

suite('Code Style: динамическое управление правилами', () => {
	let a: Environment, b: Environment;
	let service: CodeStyleService;
	let registry: RuleRegistry, store: IssueStore, projects: EventProjects;
	let Service: typeof CodeStyleService;
	let builtins: RuleDefinition[];
	let saved: vscode.EventEmitter<vscode.TextDocument>;
	let projectChanges: vscode.EventEmitter<void>, complete: boolean, knownB: boolean;
	let discovery: ReturnType<typeof deferred<void>> | undefined;
	let discoveries: number, watches: number, sourceCalls: number;
	let automatic: boolean;
	let configs: Map<string, Record<string, unknown>>;
	let includeExplicitInSnapshot: boolean;
	let projectRules: Record<string, unknown> | undefined;
	let beforeRuleSave: (() => Promise<void>) | undefined;
	let onResolveRoot: (() => void) | undefined;
	let rejectSourceLayout: boolean;
	let firstDisposal: Promise<void> | undefined;
	const beginDisposal = () => {
		firstDisposal ??= service.dispose();
		// Observe immediately, but retain the first promise for teardown after barriers release.
		void firstDisposal.catch(() => {});
	};
	const sourceSettingsApi = { ...sourceSettings };
	const configuration = vscode.workspace.getConfiguration;
	const batches = BslSourceProvider.prototype.enumerateBatches;
	const enumerate = BslSourceProvider.prototype.enumerate, read = BslSourceProvider.prototype.read;
	const id = 'dynamic-a';
	const finding = (uri: string, message: string) => ({ message, location: { uri,
		range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } } });
	const checker = (message: string) => rule(id, { check: ctx => [finding(ctx.target.uri, message)] });
	const problems = (uri: string) => vscode.languages.getDiagnostics(vscode.Uri.parse(uri))
		.filter(d => d.source === '1C Code Style').map(d => d.message);
	const openFixture = async (remote: boolean, ...initial: RuleDefinition[]) => {
		builtins = initial;
		const entry = fixturePath('../../../out/codeStyle/worker.js');
		const pool = new WorkerPool(entry, undefined, undefined, remote ? fixturePath('../../../out/codeStyle/dispatcher.js') : undefined);
		service = new Service(createMockExtensionContext(a.root), pool, true);
		if (!remote) {
			const engine = service['engine'];
			const check = engine.checkTarget.bind(engine);
			const callbacks = callbackEngine();
			engine.checkTarget = (...args) => {
				const runtime = args[9];
				if (!runtime || args[3].some(rule => runtime.bindings.get(rule.id)?.kind !== 'unbound')) { return check(...args); }
				args[9] = undefined;
				return callbacks.checkTarget(...args);
			};
		}
		const components = service as unknown as { rules: RuleRegistry; store: IssueStore; events: { projects: EventProjects } };
		registry = components.rules;
		store = components.store;
		projects = components.events.projects;
		service['recheckUserRule'] = () => {};
		await projects.ready;
	};
	const open = (...initial: RuleDefinition[]) => openFixture(false, ...initial);
	suiteSetup(async () => {
		// Use the real service graph with controllable workspace discovery, saves and configuration.
		const noEvent = () => new vscode.Disposable(() => undefined);
		const workspace = Object.create(vscode.workspace);
		Object.defineProperties(workspace, {
			onDidSaveTextDocument: { value: (listener: (doc: vscode.TextDocument) => void) => saved.event(listener) },
			createFileSystemWatcher: { value: () => {
				watches++;
				return { onDidCreate: noEvent, onDidDelete: noEvent, onDidChange: noEvent, dispose() { watches--; } };
			} },
		});
		const resolveProjects = async () => {
			discoveries++;
			await discovery?.promise;
			return knownB ? [a.project, b.project] : [a.project];
		};
		const deps = { vscode: { ...vscode, workspace }, '../../../shared/logger': { logger }, './identity': identity,
			'./store/fileSelection': fileSelection, './store/layoutOwnership': layoutOwnership, './sourcePlatform': sourcePlatform,
			'../sources/project/edtBindings': edtBindings,
			'../sources/project/metadataFilePaths': metadataFilePaths,
			'../sources/forms/formPaths': formPaths,
			'../git/gitMarkerWatch': { watchGitTopology: () => new vscode.Disposable(() => undefined) },
			'../sources/project/projectSource': { ...projectSource, projectsForWorkspace: resolveProjects,
				workspaceProjectResolutions: async () => (await resolveProjects()).map(project => ({
					key: project.key, resolve: async () => project,
				})),
				projectByExplicitRoot: async (root: string) => [a, b].find(e => e.root === root)?.project },
			'../../../shared/workspaceProjects': { onDidChangeProjects: (listener: () => void) => projectChanges.event(listener),
				projectsSnapshot: () => ({ complete, projects: includeExplicitInSnapshot ? [{
					root: b.root, folder: b.root, name: 'B', subProject: false,
				}] : [], candidates: [] }) },
			'../../../shared/projectLayoutWatch': { onDidChangeProjectLayout: noEvent, onDidInvalidateProjectLayout: noEvent },
			'../../../shared/projectLayout': layout,
			'../../metadata/metadataFileChanges': { onDidChangeMetadataFiles: noEvent },
			'./sourceError': sourceError,
			'../sources/bsl/bslSource': { fileFingerprint },
			'node:path': path, 'node:fs/promises': fs, './issueStore': { IssueStore } };
		const eventProjects = await loadSubject('core/eventProjects.ts', { ...deps, './scheduler': { ScanScheduler, SETTINGS_GIT_SLOT },
			'./settingsScanWork': settingsScanWork, './settingsObservation': settingsObservation });
		const events = await loadSubject<{ CodeStyleEvents: typeof CodeStyleEvents }>('core/events.ts', { ...deps, './eventProjects': eventProjects });
		const planner = await plannerFixture(deps['../sources/project/projectSource'].projectByExplicitRoot);
		const settingsModule = await loadSubject<{ SettingsProvider: typeof SettingsProvider }>('core/settings.ts', {
			vscode, '../../../shared/logger': { logger }, '../contracts/diagnostics': diagnostics, './identity': identity, './ruleCatalog/validateRule': validateRule,
			'node:util': util, './ruleOptionUpdate': ruleOptionUpdate, './ruleSettingsLayers': ruleSettingsLayers,
			'../sources/project/sourceSettings': sourceSettings,
			'../sources/project/projectSource': { ...projectSource, knownSettingsProject: (root: string) =>
				projectSource.knownSettingsProject(root, {
					complete: true, candidates: [],
					projects: [a, b].map(item => ({ root: item.root, folder: item.root, name: item.root, subProject: false })),
				}) },
		});
		({ CodeStyleService: Service } = await loadSubject<{ CodeStyleService: typeof CodeStyleService }>('service.ts', {
			'node:crypto': { randomBytes, randomUUID }, './core/identity': identity,
			'./workers/storeClient': { StoreClient }, './actions/issuesOperations': issuesOperations, './actions/issueCursor': issueCursor,
			'./core/settingsSelection': settingsSelection, './core/issueReadState': issueReadState, './core/resultsReadiness': resultsReadiness,
			'./core/checkModeProjects': { CheckModeProjects }, './git/gitStatus': { GitStatusProvider },
			'./workers/workerPool': { WorkerPool },
			'./workers/dataClient': { DataClient },
			'./sources/project/sourceSettings': sourceSettingsApi,
			'./sources/project/projectSource': { ...projectSource, resolveSettingsProjectRoot: async (root: string) => {
				const match = [a, b].find(item => item.root === root);
				assert.ok(match);
				onResolveRoot?.();
				return match.project;
			} },
			'../../shared/logger': { logger }, '../../shared/workspaceTrust': trust, './core/ruleCatalog/validateRule': validateRule,
			vscode, './core/events': events, './core/ruleCatalog/ruleRegistry': { RuleRegistry }, './core/settings': settingsModule,
			'./core/scanPlanner': planner, './execution/engine': { CodeStyleEngine }, './core/scheduler': { ScanScheduler },
			'./core/issueStore': { IssueStore }, './sources/sourceRegistry': { SourceRegistry },
			'./sources/forms/formSource': formSource,
			'./sources/bsl/bslSource': { BslSourceProvider }, './sources/metadata/metadataSource': { MetadataSourceProvider },
			'./sources/metadata/queries/queryMetadataSource': { QueryMetadataSource },
			'./presentation/problemsPublisher': { CodeStyleProblemsPublisher }, './actions/registry': { ActionRegistry },
			'./presentation/editorIssueDecorations': { CodeStyleEditorIssueDecorations },
			'./actions/dispatcher': { ActionDispatcher }, './actions/registerActions': { registerActions },
			'./rules/registerRules': { registerRules: (rules: RuleRegistry) => builtins.forEach(def => rules.register(def)) },
		}));
	});
	setup(async () => {
		[a, b] = await Promise.all([environment(), environment()]);
		automatic = false;
		complete = true;
		knownB = false;
		includeExplicitInSnapshot = false;
		discoveries = watches = sourceCalls = 0;
		configs = new Map();
		projectRules = undefined;
		beforeRuleSave = undefined;
		onResolveRoot = undefined;
		rejectSourceLayout = false;
		firstDisposal = undefined;
		sourceSettingsApi.resolveSettingsProject = async root => {
			if (rejectSourceLayout) { throw new Error('Ошибка чтения раскладки'); }
			return [a, b].find(item => item.root === root)?.project ?? sourceSettings.resolveSettingsProject(root);
		};
		saved = new vscode.EventEmitter();
		projectChanges = new vscode.EventEmitter();
		discovery = undefined;
		vscode.workspace.getConfiguration = (section, scope) => {
			const original = configuration(section, scope);
			if (section !== '1c-platform-tools') { return original; }
			return { ...original, get: (key: string, fallback?: unknown) => key === 'codeStyle.scanOnSave' ? automatic :
				key === 'codeStyle.rules' && scope instanceof vscode.Uri ? configs.get(identity.projectKeyOf(scope.fsPath)) ?? {} :
				key === 'codeStyle.projectRules' ? projectRules ?? {} : original.get(key, fallback),
				inspect: (key: string) => key === 'codeStyle.projectRules' ? { key, globalValue: projectRules } : original.inspect(key),
				update: async (key: string, value: Record<string, unknown>, target: vscode.ConfigurationTarget) => {
					assert.equal(key, 'codeStyle.projectRules');
					assert.equal(target, vscode.ConfigurationTarget.Global);
					await beforeRuleSave?.();
					projectRules = value;
				},
			} as vscode.WorkspaceConfiguration;
		};
		BslSourceProvider.prototype.enumerateBatches = function (...args) { sourceCalls++; return batches.apply(this, args); };
		BslSourceProvider.prototype.enumerate = function (...args) { sourceCalls++; return enumerate.apply(this, args); };
		BslSourceProvider.prototype.read = function (...args) { sourceCalls++; return read.apply(this, args); };
	});
	teardown(async function () {
		await finishCleanups([], [
			() => discovery?.resolve(), () => firstDisposal ?? service?.dispose(), () => saved.dispose(), () => projectChanges.dispose(),
			() => { vscode.workspace.getConfiguration = configuration; },
			() => { BslSourceProvider.prototype.enumerateBatches = batches; },
			() => { BslSourceProvider.prototype.enumerate = enumerate; },
			() => { BslSourceProvider.prototype.read = read; },
			() => a.cleanup(), () => b.cleanup(),
		], this.currentTest?.err);
	});

	test('#69: настройки передают один список корней при применении и описании источников', async () => {
		await open(rule(id));
		const safeRead = service['settings'].safeRead.bind(service['settings']);
		mock.method(service['settings'], 'safeRead', (root: string) => ({ ...safeRead(root), checkMode: 'changes' as const }));
		const configure = mock.method(service['modes'], 'configure');
		const discover = mock.method(service['modes']['git'], 'discover');
		const apply = mock.method(projects, 'applySourceSettings');
		const describe = mock.method(sourceSettingsApi, 'describeSources');
		const reads: number[] = [];
		try {
			for (const count of [1, 1, 2]) {
				const layout = { ...a.project.layout, extensions: count === 1 ? [] :
					[{ dir: path.join(a.root, 'extra'), format: 'designer' as const, name: 'Extra', isExtension: true }] };
				let layouts = 0;
				a.project = { ...a.project, get layout() { layouts++; return layout; } };
				configure.mock.resetCalls();
				const state = await service.getSourceSettingsState(a.root);
				await service['modes'].waitForBackground({ projectRoot: a.root, mode: 'full' });
				reads.push(layouts);
				assert.equal(state.sources.length, count);
				const paths = apply.mock.calls.at(-1)!.arguments[3];
				assert.ok(paths);
				assert.equal(describe.mock.calls.at(-1)!.arguments[2], paths.roots);
				assert.equal(configure.mock.callCount(), 2);
				for (const call of configure.mock.calls) { assert.equal(call.arguments[4], paths); }
			}
			assert.equal(discover.mock.callCount(), 2);
			for (const call of discover.mock.calls) { assert.equal(call.arguments[3]?.roots, call.arguments[1]); }
			assert.deepEqual(reads, [2, 2, 2]); // Подготовка корней и чтение имён для описания.
		} finally { apply.mock.restore(); describe.mock.restore(); }
	});

	test('066 R4: обе операции MCP продолжают только актуальные страницы с контекстом цели', async () => {
		const neighbor = 'dynamic-z';
		await open(rule(id), rule(neighbor));
		const scan = await service.scanProject(a.root);
		assert.equal(scan.status, 'completed', JSON.stringify(scan.errors));
		const key = a.project.key;
		const base = { ...await a.ticket(1, id), ruleDefinitionRevision: scan.ruleDefinitionRevisions![id],
			settingsRevision: scan.ruleRevisions![id] };
		const ids = ['first', 'second'];
		const issues = ids.map(value => a.issue(value, id));
		const calls = [{ action: 'listIssues', detail: 'full' }, { action: 'getIssueDetails', issueIds: ids }];
		let sequence = 10;
		let metadata: { name?: string; objectType?: string; objectBelonging?: string } | undefined = { name: 'First' };
		const commit = async () => {
			const ticket = withFacts({ ...base, sequence: ++sequence, target: { ...base.target, name: undefined, ...metadata } });
			assert.ok(await store.commit(ticket, issues));
		};
		const page = async (request: typeof calls[number], index: number, cursor?: string, stale = false) => {
			const response = await service.dispatch(request.action, { ...request, limit: 1, ...(cursor && { cursor }) }, a.root, 'codeStyle_getIssues');
			if (stale) {
				assert.equal(response.success, false);
				assert.equal(response.error?.code, 'staleCursor');
				return;
			}
			assert.equal(response.success, true, JSON.stringify(response.error));
			const result = response.data as { items: { issueId: string; metadata?: object; message: string }[]; nextCursor?: string };
			assert.equal(result.items.length, 1);
			assert.equal(result.items[0].issueId, ids[index]);
			assert.deepEqual(result.items[0].metadata, metadata);
			assert.equal(result.items[0].message, issues[index].message);
			assert.equal(Boolean(result.nextCursor), index === 0);
			return result.nextCursor;
		};
		const revision = async () => {
			const read = await service.readIssueSnapshot(key);
			assert.equal(read.status, 'ready', JSON.stringify(read));
			return read.snapshot.revision;
		};
		await commit();
		const repeat = async (changesRevision: boolean, change?: () => void) => {
			const value = store.resultRevision(key), snapshot = await revision();
			const cursors = await Promise.all(calls.map(call => page(call, 0)));
			change?.();
			await commit();
			assert.equal(store.resultRevision(key) !== value, changesRevision);
			assert.equal(await revision() !== snapshot, changesRevision);
			for (const [i, call] of calls.entries()) {
				await page(call, 1, cursors[i], changesRevision);
				if (changesRevision) { await page(call, 1, await page(call, 0)); }
			}
		};
		await repeat(false);
		await repeat(false, () => { issues.splice(0, 2, ...store.getIssues()); });
		await repeat(false, () => {
			const { location } = issues[0];
			issues[0] = { ...issues[0], location: { ...location, range: { ...location.range, start: { character: 0, line: 0 } } } };
		});
		assert.deepEqual(Object.keys(store.getIssues()[0].location.range.start), ['character', 'line']);
		const recordId = IssueStore.pairId(key, id, a.target.targetKey);
		const saved = store['results']['pairs'].get(recordId)!.issues;
		const set = mock.method(service['publisher']!['collection'], 'set');
		try {
			for (const next of [{ name: 'Second' }, { name: 'Second', objectType: 'Catalog' },
				{ name: 'Second', objectType: 'Catalog', objectBelonging: 'Adopted' }, { name: 'Second' }, undefined]) {
				await repeat(true, () => { metadata = next; });
				assert.equal(store['results']['pairs'].get(recordId)!.issues, saved);
				assert.equal(set.mock.callCount(), 0);
			}
			await repeat(true, () => { issues[1] = { ...issues[1], message: 'Другой текст' }; });
			assert.equal(set.mock.callCount(), 1);
		} finally { set.mock.restore(); }

		// The target in MCP belongs to the first admitted basis even when that issue
		// was excluded by the request. Selecting only a later rule must not change that context.
		metadata = { name: 'Principal' };
		await commit();
		const second = withFacts({ ...base, sequence: ++sequence, ruleId: neighbor,
			ruleDefinitionRevision: scan.ruleDefinitionRevisions![neighbor], settingsRevision: scan.ruleRevisions![neighbor],
			target: { ...base.target, name: 'Secondary' } });
		assert.ok(await store.commit(second, [a.issue('third', neighbor)]));
		for (const request of [{ action: 'listIssues', detail: 'full', filters: { ruleIds: [neighbor] } },
			{ action: 'getIssueDetails', issueIds: ['third'] }]) {
			const answer = await service.dispatch(request.action, request, a.root, 'codeStyle_getIssues');
			assert.equal(answer.success, true, JSON.stringify(answer.error));
			const { items } = answer.data as { items: { issueId: string; metadata?: object }[] };
			assert.deepEqual(items.map(item => [item.issueId, item.metadata]), [['third', { name: 'Principal' }]]);
		}
	});

	test('066 R3/R4: пропуск и изменение покрытия будят читателя без повторной публикации', async () => {
		await open(rule(id));
		const ticket = { ...await a.ticket(1, id), settingsRevision: service.getSettings(a.root)!.rules[id].revision,
			ruleDefinitionRevision: registry.revisionOf(id)! };
		store.setRuleRevisions(a.project.key, { [id]: ticket.settingsRevision });
		const notify = mock.method(service['issueReadiness'], 'notify');
		const set = mock.method(service['publisher']!['collection'], 'set');
		try {
			assert.ok(await store.deactivatePair(ticket));
			assert.deepEqual(store.getPairStates(), []);
			assert.ok(notify.mock.calls.some(call => call.arguments[0] === a.project.key));
			assert.equal(set.mock.callCount(), 0);
			const issue = a.issue('issue', id);
			assert.ok(await store.commit(withFacts({ ...ticket, sequence: 2 }), [issue], ['a']));
			assert.equal(set.mock.callCount(), 1);
			notify.mock.resetCalls();
			assert.ok(await store.commit(withFacts({ ...ticket, sequence: 3 }), [issue], ['b']));
			assert.ok(notify.mock.calls.some(call => call.arguments[0] === a.project.key));
			assert.equal(set.mock.callCount(), 1);
		} finally { notify.mock.restore(); set.mock.restore(); }
	});

	test('MCP читает настройки после конкурирующей записи из панели', async () => {
		await open(rule(id));
		const writing = deferred<void>(), saved = deferred<void>(), reached = deferred<string>();
		let writes = 0;
		beforeRuleSave = async () => { writes++; writing.resolve(); await saved.promise; };
		const panel = service.updateRuleSettings(a.root, [{ ruleId: id, patch: { enabled: false } }]);
		await Promise.race([writing.promise, panel.then(() => assert.fail('Ожидалась запись панели'))]);
		const provider = service['settings'];
		const withWrite = provider.withWrite.bind(provider);
		provider.withWrite = operation => { reached.resolve('queue'); return withWrite(operation); };
		const read = service.getSettingsState.bind(service);
		service.getSettingsState = (...args) => { reached.resolve('read'); return read(...args); };
		const command = service.dispatch('setRules', { action: 'setRules', changes: [{ ruleIds: [id], enabled: false }] }, a.root);
		try {
			const first = await Promise.race([reached.promise, command.then(result => result.error?.message)]);
			assert.equal(first, 'queue');
		} finally { saved.resolve(); }
		const [, outcome] = await Promise.all([panel, command]);
		assert.equal(outcome.success, true);
		assert.deepEqual(outcome.data, { projectKey: a.project.key, selectedCount: 1, changedCount: 0 });
		assert.equal(writes, 1);
		assert.equal(read(a.root).settings?.rules[id].configuredEnabled, false);
	});

	async function waitForScans(timeout: number) {
		const deadline = Date.now() + timeout;
		while (service['scheduler'].hasWork(a.project.key) && Date.now() < deadline) {
			await new Promise(resolve => setTimeout(resolve, 20));
		}
		assert.equal(service['scheduler'].hasWork(a.project.key), false, 'Настройки не завершили проверку');
	}

	test('#96 A7: серия настроек и ручная проверка дают одинаковые пары и замечания', async function () {
		this.timeout(15_000);
		automatic = true;
		const diagnostic = rule('finding', { check: ctx => [finding(ctx.target.uri, 'Замечание')] });
		const empty = rule('empty', { check: () => [] });
		await open(diagnostic, empty);
		// Стартовый проход может завершиться позже проверки, вызванной переключением правила.
		await waitForScans(10_000);
		const initial = await service.scanProject(a.root);
		assert.equal(initial.status, 'completed', JSON.stringify(initial.errors));
		const automaticRuns: import('../../features/codeStyle/core/types').ScanResult[] = [];
		const subscription = service.onDidChangeScanState(result => automaticRuns.push(result));
		for (const enabled of [false, true]) {
			await service.updateRuleSelection(a.root, [{ ruleIds: ['finding'], enabled }]);
		}
		await waitForScans(10_000);
		subscription.dispose();
		const last = automaticRuns.at(-1);
		assert.ok(last, 'Нет результата автоматической проверки');
		assert.equal(last.status, 'completed', JSON.stringify(last.errors));
		assert.deepEqual(last.errors, []);
		assert.deepEqual(last.requested.ruleIds, ['finding']);
		assert.deepEqual(last.pairs.map(pair => [pair.ruleId, pair.status]), [['finding', 'completed']]);
		const snapshot = async () => {
			const result = await service.getIssues({ projectKey: a.project.key, status: 'current' });
			return {
				issues: result.issues.map(issue => [issue.ruleId, issue.targetKey, issue.message, issue.location.range]).sort(),
				pairs: result.pairStates.map(pair => [pair.ruleId, pair.targetKey, pair.status, pair.unchecked]).sort(),
			};
		};
		const toggled = await snapshot();
		assert.equal(toggled.issues.length, 1);
		assert.equal(toggled.pairs.length, 2);
		const control = await service.scanProject(a.root);
		assert.equal(control.status, 'completed', JSON.stringify(control.errors));
		assert.deepEqual(control.errors, []);
		assert.deepEqual(await snapshot(), toggled);
	});

	test('#96 A2: настройки объединяют A и B и не запускают независимое C', async function () {
		this.timeout(15_000);
		automatic = true;
		projectRules = { [a.project.key]: { 'rule-a': { enabled: false }, 'rule-b': { enabled: false } } };
		const calls: string[] = [];
		const definitions = ['rule-a', 'rule-b', 'rule-c'].map(id => rule(id, { check: () => { calls.push(id); return []; } }));
		await open(...definitions);
		await waitForScans(5000);
		calls.length = 0;
		const inventory = mock.method(BslSourceProvider.prototype, 'enumerateBatches');
		try {
			await service.updateRuleSelection(a.root, [{ ruleIds: ['rule-a'], enabled: true }]);
			await service.updateRuleSelection(a.root, [{ ruleIds: ['rule-b'], enabled: true }]);
			await waitForScans(5000);
			assert.deepEqual(calls.sort(), ['rule-a', 'rule-b']);
			assert.equal(inventory.mock.callCount(), 1);
			await service.updateRuleSelection(a.root, [{ ruleIds: ['rule-a', 'rule-b'], enabled: false }]);
			await waitForScans(5000);
			calls.length = 0;
			inventory.mock.resetCalls();
			await service.updateRuleSelection(a.root, [{ ruleIds: ['rule-a'], enabled: true }]);
			await service.updateRuleSelection(a.root, [{ ruleIds: ['rule-a'], enabled: false }]);
			await waitForScans(5000);
			assert.deepEqual(calls, []);
			assert.equal(inventory.mock.callCount(), 0);
		} finally { inventory.mock.restore(); }
	});

	test('#136 S3: Store подтверждает новые версии двух модулей и повторяет только ошибочную пару', async function () {
		this.timeout(40_000);
		automatic = true;
		await openFixture(true);
		const files = [vscode.Uri.parse(a.target.uri), vscode.Uri.file(await a.write('CommonModules/Zeta/Ext/Module.bsl'))];
		const keys = files.map(uri => identity.targetKeyOf({ key: a.target.sourceKey }, 'bsl', uri.fsPath));
		const markers = ['// version A after saving', '// version B after saving with error'];
		const ids = ['saved-a', 'saved-b'];
		const definitions = ids.map(id => rule(id, { requires: ['read'] }));
		const bindings = new Map<string, { kind: 'module'; path: string; fingerprint: string }>();
		for (const definition of definitions) {
			const script = `module.exports = { ...${JSON.stringify(definition)}, async check(ctx) {
				const { text } = await ctx.read();
				if (!${JSON.stringify(markers)}.includes(text)) { throw new Error('Old version ' + text); }
				if (${JSON.stringify(definition.id)} === 'saved-b') { return []; }
				if (text === ${JSON.stringify(markers[1])}) { throw new Error('Rejected ' + text); }
				return [{ message: text, location: { uri: ctx.target.uri,
					range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } } }];
			} };`;
			const file = await a.write(definition.id + '.cjs', script);
			bindings.set(definition.id, { kind: 'module', path: file, fingerprint: createHash('sha256').update(script).digest('hex') });
		}
		service.addUserRules(definitions, bindings);
		await within(projects.ready!, 10_000);
		await waitForScans(10_000);
		const filter = { projectKey: a.project.key };
		assert.deepEqual((await within(service.getIssues(filter), 10_000)).pairStates, []);
		const dispatcher = service['pool'].dispatcher!, scheduler = service['scheduler'];
		const open = dispatcher.open, batch = deferred<void>(), entered = deferred<void>(), release = deferred<void>();
		const original = new Map<string, string | undefined>();
		const updates = mock.method(scheduler, 'updateBsl'), scheduled = mock.method(scheduler, 'scheduleBslFile');
		dispatcher.open = function (id, activate, close) {
			const scan = open.call(this, id, async message => {
				if (keys.includes(message.targetKey)) {
					if (message.sequence === 0) { entered.resolve(); }
					await release.promise;
				}
				await activate(message);
			}, close);
			const send = scan.send;
			scan.send = message => {
				send(message);
				if (message.type !== 'batch') { return; }
				for (const { target } of message.entries) { original.set(target.targetKey, target.sourceVersion); }
				if (keys.every(key => original.has(key))) { batch.resolve(); }
			};
			return scan;
		};
		const run = service.scanProject(a.root);
		const changes: Promise<string>[] = [];
		const errors: unknown[] = [];
		try {
			await within(Promise.race([Promise.all([batch.promise, entered.promise]),
				run.then(result => assert.fail(JSON.stringify(result)))]), 10_000);
			for (const [index, uri] of files.entries()) {
				changes.push(fs.writeFile(uri.fsPath, markers[index]).then(async () => {
					const version = await fileFingerprint(uri.fsPath);
					await service['events']['changedFile'](uri, false, true);
					return version;
				}));
			}
			const versions = await within(Promise.all(changes), 10_000);
			for (const [index, key] of keys.entries()) { assert.notEqual(versions[index], original.get(key)); }
			assert.deepEqual(updates.mock.calls.map(({ arguments: [update], result }) =>
				[update.targetKey, update.version, [...(result ?? [])]]).sort(),
				keys.map((key, i) => [key, versions[i], ids]).sort());
			release.resolve();
			const result = await within(run, 10_000);
			assert.equal(result.requested.mode, 'full');
			assert.equal(result.checkMode, 'all');
			assert.equal(result.complete, false);
			assert.deepEqual(result.pairs.map(pair => [pair.targetKey, pair.ruleId, pair.status, pair.issues]), [
				[keys[0], ids[0], 'completed', 1], [keys[0], ids[1], 'completed', 0],
				[keys[1], ids[0], 'error', 0], [keys[1], ids[1], 'completed', 0],
			], JSON.stringify(result.errors));
			assert.ok(result.pairs[2].error?.message.includes('Rejected ' + markers[1]), JSON.stringify(result.pairs[2]));
			assert.deepEqual(scheduled.mock.calls.map(({ arguments: [root, uri, rules, source, observation] }) =>
				[root, uri, rules, source, observation.version, observation.written]),
				[[a.root, identity.canonicalFileUri(files[1].toString()), [ids[0]], a.target.sourceKey, versions[1], true]]);
			const { issues } = await within(service.getIssues(filter), 10_000);
			assert.deepEqual(issues.map(issue => [issue.targetKey, issue.ruleId, issue.sourceVersion, issue.message]),
				[[keys[0], ids[0], versions[0], markers[0]]]);
		} catch (error) { errors.push(error); }
		finally {
			release.resolve();
			await finishCleanups(errors, [
				() => within(Promise.allSettled([...changes, run]), 10_000),
				() => { dispatcher.open = open; }, () => updates.mock.restore(), () => scheduled.mock.restore(),
				() => waitForScans(10_000),
			]);
		}
	});
	test('#96 A6: Dispatcher получает только недостающее worker-правило', async function () {
		this.timeout(20_000);
		automatic = true;
		projectRules = { [a.project.key]: { 'worker-b': { enabled: false } } };
		const getConfiguration = vscode.workspace.getConfiguration;
		vscode.workspace.getConfiguration = (section, scope) => {
			const config = getConfiguration(section, scope);
			return section === 'files' ? { ...config, get: (key: string, fallback?: unknown) =>
				key === 'watcherExclude' ? defaultWatcherExcludes : config.get(key, fallback) } as vscode.WorkspaceConfiguration : config;
		};
		await openFixture(true);
		const log = path.join(a.root, 'worker-calls.log');
		const definitions = ['worker-a', 'worker-b'].map(id => rule(id));
		const bindings = new Map<string, { kind: 'module'; path: string; fingerprint: string }>();
		for (const definition of definitions) {
			const script = `module.exports = { ...${JSON.stringify(definition)}, check() {
				require('node:fs').appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(definition.id + '\n')}); return [];
			} };`;
			const file = await a.write(definition.id + '.cjs', script);
			bindings.set(definition.id, { kind: 'module', path: file, fingerprint: createHash('sha256').update(script).digest('hex') });
		}
		service.addUserRules(definitions, bindings);
		await projects.ready;
		assert.ok(projects.known.get(a.project.key)?.watchers, 'Нет наблюдения за исходной проверкой');
		assert.ok(settingsObservation.settingsObservation(a.project, true).target(a.target.uri), 'Цель исключена из наблюдения');
		await waitForScans(10_000);
		const initial = await service.scanProject(a.root);
		assert.equal(initial.status, 'completed', JSON.stringify(initial.errors));
		await service.updateRuleSelection(a.root, [{ ruleIds: ['worker-a'], enabled: false }]);
		await waitForScans(10_000);
		assert.ok(projects.known.get(a.project.key)?.watchers, 'Наблюдение утрачено при OFF');
		await fs.writeFile(log, '');
		const dispatcher = service['pool'].dispatcher!;
		const send = mock.method(dispatcher, 'send');
		try {
			await service.updateRuleSelection(a.root, [{ ruleIds: ['worker-a', 'worker-b'], enabled: true }]);
			await waitForScans(10_000);
			assert.deepEqual((await fs.readFile(log, 'utf8')).trim().split('\n'), ['worker-b']);
			const bindings = send.mock.calls.map(call => call.arguments[0]).filter(message => message.type === 'bind');
			assert.deepEqual(bindings.flatMap(message => message.type === 'bind' ? message.ids : []), ['worker-b']);
		} finally { send.mock.restore(); }
	});

	test('#96 A4: стандартные исключения Git не скрывают BSL, исключение CommonModules скрывает', async () => {
		await open();
		const original = vscode.workspace.getConfiguration;
		let excludes: Record<string, boolean> = defaultWatcherExcludes;
		vscode.workspace.getConfiguration = (section, scope) => {
			const config = original(section, scope);
			return section === 'files' ? { ...config, get: (key: string, fallback?: unknown) =>
				key === 'watcherExclude' ? excludes : config.get(key, fallback) } as vscode.WorkspaceConfiguration : config;
		};
		try {
			let observation = settingsObservation.settingsObservation(a.project, true);
			assert.equal(observation.target(a.target.uri), true);
			assert.equal(observation.route(a.target.sourceKey), true);
			excludes = { '**/CommonModules/**': true };
			observation = settingsObservation.settingsObservation(a.project, true);
			assert.equal(observation.target(a.target.uri), false);
			assert.equal(observation.route(a.target.sourceKey), false);
		} finally { vscode.workspace.getConfiguration = original; }
	});

	test('#96 A3: из 100 BSL Worker повторно исполняет только 40 незавершённых', async function () {
		this.timeout(30_000);
		const getConfiguration = vscode.workspace.getConfiguration;
		vscode.workspace.getConfiguration = (section, scope) => {
			const config = getConfiguration(section, scope);
			return section === 'files' ? { ...config, get: (key: string, fallback?: unknown) =>
				key === 'watcherExclude' ? defaultWatcherExcludes : config.get(key, fallback) } as vscode.WorkspaceConfiguration : config;
		};
		const files = [a.target.uri];
		for (let i = 1; i < 100; i++) {
			files.push(vscode.Uri.file(await a.write(`CommonModules/Module${i}/Ext/Module.bsl`, 'A = 1;')).toString());
		}
		await openFixture(true);
		const log = path.join(a.root, 'worker-calls-100.log');
		const definition = rule('worker-count');
		const script = `module.exports = { ...${JSON.stringify(definition)}, check({ target }) {
			require('node:fs').appendFileSync(${JSON.stringify(log)}, target.uri + '\\n'); return [];
		} };`;
		const file = await a.write('worker-count.cjs', script);
		service.addUserRule(definition, { kind: 'module', path: file, fingerprint: createHash('sha256').update(script).digest('hex') });
		await projects.ready;
		assert.ok(projects.known.get(a.project.key)?.watchers);
		const seed = await service.scanFiles(a.root, files.slice(0, 60), [definition.id]);
		assert.equal(seed.status, 'completed', JSON.stringify(seed.errors));
		assert.equal(seed.pairs.length, 60);
		assert.equal((await fs.readFile(log, 'utf8')).trim().split('\n').length, 60);
		await service.updateRuleSelection(a.root, [{ ruleIds: [definition.id], enabled: false }]);
		automatic = true;
		await fs.writeFile(log, '');
		await service.updateRuleSelection(a.root, [{ ruleIds: [definition.id], enabled: true }]);
		await waitForScans(20_000);
		const calls = (await fs.readFile(log, 'utf8')).trim().split('\n');
		assert.equal(calls.length, 40);
		assert.deepEqual(new Set(calls.map(identity.canonicalFileUri)), new Set(files.slice(60).map(identity.canonicalFileUri)));
		assert.equal((await service.getIssues({ projectKey: a.project.key, status: 'current' })).pairStates.length, 100);
		await service.updateRuleSelection(a.root, [{ ruleIds: [definition.id], enabled: false }]);
		await waitForScans(20_000);
		await fs.writeFile(log, '');
		const inventory = mock.method(BslSourceProvider.prototype, 'enumerateBatches');
		try {
			await service.updateRuleSelection(a.root, [{ ruleIds: [definition.id], enabled: true }]);
			await waitForScans(20_000);
			assert.equal(await fs.readFile(log, 'utf8'), '');
			assert.equal(inventory.mock.callCount(), 0);
			assert.equal((await service.getIssues({ projectKey: a.project.key, status: 'current' })).pairStates.length, 100);
		} finally { inventory.mock.restore(); }
	});

	test('ID-038-01-0001: освобождение при выборе проекта прерывает действие до чтения настроек', async () => {
		await open(rule(id));
		const queue = mock.method(service['settings'], 'withWrite');
		const read = mock.method(service, 'getSettingsState');
		onResolveRoot = beginDisposal;
		const change = () => service.dispatch('setRules', { action: 'setRules', changes: [{ ruleIds: [id], enabled: false }] }, a.root);
		for (const result of [await change(), await change()]) {
			assert.equal(result.error?.code, 'actionFailed');
			assert.match(result.error.message, /завершил работу/);
		}
		assert.equal(queue.mock.callCount(), 1);
		assert.equal(read.mock.callCount(), 0);
		assert.equal(projectRules, undefined);
	});

	test('MCP читает правила и сохраняет доступные разделы при ошибке раскладки проекта', async () => {
		await open(rule(id));
		const queue = mock.method(service['settings'], 'withWrite');
		rejectSourceLayout = true;
		const section = await service.dispatch('getSettings', { action: 'getSettings', section: 'rules' }, a.root);
		assert.equal(section.success, true);
		assert.equal(section.incomplete, false);
		assert.deepEqual((section.data as { rules: { ruleId: string }[] }).rules.map(r => r.ruleId), ['dynamic-a']);
		const all = await service.dispatch('getSettings', { action: 'getSettings' }, a.root);
		assert.equal(all.success, true);
		assert.equal(queue.mock.callCount(), 0);
		assert.equal(all.incomplete, true);
		const data = all.data as { rules: { ruleId: string }[]; warnings: { section: string; reason: string }[] };
		assert.deepEqual(data.rules.map(r => r.ruleId), ['dynamic-a']);
		assert.deepEqual(data.warnings, [
			{ section: 'checkMode', reason: 'Ошибка чтения раскладки' },
			{ section: 'sources', reason: 'Ошибка чтения раскладки' },
		]);
	});

	test('ID-013-04-0015: обновление установленного файла и удаление сбрасывают точную ревизию', async () => {
		await open();
		const def = rule('versioned', { check: () => assert.fail('Ожидался Worker') });
		const write = async (message: string) => {
			const script = `module.exports = {...${JSON.stringify(def)}, check({target}) {
				return [{message: ${JSON.stringify(message)}, location: {uri: target.uri,
					range: {start: {line: 0, character: 0}, end: {line: 0, character: 1}}}}];
			}};`;
			return { kind: 'module' as const, path: await a.write('versioned.cjs', script),
				fingerprint: createHash('sha256').update(script).digest('hex') };
		};
		const invalidations: number[] = [], pool = service['pool'];
		const invalidate = pool.invalidateRules.bind(pool);
		pool.invalidateRules = (id, revision) => {
			assert.equal(id, def.id);
			invalidations.push(revision);
			invalidate(id, revision);
		};
		const check = async (message: string) => {
			const scan = await service.scanFiles(a.root, [a.target.uri], [def.id]);
			assert.equal(scan.status, 'completed', JSON.stringify(scan.errors));
			assert.deepEqual((await service.getIssues()).issues.map(issue => issue.message), [message]);
		};
		service.addUserRule(def, await write('v1'));
		const first = registry.revisionOf(def.id)!;
		await check('v1');
		await service.updateUserRule(def, await write('v2'));
		const second = registry.revisionOf(def.id)!;
		await check('v2');
		assert.ok(service.removeUserRule(def.id));
		assert.deepEqual(invalidations, [first, second]);
		assert.deepEqual((await service.getIssues()).issues, []);
		await service.dispose();
	});

	for (const change of ['dirty', 'save', 'file-delete', 'directory-delete', 'configuration', 'settings',
		'update-rule', 'remove-add-rule', 'remove-project', 'new-partial'] as const) {
		test((change === 'update-rule' ? 'ID-020-08-0012 ' : '') + 'ID-013-08-0011: поздний пакет занятого Worker после ' + change, async () => {
			knownB = true;
			await openFixture(true, rule('resident'));
			const target = vscode.Uri.parse(b.target.uri), config = vscode.Uri.file(path.join(b.dir, 'Configuration.xml'));
			await fs.writeFile(target.fsPath, '\uFEFF' + await fs.readFile(target.fsPath, 'utf8'));
			const def = rule('worker-freshness', { requires: ['read', 'readRelated'], check: () => assert.fail('Ожидалось назначение Worker') });
			const script = `module.exports = { ...${JSON.stringify(def)}, async check(ctx) {
				const {text} = await ctx.read();
				await ctx.readRelated(${JSON.stringify(config.toString())});
				return [{ message: text, location: {uri: ctx.target.uri,
					range: {start: {line: 0, character: 0}, end: {line: 0, character: 1}}} }];
			} };`;
			const binding = { kind: 'module' as const, path: await b.write('freshness.cjs', script),
				fingerprint: createHash('sha256').update(script).digest('hex') };
			service.addUserRule(def, binding);
			const full = () => service.scanProject(b.root, [def.id]);
			const seeded = await full();
			assert.equal(seeded.status, 'completed', JSON.stringify(seeded.errors));
			const pool = service['pool'], submit = pool.submit.bind(pool);
			const entered = deferred<void>(), release = deferred<void>();
			let hold = true;
			pool.submit = (task, token, ruleToken, read, operation, prepared, data) => submit(task, token, ruleToken, async (id, input) => {
				assert.ok(task.bslInput);
				const result = await read(id, input);
				if (hold && input.kind === 'readRelated') {
					hold = false;
					entered.resolve();
					await release.promise;
				}
				return result;
			}, operation, prepared, data);
			const old = full();
			let document: vscode.TextDocument | undefined, lateCommits = 0;
			let commits: vscode.Disposable | undefined;
			try {
				await Promise.race([entered.promise, old.then(result => assert.fail(JSON.stringify(result)))]);
				switch (change) {
					case 'dirty': {
						document = await vscode.workspace.openTextDocument(target);
						const edit = new vscode.WorkspaceEdit();
						edit.insert(target, new vscode.Position(0, 0), '// ');
						assert.ok(await vscode.workspace.applyEdit(edit));
						assert.ok(document.isDirty);
						break;
					}
					case 'save':
					case 'configuration': {
						const uri = change === 'save' ? target : config;
						await fs.appendFile(uri.fsPath, '\n');
						const invalidated = deferred<void>();
						const sub = service.onDidChangeIssues(e => {
							if (e.reason === 'invalidate' && e.ruleIds.includes(def.id)) { invalidated.resolve(); }
						});
						try { saved.fire({ uri } as vscode.TextDocument); await invalidated.promise; }
						finally { sub.dispose(); }
						break;
					}
					case 'file-delete':
					case 'directory-delete': {
						await fs.unlink(target.fsPath);
						const removed = change === 'file-delete' ? target : vscode.Uri.file(path.dirname(target.fsPath));
						if (change === 'directory-delete') { await fs.rmdir(removed.fsPath); }
						service['events']['deleted'](removed);
						break;
					}
					case 'settings':
						configs.set(b.project.key, { [def.id]: { severity: 'hint' } });
						includeExplicitInSnapshot = true;
						try { projects['configurationChanged']({ affectsConfiguration: () => true }); }
						finally { includeExplicitInSnapshot = false; }
						break;
					case 'update-rule': await service.updateUserRule(def, binding); break;
					case 'remove-add-rule': service.removeUserRule(def.id); service.addUserRule(def, binding); break;
					case 'remove-project': knownB = false; projectChanges.fire(); await projects.ready; break;
					case 'new-partial': {
						const fresh = await service.scanFiles(b.root, [target.toString()], [def.id]);
						assert.equal(fresh.status, 'completed', JSON.stringify(fresh.errors));
						break;
					}
				}
				commits = service.onDidChangeIssues(e => { if (e.reason === 'commit') { lateCommits++; } });
				release.resolve();
				const result = await old;
				if (change === 'save') {
					assert.equal(result.status, 'completed', JSON.stringify(result));
					assert.equal(lateCommits, 1);
					const issues = (await service.getIssues({ ruleId: def.id })).issues;
					assert.equal(issues.length, 1);
					assert.equal(issues[0].sourceVersion, await sourceVersion.persistedVersion(target.toString()));
					assert.equal(problems(b.target.uri).length, 1);
					return;
				}
				assert.ok(['stale', 'cancelled'].includes(result.status), JSON.stringify(result));
				assert.equal(lateCommits, 0);
				assert.equal((await service.getIssues({ ruleId: def.id })).issues.length, change === 'new-partial' ? 1 : 0);
				assert.equal(problems(b.target.uri).length, change === 'new-partial' ? 1 : 0);
			} finally {
				release.resolve(); commits?.dispose(); await old;
				if (document?.isDirty) { await document.save(); }
				await service.dispose();
			}
		});
	}

	test('0005–0011, 0032–0035: пакет, схемы, атомарные отказы и независимые изменения', async () => {
		let executions = 0;
		const builtinOptions = { ...options, mode: { ...options.mode, choices: Object.assign(['a', 'b'], { helper: () => executions++ }) } };
		const builtin = rule('builtin-test', { options: builtinOptions, check: ctx => [finding(ctx.target.uri, 'Встроенное')] });
		await open(builtin);
		await service.scanProject(a.root);
		assert.deepEqual(problems(a.target.uri), ['Встроенное']);
		const ids = Array.from({ length: 50 }, (_, i) => 'user-' + i);
		const definitions = ids.map(id => rule(id, { area: 'metadata', category: 'security', options,
			check: () => { executions++; return []; }, fix: () => executions++, supportsMetadataObjectType: () => { executions++; return true; },
			supportsTarget: () => { executions++; return true; } }));
		const changed: { kind: string; ruleIds: readonly string[]; cached: string[]; pairs: Promise<number> }[] = [];
		service.onDidChangeRules(event => changed.push({ ...event,
			cached: Object.keys(projects.known.get(a.project.key)!.settings!.rules),
			pairs: service.getIssues({ ruleId: ids[0] }).then(result => result.pairStates.length) }));
		let refreshes = 0;
		const sync = projects.rulesChanged.bind(projects);
		projects.rulesChanged = (...args) => { refreshes++; sync(...args); };
		const reads = sourceCalls;
		service.addUserRules(definitions);
		assert.equal(refreshes, 1);
		assert.equal(changed.length, 1);
		assert.deepEqual(changed[0].ruleIds, ids);
		assert.equal(changed[0].kind, 'added');
		assert.deepEqual(changed[0].cached.sort(), [builtin.id, ...ids].sort());
		assert.deepEqual(problems(a.target.uri), ['Встроенное']);
		const revision = registry.registryRevision;
		assert.equal(revision, ids.length + 1);
		assert.deepEqual(ids.map(id => registry.revisionOf(id)), ids.map((_, i) => i + 2));
		assert.deepEqual(registry.select(service.getSettings(a.root)!, { areas: ['metadata'], categories: ['security'], kinds: ['bsl'] })
			.map(def => def.id), [...ids].sort());
		const descriptors = service.listRules();
		assert.deepEqual(descriptors.filter(desc => desc.origin === 'user').map(desc => desc.id), [...ids].sort());
		const builtinDescriptor = descriptors.find(desc => desc.id === builtin.id)!;
		assert.equal(builtinDescriptor.origin, 'builtin');
		for (const desc of [builtinDescriptor, descriptors.find(desc => desc.id === ids[0])!]) {
			assert.deepEqual(desc.options, options);
			for (const key of ['check', 'fix', 'supportsTarget', 'supportsMetadataObjectType', 'documentation', 'changes']) {
				assert.ok(!(key in desc));
			}
			(desc.options!.mode.choices as string[]).pop();
			Object.assign(desc.options!.limit, { max: 1 });
			(desc.sourceKinds as string[]).pop();
			assert.deepEqual([...registry.get(desc.id)!.options!.mode.choices!], ['a', 'b']);
			assert.equal(registry.get(desc.id)!.options!.limit.max, 8);
			assert.deepEqual(service.getSettings(a.root)!.rules[desc.id].options, { mode: 'a', limit: 2 });
			assert.deepEqual(registry.get(desc.id)!.sourceKinds, ['bsl']);
		}
		for (const bad of [rule('bad', { title: '' }), rule('invalid', { documentation: ' ' }), rule('good'), rule(ids[1]), builtin]) {
			assert.throws(() => service.addUserRules([rule('good'), bad]), new RegExp(bad.id));
			assert.equal(registry.get('good'), undefined);
		}
		service.addUserRules([]);
		await assert.rejects(service.updateUserRule(builtin), /builtin-test/);
		assert.throws(() => service.removeUserRule(builtin.id), /builtin-test/);
		await assert.rejects(service.updateUserRule(rule('missing')), /missing/);
		assert.equal(service.removeUserRule('missing'), false);
		assert.equal(registry.registryRevision, revision);
		assert.equal(service.listRules().length, ids.length + 1);
		assert.equal(registry.get('good'), undefined);
		assert.equal(sourceCalls, reads);
		assert.equal(executions, 0);
		assert.equal(changed.length, 1);
		assert.equal(refreshes, 1);
		const scan = await service.scanProject(a.root);
		assert.equal(scan.status, 'completed', JSON.stringify(scan.errors));
		assert.equal(scan.pairs.length, ids.length + 1);
		const checked = executions;
		await service.updateUserRule(definitions[0]);
		assert.equal(executions, checked);
		assert.equal(registry.revisionOf(ids[0]), revision + 1);
		assert.equal(registry.revisionOf(ids[1]), 3);
		assert.equal(await changed[1].pairs, 0);
		assert.ok(changed[1].cached.includes(ids[0]));
		assert.ok(service.removeUserRule(ids[0]));
		assert.ok(!changed[2].cached.includes(ids[0]));
		assert.deepEqual(changed.slice(1).map(({kind, ruleIds}) => [kind, ruleIds]), [['updated', [ids[0]]], ['removed', [ids[0]]]]);
		assert.equal((await service.getIssues()).pairStates.length, ids.length);
		assert.deepEqual(problems(a.target.uri), ['Встроенное']);
		configs.set(a.project.key, { [builtin.id]: { enabled: false } });
		assert.equal((await service.scanProject(a.root, [builtin.id])).status, 'noApplicableRules');
		assert.equal(registry.registryRevision, revision + 2);
	});

	test('0021–0022: настройки и ошибки двух проектов при изменении схемы', async () => {
		await open();
		const seen: unknown[][] = [];
		const def = rule(id, { options, check: ({ project, settings }) => {
			seen.push([project.key, settings.severity, settings.options.limit]);
			return [];
		} });
		const second = { enabled: false, severity: 'hint', options: { limit: 3 } };
		projectRules = { [a.project.key]: { [id]: { enabled: true, severity: 'error', options: { limit: 7 } } },
			[b.project.key]: { [id]: second } };
		service.addUserRules([def, rule('neighbor')]);
		assert.equal((await service.scanProject(b.root, [id])).status, 'noApplicableRules');
		second.enabled = true;
		await service.scanProject(a.root);
		await service.scanProject(b.root);
		assert.deepEqual(seen, [[a.project.key, 'error', 7], [b.project.key, 'hint', 3]]);
		await service.updateUserRule({ ...def, options: { ...options, limit: { ...options.limit, max: 9 } } });
		await service.scanProject(a.root);
		assert.deepEqual(seen.at(-1), [a.project.key, 'error', 7]);
		service.removeUserRule(id);
		assert.equal(service.getSettings(a.root)?.rules[id], undefined);
		service.addUserRule(def);
		assert.equal(service.getSettings(a.root)?.rules[id].options.limit, 7);
		await service.updateUserRule({ ...def, options: { ...options, limit: { ...options.limit, max: 5 } } });
		assert.equal((await service.scanProject(a.root)).status, 'completed');
		assert.deepEqual(seen.at(-1), [a.project.key, 'error', options.limit.default]);
		assert.equal((await service.scanProject(b.root)).status, 'completed');
		assert.deepEqual(seen.at(-1), [b.project.key, 'hint', 3]);
		await service.updateUserRule(def);
		assert.deepEqual((await service.getScanState({ projectKey: a.project.key })).errors, []);
		assert.equal(service.getSettings(a.root)?.rules[id].options.limit, options.limit.default);
	});

	test('0023–0024, 0026: первое правило, обнаружение, подписки, сохранение и освобождение', async () => {
		await open();
		automatic = true;
		complete = false;
		discovery = deferred<void>();
		const old = checker('Прежнее');
		service.addUserRule(old);
		assert.equal(discoveries, 1);
		const update = service.updateUserRule({ ...old, sourceKinds: ['metadata'] });
		complete = true;
		projectChanges.fire();
		discovery.resolve();
		await projects.ready;
		await update;
		const known = projects.known.get(a.project.key)!;
		assert.deepEqual(known.kinds, ['metadata']);
		assert.equal(watches, 1);
		assert.equal(discoveries, 2);
		const gate = deferred<void>(), started = deferred<void>();
		let checks = 0;
		await service.updateUserRule(rule(id, { check: async ctx => {
			checks++;
			return [finding(ctx.target.uri, 'Новое')];
		} }));
		assert.deepEqual(known.kinds, ['bsl']);
		assert.equal(sourceCalls, 0);
		assert.deepEqual((await service.getScanState()).scans, []);
		const committed = deferred<void>();
		const sub = service.onDidChangeScanState(s => { if (s.status === 'completed') { committed.resolve(); } });
		const save = () => saved.fire({ uri: vscode.Uri.parse(a.target.uri) } as vscode.TextDocument);
		try {
			save();
			await committed.promise;
			assert.equal(checks, 1);
			assert.deepEqual(problems(a.target.uri), ['Новое']);
			const independent = deferred<void>();
			service.onDidChangeScanState(s => { if (s.projectKey === b.project.key && s.status === 'completed') { independent.resolve(); } });
			knownB = true;
			projectChanges.fire();
			await independent.promise;
			assert.deepEqual(problems(b.target.uri), ['Новое']);
			service.removeUserRule(id);
			assert.equal(watches, 0);
			assert.deepEqual(known.kinds, []);
			automatic = false;
			service.addUserRule(checker('Вручную'));
			await projects.ready;
			await a.write(path.relative(a.dir, vscode.Uri.parse(a.target.uri).fsPath), 'Другое сохранение');
			const invalidated = deferred<void>();
			service.onDidChangeIssues(s => { if (s.reason === 'invalidate') { invalidated.resolve(); } });
			const { scheduler } = service as unknown as { scheduler: ScanScheduler };
			const schedule = scheduler.schedule;
			let scheduled = 0;
			scheduler.schedule = () => { scheduled++; };
			save();
			await invalidated.promise;
			scheduler.schedule = schedule;
			assert.equal(scheduled, 0);
			assert.deepEqual(problems(a.target.uri), []);
			await service.updateUserRule(rule(id, { check: async ctx => {
				started.resolve(); await gate.promise; return [finding(ctx.target.uri, 'Позднее')];
			} }));
			const running = service.scanProject(a.root);
			await started.promise;
			let publications = 0;
			service.onDidChangeRules(() => publications++);
			service.onDidChangeIssues(() => publications++);
			service.onDidChangeScanState(() => publications++);
			beginDisposal();
			gate.resolve();
			assert.equal((await running).status, 'cancelled');
			for (const operation of [() => service.addUserRule(old), () => service.addUserRules([]),
				() => service.removeUserRule(id)]) { assert.throws(operation); }
			await assert.rejects(service.updateUserRule(old));
			assert.deepEqual(problems(a.target.uri), []);
			assert.equal(publications, 0);
			assert.equal(watches, 0);
		} finally { gate.resolve(); sub.dispose(); }
	});

	for (const outcome of ['успех', 'исключение', 'отмена', 'пропуск', 'повторное добавление']) {
		test('0007, 0012–0015, 0018: позднее завершение вне кэша проектов — ' + outcome, async () => {
			await open();
			const started = deferred<void>(), finish = deferred<void>();
			let oldToken: vscode.CancellationToken | undefined;
			let delay = false;
			const definition = rule(id, { check: async (ctx): Promise<RuleCheckResult> => {
				if (!delay) { return [finding(ctx.target.uri, 'Сохранённое')]; }
				oldToken = ctx.cancellation;
				started.resolve();
				await finish.promise;
				if (outcome === 'исключение') { throw new Error('Прежняя ошибка'); }
				if (outcome === 'пропуск') { return { status: 'skipped' }; }
				return [finding(ctx.target.uri, 'Старое')];
			} });
			service.addUserRule(definition);
			if (outcome === 'успех') { await service.scanProject(b.root); }
			delay = true;
			const oldRevision = registry.revisionOf(id)!;
			const alone = outcome === 'повторное добавление' || outcome === 'отмена';
			if (!alone) { service.addUserRule(rule('neighbor', { check: ctx => [finding(ctx.target.uri, 'Соседнее')] })); }
			const old = service.scanProject(b.root);
			try {
				await started.promise;
				assert.ok(!projects.known.has(b.project.key));
				if (outcome === 'успех') {
					let changes = 0;
					const subscription = service.onDidChangeRules(() => changes++);
					try {
						assert.throws(() => service.addUserRule(definition), new RegExp(id));
						await assert.rejects(service.updateUserRule({ ...definition, title: '' }), new RegExp(id));
					} finally { subscription.dispose(); }
					assert.equal(changes, 0);
					assert.deepEqual((await service.getIssues({ ruleId: id })).issues.map(i => i.message), ['Сохранённое']);
					assert.deepEqual(problems(b.target.uri), ['Сохранённое']);
					assert.equal(oldToken!.isCancellationRequested, false);
					assert.equal(registry.revisionOf(id), oldRevision);
				}
				if (outcome === 'повторное добавление') {
					service.removeUserRule(id);
					assert.equal(registry.list().length, 0);
					assert.equal(registry.revisionOf(id), undefined);
					service.addUserRule(checker('Новое'));
				} else { await service.updateUserRule(checker('Новое')); }
				assert.ok(oldToken!.isCancellationRequested);
				const fresh = await service.scanFiles(b.root, [b.target.uri], [id]);
				assert.ok(fresh.ruleDefinitionRevisions![id] > oldRevision);
				finish.resolve();
				const result = await old;
				assert.equal(result.ruleDefinitionRevisions![id], oldRevision);
				assert.equal(result.status, alone ? 'cancelled' : 'stale');
				assert.equal(result.complete, false);
				assert.deepEqual((await service.getIssues({ ruleId: id })).issues.map(x => x.message), ['Новое']);
				assert.deepEqual((await service.getIssues()).errors, []);
				assert.deepEqual(problems(b.target.uri).sort(), alone ? ['Новое'] : ['Новое', 'Соседнее']);
			} finally { finish.resolve(); await old; }
		});
	}

	test('0019: очистка связанного файла и проверенных свойств во всех проектах', async () => {
		await open();
		const related = new Map<string, string>();
		for (const env of [a, b]) { related.set(env.project.key, projectSource.fileUri(await env.write('related.txt'))); }
		const definition = rule(id, { check: async ctx => {
			const uri = related.get(ctx.project.key)!;
			await ctx.readRelated(uri);
			return { issues: [finding(uri, 'Связанное')], checkedPropertyKeys: ['field'] };
		} });
		service.addUserRules([definition, rule('neighbor', { check: ctx => [finding(ctx.target.uri, 'Соседнее')] })]);
		for (const kind of ['updated', 'removed']) {
			for (const env of [a, b]) {
				const run = await service.scanProject(env.root);
				assert.equal(run.status, 'completed', JSON.stringify(run.errors));
				assert.deepEqual((await service.getIssues({ ruleId: id, projectKey: env.project.key })).pairStates[0].checkedPropertyKeys, ['field']);
				assert.deepEqual(problems(related.get(env.project.key)!), ['Связанное']);
			}
			let notified: readonly string[] = [];
			const changes = service.onDidChangeIssues(event => { if (event.reason === 'remove') { notified = event.uris; } });
			if (kind === 'updated') { await service.updateUserRule(definition); } else { service.removeUserRule(id); }
			changes.dispose();
			for (const env of [a, b]) {
				const uri = related.get(env.project.key)!;
				assert.equal(store.tracksUri(uri), false);
				assert.deepEqual(problems(uri), []);
				const notifiedUris = notified.map(identity.canonicalFileUri);
				assert.ok(notifiedUris.includes(identity.canonicalFileUri(uri)) && notifiedUris.includes(identity.canonicalFileUri(env.target.uri)));
				assert.deepEqual(problems(env.target.uri), ['Соседнее']);
			}
			assert.deepEqual((await service.getIssues({ ruleId: id, status: 'all' })).pairStates, []);
		}
	});
	test('Worker: необязательное чтение отличает отсутствие от выхода за границы проекта', async () => {
		await open();
		const existing = projectSource.fileUri(await a.write('CommonModules/Test.xml', 'Метаданные'));
		const absent = projectSource.fileUri(path.join(a.dir, 'CommonModules', 'Absent.xml'));
		const outside = projectSource.fileUri(path.join(b.dir, 'CommonModules', 'Absent.xml'));
		for (const [ruleId, body] of [
			['optional-related', `
				if ((await ctx.readRelated(${JSON.stringify(existing)}, { optional: true })).text !== 'Метаданные'
					|| await ctx.readRelated(${JSON.stringify(absent)}, { optional: true }) !== undefined) {
					throw new Error('Unexpected related snapshot');
				}
			`],
			['required-related', `await ctx.readRelated(${JSON.stringify(absent)});`],
			['outside-related', `await ctx.readRelated(${JSON.stringify(outside)}, { optional: true });`],
		]) {
			const definition = rule(ruleId, { requires: ['readRelated'], check: () => assert.fail('Ожидалось назначение Worker') });
			const script = `module.exports = { ...${JSON.stringify(definition)},
				async check(ctx) { ${body} return []; } };`;
			service.addUserRule(definition, { kind: 'module', path: await a.write(ruleId + '.cjs', script),
				fingerprint: createHash('sha256').update(script).digest('hex') });
		}
		const result = await service.scanFiles(a.root, [a.target.uri]);
		assert.equal(result.status, 'partial');
		assert.deepEqual(Object.fromEntries(result.pairs.map(pair => [pair.ruleId, [pair.status, pair.error?.code]])), {
			'optional-related': ['completed', undefined],
			'required-related': ['error', 'sourceReadFailed'],
			'outside-related': ['error', 'sourceReadFailed'],
		});
	});

	test('#84: первое задание BSL открывает Data-контекст только при чтении метаданных', async () => {
		await openFixture(true);
		const data = service['data']!;
		const controls: string[] = [];
		const send = data.send.bind(data);
		data.send = message => { controls.push(message.type); send(message); };
		const add = async (ruleId: string, readFlags = false) => {
			const definition = rule(ruleId, {
				requires: readFlags ? ['bsl.readCommonModuleFlags'] : [],
				check: () => assert.fail('Ожидалось назначение вычислителю')
			});
			const script = `module.exports = { ...${JSON.stringify(definition)}, async check(ctx) {
				${readFlags ? 'await ctx.bsl.readCommonModuleFlags();' : ''} return [];
			} };`;
			service.addUserRule(definition, { kind: 'module', path: await a.write(ruleId + '.cjs', script),
				fingerprint: createHash('sha256').update(script).digest('hex') });
		};
		await add('no-metadata');
		await add('query-flags', true);
		await add('shared-flags', true);
		const clean = await service.scanFiles(a.root, [a.target.uri], ['no-metadata']);
		assert.deepEqual(clean.pairs.map(pair => [pair.ruleId, pair.status]), [['no-metadata', 'completed']]);
		assert.ok(!controls.some(kind => ['project', 'call', 'refresh', 'close'].includes(kind)), JSON.stringify(controls));
		const receipts: { type: string; receipt?: { proofs: { usage: { ruleId: string } }[] } }[] = [];
		data['worker']!.on('message', msg => { if (msg.type === 'receipt') { receipts.push(msg); } });
		const result = await service.scanFiles(a.root, [a.target.uri], ['query-flags', 'shared-flags']);
		assert.deepEqual(result.pairs.map(pair => [pair.ruleId, pair.status, pair.error?.message]), [
			['query-flags', 'completed', undefined], ['shared-flags', 'completed', undefined],
		]);
		assert.deepEqual(receipts, []);
		assert.ok(!controls.some(kind => ['project', 'call'].includes(kind)), JSON.stringify(controls));
	});

	for (const disabled of [false, true]) {
		test('#89: несохранённый XML при запуске Data, источник отключён=' + disabled, async () => {
			await openFixture(true);
			const ruleId = 'dirty-xml';
			const definition = rule(ruleId, {
				requires: ['bsl.readCommonModuleFlags'], check: () => assert.fail('Ожидалось назначение вычислителю') });
			const script = `module.exports = { ...${JSON.stringify(definition)},
				async check(ctx) { await ctx.bsl.readCommonModuleFlags(); return []; } };`;
			service.addUserRule(definition, { kind: 'module', path: await a.write(ruleId + '.cjs', script),
				fingerprint: createHash('sha256').update(script).digest('hex') });
			await projects.ready;
			const settings = service['settings'].safeRead(a.root);
			if (disabled) {
				service['events'].applySourceSettings(a.project.key, { ...settings, disabledSources: [a.target.sourceKey] }, a.project);
				assert.ok(!store.sourceScope.snapshot(a.project.key).enabled(a.target.sourceKey));
			}
			const file = disabled ? path.join(a.dir, 'Configuration.xml') : await a.write('CommonModules/Test.xml', '<CommonModule/>');
			const xml = vscode.Uri.file(file);
			const document = await vscode.workspace.openTextDocument(xml);
			const editor = await vscode.window.showTextDocument(document);
			try {
				assert.ok(await editor.edit(edit => edit.insert(new vscode.Position(0, 0), '\n')));
				assert.ok(document.isDirty);
				assert.ok(service['pool'].storeClient);
				const pool = service['pool'];
				await pool.start();
				const replies: string[] = [];
				for (const slot of pool['slots']) {
					slot.instance!.worker.on('message', (message: WorkerMessage) => {
						if (message.type !== 'result') { return; }
						for (const pair of message.pairs) { if (pair.error) { replies.push(pair.error.code); } }
					});
				}
				const scan = () => service.scanFiles(a.root, [a.target.uri], [ruleId]);
				if (disabled) {
					assert.ok(!store.isDirtyFile(identity.canonicalFileUri(xml.toString())));
					assert.ok(!store.sourceScope.snapshot(a.project.key).enabled(a.target.sourceKey));
				} else {
					const dirty = await scan();
					assert.deepEqual(dirty.pairs.map(pair => pair.status), ['stale']);
					assert.deepEqual(replies, []);
				}
				const worker = service['data']!['worker'];
				assert.ok(worker);
				await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
				if (disabled) { service['events'].applySourceSettings(a.project.key, settings, a.project); }
				else { await fs.unlink(file); }
				const absent = await scan();
				assert.deepEqual(absent.pairs.map(pair => [pair.status, pair.error?.code]), [['completed', undefined]]);
				assert.equal(service['data']!['worker'], worker);
			} finally {
				if (document.isDirty) { await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor'); }
			}
		});
	}

	test('011-06-0006: одна публикация при переносе, очистке, ошибке и пропуске правила', async () => {
		await open();
		const other = projectSource.fileUri(await a.write('Location.txt'));
		let mode: 'first' | 'moved' | 'empty' | 'malformed' | 'skipped' = 'first';
		service.addUserRules([rule(id, { check: async ctx => {
			if (mode === 'skipped') { await ctx.sdbl.packages(); return { status: 'skipped' }; }
			if (mode === 'empty') { return []; }
			return [finding(mode === 'first' ? other : ctx.target.uri, mode === 'malformed' ? '' : mode)];
		} }), rule('neighbor', { check: ctx => [finding(ctx.target.uri, 'Соседнее')] })]);
		const changes: string[][] = [], observed: Promise<string[]>[] = [];
		service.onDidChangeIssues(event => {
			changes.push([...event.uris].sort());
			observed.push(service.getIssues().then(result => result.issues.map(issue => issue.message).sort()));
		});
		const run = (...ruleIds: string[]) => service.scanFiles(a.root, [a.target.uri], ruleIds);
		const bothUris = [other, a.target.uri].map(identity.canonicalFileUri).sort();
		assert.equal((await run(id, 'neighbor')).issues, 2);
		assert.deepEqual(changes, [bothUris]);
		assert.deepEqual(await Promise.all(observed), [['first', 'Соседнее']]);
		assert.deepEqual(problems(other), ['first']);
		mode = 'moved';
		assert.equal((await run(id)).issues, 1);
		assert.deepEqual(changes[1], bothUris);
		assert.deepEqual(problems(other), []);
		assert.deepEqual(problems(a.target.uri).sort(), ['moved', 'Соседнее']);
		mode = 'empty';
		const empty = await run(id);
		assert.deepEqual(empty.pairs.map(pair => [pair.status, pair.issues]), [['completed', 0]]);
		assert.deepEqual(problems(a.target.uri), ['Соседнее']);
		mode = 'malformed';
		const partial = await run(id, 'neighbor');
		assert.equal(partial.status, 'partial');
		assert.equal(partial.issues, 1);
		assert.deepEqual(partial.pairs.map(pair => [pair.status, pair.issues]), [['error', 0], ['completed', 1]]);
		assert.equal((await service.getScanState({ ruleId: id })).pairStates[0].status, 'error');
		mode = 'moved';
		await run(id);
		mode = 'skipped';
		const skip = await service.scanProject(a.root, [id]);
		assert.equal(skip.pairs[0].status, 'skipped');
		assert.deepEqual(problems(a.target.uri), ['Соседнее']);
		assert.equal(changes.length, 6);
	});

	test('011-06-0006: готовый модуль виден в Problems до завершения соседнего', async () => {
		await open();
		const slow = projectSource.fileUri(await a.write('Slow.bsl'));
		const gate = deferred<void>(), started = deferred<void>(), published = deferred<void>();
		service.addUserRule(rule(id, { check: async ctx => {
			if (identity.canonicalFileUri(ctx.target.uri) === identity.canonicalFileUri(slow)) {
				started.resolve();
				await gate.promise;
			}
			return [finding(ctx.target.uri, 'Готово')];
		} }));
		service.onDidChangeIssues(() => published.resolve());
		const scan = service.scanProject(a.root);
		try {
			await Promise.all([started.promise, published.promise]);
			assert.deepEqual(problems(a.target.uri), ['Готово']);
			assert.deepEqual(problems(slow), []);
		} finally { gate.resolve(); await scan; }
		await service.scanFiles(a.root, [a.target.uri]);
		assert.deepEqual(problems(slow), ['Готово']);
	});

	test('011-06-0008: общая зависимость при изменении отклоняет только зависимые правила', async () => {
		await open();
		const related = projectSource.fileUri(await a.write('Shared.txt'));
		const watched = [related, a.target.uri].map(identity.canonicalFileUri);
		const dependent = (ruleId: string) => rule(ruleId, { check: async ctx => {
			await ctx.readRelated(related);
			return [finding(ctx.target.uri, ruleId)];
		} });
		let changeFile = false, lastCheck = 0;
		const stat = mock.method(fs, 'stat');
		try {
			service.addUserRules([dependent('dep-one'), dependent('dep-two'), rule('independent', { check: async ctx => {
				if (changeFile) { await fs.writeFile(vscode.Uri.parse(related).fsPath, 'Изменено'); service['store'].invalidateUri(related); }
				lastCheck = stat.mock.callCount();
				return [finding(ctx.target.uri, 'Независимое')];
			} })]);
			for (const changed of [false, true]) {
				changeFile = changed;
				const result = await service.scanFiles(a.root, [a.target.uri]);
				const files = stat.mock.calls.slice(lastCheck).map(call => call.arguments[0])
					.filter((file): file is string => typeof file === 'string')
					.map(file => identity.canonicalFileUri(vscode.Uri.file(file).toString())).filter(uri => watched.includes(uri));
				assert.deepEqual(files, []);
				assert.deepEqual(result.pairs.map(pair => pair.status), changed ? ['stale', 'stale', 'completed'] :
					['completed', 'completed', 'completed']);
				assert.equal(result.issues, changed ? 1 : 3);
				assert.deepEqual(problems(a.target.uri).sort(), changed ? ['Независимое'] : ['dep-one', 'dep-two', 'Независимое']);
			}
		} finally { stat.mock.restore(); }
	});
	test('0014, 0016–0017: замена во время проверки файла, запоздалые отказ, пропуск и полный обход', async () => {
		await open();
		const def = checker('Старое');
		service.addUserRules([def, rule('neighbor')]);
		await projects.ready;
		const old = await service.scanProject(a.root);
		const revision = service.getSettings(a.root)!.rules[id].revision;
		// A higher sequence isolates the definition check from ordering protection.
		const ticket = { ...await a.ticket(500, id), ruleDefinitionRevision: old.ruleDefinitionRevisions![id], settingsRevision: revision };
		await service.updateUserRule(checker('Новое'));
		const pending = store.commit(ticket, [a.issue('Позднее', id)]);
		assert.equal(await pending, false);
		const fresh = await service.scanProject(a.root, [id]);
		assert.equal(fresh.ruleRevisions![id], old.ruleRevisions![id]);
		const cancelled = new vscode.CancellationTokenSource();
		try {
			cancelled.cancel();
			assert.equal(store.fail(ticket, 'error', { code: 'old', message: 'Старая ошибка' }), false);
			assert.equal(store.fail({ ...ticket, cancellation: cancelled.token }, 'cancelled'), false);
			assert.equal(await store.deactivatePair(ticket), false);
			const neighbor = { ...ticket, ruleId: 'neighbor', ruleDefinitionRevision: old.ruleDefinitionRevisions!.neighbor,
				settingsRevision: old.ruleRevisions!.neighbor };
			assert.ok(await store.commit(neighbor, [a.issue('Соседнее', 'neighbor')]));
			assert.ok(store.reconcileFull({ projectKey: a.project.key, projectGeneration: ticket.projectGeneration,
				inventoryGeneration: old.inventoryEpoch!, sequence: ticket.sequence, ruleIds: [id, 'neighbor'],
				ruleEpochs: old.ruleEpochs, ruleDefinitionRevisions: old.ruleDefinitionRevisions, kinds: ['bsl'],
				applicablePairs: new Set() }));
			assert.deepEqual((await service.getIssues()).issues.map(i => i.message), ['Новое']);
			assert.deepEqual(problems(a.target.uri), ['Новое']);
		} finally { cancelled.dispose(); }
	});
	test('0006, 0010: повторная регистрация не вызывает предикат для уже проверенных метаданных', async () => {
		const neighbor = rule('neighbor', { sourceKinds: ['metadata'] });
		await open(neighbor);
		const settingsRevision = service.getSettings(a.root)!.rules.neighbor.revision;
		store.setRuleRevisions(a.project.key, { neighbor: settingsRevision });
		const base = await a.ticket(1, 'neighbor');
		assert.ok(await store.commit(withFacts({ ...base, ruleDefinitionRevision: registry.revisionOf('neighbor')!, settingsRevision,
			target: { ...base.target, sourceKind: 'metadata' } }), []));
		let predicates = 0;
		const def = rule(id, { sourceKinds: ['metadata'], supportsTarget: () => { predicates++; throw new Error('Предикат'); } });
		for (let i = 0; i < 2; i++) {
			service.addUserRule(def);
			assert.ok(projects.known.get(a.project.key)!.settings!.rules[id]);
			service.removeUserRule(id);
		}
		assert.equal(predicates, 0);
	});
	test('ID-038-08-0002: после исключения при замене слушатель onDidChangeRules может изменить правила', async () => {
		await open();
		const original = rule(id), replacement = rule(id, { title: 'Новое' });
		service.addUserRule(original);
		await assert.rejects(service.updateUserRule(replacement, undefined, () => service.removeUserRule(id)),
			/Предыдущее изменение правил/);
		assert.strictEqual(registry.get(id), original);
		const changes: string[] = [];
		service.onDidChangeRules(event => {
			changes.push(event.kind);
			if (event.kind === 'updated') { service.removeUserRule(id); }
		});
		await service.updateUserRule(replacement);
		assert.deepEqual(changes, ['updated', 'removed']);
		assert.equal(registry.get(id), undefined);
	});
	test('0006, 0026: слушатель очистки не прерывает согласование вложенной заменой или освобождением', async () => {
		await open();
		const def = checker('Проверено');
		service.addUserRule(def);
		await service.scanProject(a.root);
		let blocked = false;
		const sub = service.onDidChangeIssues(event => {
			if (event.reason !== 'remove') { return; }
			try { service.removeUserRule(id); } catch { blocked = true; }
		});
		const changes: string[] = [];
		service.onDidChangeRules(event => changes.push(event.kind));
		await service.updateUserRule(def);
		assert.equal(blocked, true);
		assert.deepEqual(changes, ['updated']);
		assert.ok(registry.get(id));
		sub.dispose();
		await service.scanProject(a.root);
		service.onDidChangeIssues(event => { if (event.reason === 'remove') { beginDisposal(); } });
		await service.updateUserRule(def);
		assert.deepEqual(changes, ['updated']);
		assert.equal(watches, 0);
	});
	test('0014: ошибка поставщика устаревает вместе с последним правилом его вида', async () => {
		await open();
		const query = rule(id, { sourceKinds: ['query'] });
		service.addUserRules([query, { ...query, id: 'neighbor' }]);
		const run = await service.scanProject(a.root);
		assert.deepEqual(run.errors.map(e => e.code), ['unsupportedSourceKind']);
		await service.updateUserRule(checker('BSL'));
		assert.deepEqual((await service.getIssues()).errors.map(e => e.code), ['unsupportedSourceKind']);
		service.removeUserRule('neighbor');
		assert.deepEqual((await service.getIssues()).errors, []);
		assert.deepEqual((await service.getScanState()).scans[0].errors, []);
	});
	for (const outcome of ['успех', 'ошибка', 'отмена']) {
		test('0020: новое правило делает сводку неполной — ' + outcome, async () => {
			await open(checker('Актуальное'));
			const full = await service.scanProject(a.root);
			assert.ok(full.complete);
			assert.ok((await service.getIssues()).complete);
			const started = deferred<void>(), finish = deferred<void>();
			service.addUserRule(rule('pending', { check: async () => {
				started.resolve();
				await finish.promise;
				if (outcome === 'ошибка') { throw new Error('Ошибка действующего правила'); }
				return [];
			} }));
			assert.equal((await service.getIssues()).complete, false);
			assert.equal((await service.getScanState()).scans[0].status, 'stale');
			assert.deepEqual((await service.getIssues()).issues.map(i => i.message), ['Актуальное']);
			const run = service.scanProject(a.root, ['pending']);
			try {
				await started.promise;
				service.addUserRule(rule('unchecked'));
				if (outcome === 'отмена') { service.removeUserRule('pending'); }
				finish.resolve();
				const late = await run;
				assert.equal(late.complete, false);
				assert.equal(late.status, outcome === 'успех' ? 'stale' : outcome === 'отмена' ? 'cancelled' : 'error');
				assert.equal((await service.getIssues()).complete, false);
				assert.deepEqual(problems(a.target.uri), ['Актуальное']);
			} finally { finish.resolve(); await run; }
		});
	}
});
