import * as vscode from 'vscode';
import type { IssueTreeFileKey, IssueTreeSummary, RuleDescriptor } from '../core/types';
import type { CodeStyleService } from '../service';
import { issuesTreeItem } from './issuesTreeItem';
import {
	GROUPS, fileId, fileNode, filePosition, ruleOrder, type FileNode, type Grouping,
	type GroupNode, type IssueNode, type IssuesTreeNode, type RuleNode,
} from './issuesTreeModel';

type Results = Pick<CodeStyleService, 'getIssueTreeSummary' | 'getIssueTreeFiles' | 'getIssueTreeFile' |
	'getIssueTreeIssues' | 'listRules' | 'onDidChangeIssues' | 'onDidChangeRules'>;
type ChangedNode = GroupNode | RuleNode | FileNode;

export class IssuesTreeProvider implements vscode.TreeDataProvider<IssuesTreeNode>, vscode.Disposable {
	private readonly changed = new vscode.EventEmitter<ChangedNode[] | undefined>();
	readonly onDidChangeTreeData = this.changed.event;
	private readonly subscriptions: vscode.Disposable[] = [];
	private timer?: NodeJS.Timeout;
	private visible = true;
	private descriptors = new Map<string, RuleDescriptor>();
	private summary!: IssueTreeSummary;
	private groups: GroupNode[] = [];
	private rules = new Map<GroupNode, RuleNode[]>();
	private files = new Map<RuleNode, FileNode[]>();
	private leaves = new Map<FileNode, IssueNode[]>();
	private items = new WeakMap<IssuesTreeNode, vscode.TreeItem>();
	private dirty = new Map<string, IssueTreeFileKey>();
	private notifications = new Set<ChangedNode>();

	constructor(private readonly service: Results | undefined, private readonly extensionUri: vscode.Uri,
		private mode: Grouping) {
		this.readDescriptors();
		this.reset();
		if (service) {
			this.subscriptions.push(service.onDidChangeIssues(({ issueBuckets }) => {
				if (!this.visible || !issueBuckets.length) { return; }
				for (const bucket of issueBuckets) {
					const key = { grouping: this.mode, groupKey: bucket[this.mode], ruleId: bucket.ruleId,
						projectKey: bucket.projectKey, uri: bucket.uri };
					this.dirty.set(fileId(key), key);
				}
				this.schedule();
			}), service.onDidChangeRules(({ ruleIds }) => {
				this.readDescriptors();
				if (!this.visible) { return; }
				const changed = new Set(ruleIds);
				for (const [group, rules] of this.rules) {
					const affected = rules.filter(rule => changed.has(rule.ruleId));
					if (!affected.length) { continue; }
					for (const rule of affected) {
						rule.rule = this.descriptors.get(rule.ruleId);
						this.items.delete(rule);
						this.collapse(rule);
					}
					rules.sort(ruleOrder);
					this.notifications.add(group);
				}
				this.schedule();
			}));
		}
	}

	get total(): number { return this.summary.total; }

	private readDescriptors(): void {
		this.descriptors = new Map(this.service?.listRules().map(rule => [rule.id, rule]));
	}

	private readSummary(): IssueTreeSummary {
		return this.service?.getIssueTreeSummary(this.mode) ?? {
			total: 0, groups: GROUPS[this.mode].map(key => ({ key, count: 0, rules: [] })),
		};
	}

	private reset(): void {
		this.clearCaches();
		this.summary = this.readSummary();
		this.groups = this.summary.groups.map(({ key, count }) => ({
			kind: 'group', id: JSON.stringify(['group', this.mode, key]), key, count,
		}));
	}

	private clearCaches(): void {
		clearTimeout(this.timer);
		this.timer = undefined;
		this.dirty.clear();
		this.notifications.clear();
		this.rules.clear();
		this.files.clear();
		this.leaves.clear();
		this.items = new WeakMap();
	}

	private schedule(): void {
		this.timer ??= setTimeout(() => {
			this.timer = undefined;
			this.synchronize();
			const pending = this.notifications;
			this.notifications = new Set();
			const nodes = [...pending].filter(node => node.kind === 'group' ||
				(!pending.has(node.parent) && (node.kind !== 'file' || !pending.has(node.parent.parent))));
			if (nodes.length) { this.changed.fire(nodes); }
		}, 100);
	}

	private makeRule(parent: GroupNode, ruleId: string, count: number): RuleNode {
		return { kind: 'rule', id: JSON.stringify(['rule', this.mode, parent.key, ruleId]), grouping: this.mode,
			groupKey: parent.key, ruleId, rule: this.descriptors.get(ruleId), parent, count };
	}

	private setCount(node: ChangedNode, count: number): void {
		if (node.count === count) { return; }
		node.count = count;
		this.items.delete(node);
		this.notifications.add(node);
	}

