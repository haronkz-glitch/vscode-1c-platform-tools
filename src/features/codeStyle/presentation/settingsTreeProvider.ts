import { ruleChanges, sourceChanges, sourceGroupKeys, sourceSelection, type RuleCondition, type SourceCondition } from '../core/settingsSelection';
import * as vscode from 'vscode';
import { onDidChangeProjectLayout } from '../../../shared/projectLayoutWatch';
import {
	currentRoot, onDidChangeCurrentProject, onDidChangeProjects, outsideProject, projectDisplayName, projectsSnapshot,
} from '../../../shared/workspaceProjects';
import { projectKeyOf } from '../core/identity';
import type { ProjectSettingsState, RuleSettingsChange, SourceSettingsChange } from '../core/types';
import type { CodeStyleService } from '../service';
import { settingsProjectForSelection } from '../sources/project/projectSource';
import type { Grouping } from './issuesTreeModel';
import { settingsTreeItem } from './settingsTreeItem';
import { buildSettingsTree, checkModeGitDetails, type CheckModeNode, type RulesSection, type SettingsTreeNode } from './settingsTreeModel';
import { buildSourceSection, scopeMessage, type ScopeSection, type SettingsMessage, type SourceLeaf } from './sourceSettingsTree';

export type SettingsService = Pick<CodeStyleService, 'getSettingsState' | 'listRules' | 'updateRuleSettings' |
	'getSourceSettingsState' | 'updateSourceSettings' | 'getCheckModeState' | 'updateCheckMode' |
	'onDidChangeSettings' | 'onDidChangeRules'>;
interface SelectedProject { readonly root: string; readonly key: string; readonly name: string }
export type SettingsTreeEntry = SettingsTreeNode | SettingsMessage;

export class SettingsTreeProvider implements vscode.TreeDataProvider<SettingsTreeEntry>, vscode.Disposable {
	private readonly changed = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.changed.event;
	private readonly subscriptions: vscode.Disposable[];
	private rules?: RulesSection;
	private scope?: ScopeSection;
	private checkMode?: CheckModeNode;
	private readonly switching = new Set<string>();
	private project?: SelectedProject;
	message?: string;

	constructor(private readonly service: SettingsService | undefined, private readonly extensionUri: vscode.Uri,
		private mode: Grouping) {
		const refresh = () => this.refresh();
		this.subscriptions = [onDidChangeCurrentProject(refresh), onDidChangeProjects(refresh), onDidChangeProjectLayout(refresh)];
		if (service) {
			this.subscriptions.push(
				service.onDidChangeSettings(({ projectKey }) => {
					if (projectKey === this.project?.key) { refresh(); }
				}),
				service.onDidChangeRules(() => this.refreshRules()),
			);
		}
		this.refresh();
	}

	get projectName(): string | undefined { return this.project?.name; }
	get sourceLeaves(): readonly SourceLeaf[] { return this.scope?.leaves ?? []; }
	get issuesDescription(): string | undefined {
		const mode = this.checkMode;
		if (mode?.modeError) { return mode.modeError; }
		if (mode?.mode !== 'changes') { return undefined; }
		const git = checkModeGitDetails(mode);
		if (git.description) { return 'Текущие изменения · ' + git.description; }
		if (mode.clean) { return 'Нет текущих изменений'; }
		if (mode.changedTargetsState === 'empty') { return 'Нет целей для проверки текущих изменений'; }
		if (!mode.changedTargetsState) { return 'Текущие изменения · Проверка не завершена'; }
		return 'Текущие изменения';
	}

	ruleFor(projectKey: string, ruleId: string) {
		if (this.rules?.projectKey !== projectKey) { return undefined; }
		for (const group of this.rules.children) {
			if (group.kind !== 'group') { continue; }
			const rule = group.children.find(node => node.rule.id === ruleId);
			if (rule) { return rule; }
		}
		return undefined;
	}

