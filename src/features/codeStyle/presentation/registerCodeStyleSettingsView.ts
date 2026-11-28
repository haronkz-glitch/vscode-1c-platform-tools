import * as vscode from 'vscode';
import type { RuleSettingsPatch } from '../core/types';
import { GROUPS, type Grouping } from './issuesTreeModel';
import { classificationLabel } from './rulePresentation';
import type { SettingsRuleNode, SettingsTreeNode } from './settingsTreeModel';
import { SettingsTreeProvider, type SettingsService } from './settingsTreeProvider';

const groupingKey = '1c-platform-tools.codeStyle.settings.grouping';
const fields = [
	{ key: 'area', label: 'Область проверки' },
	{ key: 'category', label: 'Категория' },
	{ key: 'severity', label: 'Уровень важности' },
] as const;

async function pickRuleSettings(node: SettingsRuleNode, projectName: string, token: vscode.CancellationToken):
Promise<RuleSettingsPatch | undefined> {
	const title = `${node.rule.title} — ${projectName}`;
	const field = await vscode.window.showQuickPick(fields.map(({ key, label }) => {
		const value = classificationLabel(node.settings[key]);
		const readonly = node.rule.origin === 'builtin' && key !== 'severity';
		return { key, label, readonly, description: readonly ? `${value} (только просмотр)` : value };
	}), { title, placeHolder: 'Выберите параметр правила' }, token);
	if (!field || field.readonly || token.isCancellationRequested) { return undefined; }

	const current = node.settings[field.key];
	const choice = await vscode.window.showQuickPick(GROUPS[field.key].map(key => ({
		key, label: classificationLabel(key), description: key === current ? 'текущее значение' : undefined,
	})), { title, placeHolder: field.label }, token);
	return choice && !token.isCancellationRequested ? { [field.key]: choice.key } : undefined;
}

export function registerCodeStyleSettingsView(context: vscode.ExtensionContext, service: SettingsService | undefined):
vscode.Disposable[] {
	const stored = context.workspaceState.get<unknown>(groupingKey);
	const mode: Grouping = stored === 'area' || stored === 'category' ? stored : 'severity';
	const provider = new SettingsTreeProvider(service, context.extensionUri, mode);
	const view = vscode.window.createTreeView('1c-platform-tools-code-style-settings', {
		treeDataProvider: provider, manageCheckboxStateManually: true,
	});
	let activePick: { projectKey: string; source: vscode.CancellationTokenSource } | undefined;
	const updateView = () => {
		view.description = provider.projectName;
		view.message = provider.message;
		if (activePick && !provider.projectFor(activePick.projectKey)) { activePick.source.cancel(); }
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
	const edit = async (node?: SettingsTreeNode) => {
		if (node?.kind !== 'rule') { return; }
		const project = provider.projectFor(node.projectKey);
		if (!project) { return; }
		activePick?.source.cancel();
		const pick = { projectKey: project.key, source: new vscode.CancellationTokenSource() };
		activePick = pick;
		try {
			const patch = await pickRuleSettings(node, project.name, pick.source.token);
			if (patch) { await provider.apply(project.key, [{ ruleId: node.rule.id, patch }]); }
		} finally {
			pick.source.dispose();
			if (activePick === pick) { activePick = undefined; }
		}
	};

	return [
		provider, view, provider.onDidChangeTreeData(updateView),
		view.onDidChangeCheckboxState(event => provider.setCheckboxes(event.items)),
		vscode.commands.registerCommand('1c-platform-tools.projects.editCodeStyleRuleSettings', edit),
		new vscode.Disposable(() => activePick?.source.cancel()),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupBySettingsCategory', () => select('category')),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupBySettingsCategoryActive', () => select('category')),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupBySettingsArea', () => select('area')),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupBySettingsAreaActive', () => select('area')),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupBySettingsSeverity', () => select('severity')),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupBySettingsSeverityActive', () => select('severity')),
	];
}