	private synchronize(): void {
		if (!this.dirty.size) { return; }
		const dirty = this.dirty;
		this.dirty = new Map();
		this.summary = this.readSummary();
		for (const [index, entry] of this.summary.groups.entries()) {
			const group = this.groups[index];
			this.setCount(group, entry.count);
			const rules = this.rules.get(group);
			if (!rules) { continue; }
			const current = new Map(rules.map(rule => [rule.ruleId, rule]));
			let membershipChanged = false;
			for (const { ruleId, count } of entry.rules) {
				const rule = current.get(ruleId);
				if (rule) {
					this.setCount(rule, count);
					current.delete(ruleId);
				} else {
					rules.push(this.makeRule(group, ruleId, count));
					membershipChanged = true;
				}
			}
			for (const removed of current.values()) {
				this.setCount(removed, 0);
				this.collapse(removed);
				this.files.delete(removed);
				rules.splice(rules.indexOf(removed), 1);
				membershipChanged = true;
			}
			if (membershipChanged) {
				rules.sort(ruleOrder);
				this.notifications.add(group);
			}
		}
		for (const [id, key] of dirty) {
			const group = this.groups.find(node => node.key === key.groupKey);
			const rule = group && this.rules.get(group)?.find(node => node.ruleId === key.ruleId);
			const files = rule && this.files.get(rule);
			if (!files || !rule) { continue; }
			const position = filePosition(files, key);
			const previous = files[position]?.id === id ? files[position] : undefined;
			const file = this.service!.getIssueTreeFile(key);
			if (previous) {
				this.releaseLeaves(previous);
				if (file) {
					this.setCount(previous, file.count);
					this.notifications.add(previous);
				} else {
					this.setCount(previous, 0);
					files.splice(position, 1);
					this.notifications.add(rule);
				}
			} else if (file) {
				files.splice(position, 0, fileNode(rule, file));
				this.notifications.add(rule);
			}
		}
	}

	setGrouping(mode: Grouping): void {
		if (this.mode === mode) { return; }
		this.mode = mode;
		if (this.visible) { this.reset(); this.changed.fire(undefined); }
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) { return; }
		this.visible = visible;
		if (visible) { this.reset(); this.changed.fire(undefined); }
		else { this.clearCaches(); }
	}

	collapse(node: IssuesTreeNode): void {
		if (node.kind === 'file') { this.releaseLeaves(node); return; }
		if (node.kind === 'issue') { return; }
		for (const file of this.leaves.keys()) {
			if (file.parent === node || file.parent.parent === node) { this.releaseLeaves(file); }
		}
	}

	private releaseLeaves(file: FileNode): void {
		for (const leaf of this.leaves.get(file) ?? []) { this.items.delete(leaf); }
		this.leaves.delete(file);
	}

	getChildren(node?: IssuesTreeNode): IssuesTreeNode[] {
		if (!this.visible || node?.kind === 'issue') { return []; }
		if (node?.kind !== 'file' || this.dirty.has(node.id)) { this.synchronize(); }
		if (!node) { return this.groups; }
		const group = node.kind === 'group' ? node : node.kind === 'rule' ? node.parent : node.parent.parent;
		if (!this.groups.includes(group) || !node.count) { return []; }
		switch (node.kind) {
			case 'group': {
				let rules = this.rules.get(node);
				if (!rules) {
					const entry = this.summary.groups.find(g => g.key === node.key)!;
					rules = entry.rules.map(rule => this.makeRule(node, rule.ruleId, rule.count)).sort(ruleOrder);
					this.rules.set(node, rules);
				}
				return rules;
			}
			case 'rule': {
				let files = this.files.get(node);
				if (!files) {
					files = this.service!.getIssueTreeFiles(node).map(file => fileNode(node, file));
					this.files.set(node, files);
				}
				return files;
			}
			case 'file': {
				if (!node.parent.count) { return []; }
				let leaves = this.leaves.get(node);
				if (!leaves) {
					leaves = this.service!.getIssueTreeIssues(node).map(issue =>
						({ kind: 'issue', id: 'issue:' + issue.id, issue, rule: node.parent.rule }));
					this.leaves.set(node, leaves);
				}
				return leaves;
			}
		}
	}

	getTreeItem(node: IssuesTreeNode): vscode.TreeItem {
		let item = this.items.get(node);
		if (!item) { item = issuesTreeItem(node, this.extensionUri); this.items.set(node, item); }
		return item;
	}

	dispose(): void {
		this.visible = false;
		this.clearCaches();
		this.descriptors.clear();
		this.summary = { total: 0, groups: [] };
		this.groups = [];
		for (const subscription of this.subscriptions) { subscription.dispose(); }
		this.changed.dispose();
	}
}
