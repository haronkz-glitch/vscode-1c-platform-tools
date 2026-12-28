import { FormSourceProvider } from './sources/forms/formSource';
import { StoreClient } from './workers/storeClient';
import { createIssueCursor } from './actions/issueCursor';
import { failure, readFailure, readReadyPage, type PageQuery } from './actions/issuesOperations';
import * as vscode from 'vscode';
import { randomUUID, randomBytes } from 'node:crypto';
import { logger } from '../../shared/logger';
import { isWorkspaceTrusted, WORKSPACE_TRUST_REQUIRED } from '../../shared/workspaceTrust';
import type { ModuleBinding, RuleBinding } from './core/requests/targetData';
import { RuleRegistry } from './core/ruleCatalog/ruleRegistry';
import { validateRule } from './core/ruleCatalog/validateRule';
import { DataClient } from './workers/dataClient';
import { WorkerPool } from './workers/workerPool';
import { applyRuleSelection, type RuleCondition } from './core/settingsSelection';
import { SettingsProvider, type SettingsWriter } from './core/settings';
import { CodeStyleEngine } from './execution/engine';
import { IssueStore } from './core/issueStore';
import { collectReadFacts, inspectIssueResults } from './core/issueReadState';
import { ISSUE_READ_TIMEOUT_MS, ResultsReadiness, type IssueReadMarker, type IssueReadResult } from './core/resultsReadiness';
import { projectKeyOf } from './core/identity';
import { ScanPlanner } from './core/scanPlanner';
import { ScanScheduler } from './core/scheduler';
import { CheckModeProjects, type CheckModeGit } from './core/checkModeProjects';
import { GitStatusProvider } from './git/gitStatus';
import { CodeStyleEvents, type SettingsChangedEvent } from './core/events';
import { SourceRegistry } from './sources/sourceRegistry';
import { BslSourceProvider } from './sources/bsl/bslSource';
import { MetadataSourceProvider } from './sources/metadata/metadataSource';
import { knownSettingsProject, prepareProjectSources, resolveSettingsProjectRoot } from './sources/project/projectSource';
import { describeSources, resolveSettingsProject } from './sources/project/sourceSettings';
import { CodeStyleEditorIssueDecorations } from './presentation/editorIssueDecorations';
import { CodeStyleProblemsPublisher } from './presentation/problemsPublisher';
import { registerRules } from './rules/registerRules';
import { ActionRegistry } from './actions/registry';
import { ActionDispatcher } from './actions/dispatcher';
import { registerActions } from './actions/registerActions';
import type { ActionContext, ActionDefinition, ActionEffect, ActionResult, ActionTool } from './actions/types';
import type {
	CheckMode, CheckModeState, IssueFilter, IssueGrouping, IssueTreeBranch, IssueTreeFileKey, IssueQueryResult,
	PairState, ProjectSettings, ProjectSettingsState, RuleDescriptor, RuleSettingsChange, RuleSettingsDefinition, ScanResult, ScanScope,
	SourceSettingsChange, SourceSettingsState,
} from './core/types';
import type { RuleDefinition } from './contracts/rule';

interface RulesChangedEvent { readonly kind: 'added' | 'updated' | 'removed'; readonly ruleIds: readonly string[] }
interface RuleUpdateWork {
	readonly id: string;
	projects?: Set<string>;
	transferred?: boolean;
}
interface InactiveRuleUpdate {
	readonly settings: RuleSettingsDefinition;
	ensureCurrent(): void;
	installed(): void;
}

const log = logger.scope('code-style');

function describeOptions(options: NonNullable<RuleDefinition['options']>): RuleDescriptor['options'] {
	return Object.fromEntries(Object.entries(options).map(([name, option]) => [name, {
		...option,
		...(option.type === 'enum' && option.choices && { choices: [...option.choices] }),
	}]));
}

// Дополнительная публикация замечаний Code Style в штатной панели Problems.
const PUBLISH_TO_PROBLEMS = false;

