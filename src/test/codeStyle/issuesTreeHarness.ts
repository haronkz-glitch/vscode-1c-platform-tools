import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import type { IssueStore } from '../../features/codeStyle/core/issueStore';
import type { IssueGrouping, IssueTreeBranch, IssueTreeFileKey, RuleDescriptor } from '../../features/codeStyle/core/types';
import { IssuesTreeProvider } from '../../features/codeStyle/presentation/issuesTreeProvider';
import type { IssuesTreeNode } from '../../features/codeStyle/presentation/issuesTreeModel';
import { rule } from './helpers';

export const descriptor = (id: string, patch: Partial<RuleDescriptor> = {}): RuleDescriptor =>
	({ ...rule(id), origin: 'user', ...patch });

export function treeHarness(store: IssueStore, root: string) {
	const rulesChanged = new vscode.EventEmitter<{ kind: 'updated'; ruleIds: string[] }>();
	const rules = [descriptor('test-a'), descriptor('test-b')];
	const calls = { descriptors: 0, summaries: 0, lists: 0, files: 0, contexts: 0, leaves: 0, copies: 0, issueSorts: 0, issuesSorted: 0, global: 0 };
	const provider = new IssuesTreeProvider({
		listRules() { calls.descriptors++; return rules; },
		onDidChangeIssues: store.onDidChange, onDidChangeRules: rulesChanged.event,
		getIssueTreeSummary(mode: IssueGrouping) { calls.summaries++; return store.getIssueTreeSummary(mode); },
		getIssueTreeFiles(branch: IssueTreeBranch, context?: boolean) {
			calls.lists++; if (context) { calls.contexts++; } return store.getIssueTreeFiles(branch, context);
		},
		getIssueTreeFile(key: IssueTreeFileKey, context?: boolean) {
			calls.files++; if (context) { calls.contexts++; } return store.getIssueTreeFile(key, context);
		},
		getIssueTreeIssues(key: IssueTreeFileKey) {
			calls.leaves++;
			const sort = Array.prototype.sort;
			Array.prototype.sort = new Proxy(sort, { apply(method, array: unknown[], args) {
				calls.issueSorts++;
				calls.issuesSorted += array.length;
				return Reflect.apply(method, array, args);
			} });
			try {
				const issues = store.getIssueTreeIssues(key);
				calls.copies += issues.length;
				return issues;
			} finally { Array.prototype.sort = sort; }
		},
		...{ getIssues() { calls.global++; return assert.fail('Глобальное чтение из дерева'); } },
	}, vscode.Uri.file(root), 'severity');
	return { provider, calls, rules, rulesChanged, dispose() { provider.dispose(); rulesChanged.dispose(); } };
}

export function childrenOfKind<K extends IssuesTreeNode['kind']>(provider: IssuesTreeProvider, kind: K, node?: IssuesTreeNode) {
	return provider.getChildren(node).map(child => {
		assert.equal(child.kind, kind);
		return child as Extract<IssuesTreeNode, { kind: K }>;
	});
}

export function nextTreeEvent(provider: IssuesTreeProvider) {
	return new Promise<readonly IssuesTreeNode[] | undefined>(resolve => {
		const listener = provider.onDidChangeTreeData(nodes => { listener.dispose(); resolve(nodes); });
	});
}
