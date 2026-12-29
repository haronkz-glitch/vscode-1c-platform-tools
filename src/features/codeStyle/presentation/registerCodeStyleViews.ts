import * as vscode from 'vscode';
import { getCodeStyleService } from '../registerCodeStyleFeature';
import type { Grouping } from './issuesTreeModel';
import { IssuesTreeProvider } from './issuesTreeProvider';
import { registerCodeStyleSettingsView } from './registerCodeStyleSettingsView';
import { restoreGrouping, selectGrouping } from './treeGrouping';

const groupingKey = '1c-platform-tools.codeStyle.grouping';

export function registerCodeStyleViews(context: vscode.ExtensionContext): vscode.Disposable[] {
	const mode = restoreGrouping(context.workspaceState, groupingKey);
	const service = getCodeStyleService();
	const provider = new IssuesTreeProvider(service, context.extensionUri, mode, false);
	const view = vscode.window.createTreeView('1c-platform-tools-code-style-issues', { treeDataProvider: provider });
	provider.setVisible(view.visible);
	const updateTitle = () => {
		const title = `Ошибки (${provider.total})`;
		if (view.title !== title) { view.title = title; }
	};
	updateTitle();
	void vscode.commands.executeCommand('setContext', groupingKey, mode);
	const select = (grouping: Grouping) => selectGrouping(context.workspaceState, groupingKey, provider, grouping);
	return [
		provider, view, provider.onDidChangeTreeData(updateTitle),
		view.onDidChangeVisibility(({ visible }) => provider.setVisible(visible)),
		view.onDidExpandElement(({ element }) => provider.getChildren(element)),
		view.onDidCollapseElement(({ element }) => provider.collapse(element)),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupByCategory', () => select('category')),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupByArea', () => select('area')),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupBySeverity', () => select('severity')),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupByCategoryActive', () => select('category')),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupByAreaActive', () => select('area')),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupBySeverityActive', () => select('severity')),
		...registerCodeStyleSettingsView(context, service, description => { view.description = description; }),
	];
}
