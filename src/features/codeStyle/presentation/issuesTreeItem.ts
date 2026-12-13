import * as path from 'node:path';
import * as vscode from 'vscode';
import { metadataSvgIcon } from '../../metadata/metadataTreeIcons';
import type { Issue, IssueLocation } from '../contracts/diagnostics';
import { objectDisplayNode, type IssuesTreeNode } from './issuesTreeModel';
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

function sourceDescription(source: string, projectKey: string): string {
	const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(projectKey));
	const folders = vscode.workspace.workspaceFolders;
	if (!folder || folders?.some(other => other.index !== folder.index && other.name === folder.name)) {
		return `${source} · ${projectKey}`;
	}
	const relative = path.relative(folder.uri.fsPath, projectKey);
	if (relative) { return `${source} · ${path.join(folder.name, relative)}`; }
	return folders?.length === 1 ? source : `${source} · ${folder.name}`;
}

export function issuesTreeItem(node: IssuesTreeNode, extensionUri: vscode.Uri,
	metadataIcon = (name: string) => metadataSvgIcon(extensionUri, name)): vscode.TreeItem {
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
		case 'object': {
			const { objectLabel, sourceDescription: source, ownerKey, sourcePath, objectIcon } = node.metadata;
			item.label = `${objectLabel} (${node.count})`;
			item.description = sourceDescription(source, node.projectKey);
			item.tooltip = `${ownerKey}\n${sourcePath}\n${node.projectKey}`;
			item.iconPath = objectIcon ? metadataIcon(objectIcon) : vscode.ThemeIcon.File;
			break;
		}
		case 'file': {
			const uri = vscode.Uri.parse(node.uri);
			const displayUri = node.context?.target?.uri ?? node.context?.uri;
			const fsPath = displayUri ? vscode.Uri.parse(displayUri).fsPath : uri.fsPath;
			const metadata = node.metadata;
			const standalone = node.owner && objectDisplayNode(node.owner) === node ? node.owner.metadata : undefined;
			const label = standalone?.objectLabel ?? metadata?.label ?? path.basename(fsPath);
			const icon = standalone ? standalone.objectIcon : metadata?.icon;
			item.label = `${label} (${node.count})`;
			item.description = `${path.relative(node.projectKey, fsPath)} · ${node.projectKey}`;
			item.tooltip = fsPath + '\n' + node.projectKey;
			if (standalone) {
				item.description = sourceDescription(standalone.sourceDescription, node.projectKey);
				item.tooltip = `${fsPath}\n${standalone.sourcePath}\n${node.projectKey}`;
			}
			item.resourceUri = uri;
			item.iconPath = icon ? metadataIcon(icon) : vscode.ThemeIcon.File;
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
