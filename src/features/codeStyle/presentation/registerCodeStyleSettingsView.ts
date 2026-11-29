import * as vscode from 'vscode';
import { propertiesViewId, RuleSettingsView, settingsViewId } from './ruleSettingsView';
import type { Grouping } from './issuesTreeModel';
import { SettingsTreeProvider, type SettingsService, type SettingsTreeEntry } from './settingsTreeProvider';
import { SourceGitDecorations } from './sourceGitDecorations';

const groupingKey = '1c-platform-tools.codeStyle.settings.grouping';

export function registerCodeStyleSettingsView(context: vscode.ExtensionContext, service: SettingsService | undefined,
	describeIssues?: (description?: string) => void):
vscode.Disposable[] {
	const stored = context.workspaceState.get<unknown>(groupingKey);
	const mode: Grouping = stored === 'area' || stored === 'category' ? stored : 'severity';
	const provider = new SettingsTreeProvider(service, context.extensionUri, mode);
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
	const select = async (grouping: Grouping) => {
		provider.setGrouping(grouping);
		await Promise.all([
			vscode.commands.executeCommand('setContext', groupingKey, grouping),
			context.workspaceState.update(groupingKey, grouping),
		]);
	};
	const edit = (node?: SettingsTreeEntry) => {
		if (node?.kind === 'rule' && provider.isCurrent(node)) { return properties.open(node.projectKey, node.rule.id); }
	};

	return [
		provider, view, properties, provider.onDidChangeTreeData(updateView), decorations,
		vscode.window.registerFileDecorationProvider(decorations),
		view.onDidChangeCheckboxState(event => provider.setCheckboxes(event.items)),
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