/** Shared facade for the panel and MCP commands. */
export class CodeStyleService implements vscode.Disposable {
	private readonly rules = new RuleRegistry();
	private readonly actions = new ActionRegistry();
	private readonly sources = new SourceRegistry();
	private readonly settings: SettingsProvider;
	private readonly engine = new CodeStyleEngine();
	private readonly store: IssueStore | StoreClient;
	private readonly cursorKey = randomBytes(32);
	private readonly localCursor = createIssueCursor(this.cursorKey);
	private readonly data?: DataClient;
	private readonly planner: ScanPlanner;
	private readonly scheduler: ScanScheduler;
	private readonly dispatcher: ActionDispatcher;
	private readonly publisher?: CodeStyleProblemsPublisher;
	private readonly editorDecorations: CodeStyleEditorIssueDecorations;
	private readonly events: CodeStyleEvents;
	private readonly modes: CheckModeProjects;
	private readonly lifecycleSubscriptions: vscode.Disposable;
	private readonly issueReadiness = new ResultsReadiness();
	private readonly instance = randomUUID();
	private readonly settingsEmitter = new vscode.EventEmitter<SettingsChangedEvent>();
	private readonly rulesEmitter = new vscode.EventEmitter<RulesChangedEvent>();
	private readonly ruleUpdates = new Set<RuleUpdateWork>();
	private changingRules = false;
	private disposed = false;

	get onDidChangeIssues() { return this.store.onDidChange; }
	get onStoreAvailability() { return this.pool.storeClient?.onAvailability; }
	get storeAvailable() { return this.pool.storeClient?.available ?? true; }
	readonly onDidChangeSettings = this.settingsEmitter.event;
	readonly onDidChangeRules = this.rulesEmitter.event;

	constructor(
		context: vscode.ExtensionContext,
		private readonly pool = new WorkerPool(vscode.Uri.joinPath(context.extensionUri, 'out', 'codeStyle', 'worker.js').fsPath,
			undefined, undefined, vscode.Uri.joinPath(context.extensionUri, 'out', 'codeStyle', 'dispatcher.js').fsPath),
		publishToProblems: boolean = PUBLISH_TO_PROBLEMS,
		git: CheckModeGit = new GitStatusProvider(),
	) {
		registerRules(this.rules);
		registerActions(this.actions, this.cursorKey);
		this.store = pool.dispatcher
			? pool.storeClient = new StoreClient(pool.entryPath, pool.dispatcher, this.rules, this.cursorKey)
			: new IssueStore((id, target) => this.rules.supportsTarget(id, target),
				id => this.rules.revisionOf(id), () => this.rules.registryRevision);
		this.settings = new SettingsProvider(this.rules, (root, state) => this.events.applyRuleSettings(root, state),
			key => pool.storeClient?.hold(new Set([key])));
		this.store.setRevisionResolver((root, ruleId) => this.settings.revisionFor(root, ruleId),
			root => this.settings.revisionsFor(root));
		const inventoryRevision = (key: string) => this.store.inventoryRevision(key);
		const environmentChanged = () => this.store.invalidateReuseInputs('', 'metadataEnvironment');
		const data = this.data = pool.dispatcher ? new DataClient(context, pool.entryPath, pool.dispatcher, this.store, environmentChanged) : undefined;
		pool.data = data;
		if (data && pool.storeClient) {
			this.store.publishInputChanges(change => data.changed(change));
			pool.storeClient.connect('data', message => { data.start(); data.send(message); });
			void pool.storeClient.ready().catch(() => this.issueReadiness.notify());
		}
		const local = data ? undefined : new MetadataSourceProvider(context, inventoryRevision, environmentChanged);
		const reads = data ?? local!.reads;
		this.sources.register(new BslSourceProvider(local, local?.queryMetadata));
		this.sources.register(data ?? local!);
		this.sources.register(data?.formProvider ?? new FormSourceProvider(local!, local!.reads));
		this.planner = new ScanPlanner(this.rules, this.sources, this.settings, this.engine, this.store, pool,
			(key, state) => this.events.applySourceSettings(key, state), () => this.events.versionsAfterStart(),
			key => { const p = this.events.knownProject(key); return !!(p?.watchers || p?.gitMarkers); });
		this.scheduler = new ScanScheduler(this.planner, this.rules, this.store, scope => this.modes.waitForBackground(scope));
		this.modes = new CheckModeProjects(git, this.settings, this.store, this.scheduler,
			projectKey => this.settingsEmitter.fire({ projectKey }));
		this.lifecycleSubscriptions = vscode.Disposable.from(
			...(local ? [local.reads] : []),
			this.scheduler.onDidChangeScanState(result => {
				this.modes.scanResult(result);
				this.issueReadiness.notify(result.projectKey);
			}),
			this.store.onDidChangeCoverage(key => this.issueReadiness.notify(key)),
			this.store.onDidChange(({ projectKeys }) => projectKeys.forEach(key => this.issueReadiness.notify(key))),
			this.settingsEmitter.event(({ projectKey }) => this.issueReadiness.notify(projectKey)),
			this.rulesEmitter.event(() => this.issueReadiness.notify()),
		);
		if (publishToProblems) {
			this.publisher = new CodeStyleProblemsPublisher(this.store);
		}
		this.dispatcher = new ActionDispatcher(this.actions, this.runActionInContext.bind(this),
			effect => effect === 'read' || effect === 'settingsWrite');
		this.events = new CodeStyleEvents(this.rules, this.settings, this.store, this.scheduler,
			(event) => this.settingsEmitter.fire(event), this.modes, async (project, source, revision, version, kinds, lookup) => {
				const cancellation = new vscode.CancellationTokenSource();
				try {
					return await (data ? data.slice(project, source, revision, cancellation.token, version, kinds, lookup) :
						local!.inventory.slice(project, source, revision, cancellation.token, version));
				}
				finally { cancellation.dispose(); }
			}, (file, structural) => reads.fileChanged(file, structural),
			(projectKey, watching) => reads.sourceWatchChanged(projectKey, watching),
			(uri, dirty) => data?.dirty(uri, dirty));
		this.editorDecorations = new CodeStyleEditorIssueDecorations(this.store, id => this.rules.get(id));
	}
	readonly onDidChangeScanState = (listener: (state: ScanResult) => unknown, thisArgs?: unknown,
		disposables?: vscode.Disposable[]): vscode.Disposable =>
		this.scheduler.onDidChangeScanState(listener, thisArgs, disposables);

