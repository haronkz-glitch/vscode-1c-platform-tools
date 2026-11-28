import {
	RULE_AREAS, RULE_CATEGORIES, SEVERITIES, type Issue, type IssueGrouping, type IssueGroupKey,
	type IssueTreeBranch, type IssueTreeFileKey, type IssueTreeFileSummary, type RuleDescriptor,
} from '../core/types';
import { compareText } from '../core/identity';

export const GROUPS = { category: RULE_CATEGORIES, area: RULE_AREAS, severity: SEVERITIES };
export type Grouping = IssueGrouping;
export type GroupKey = IssueGroupKey;

export interface GroupNode {
	kind: 'group';
	id: string;
	key: GroupKey;
	count: number;
}

export interface RuleNode extends IssueTreeBranch {
	kind: 'rule';
	id: string;
	parent: GroupNode;
	rule?: RuleDescriptor;
	count: number;
}

export interface FileNode extends IssueTreeFileKey {
	kind: 'file';
	id: string;
	parent: RuleNode;
	count: number;
}

export interface IssueNode {
	kind: 'issue';
	id: string;
	issue: Issue;
	rule?: RuleDescriptor;
}

export type IssuesTreeNode = GroupNode | RuleNode | FileNode | IssueNode;

export function ruleOrder(a: RuleNode, b: RuleNode): number {
	return (a.rule?.title ?? a.ruleId).localeCompare(b.rule?.title ?? b.ruleId, 'ru') || a.ruleId.localeCompare(b.ruleId);
}

export function fileId(key: IssueTreeFileKey): string {
	return JSON.stringify(['file', key.grouping, key.groupKey, key.ruleId, key.projectKey, key.uri]);
}

export function fileNode(parent: RuleNode, file: IssueTreeFileSummary): FileNode {
	return { ...file, kind: 'file', id: fileId(file), parent };
}

/** Store returns the initial array ordered by projectKey, then canonical URI. */
export function filePosition(files: FileNode[], key: IssueTreeFileKey): number {
	let low = 0, high = files.length;
	while (low < high) {
		const mid = Math.floor((low + high) / 2);
		const file = files[mid];
		const order = compareText(file.projectKey, key.projectKey) || compareText(file.uri, key.uri);
		if (order < 0) { low = mid + 1; } else { high = mid; }
	}
	return low;
}
