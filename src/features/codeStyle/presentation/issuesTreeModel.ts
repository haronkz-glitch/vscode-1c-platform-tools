import { RULE_AREAS, RULE_CATEGORIES, SEVERITIES, type Issue, type RuleDescriptor } from '../core/types';

export const GROUPS = { category: RULE_CATEGORIES, area: RULE_AREAS, severity: SEVERITIES };
export type Grouping = keyof typeof GROUPS;
export type GroupKey = typeof GROUPS[Grouping][number];

interface IssueNode {
	kind: 'issue';
	id: string;
	issue: Issue;
	rule?: RuleDescriptor;
}

interface RuleNode {
	kind: 'rule';
	id: string;
	ruleId: string;
	rule?: RuleDescriptor;
	children: IssueNode[];
}

interface GroupNode {
	kind: 'group';
	id: string;
	key: GroupKey;
	count: number;
	children: RuleNode[];
}

export type IssuesTreeNode = GroupNode | RuleNode | IssueNode;

function compareIssues({ issue: a }: IssueNode, { issue: b }: IssueNode): number {
	return a.projectKey.localeCompare(b.projectKey, 'ru') || a.location.uri.localeCompare(b.location.uri, 'ru') ||
		a.location.range.start.line - b.location.range.start.line ||
		a.location.range.start.character - b.location.range.start.character ||
		a.location.range.end.line - b.location.range.end.line ||
		a.location.range.end.character - b.location.range.end.character ||
		a.id.localeCompare(b.id);
}

export function buildIssuesTree(mode: Grouping, issues: readonly Issue[], descriptors: readonly RuleDescriptor[]): GroupNode[] {
	const descriptorsById = new Map(descriptors.map(rule => [rule.id, rule]));
	const buckets = new Map<GroupKey, Map<string, RuleNode>>();
	for (const key of GROUPS[mode]) { buckets.set(key, new Map()); }
	for (const issue of issues) {
		const key = issue[mode];
		const rules = buckets.get(key)!;
		let node = rules.get(issue.ruleId);
		if (!node) {
			node = { kind: 'rule', id: `rule:${mode}:${key}:${issue.ruleId}`, ruleId: issue.ruleId,
				rule: descriptorsById.get(issue.ruleId), children: [] };
			rules.set(issue.ruleId, node);
		}
		node.children.push({ kind: 'issue', id: `issue:${issue.id}`, issue, rule: node.rule });
	}
	return Array.from(buckets, ([key, rules]) => {
		const children = [...rules.values()].sort((a, b) =>
			(a.rule?.title ?? a.ruleId).localeCompare(b.rule?.title ?? b.ruleId, 'ru') || a.ruleId.localeCompare(b.ruleId));
		let count = 0;
		for (const rule of children) {
			rule.children.sort(compareIssues);
			count += rule.children.length;
		}
		return { kind: 'group', key, id: `group:${mode}:${key}`, count, children };
	});
}
