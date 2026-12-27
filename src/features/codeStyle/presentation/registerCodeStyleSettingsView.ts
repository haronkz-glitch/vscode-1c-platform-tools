import * as vscode from 'vscode';
import { propertiesViewId, RuleSettingsView, settingsViewId } from './ruleSettingsView';
import type { Grouping } from './issuesTreeModel';
import { SettingsTreeProvider, type SettingsService, type SettingsTreeEntry } from './settingsTreeProvider';
import { SourceGitDecorations } from './sourceGitDecorations';
import { restoreGrouping, selectGrouping } from './treeGrouping';

const groupingKey = '1c-platform-tools.codeStyle.settings.grouping';
const touchModeKey = '1c-platform-tools.codeStyle.settings.touchMode';

export function registerCodeStyleSettingsView(context: vscode.ExtensionContext, service: SettingsService | undefined,
	describeIssues?: (description?: string) => void):
vscode.Disposable[] {
	const mode = restoreGrouping(context.workspaceState, groupingKey);
	const touchMode = context.workspaceState.get<unknown>(touchModeKey) === true;
	const provider = new SettingsTreeProvider(service, context.extensionUri, mode, touchMode);
	const view = vscode.window.createTreeView(settingsViewId, {
		treeDataProvider: provider, manageCheckboxStateManually: true,
	});
	const properties = new RuleSettingsView(context.extensionUri, provider);
	const decorations = new SourceGitDecorations();
	const updateView = () => {
		decorations.update(provider.sourceLeaves);
		const project = provider.projectName;
		view.message = project ? `Проект: ${project}` : provider.message;
		describeIssues?.(provider.issuesDescription);
		properties.refresh();
	};
	updateView();
	void vscode.commands.executeCommand('setContext', groupingKey, mode);
	void vscode.commands.executeCommand('setContext', touchModeKey, touchMode);
	const select = (grouping: Grouping) => selectGrouping(context.workspaceState, groupingKey, provider, grouping);
	let switchingTouchMode = false;
	const setTouchMode = async (enabled: boolean) => {
		if (switchingTouchMode || provider.touchMode === enabled) { return; }
		switchingTouchMode = true;
		try {
			await context.workspaceState.update(touchModeKey, enabled);
			await vscode.commands.executeCommand('setContext', touchModeKey, enabled);
			provider.setTouchMode(enabled);
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			void vscode.window.showErrorMessage(`Не удалось переключить сенсорный режим. ${reason}`);
		} finally {
			switchingTouchMode = false;
		}
	};
	const edit = (node?: SettingsTreeEntry) => {
		if (node?.kind === 'rule' && provider.isCurrent(node)) { return properties.open(node.projectKey, node.rule.id); }
	};

	return [
		provider, view, properties, provider.onDidChangeTreeData(updateView), decorations,
		vscode.window.registerFileDecorationProvider(decorations),
		view.onDidChangeCheckboxState(event => provider.setCheckboxes(event.items)),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.enableTouchMode', () => setTouchMode(true)),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.disableTouchMode', () => setTouchMode(false)),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.toggleCheckMode', (node?: SettingsTreeEntry) => {
			if (node?.kind === 'checkMode') { return provider.toggleMode(node); }
		}),
		vscode.commands.registerCommand('1c-platform-tools.projects.editCodeStyleRuleSettings', edit),
		vscode.window.registerWebviewViewProvider(propertiesViewId, properties),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupBySettingsCategory', () => select('category')),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupBySettingsCategoryActive', () => select('category')),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupBySettingsArea', () => select('area')),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupBySettingsAreaActive', () => select('area')),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupBySettingsSeverity', () => select('severity')),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupBySettingsSeverityActive', () => select('severity')),
	];
}
