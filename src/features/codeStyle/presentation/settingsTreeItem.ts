import * as vscode from 'vscode';
import { classificationLabel, groupIcon, groups, ruleTooltip } from './rulePresentation';
import type { GroupToggle } from './settingsGroupToggle';
import { checkModeGitDetails, groupChecked, type SettingsTreeNode } from './settingsTreeModel';
import { sourceGitUri } from './sourceGitDecorations';
import { scopeLabel, sourceGroups } from './sourceSettingsTree';

function checkbox(enabled: boolean, tooltip: string) {
	return { state: enabled ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked, tooltip };
}

export function settingsTreeItem(node: SettingsTreeNode | GroupToggle, extensionUri: vscode.Uri, touchMode = false): vscode.TreeItem {
	if (node.kind === 'groupToggle') {
		const { parent } = node;
		const label = parent.kind === 'scope' ? 'Все источники' : parent.kind === 'sourceGroup'
			? 'Все ' + sourceGroups[parent.sourceKind].toLowerCase() : 'Все правила группы';
		const item = new vscode.TreeItem(label);
		item.id = node.id;
		if (parent.kind === 'group') { item.description = groups[parent.key].label; }
		item.tooltip = item.description ? `${label} «${item.description}»` : label;
		item.accessibilityInformation = { label: item.tooltip };
		item.checkboxState = { ...checkbox(node.checked, item.tooltip), accessibilityInformation: item.accessibilityInformation };
		return item;
	}
	if (node.kind === 'checkMode') {
		const item = new vscode.TreeItem('Режим проверки');
		const next = node.mode === 'all' ? 'Текущие изменения' : 'Весь проект';
		const label = node.modeError ? 'Ошибка настройки' : node.mode === 'changes' ? 'Текущие изменения' : 'Весь проект';
		const git = checkModeGitDetails(node);
		item.id = node.id;
		item.description = [label, git.description].filter(Boolean).join(' · ');
		item.tooltip = [node.modeError, git.tooltip, `Переключить на «${next}»`].filter(Boolean).join('\n');
		item.command = { command: '1c-platform-tools.codeStyle.toggleCheckMode', title: 'Переключить режим проверки', arguments: [node] };
		return item;
	}
	if (node.kind === 'rules' || node.kind === 'scope' || node.kind === 'sourceGroup') {
		const grouped = node.kind === 'sourceGroup';
		const label = grouped ? sourceGroups[node.sourceKind] : node.kind === 'scope' ? scopeLabel : 'Правила проверки';
		const item = new vscode.TreeItem(label, grouped ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.Expanded);
		item.id = node.id;
		item.iconPath = new vscode.ThemeIcon(grouped ? 'folder' : node.kind === 'scope' ? 'root-folder' : 'checklist');
		if (node.kind !== 'rules' && node.enabledCount !== undefined) {
			const total = node.kind === 'sourceGroup' ? node.children.length : node.leaves.length;
			const count = `(${node.enabledCount}/${total})`;
			if (grouped) { item.label = label + ' ' + count; } else { item.description = count; }
			item.tooltip = `Включено ${node.enabledCount} из ${total}`;
			if (!touchMode) { item.checkboxState = checkbox(groupChecked(total, node.enabledCount), item.tooltip); }
		}
		return item;
	}
	if (node.kind === 'source') {
		const { source, relativePath } = node;
		const item = new vscode.TreeItem(source.primary ? 'Основная конфигурация' : source.name);
		item.id = node.id;
		item.resourceUri = sourceGitUri(node.projectKey, source.sourceKey);
		item.iconPath = new vscode.ThemeIcon({ configuration: 'database', extension: 'extensions',
			processor: 'gear', report: 'graph' }[source.kind]);
		if (node.duplicate) { item.description = relativePath; }
		item.tooltip = [source.name, relativePath, node.git?.tooltip].filter(Boolean).join('\n');
		item.checkboxState = checkbox(source.enabled, 'Проверять источник');
		return item;
	}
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
		if (total && !touchMode) { item.checkboxState = checkbox(groupChecked(total, enabledCount), count); }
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
