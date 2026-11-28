import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Issue, IssueLocation, RuleDescriptor } from '../core/types';
import type { GroupKey, IssuesTreeNode } from './issuesTreeModel';

const groups: Record<GroupKey, { label: string; icon: string; color?: string }> = {
	style: { label: 'Стиль', icon: 'text-size' },
	metadata: { label: 'Метаданные', icon: 'configuration.svg' },
	performance: { label: 'Производительность', icon: 'dashboard' },
	security: { label: 'Безопасность', icon: 'shield' },
	reliability: { label: 'Надёжность', icon: 'pass' },
	compatibility: { label: 'Совместимость', icon: 'extension.svg' },
	bsl: { label: 'Код BSL', icon: 'code' },
	forms: { label: 'Формы', icon: 'form.svg' },
	queries: { label: 'Запросы', icon: 'externalDataSource.svg' },
	rights: { label: 'Роли и права', icon: 'role.svg' },
	error: { label: 'Ошибки', icon: 'error', color: 'list.errorForeground' },
	warning: { label: 'Предупреждения', icon: 'warning', color: 'list.warningForeground' },
	information: { label: 'Информация', icon: 'info', color: 'editorInfo.foreground' },
	hint: { label: 'Подсказки', icon: 'lightbulb', color: 'descriptionForeground' },
};

function groupIcon(key: GroupKey, extensionUri: vscode.Uri): vscode.TreeItem['iconPath'] {
	const { icon, color } = groups[key];
	if (icon.endsWith('.svg')) {
		const dir = vscode.Uri.joinPath(extensionUri, 'resources', 'metadata-tree-icons');
		return { light: vscode.Uri.joinPath(dir, icon), dark: vscode.Uri.joinPath(dir, 'dark', icon) };
	}
	return new vscode.ThemeIcon(icon, color ? new vscode.ThemeColor(color) : undefined);
}

function filePosition(location: IssueLocation): string {
	const { line, character } = location.range.start;
	return `${vscode.Uri.parse(location.uri).fsPath}:${line + 1}:${character + 1}`;
}

function ruleTooltip(ruleId: string, rule?: RuleDescriptor, issue?: Issue): vscode.MarkdownString {
	const md = new vscode.MarkdownString();
	md.appendText(rule ? `${rule.title} (${ruleId})` : ruleId);
	const paragraph = (text: string) => md.appendMarkdown('\n\n').appendText(text);
	if (issue) {
		paragraph(issue.message);
		paragraph(issue.sourceKind === 'bsl' ? filePosition(issue.location) : vscode.Uri.parse(issue.location.uri).fsPath);
		if (issue.anchor) { paragraph(`Метка: ${issue.anchor}`); }
		if (issue.profileId) { paragraph(`Предполагаемый профиль: ${issue.profileId}`); }
		for (const difference of issue.propertyDifferences ?? []) {
			const expected = issue.profileId ? 'По предполагаемому профилю' : 'Ожидается по правилу';
			paragraph(`${difference.propertyKey}: ${difference.message}\nФактически: ${difference.actual}. ${expected}: ${difference.expected}.`);
		}
		for (const finding of issue.propertyFindings ?? []) {
			paragraph(`${finding.propertyKey}: ${finding.message}`);
		}
		for (const location of issue.relatedLocations ?? []) {
			paragraph(`Связанное место: ${filePosition(location)}`);
		}
	}
	if (rule?.description) { paragraph(rule.description); }
	for (const ref of rule?.references ?? []) {
		if (!/^https?:\/\//i.test(ref.url) || !URL.canParse(ref.url)) { continue; }
		const url = new URL(ref.url).href.replace(/[()\\]/g, c => '%' + c.charCodeAt(0).toString(16));
		paragraph(ref.title);
		if (ref.points?.length) { md.appendText(` (пункты: ${ref.points.join(', ')})`); }
		md.appendMarkdown(` — [Открыть стандарт](${url})`);
	}
	return md;
}

export function issuesTreeItem(node: IssuesTreeNode, extensionUri: vscode.Uri): vscode.TreeItem {
	const item = new vscode.TreeItem('', node.kind !== 'issue' && node.children.length
		? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
	item.id = node.id;
	switch (node.kind) {
		case 'group':
			item.label = `${groups[node.key].label} (${node.count})`;
			item.iconPath = groupIcon(node.key, extensionUri);
			break;
		case 'rule':
			item.label = `${node.rule?.title ?? node.ruleId} (${node.children.length})`;
			item.iconPath = new vscode.ThemeIcon('checklist');
			item.tooltip = ruleTooltip(node.ruleId, node.rule);
			break;
		case 'issue': {
			const issue = node.issue;
			const uri = vscode.Uri.parse(issue.location.uri);
			const relative = path.relative(issue.projectKey, uri.fsPath);
			const folder = vscode.workspace.getWorkspaceFolder(uri);
			const sameName = folder && vscode.workspace.workspaceFolders?.some(other => other.index !== folder.index && other.name === folder.name);
			const context = sameName ? uri.fsPath : vscode.workspace.asRelativePath(uri, true);
			if (issue.sourceKind === 'bsl') {
				item.label = `${path.basename(uri.fsPath)}:${issue.location.range.start.line + 1}`;
				item.description = context;
			} else {
				// Built-in messages begin with the readable object/field label followed by a colon.
				const labelEnd = node.rule?.origin === 'builtin' ? issue.message.indexOf(': ') : -1;
				item.label = labelEnd > 0 ? issue.message.slice(0, labelEnd) : relative;
				item.description = labelEnd > 0 ? context : `${issue.message} · ${context}`;
			}
			item.iconPath = groupIcon(issue.severity, extensionUri);
			item.tooltip = ruleTooltip(issue.ruleId, node.rule, issue);
			break;
		}
	}
	return item;
}
