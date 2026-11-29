import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Issue, IssueLocation } from '../core/types';
import type { IssuesTreeNode } from './issuesTreeModel';
import { groupIcon, groups, ruleTooltip } from './rulePresentation';

function filePosition(location: IssueLocation): string {
	const { line, character } = location.range.start;
	return `${vscode.Uri.parse(location.uri).fsPath}:${line + 1}:${character + 1}`;
}

function issueTooltipDetails(issue: Issue): string[] {
	const details = [issue.message, issue.sourceKind === 'bsl'
		? filePosition(issue.location) : vscode.Uri.parse(issue.location.uri).fsPath];
	if (issue.anchor) { details.push(`Метка: ${issue.anchor}`); }
	if (issue.profileId) { details.push(`Предполагаемый профиль: ${issue.profileId}`); }
	for (const difference of issue.propertyDifferences ?? []) {
		const expected = issue.profileId ? 'По предполагаемому профилю' : 'Ожидается по правилу';
		details.push(`${difference.propertyKey}: ${difference.message}\nФактически: ${difference.actual}. ${expected}: ${difference.expected}.`);
	}
	for (const finding of issue.propertyFindings ?? []) {
		details.push(`${finding.propertyKey}: ${finding.message}`);
	}
	for (const location of issue.relatedLocations ?? []) {
		details.push(`Связанное место: ${filePosition(location)}`);
	}
	return details;
}

export function issuesTreeItem(node: IssuesTreeNode, extensionUri: vscode.Uri): vscode.TreeItem {
	const item = new vscode.TreeItem('', node.kind !== 'issue' && node.count > 0
		? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
	item.id = node.id;
	switch (node.kind) {
		case 'group':
			item.label = `${groups[node.key].label} (${node.count})`;
			item.iconPath = groupIcon(node.key, extensionUri);
			break;
		case 'rule':
			item.label = `${node.rule?.title ?? node.ruleId} (${node.count})`;
			item.iconPath = new vscode.ThemeIcon('checklist');
			item.tooltip = ruleTooltip(node.ruleId, node.rule);
			break;
		case 'file': {
			const uri = vscode.Uri.parse(node.uri);
			item.label = `${path.basename(uri.fsPath)} (${node.count})`;
			item.description = `${path.relative(node.projectKey, uri.fsPath)} · ${node.projectKey}`;
			item.tooltip = uri.fsPath + '\n' + node.projectKey;
			item.resourceUri = uri;
			item.iconPath = vscode.ThemeIcon.File;
			break;
		}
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
			item.tooltip = ruleTooltip(issue.ruleId, node.rule, issueTooltipDetails(issue));
			const { start, end } = issue.location.range;
			const options: vscode.TextDocumentShowOptions = {
				selection: new vscode.Range(start.line, start.character, end.line, end.character),
			};
			item.command = { command: 'vscode.open', title: 'Перейти к замечанию', arguments: [uri, options] };
			break;
		}
	}
	return item;
}