	private refresh(): void {
		const previousScope = this.scope;
		const previousMode = this.checkMode;
		this.project = undefined;
		this.scope = undefined;
		this.checkMode = undefined;
		this.rules = undefined;
		if (!this.service) {
			this.message = 'Сервис Code Style недоступен.';
			this.changed.fire();
			return;
		}
		const root = outsideProject(() => currentRoot());
		const snapshot = projectsSnapshot();
		const known = root && settingsProjectForSelection(root, snapshot);
		if (!known) {
			this.message = snapshot.complete ? 'Выберите проект Platform Tools.' : 'Обнаружение проектов Platform Tools…';
			this.changed.fire();
			return;
		}
		const name = 'subProject' in known ? projectDisplayName(known, snapshot.projects) : known.displayName ?? known.name;
		this.project = { root: known.root, key: projectKeyOf(known.root), name };
		this.message = undefined;
		const project = this.project;
		const state = this.service.getSettingsState(project.root);
		const retain = previousMode?.projectKey === project.key && previousMode.mode === state.checkMode &&
			previousMode.modeError === state.checkModeError;
		this.scope = (retain && previousScope) || scopeMessage(project.key, 'Загрузка источников…');
		this.checkMode = retain ? previousMode : { kind: 'checkMode', id: JSON.stringify(['checkMode', project.key]), projectKey: project.key,
			mode: state.checkMode, modeError: state.checkModeError, gitState: 'checking', repositories: [], sources: [], errors: [] };
		this.refreshRules(state);
		void this.readMode(project, this.service);
		void this.readSources(project, this.service);
	}

	private async readMode(project: SelectedProject, service: SettingsService): Promise<void> {
		const node = this.checkMode!;
		try {
			const state = await service.getCheckModeState(project.root);
			if (this.project !== project) { return; }
			if (state.projectKey !== project.key) { throw new Error('Получен режим другого проекта.'); }
			this.checkMode = { ...node, ...state };
		} catch (error) {
			if (this.project !== project) { return; }
			this.checkMode = { ...node, gitState: 'error', reason: error instanceof Error ? error.message : String(error) };
		}
		this.changed.fire();
	}

	async toggleMode(node: CheckModeNode): Promise<void> {
		const project = this.project;
		if (!project || !this.service || !this.isCurrent(node) || this.switching.has(project.key)) { return; }
		const mode = node.mode === 'all' ? 'changes' : 'all';
		this.switching.add(project.key);
		try {
			await this.service.updateCheckMode(project.root, mode);
		} catch (error) {
			void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
		} finally {
			this.switching.delete(project.key);
			if (project === this.project) { this.refresh(); }
		}
	}

	private async readSources(project: SelectedProject, service: SettingsService): Promise<void> {
		try {
			const state = await service.getSourceSettingsState(project.root);
			// Every refresh creates a new selection, even when switching A → B → A.
			if (project !== this.project) { return; }
			if (state.projectKey !== project.key) { throw new Error('Получены настройки другого проекта.'); }
			this.scope = buildSourceSection(project.root, state, this.checkMode?.mode);
		} catch (error) {
			if (project !== this.project) { return; }
			const reason = error instanceof Error ? error.message : String(error);
			this.scope = scopeMessage(project.key, 'Не удалось получить область проверки. ' + reason);
		}
		this.changed.fire();
	}

	private refreshRules(state?: ProjectSettingsState): void {
		if (!this.project || !this.service) { return; }
		const { root, key: projectKey } = this.project;
		const { settings, error, ruleErrors } = state ?? this.service.getSettingsState(root);
		let children: RulesSection['children'];
		if (!settings) {
			children = [{ kind: 'message', text: 'Некорректные настройки Code Style. Исправьте их в настройках VS Code.' +
				(error ? ` ${error}` : '') }];
		} else {
			children = buildSettingsTree(this.mode, settings, this.service.listRules());
			for (const [id, reason] of Object.entries(ruleErrors ?? {})) {
				children.push({ kind: 'message', text: `${id} — ${reason}` });
			}
		}
		this.rules = { kind: 'rules', id: JSON.stringify(['rules', projectKey]), projectKey, children };
		this.changed.fire();
	}

