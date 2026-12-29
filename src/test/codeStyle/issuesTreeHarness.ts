import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import type { IssueStore } from '../../features/codeStyle/core/issueStore';
import type { IssueGrouping, IssueTreeBranch, IssueTreeFileKey, RuleDescriptor } from '../../features/codeStyle/core/types';
import { IssuesTreeProvider } from '../../features/codeStyle/presentation/issuesTreeProvider';
import type { IssuesTreeNode } from '../../features/codeStyle/presentation/issuesTreeModel';
import { deferred, rule } from './helpers';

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

/** Retain the actual Store snapshot at call time; only its delivery is held. */
export function asyncTreeHarness(store: IssueStore, root: string, visible = true) {
	const releases: Array<() => void> = [];
	const blocked = new Map<string, () => Promise<void>>();
	const calls = new Map<string, number>();
	const hold = (key: string) => {
		const started = deferred<void>(), release = deferred<void>();
		let fail = false;
		releases.push(release.resolve);
		blocked.set(key, () => {
			started.resolve();
			return release.promise.then(() => { if (fail) { throw Error('Store read failed'); } });
		});
		return { started: started.promise, resolve: release.resolve, reject() { fail = true; release.resolve(); } };
	};
	const read = async <T>(key: string, value: T) => {
		calls.set(key, (calls.get(key) ?? 0) + 1);
		const barrier = blocked.get(key);
		if (barrier) { blocked.delete(key); await barrier(); }
		return value;
	};
	const availability = new vscode.EventEmitter<boolean>();
	const rules = new vscode.EventEmitter<{ kind: 'updated'; ruleIds: string[] }>();
	const provider = new IssuesTreeProvider({
		listRules: () => [descriptor('test-a'), descriptor('test-b')],
		onDidChangeRules: rules.event, onDidChangeIssues: store.onDidChange, onStoreAvailability: availability.event,
		getIssueTreeSummary: mode => read('summary', store.getIssueTreeSummary(mode)),
		getIssueTreeFiles: (key, context) => read('list', store.getIssueTreeFiles(key, context)),
		getIssueTreeFile: (key, context) => read('file:' + key.uri, store.getIssueTreeFile(key, context)),
		getIssueTreeIssues: key => read('leaves:' + key.uri, store.getIssueTreeIssues(key)),
	}, vscode.Uri.file(root), 'severity', visible);
	return { provider, hold, calls, availability, async dispose() {
		provider.dispose(); availability.dispose(); rules.dispose();
		for (const release of releases) { release(); }
		await new Promise<void>(resolve => setImmediate(resolve));
	} };
}
