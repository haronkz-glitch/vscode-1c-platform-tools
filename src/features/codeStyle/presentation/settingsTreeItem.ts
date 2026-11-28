import * as vscode from 'vscode';
import { classificationLabel, groupIcon, groups, ruleTooltip } from './rulePresentation';
import type { SettingsTreeNode } from './settingsTreeModel';

function checkbox(enabled: boolean, tooltip: string): vscode.TreeItem['checkboxState'] {
	return { state: enabled ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked, tooltip };
}

export function settingsTreeItem(node: SettingsTreeNode, extensionUri: vscode.Uri): vscode.TreeItem {
	if (node.kind === 'group') {
		const { enabledCount, children, id, key } = node;
		const { label } = groups[key];
		const total = children.length;
		const item = new vscode.TreeItem(`${label} (${enabledCount}/${total})`, total
			? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
		item.id = id;
		item.iconPath = groupIcon(key, extensionUri);
		const count = `Включено ${enabledCount} из ${total}`;
		item.tooltip = `${label}\n${count}`;
		if (total) { item.checkboxState = checkbox(enabledCount === total, count); }
		return item;
	}

	const { rule, settings, blocked } = node;
	const builtin = rule.origin === 'builtin';
	const item = new vscode.TreeItem(rule.title);
	item.id = node.id;
	item.contextValue = 'codeStyleRuleSettings';
	const dir = vscode.Uri.joinPath(extensionUri, 'resources', 'code-style');
	const name = builtin ? 'rule-builtin.svg' : 'rule.svg';
	item.iconPath = { light: vscode.Uri.joinPath(dir, name), dark: vscode.Uri.joinPath(dir, 'dark', name) };
	item.checkboxState = checkbox(settings.configuredEnabled, 'Использовать');
	const reason = blocked === 'linter' ? 'Линтер Code Style выключен'
		: blocked === 'category' ? `Категория «${classificationLabel(settings.category)}» выключена` : undefined;
	if (reason) { item.description = reason; }
	item.tooltip = ruleTooltip(rule.id, rule, [
		builtin ? 'Предопределённое' : 'Пользовательское',
		`Область проверки — ${classificationLabel(settings.area)}`,
		`Категория — ${classificationLabel(settings.category)}`,
		`Уровень важности — ${classificationLabel(settings.severity)}`,
		`Активность — ${settings.configuredEnabled ? 'включено' : 'выключено'}`,
		...(reason ? [`Проверка временно не выполняется. ${reason}.`] : []),
	]);
	return item;
}