	setGrouping(mode: Grouping): void {
		if (this.mode === mode) { return; }
		this.mode = mode;
		this.refreshRules();
	}

	getChildren(node?: SettingsTreeEntry): SettingsTreeEntry[] {
		if (!node) { return this.checkMode && this.scope && this.rules ? [this.checkMode, this.scope, this.rules] : []; }
		return 'children' in node ? node.children : [];
	}

	getTreeItem(node: SettingsTreeEntry): vscode.TreeItem {
		if (node.kind !== 'message') { return settingsTreeItem(node, this.extensionUri); }
		const item = new vscode.TreeItem(node.text);
		item.tooltip = node.text;
		return item;
	}

	isCurrent(node: SettingsTreeEntry): boolean {
		switch (node.kind) {
			case 'checkMode': return this.checkMode === node;
			case 'scope': return this.scope === node;
			case 'sourceGroup': return !!this.scope?.children.includes(node);
			case 'source': return !!this.scope?.leaves.includes(node);
			case 'group': return !!this.rules?.children.includes(node);
			case 'rule': return this.ruleFor(node.projectKey, node.rule.id) === node;
			case 'rules': return this.rules === node;
			case 'message': return false;
		}
	}

	async setCheckboxes(items: readonly (readonly [SettingsTreeEntry, vscode.TreeItemCheckboxState])[]): Promise<void> {
		const project = this.project;
		if (!project || !this.service) { return; }
		const rules: RuleCondition[] = [];
		const sources: SourceCondition[] = [];
		for (const [node, state] of items) {
			if (!this.isCurrent(node)) { continue; }
			const enabled = state === vscode.TreeItemCheckboxState.Checked;
			switch (node.kind) {
				case 'rule': rules.push({ enabled, ruleIds: [node.rule.id] }); break;
				case 'group': rules.push({ enabled, [this.mode]: node.key } as RuleCondition); break;
				case 'scope': sources.push({ enabled, group: 'all' }); break;
				case 'sourceGroup': sources.push({ enabled, group: sourceGroupKeys[node.sourceKind] }); break;
				case 'source': sources.push({ enabled, sourceKeys: [node.source.sourceKey] }); break;
			}
		}
		if (!rules.length && !sources.length) { return; }
		try {
			const state = rules.length && this.service.getSettingsState(project.root);
			const changes = state && state.settings ? ruleChanges(state.settings, rules, state.ruleErrors).changed : [];
			const selected = sources.length ? sourceChanges(sourceSelection(project.root,
				await this.service.getSourceSettingsState(project.root)), sources).changed : [];
			await this.save(project.key, changes.map(([ruleId, enabled]) => ({ ruleId, patch: { enabled } })),
				selected.map(([sourceKey, enabled]) => ({ sourceKey, enabled })));
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			void vscode.window.showErrorMessage(`Не удалось сохранить настройки Code Style. ${reason}`);
		}
	}

	async save(projectKey: string, changes: readonly RuleSettingsChange[], sources: readonly SourceSettingsChange[] = []): Promise<void> {
		const project = this.project;
		if (!this.service || project?.key !== projectKey) { throw new Error('Настройки выбранного проекта недоступны.'); }
		try {
			if (changes.length) { await this.service.updateRuleSettings(project.root, changes); }
			if (sources.length) { await this.service.updateSourceSettings(project.root, sources); }
		} finally {
			if (this.project === project) { this.refresh(); }
		}
	}

	dispose(): void {
		this.project = undefined;
		this.scope = undefined;
		for (const subscription of this.subscriptions) { subscription.dispose(); }
		this.changed.dispose();
	}
}