	listRules(): readonly RuleDescriptor[] {
		return this.rules.list().map((rule) => ({
			id: rule.id, title: rule.title, description: rule.description, area: rule.area,
			category: rule.category, defaultSeverity: rule.defaultSeverity,
			defaultEnabled: rule.defaultEnabled, sourceKinds: [...rule.sourceKinds],
			origin: this.rules.originOf(rule.id)!, ...(rule.options && { options: describeOptions(rule.options) }),
			...(rule.references && { references: rule.references.map(({ title, url, points }) => ({
				title, url, ...(points && { points: [...points] }),
			})) }),
		}));
	}
	userRuleImportTarget(id: string) {
		const rule = this.rules.get(id);
		return rule && { id, title: rule.title, version: rule.version, origin: this.rules.originOf(id)!,
			definitionRevision: this.rules.revisionOf(id)! };
	}
	addUserRule(definition: RuleDefinition, binding?: ModuleBinding): void {
		this.addUserRules([definition], binding && new Map([[definition.id, binding]]));
	}
	addUserRules(definitions: readonly RuleDefinition[], bindings?: ReadonlyMap<string, ModuleBinding>): void {
		this.changeRules('added', () => {
			this.rules.addUserRules(definitions, bindings);
			return definitions.map(rule => rule.id);
		});
	}
	async updateUserRule(definition: RuleDefinition, binding?: ModuleBinding, beforeCommit?: () => void,
		inactive?: InactiveRuleUpdate): Promise<void> {
		const work: RuleUpdateWork = { id: definition.id };
		this.ruleUpdates.add(work);
		try { await this.applyUserRuleUpdate(work, definition, binding, beforeCommit, inactive); }
		finally { if (!work.transferred) { this.ruleUpdates.delete(work); } }
	}
	private async applyUserRuleUpdate(work: RuleUpdateWork, definition: RuleDefinition, binding?: ModuleBinding,
		beforeCommit?: () => void, inactive?: InactiveRuleUpdate): Promise<void> {
		this.ensureRuleChangeAllowed();
		validateRule(definition);
		const id = definition.id, previous = inactive?.settings ?? this.rules.get(id);
		const oldBinding = inactive ? undefined : this.rules.bindingOf(id);
		const ensureCurrent = () => {
			this.ensureActive();
			if (!isWorkspaceTrusted()) { throw new Error(WORKSPACE_TRUST_REQUIRED); }
			if (this.rules.originOf(id) === 'builtin') { throw new Error('Нельзя изменить встроенное правило Code Style: ' + id); }
			inactive?.ensureCurrent();
			if (!previous || previous.id !== id || !(inactive ? binding : oldBinding) || this.rules.bindingOf(id) !== oldBinding) {
				throw new Error('Правило Code Style отсутствует или уже изменилось: ' + id);
			}
		};
		ensureCurrent();
		const projects = await this.events.projectsForRuleUpdate();
		work.projects = new Set(projects.map(project => project.key));
		ensureCurrent();
		let cancelled = false;
		let appliedBinding: RuleBinding | undefined;
		try {
			await this.settings.replaceRuleSettings(previous!, definition, projects.map(project => project.root), () => {
				this.ensureRuleChangeAllowed();
				ensureCurrent();
				this.withRuleChange(() => {
					cancelled = true;
					this.scheduler.cancelRules(undefined, [id]);
					beforeCommit?.();
					ensureCurrent();
					if (inactive) { this.rules.addUserRules([definition], new Map([[id, binding!]])); }
					else { this.rules.updateUserRule(definition, binding); }
					appliedBinding = this.rules.bindingOf(id);
					inactive?.installed();
				});
			}, () => this.publishRuleChange('updated', [id], false, oldBinding), ensureCurrent, inactive?.settings.id);
		} catch (error) {
			if (!appliedBinding) {
				if (cancelled && oldBinding) { this.recheckUserRule(id, oldBinding, work); }
				throw error;
			}
			log.error(`Уведомление об обновлении правила ${id}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
		}
		this.recheckUserRule(id, appliedBinding, work);
	}
	private recheckUserRule(id: string, binding: RuleBinding | undefined, work: RuleUpdateWork): void {
		const current = () => !this.disposed && isWorkspaceTrusted() && !!binding && this.rules.bindingOf(id) === binding;
		if (!current()) { return; }
		const failed = (error: unknown) => log.error(`Повторная проверка правила ${id}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
		work.transferred = true;
		void this.events.projectsForRuleUpdate().then(async projects => {
			work.projects = new Set(projects.map(project => project.key));
			for (const project of projects) {
				if (!current()) { return; }
				const enabled = () => {
					if (!current()) { return false; }
					const state = this.settings.safeRead(project.root);
					return !state.sourceError && state.settings?.rules[id]?.enabled === true;
				};
				try { if (enabled()) { await this.modes.scan({ projectRoot: project.root, mode: 'full', ruleIds: [id] }, enabled); } }
				catch (error) { failed(error); }
				finally { work.projects.delete(project.key); }
			}
		}).catch(failed).finally(() => this.ruleUpdates.delete(work));
	}
	removeUserRule(ruleId: string): boolean {
		return this.changeRules('removed', () => this.rules.removeUserRule(ruleId) ? [ruleId] : [], this.rules.bindingOf(ruleId));
	}
	private ensureRuleChangeAllowed(): void {
		this.ensureActive();
		if (this.changingRules) { throw new Error('Предыдущее изменение правил Code Style ещё не завершено.'); }
	}
	private withRuleChange<T>(operation: () => T): T {
		this.changingRules = true;
		try { return operation(); }
		finally { this.changingRules = false; }
	}
	private changeRules(kind: RulesChangedEvent['kind'], mutate: () => readonly string[], previous?: RuleBinding): boolean {
		this.ensureRuleChangeAllowed();
		const first = kind === 'added' && this.rules.list().length === 0;
		const ruleIds = this.withRuleChange(mutate);
		if (!ruleIds.length) { return false; }
		this.publishRuleChange(kind, ruleIds, first, previous);
		return true;
	}
	private publishRuleChange(kind: RulesChangedEvent['kind'], ruleIds: readonly string[], first: boolean, previous?: RuleBinding): void {
		const notify = (operation: () => void) => {
			try { operation(); }
			catch (error) { log.error(`Обработка изменения правил ${ruleIds.join(', ')}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`); }
		};
		this.pool.storeClient?.registry();
		this.withRuleChange(() => {
			if (kind !== 'added') {
				notify(() => this.scheduler.cancelRules(undefined, ruleIds));
				if (previous?.kind === 'module') { notify(() => this.pool.invalidateRules(previous.id, previous.definitionRevision)); }
				notify(() => this.store.removeRule(ruleIds[0], kind === 'removed'));
			}
			if (!this.disposed) { notify(() => this.events.rulesChanged(ruleIds, first)); }
		});
		if (!this.disposed) { notify(() => this.rulesEmitter.fire({ kind, ruleIds })); }
	}
	getSettingsState(projectRoot: string, onlyRules?: { readonly ruleIds?: readonly string[] }): ProjectSettingsState {
		return onlyRules ? this.settings.safeReadRules(projectRoot, onlyRules.ruleIds) : this.settings.safeRead(projectRoot);
	}
	getSettings(projectRoot: string): ProjectSettings | undefined {
		return this.getSettingsState(projectRoot).settings;
	}
	async updateRuleSelection(projectRoot: string, conditions: readonly RuleCondition[]): Promise<void> {
		this.ensureActive();
		await this.settings.withWrite(writer => applyRuleSelection(projectKeyOf(projectRoot), conditions,
			ids => this.getSettingsState(projectRoot, { ruleIds: ids }),
			changes => this.updateRuleSettings(projectRoot, changes, writer)));
	}
	async updateRuleSettings(projectRoot: string, changes: readonly RuleSettingsChange[], writer: SettingsWriter = this.settings): Promise<void> {
		if (this.disposed) { throw new Error('Сервис Code Style завершил работу.'); }
		await writer.updateRuleSettings(projectRoot, changes);
	}
	async getSourceSettingsState(projectRoot: string): Promise<SourceSettingsState> {
		this.ensureActive();
		const project = await resolveSettingsProject(projectRoot);
		this.ensureActive();
		const state = this.settings.safeRead(project.root);
		const paths = prepareProjectSources(project);
		this.events.applySourceSettings(project.key, state, project, paths);
		if (state.sourceError) { throw new Error(state.sourceError); }
		const described = describeSources(project, state.disabledSources!, paths.roots);
		if (state.checkMode !== 'changes') { return described; }
		const mode = this.modes.getState(project, paths);
		const git = new Map(mode.sources.map(source => [source.sourceKey, source]));
		return { ...described, repositories: mode.repositories,
			sources: described.sources.map(source => ({ ...source, git: git.get(source.sourceKey) ?? {
				sourceKey: source.sourceKey, state: 'checking', repositoryKeys: [], errors: [],
			} })) };
	}
	async updateSourceSettings(projectRoot: string, changes: readonly SourceSettingsChange[], writer: SettingsWriter = this.settings): Promise<void> {
		this.ensureActive();
		await writer.updateSourceSettings(projectRoot, changes, (project, state) => {
			this.ensureActive();
			this.events.applySourceSettings(project.key, state, project);
		});
	}
	async getCheckModeState(projectRoot: string): Promise<CheckModeState> {
		this.ensureActive();
		const project = await resolveSettingsProject(projectRoot);
		this.ensureActive();
		return this.modes.getState(project);
	}
	async updateCheckMode(projectRoot: string, mode: CheckMode, writer: SettingsWriter = this.settings): Promise<void> {
		this.ensureActive();
		await writer.updateCheckMode(projectRoot, mode, async () => {
			this.ensureActive();
		}, (project, state) => {
			this.ensureActive();
			this.modes.configure(project, state, true);
		});
	}
	private ensureActive(): void {
		if (this.disposed) { throw new Error('Сервис Code Style завершил работу.'); }
	}
	mayCheckMetadataObject(objectType: string): boolean {
		return this.rules.list().some(rule => {
			if (!rule.sourceKinds.includes('metadata')) { return false; }
			try { return rule.supportsMetadataObjectType?.(objectType) !== false; }
			catch { return true; }
		});
	}
	/** Reuse the engine's verified descriptor, including for rules that have yet to finish. */
	metadataSlice(filter: IssueFilter) {
		const current = { ...filter, status: 'current' as const };
		return this.store.metadataSlice(current);
	}
	applicableMetadataRules(pair: PairState, descriptor: ReturnType<IssueStore['getTarget']>): readonly Pick<RuleDefinition, 'id' | 'showSuccessBadge'>[] {
		const settings = this.getSettings(pair.projectKey);
		const scope = this.store.checkScope(pair.projectKey);
		if (!settings?.enabled || descriptor?.sourceKind !== 'metadata' || (scope.mode !== 'all' && !scope.changed?.allows(descriptor)) ||
			!this.store.sourceScope.snapshot(pair.projectKey).enabled(descriptor.sourceKey)) { return []; }
		return this.rules.select(settings).filter(rule => this.rules.supportsTarget(rule.id, descriptor))
			.map(({ id, showSuccessBadge }) => ({ id, showSuccessBadge }));
	}
	getIssueTreeSummary(grouping: IssueGrouping) { return this.store.getIssueTreeSummary(grouping); }
	getIssueTreeFiles(branch: IssueTreeBranch, withContext?: boolean) { return this.store.getIssueTreeFiles(branch, withContext); }
	getIssueTreeFile(key: IssueTreeFileKey, withContext?: boolean) { return this.store.getIssueTreeFile(key, withContext); }
	getIssueTreeIssues(key: IssueTreeFileKey) { return this.store.getIssueTreeIssues(key); }
	getIssues(filter?: IssueFilter): Promise<IssueQueryResult>;
	getIssues(filter: IssueFilter, options: { includeScans: false }): Promise<Pick<IssueQueryResult, 'issues' | 'pairStates'>>;
	async getIssues(filter?: IssueFilter, options?: { includeScans: false }): Promise<Pick<IssueQueryResult, 'issues' | 'pairStates'>> {
		const current: IssueFilter = { ...filter, status: filter?.status ?? 'current' };
		if (options?.includeScans === false) {
			return this.store instanceof StoreClient
				? (await this.store.read({kind:'result',filter:current,includeScans:false})).value
				: this.store.queryResultsOnly(current);
		}
		return this.store.query(current);
	}
	async getScanState(filter?: IssueFilter): Promise<IssueQueryResult> { return this.store.query(filter); }
	getIssueProjectContext(projectRoot: string): { projectKey: string; checkMode?: CheckMode } | undefined {
		const project = knownSettingsProject(projectRoot);
		if (!project) { return undefined; }
		const projectKey = projectKeyOf(project.root);
		return { projectKey, checkMode: this.modes.readiness(projectKey).mode };
	}
	readIssueSnapshot(projectKey: string, expectedRevision?: string): Promise<IssueReadMarker> {
		return this.store instanceof StoreClient ? this.readRemote(this.store, projectKey, expectedRevision) :
			this.issueReadiness.project(this.localInspector(projectKey, expectedRevision), expectedRevision, projectKey,
				({ revision, checkMode }) => ({ revision, checkMode }));
	}
	readLocalIssueSnapshot(projectKey: string, expectedRevision?: string): Promise<IssueReadResult> {
		return this.issueReadiness.read(this.localInspector(projectKey, expectedRevision), expectedRevision, projectKey);
	}
	private localInspector(projectKey: string, expectedRevision?: string) {
		const { instance, events, modes, rules, scheduler, settings, store } = this;
		if (store instanceof StoreClient) { throw new Error('Локальное чтение недоступно для Store Worker.'); }
		return () => inspectIssueResults(projectKey, {
			instance, events, modes, rules, scheduler, settings, store, listRules: () => this.listRules(),
			isUpdatingRule: id => [...this.ruleUpdates].some(work => work.id === id &&
				(!work.projects || work.projects.has(projectKey))),
		}, expectedRevision !== undefined);
	}
	private async readPage(key: string, query: PageQuery): Promise<ActionResult> {
		const revision = query.marker?.revision;
		if (this.store instanceof StoreClient) {
			const result = await this.readRemote(this.store, key, revision, query);
			return result.status !== 'ready' ? readFailure(key, result) :
				result.answer ?? failure(key, undefined, 'resultsUnavailable', 'Результаты недоступны.');
		}
		let result = await this.issueReadiness.project(this.localInspector(key, revision), revision, key,
			state => readReadyPage(state, query, this.localCursor));
		while (result.status === 'ready') {
			if (result.isCurrent?.() !== false) { return result.snapshot; }
			if (!result.retry) { break; }
			result = await result.retry();
		}
		return result.status === 'ready' ? failure(key, undefined, 'resultsUnavailable', 'Результаты изменились во время чтения.') :
			readFailure(key, result);
	}
	private async readRemote(store: StoreClient, key: string, revision?: string, page?: PageQuery):
		Promise<IssueReadMarker & { answer?: ActionResult }> {
		const deadline = performance.now() + ISSUE_READ_TIMEOUT_MS;
		const error = (stale = false): IssueReadResult => ({ status: 'error', code: stale ? 'staleCursor' : 'resultsUnavailable',
			message: stale ? 'Результаты изменились. Начните выдачу без cursor.' : 'Актуальные результаты Code Style недоступны.' });
		if (!this.disposed && !store.available && store.storeGeneration === 1) {
			try { await store.ready(); } catch { return error(!!revision); }
		}
		while (!this.disposed && store.available) {
			const version = store.version(key);
			const facts = collectReadFacts(key, { instance: this.instance + store.storeGeneration, events: this.events,
				modes: this.modes, rules: this.rules, scheduler: this.scheduler, settings: this.settings, listRules: () => this.listRules(),
				isUpdatingRule: id => [...this.ruleUpdates].some(work => work.id === id && (!work.projects || work.projects.has(key))) });
			try {
				const result = await store.inspect(key, facts, revision, page, Math.max(1, deadline - performance.now()));
				if (revision && result.revision && result.revision !== revision) { return error(true); }
				if (store.available && version === store.version(key) && (result.status !== 'pending' || performance.now() >= deadline)) {
					if (result.status === 'ready' && !page) {
						return { ...result, isCurrent: () => store.available && version === store.version(key) &&
							!this.events.isRefreshing(key) && !this.events.isReadingFile(key) && !this.scheduler.hasWork(key) &&
							!this.settings.isApplying(key) && !this.modes.readiness(key).working };
					}
					return result;
				}
			} catch { if (version === store.version(key)) { return error(!!revision); } }
			if (performance.now() >= deadline) { break; }
			await this.issueReadiness.wait(Math.min(50, deadline - performance.now()), key);
		}
		return error(!!revision);
	}

	scan(scope: ScanScope): Promise<ScanResult> { return this.modes.scan(scope); }
	scanProject(projectRoot: string, ruleIds?: readonly string[]): Promise<ScanResult> {
		return this.scan({ projectRoot, mode: 'full', ruleIds });
	}
	scanFiles(projectRoot: string, files: readonly string[], ruleIds?: readonly string[]): Promise<ScanResult> {
		return this.scan({ projectRoot, mode: 'partial', files, ruleIds });
	}
	listActions(): readonly ActionDefinition[] { return this.actions.list(); }
	dispatch(actionId: string, payload: unknown, projectRoot: string, tool?: ActionTool): Promise<ActionResult> {
		return this.dispatcher.dispatch(actionId, payload, projectRoot, tool);
	}
	private runActionInContext(projectRoot: string, effect: ActionEffect,
		handle: (context: ActionContext) => Promise<ActionResult>): Promise<ActionResult> {
		this.ensureActive();
		const invoke = async (writer: SettingsWriter) => {
			const project = await resolveSettingsProjectRoot(projectRoot);
			this.ensureActive();
			return handle({
				projectRoot: project.root,
				projectKey: project.key,
				listRules: () => this.listRules(),
				getSettingsState: ruleIds => this.getSettingsState(project.root, { ruleIds }),
				getCheckModeState: () => this.getCheckModeState(project.root),
				updateCheckMode: mode => this.updateCheckMode(project.root, mode, writer),
				getSourceSettingsState: () => this.getSourceSettingsState(project.root),
				updateSourceSettings: changes => this.updateSourceSettings(project.root, changes, writer),
				updateRuleSettings: changes => this.updateRuleSettings(project.root, changes, writer),
				readIssuePage: query => this.readPage(project.key, query),
				readIssueSnapshot: revision => this.readLocalIssueSnapshot(project.key, revision),
			});
		};
		return effect === 'settingsWrite' ? this.settings.withWrite(invoke) : invoke(this.settings);
	}
	dispose(): Promise<void> {
		if (this.disposed) { return this.pool.dispose(); }
		this.disposed = true;
		this.issueReadiness.dispose();
		this.ruleUpdates.clear();
		this.events.dispose();
		this.lifecycleSubscriptions.dispose();
		this.modes.dispose();
		this.scheduler.dispose();
		this.publisher?.dispose();
		this.editorDecorations.dispose();
		this.store.dispose();
		this.settingsEmitter.dispose();
		this.rulesEmitter.dispose();
		return Promise.all([this.pool.dispose(), this.data?.dispose()]).then(() => {});
	}
}
