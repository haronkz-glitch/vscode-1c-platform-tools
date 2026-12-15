import { isDeepStrictEqual } from 'node:util';
import { RULE_AREAS, RULE_CATEGORIES, SEVERITIES, type Issue } from '../contracts/diagnostics';
import type { IssueGrouping, IssueGroupKey, IssueTreeBranch, IssueTreeFileContext, IssueTreeFileKey, RuleDescriptor } from '../core/types';
import type { IssueFileMetadata } from './issueFileMetadata';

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
	rule: RuleNode;
	owner?: ObjectNode;
	context?: IssueTreeFileContext;
	metadata?: IssueFileMetadata;
	count: number;
}

export interface ObjectNode {
	kind: 'object';
	id: string;
	parent: RuleNode;
	projectKey: string;
	metadata: IssueFileMetadata;
	modules: FileNode[];
	descriptionFile?: FileNode;
	count: number;
}

export interface IssueNode {
	kind: 'issue';
	id: string;
	issue: Issue;
	rule?: RuleDescriptor;
}

export type RuleChild = ObjectNode | FileNode;
export type ChangedNode = GroupNode | RuleNode | RuleChild;
export type IssuesTreeNode = ChangedNode | IssueNode;

export function ruleOrder(a: RuleNode, b: RuleNode): number {
	return (a.rule?.title ?? a.ruleId).localeCompare(b.rule?.title ?? b.ruleId, 'ru') || a.ruleId.localeCompare(b.ruleId);
}

export function fileId(key: IssueTreeFileKey): string {
	return JSON.stringify(['file', key.grouping, key.groupKey, key.ruleId, key.projectKey, key.uri]);
}

export function objectDisplayNode(owner: ObjectNode): RuleChild {
	return owner.metadata.standalone && !owner.descriptionFile && owner.modules.length === 1
		? owner.modules[0] : owner;
}

export function treeParent(node: ChangedNode): ChangedNode | undefined {
	if (node.kind === 'group') { return undefined; }
	if (node.kind !== 'file') { return node.parent; }
	const owner = node.owner;
	return owner && objectDisplayNode(owner) === owner ? owner : node.rule;
}

export function sameFileContext(a?: IssueTreeFileContext, b?: IssueTreeFileContext): boolean {
	if (a === b) { return true; }
	if (!a || !b || a.uri !== b.uri) { return false; }
	const { project: previous } = a;
	const { project: current } = b;
	if (previous !== current && (previous.root !== current.root || !isDeepStrictEqual(previous.layout, current.layout) ||
		previous.excludedRoots.length !== current.excludedRoots.length ||
		previous.excludedRoots.some((root, index) => root !== current.excludedRoots[index]))) { return false; }
	const first = a.target;
	const second = b.target;
	return first === second || !!first && !!second && first.uri === second.uri && first.sourceKey === second.sourceKey &&
		first.sourceRoot === second.sourceRoot && first.format === second.format &&
		first.objectType === second.objectType && first.name === second.name;
}
