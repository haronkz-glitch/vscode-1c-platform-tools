import * as vscode from 'vscode';
import { onDidChangeProjectLayout } from '../../../shared/projectLayoutWatch';
import {
	currentRoot, onDidChangeCurrentProject, onDidChangeProjects, outsideProject, projectDisplayName, projectsSnapshot,
} from '../../../shared/workspaceProjects';
import { projectKeyOf } from '../core/identity';
import type { RuleSettingsChange, SourceSettingsChange } from '../core/types';
import type { CodeStyleService } from '../service';
import { knownSettingsProject } from '../sources/projectSource';
import type { Grouping } from './issuesTreeModel';
import { settingsTreeItem } from './settingsTreeItem';
import { buildSettingsTree, type RulesSection, type SettingsTreeNode } from './settingsTreeModel';
import { buildSourceSection, scopeMessage, type ScopeSection, type SettingsMessage } from './sourceSettingsTree';

export type SettingsService = Pick<CodeStyleService, 'getSettingsState' | 'listRules' | 'updateRuleSettings' |
	'getSourceSettingsState' | 'updateSourceSettings' | 'onDidChangeSettings' | 'onDidChangeRules'>;
interface SelectedProject { readonly root: string; readonly key: string; readonly name: string }
export type SettingsTreeEntry = SettingsTreeNode | SettingsMessage;

export class SettingsTreeProvider implements vscode.TreeDataProvider<SettingsTreeEntry>, vscode.Disposable {
	private readonly changed = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.changed.event;
	private readonly subscriptions: vscode.Disposable[];
	private rules?: RulesSection;
	private scope?: ScopeSection;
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
		this.project = undefined;
		this.scope = undefined;
		this.rules = undefined;
		if (!this.service) {
			this.message = 'Сервис Code Style недоступен.';
			this.changed.fire();
			return;
		}
		const root = outsideProject(() => currentRoot());
		const snapshot = projectsSnapshot();
		const known = root && knownSettingsProject(root, snapshot);
		if (!known) {
			this.message = snapshot.complete ? 'Выберите проект Platform Tools.' : 'Обнаружение проектов Platform Tools…';
			this.changed.fire();
			return;
		}
		const name = 'subProject' in known ? projectDisplayName(known, snapshot.projects) : known.displayName ?? known.name;
		this.project = { root: known.root, key: projectKeyOf(known.root), name };
		this.message = undefined;
		this.scope = scopeMessage(this.project.key, 'Загрузка источников…');
		const project = this.project;
		this.refreshRules();
		void this.readSources(project, this.service);
	}

	private async readSources(project: SelectedProject, service: SettingsService): Promise<void> {
		try {
			const state = await service.getSourceSettingsState(project.root);
			// Every refresh creates a new selection, even when switching A → B → A.
			if (project !== this.project) { return; }
			if (state.projectKey !== project.key) { throw new Error('Получены настройки другого проекта.'); }
			this.scope = buildSourceSection(project.root, state);
		} catch (error) {
			if (project !== this.project) { return; }
			const reason = error instanceof Error ? error.message : String(error);
			this.scope = scopeMessage(project.key, 'Не удалось получить область проверки. ' + reason);
		}
		this.changed.fire();
	}

	private refreshRules(): void {
		if (!this.project || !this.service) { return; }
		const { root, key: projectKey } = this.project;
		const { settings, error, ruleErrors } = this.service.getSettingsState(root);
		const ruleError = Object.entries(ruleErrors ?? {})[0];
		let children: RulesSection['children'];
		if (!settings || error || ruleError) {
			const reason = error ?? (ruleError && `${ruleError[0]} — ${ruleError[1]}`);
			children = [{ kind: 'message', text: 'Некорректные настройки Code Style. Исправьте их в настройках VS Code.' +
				(reason ? ` ${reason}` : '') }];
		} else {
			children = buildSettingsTree(this.mode, settings, this.service.listRules());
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
		if (!node) { return this.scope && this.rules ? [this.scope, this.rules] : []; }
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
		const changes = new Map<string, RuleSettingsChange>();
		const sources = new Map<string, SourceSettingsChange>();
		for (const [node, state] of items) {
			if (!this.isCurrent(node)) { continue; }
			const enabled = state === vscode.TreeItemCheckboxState.Checked;
			if (node.kind === 'group' || node.kind === 'rule') {
				for (const child of node.kind === 'group' ? node.children : [node]) {
					changes.set(child.rule.id, { ruleId: child.rule.id, patch: { enabled } });
				}
			} else if (node.kind === 'scope' || node.kind === 'sourceGroup' || node.kind === 'source') {
				const leaves = node.kind === 'scope' ? node.leaves : node.kind === 'sourceGroup' ? node.children : [node];
				for (const { source } of leaves) {
					sources.set(source.sourceKey, { sourceKey: source.sourceKey, enabled });
				}
			}
		}
		if (!changes.size && !sources.size) { return; }
		try {
			await this.save(project.key, [...changes.values()], [...sources.values()]);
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
		for (const subscription of this.subscriptions) { subscription.dispose(); }
		this.changed.dispose();
	}
}
