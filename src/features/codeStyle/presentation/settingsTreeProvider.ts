import * as vscode from 'vscode';
import {
	currentRoot, onDidChangeCurrentProject, onDidChangeProjects, outsideProject, projectDisplayName, projectsSnapshot,
} from '../../../shared/workspaceProjects';
import { projectKeyOf } from '../core/identity';
import type { RuleSettingsChange } from '../core/types';
import type { CodeStyleService } from '../service';
import { knownSettingsProject } from '../sources/projectSource';
import type { Grouping } from './issuesTreeModel';
import { settingsTreeItem } from './settingsTreeItem';
import { buildSettingsTree, type SettingsGroupNode, type SettingsTreeNode } from './settingsTreeModel';

export type SettingsService = Pick<CodeStyleService, 'getSettingsState' | 'listRules' | 'updateRuleSettings' |
	'onDidChangeSettings' | 'onDidChangeRules'>;
interface SelectedProject { readonly root: string; readonly key: string; readonly name: string }
export type SettingsTreeEntry = SettingsTreeNode | { readonly kind: 'message'; readonly text: string };

export class SettingsTreeProvider implements vscode.TreeDataProvider<SettingsTreeEntry>, vscode.Disposable {
	private readonly changed = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.changed.event;
	private readonly subscriptions: vscode.Disposable[];
	private groups: SettingsGroupNode[] = [];
	private project?: SelectedProject;
	message?: string;

	constructor(private readonly service: SettingsService | undefined, private readonly extensionUri: vscode.Uri,
		private mode: Grouping) {
		const refresh = () => this.refresh();
		this.subscriptions = [onDidChangeCurrentProject(refresh), onDidChangeProjects(refresh)];
		if (service) {
			this.subscriptions.push(
				service.onDidChangeSettings(({ projectKey }) => {
					if (projectKey === this.project?.key) { refresh(); }
				}),
				service.onDidChangeRules(refresh),
			);
		}
		this.refresh();
	}

	get projectName(): string | undefined { return this.project?.name; }

	projectFor(key: string): SelectedProject | undefined {
		return !this.message && this.project?.key === key ? this.project : undefined;
	}

	ruleFor(projectKey: string, ruleId: string) {
		if (!this.projectFor(projectKey)) { return undefined; }
		for (const group of this.groups) {
			const rule = group.children.find(node => node.rule.id === ruleId);
			if (rule) { return rule; }
		}
		return undefined;
	}

	private read(): void {
		this.project = undefined;
		this.groups = [];
		if (!this.service) {
			this.message = 'Сервис Code Style недоступен.';
			return;
		}
		const root = outsideProject(() => currentRoot());
		const snapshot = projectsSnapshot();
		const known = root && knownSettingsProject(root, snapshot);
		if (!known) {
			this.message = snapshot.complete ? 'Выберите проект Platform Tools.' : 'Обнаружение проектов Platform Tools…';
			return;
		}
		const name = 'subProject' in known ? projectDisplayName(known, snapshot.projects) : known.displayName ?? known.name;
		this.project = { root: known.root, key: projectKeyOf(known.root), name };
		const { settings, error, ruleErrors } = this.service.getSettingsState(known.root);
		const ruleError = Object.entries(ruleErrors ?? {})[0];
		if (!settings || error || ruleError) {
			const reason = error ?? (ruleError && `${ruleError[0]} — ${ruleError[1]}`);
			this.message = 'Некорректные настройки Code Style. Исправьте их в настройках VS Code.' +
				(reason ? ` ${reason}` : '');
			return;
		}
		this.groups = buildSettingsTree(this.mode, settings, this.service.listRules());
		this.message = undefined;
	}

	private refresh(): void {
		this.read();
		this.changed.fire();
	}

	setGrouping(mode: Grouping): void {
		if (this.mode === mode) { return; }
		this.mode = mode;
		this.refresh();
	}

	getChildren(node?: SettingsTreeEntry): SettingsTreeEntry[] {
		if (!node) {
			// VS Code сворачивает переносы в TreeView.message, поэтому ошибка занимает свою строку под проектом.
			return this.project && this.message ? [{ kind: 'message', text: this.message }] : this.groups;
		}
		return node.kind === 'group' ? node.children : [];
	}

	getTreeItem(node: SettingsTreeEntry): vscode.TreeItem {
		if (node.kind !== 'message') { return settingsTreeItem(node, this.extensionUri); }
		const item = new vscode.TreeItem(node.text);
		item.tooltip = node.text;
		return item;
	}

	async setCheckboxes(items: readonly (readonly [SettingsTreeEntry, vscode.TreeItemCheckboxState])[]): Promise<void> {
		const key = this.project?.key;
		if (!key) { return; }
		const changes = new Map<string, RuleSettingsChange>();
		for (const [node, state] of items) {
			if (node.kind === 'message' || node.projectKey !== key) { continue; }
			const enabled = state === vscode.TreeItemCheckboxState.Checked;
			for (const child of node.kind === 'group' ? node.children : [node]) {
				changes.set(child.rule.id, { ruleId: child.rule.id, patch: { enabled } });
			}
		}
		if (!changes.size || !this.projectFor(key)) { return; }
		try {
			await this.save(key, [...changes.values()]);
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			void vscode.window.showErrorMessage(`Не удалось сохранить настройки Code Style. ${reason}`);
		}
	}

	async save(projectKey: string, changes: readonly RuleSettingsChange[]): Promise<void> {
		const project = this.projectFor(projectKey);
		if (!this.service || !project) { throw new Error('Настройки выбранного проекта недоступны.'); }
		try {
			await this.service.updateRuleSettings(project.root, changes);
		} finally {
			this.refresh();
		}
	}

	dispose(): void {
		for (const subscription of this.subscriptions) { subscription.dispose(); }
		this.changed.dispose();
	}
}
