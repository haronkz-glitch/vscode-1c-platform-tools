import { groupLabels } from '../core/settingsSelection';
import * as vscode from 'vscode';
import type { RuleDescriptor } from '../core/types';
import type { GroupKey } from './issuesTreeModel';

export const groups: Record<GroupKey, { label: string; valueLabel?: string; icon: string; color?: string }> = {
	style: { label: groupLabels.style, icon: 'text-size' },
	metadata: { label: groupLabels.metadata, icon: 'configuration.svg' },
	performance: { label: groupLabels.performance, icon: 'dashboard' },
	security: { label: groupLabels.security, icon: 'shield' },
	reliability: { label: groupLabels.reliability, icon: 'pass' },
	compatibility: { label: groupLabels.compatibility, icon: 'extension.svg' },
	bsl: { label: groupLabels.bsl, icon: 'code' },
	forms: { label: groupLabels.forms, icon: 'form.svg' },
	queries: { label: groupLabels.queries, icon: 'externalDataSource.svg' },
	rights: { label: groupLabels.rights, icon: 'role.svg' },
	error: { label: groupLabels.error, valueLabel: 'Ошибка', icon: 'error', color: 'list.errorForeground' },
	warning: { label: groupLabels.warning, valueLabel: 'Предупреждение', icon: 'warning', color: 'list.warningForeground' },
	information: { label: groupLabels.information, icon: 'info', color: 'editorInfo.foreground' },
	hint: { label: groupLabels.hint, valueLabel: 'Подсказка', icon: 'lightbulb', color: 'descriptionForeground' },
};

export function classificationLabel(key: GroupKey): string {
	return groups[key].valueLabel ?? groups[key].label;
}

export function groupIcon(key: GroupKey, extensionUri: vscode.Uri): vscode.TreeItem['iconPath'] {
	const { icon, color } = groups[key];
	if (icon.endsWith('.svg')) {
		const dir = vscode.Uri.joinPath(extensionUri, 'resources', 'metadata-tree-icons');
		return { light: vscode.Uri.joinPath(dir, icon), dark: vscode.Uri.joinPath(dir, 'dark', icon) };
	}
	return new vscode.ThemeIcon(icon, color ? new vscode.ThemeColor(color) : undefined);
}

export function ruleTooltip(ruleId: string, rule?: Pick<RuleDescriptor, 'title' | 'description' | 'references'>,
	details: readonly string[] = [], includeDescription = true): vscode.MarkdownString {
	const md = new vscode.MarkdownString();
	md.appendText(rule ? `${rule.title} (${ruleId})` : ruleId);
	const paragraph = (text: string) => md.appendMarkdown('\n\n').appendText(text);
	for (const detail of details) { paragraph(detail); }
	if (includeDescription && rule?.description) { paragraph(rule.description); }
	for (const ref of rule?.references ?? []) {
		if (!/^https?:\/\//i.test(ref.url) || !URL.canParse(ref.url)) { continue; }
		const url = new URL(ref.url).href.replace(/[()\\]/g, c => '%' + c.charCodeAt(0).toString(16));
		paragraph(ref.title);
		if (ref.points?.length) { md.appendText(` (пункты: ${ref.points.join(', ')})`); }
		md.appendMarkdown(` — [Открыть стандарт](${url})`);
	}
	return md;
}
