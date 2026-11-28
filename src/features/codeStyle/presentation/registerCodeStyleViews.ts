import * as vscode from 'vscode';

export function registerCodeStyleViews(): vscode.Disposable[] {
	return [
		'1c-platform-tools-code-style-issues',
		'1c-platform-tools-code-style-settings',
	].map((viewId) => vscode.window.registerTreeDataProvider<vscode.TreeItem>(viewId, {
		getTreeItem: (item) => item,
		getChildren: () => [],
	}));
}
