import { isDeepStrictEqual } from 'node:util';
import * as vscode from 'vscode';
import { createCache, createWeakCache } from '../cache/cache';
import type { IssueTreeFileKey, IssueTreeFileSummary, IssueTreeSummary, RuleDescriptor } from '../core/types';
import type { CodeStyleService } from '../service';
import { metadataSvgIcon } from '../../metadata/metadataTreeIcons';
import { createIssueFileClassifier } from './issueFileMetadata';
import { issuesTreeItem } from './issuesTreeItem';
import {
	GROUPS, fileId, objectDisplayNode, ruleOrder, sameFileContext, treeParent, type ChangedNode, type FileNode,
	type Grouping, type GroupNode, type IssueNode, type IssuesTreeNode, type RuleNode,
} from './issuesTreeModel';
import { IssueTreeRuleFiles } from './issuesTreeRuleFiles';

type Results = Partial<Pick<CodeStyleService, 'onStoreAvailability' | 'storeAvailable'>> & Pick<CodeStyleService, 'getIssueTreeSummary' | 'getIssueTreeFiles' | 'getIssueTreeFile' |
	'getIssueTreeIssues' | 'listRules' | 'onDidChangeIssues' | 'onDidChangeRules'>;

export class IssuesTreeProvider implements vscode.TreeDataProvider<IssuesTreeNode>, vscode.Disposable {
	private readonly changed = new vscode.EventEmitter<ChangedNode[] | undefined>();
	readonly onDidChangeTreeData = this.changed.event;
	private readonly subscriptions: vscode.Disposable[] = [];
	private timer?: NodeJS.Timeout;
	private send?: NodeJS.Immediate;
	private request?: { keys?: Map<string, IssueTreeFileKey> };
	private needsSummary = true;
	private descriptors = new Map<string, RuleDescriptor>();
	private summary!: IssueTreeSummary;
	private groups: GroupNode[] = [];
	private readonly rules = createCache((node: GroupNode) => {
		const entry = this.summary.groups.find(g => g.key === node.key)!;
		return entry.rules.map(rule => this.makeRule(node, rule.ruleId, rule.count)).sort(ruleOrder);
	});
	private readonly updating = new Map<string, { owner: IssueTreeRuleFiles }>();
	private readonly files = createCache((node: RuleNode) => {
		const values = this.service!.getIssueTreeFiles(node, true);
		if (!(values instanceof Promise)) { return new IssueTreeRuleFiles(node, values, this.classifyFile); }
		const empty = new IssueTreeRuleFiles(node, [], this.classifyFile);
		const window = this.timer;
		void values.then(files => {
			if (this.files.peek(node) !== empty) { return; }
			this.files.delete(node);
			this.loadedFiles.set(node, new IssueTreeRuleFiles(node, files, this.classifyFile));
			this.notifications.add(node);
			this.deliverWhenReady(window);
		}, () => { if (this.files.peek(node) === empty) { this.files.delete(node); } });
		return empty;
	});
	private readonly loadedFiles = new Map<RuleNode, IssueTreeRuleFiles>();
	private readonly leaves = createCache((file: FileNode): IssueNode[] => {
		const values = this.service!.getIssueTreeIssues(file);
		const result: IssueNode[] = [];
		const append = (issues: Awaited<typeof values>) => {
			for (const issue of issues) { result.push({ kind: 'issue', id: 'issue:' + issue.id, issue, rule: file.rule.rule }); }
		};
		if (values instanceof Promise) {
			const window = this.timer;
			void values.then(issues => {
				if (this.leaves.peek(file) !== result || this.filePending(file)) { return; }
				append(issues);
				this.notifications.add(file.owner?.descriptionFile === file ? file.owner : file);
				this.deliverWhenReady(window);
			}, () => { if (this.leaves.peek(file) === result) { this.leaves.delete(file); } });
		} else { append(values); }
		return result;
	});
	private classifyFile!: ReturnType<typeof createIssueFileClassifier>;
	private readonly metadataIcons = createCache((name: string) => metadataSvgIcon(this.extensionUri, name));
	private readonly items = createWeakCache((node: IssuesTreeNode) =>
		issuesTreeItem(node, this.extensionUri, this.metadataIcons.getOrCompute));
	private dirty = new Map<string, IssueTreeFileKey>();
	private notifications = new Set<ChangedNode>();

	constructor(private readonly service: Results | undefined, private readonly extensionUri: vscode.Uri,
		private mode: Grouping, private visible = true) {
		this.readDescriptors();
		this.reset();
		if (service?.onStoreAvailability) {
			this.subscriptions.push(service.onStoreAvailability(() => {
				if (!this.visible) { return; }
				this.reset();
				this.changed.fire(undefined);
			}));
		}
		if (service) {
			this.subscriptions.push(service.onDidChangeIssues(({ issueBuckets }) => {
				if (!this.visible || !issueBuckets.length) { return; }
				for (const bucket of issueBuckets) {
					const key = { grouping: this.mode, groupKey: bucket[this.mode], ruleId: bucket.ruleId,
						projectKey: bucket.projectKey, uri: bucket.uri };
					const id = fileId(key);
					this.dirty.set(id, key);
					this.updating.delete(id);
				}
				this.schedule();
			}), service.onDidChangeRules(({ ruleIds }) => {
				this.readDescriptors();
				if (!this.visible) { return; }
				const changed = new Set(ruleIds);
				for (const [group, rules] of this.rules.entries()) {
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

	private reset(): void {
		this.clearCaches();
		this.summary = { total: 0, groups: GROUPS[this.mode].map(key => ({ key, count: 0, rules: [] })) };
		this.groups = this.summary.groups.map(({ key, count }) => ({
			kind: 'group', id: JSON.stringify(['group', this.mode, key]), key, count,
		}));
		if (this.visible) {
			this.synchronize();
			this.notifications.clear(); // The initial synchronous snapshot is exposed by the root refresh.
		}
	}

	private clearCaches(): void {
		clearTimeout(this.timer);
		this.timer = undefined;
		this.dirty.clear();
		this.notifications.clear();
		this.rules.clear();
		if (this.request) { this.request.keys = undefined; }
		this.request = undefined;
		this.needsSummary = true;
		if (this.send) { clearImmediate(this.send); this.send = undefined; }
		this.files.clear();
		this.loadedFiles.clear();
		this.updating.clear();
		this.leaves.clear();
		this.items.clear();
		this.classifyFile = createIssueFileClassifier();
		this.metadataIcons.clear();
	}

	private schedule(): void {
		this.timer ??= setTimeout(() => {
			this.timer = undefined;
			this.synchronize();
			this.deliver();
		}, 100);
	}

	/** A late answer belongs to the window which started its read, not to a newer debounce. */
	private deliverWhenReady(window: NodeJS.Timeout | undefined): void {
		if (!this.notifications.size || (window && window === this.timer)) { return; }
		this.send ??= setImmediate(() => { this.send = undefined; this.deliver(); });
	}

	private deliver(): void {
		if (!this.notifications.size) { return; }
		const pending = this.notifications;
		this.notifications = new Set();
		const nodes: ChangedNode[] = [];
		for (const node of pending) {
			if (!this.isCurrent(node)) { continue; }
			let parent = treeParent(node);
			while (parent && !pending.has(parent)) { parent = treeParent(parent); }
			if (!parent) { nodes.push(node); }
		}
		if (nodes.length) { this.changed.fire(nodes); }
	}

	private isCurrent(node: ChangedNode): boolean {
		if (node.kind === 'group') { return this.groups.includes(node); }
		const rule = node.kind === 'rule' ? node : node.kind === 'file' ? node.rule : node.parent;
		if (!rule.count || !this.groups.includes(rule.parent)) { return false; }
		return node.kind === 'rule' || !!(this.loadedFiles.get(rule) ?? this.files.peek(rule))?.owns(node);
	}

	private makeRule(parent: GroupNode, ruleId: string, count: number): RuleNode {
		return { kind: 'rule', id: JSON.stringify(['rule', this.mode, parent.key, ruleId]), grouping: this.mode,
			groupKey: parent.key, ruleId, rule: this.descriptors.get(ruleId), parent, count };
	}

	private setCount(node: GroupNode | RuleNode, count: number): void {
		if (node.count === count) { return; }
		node.count = count;
		this.refresh(node);
	}

	private refresh(node: ChangedNode): void {
		this.items.delete(node);
		this.notifications.add(node);
	}

	private synchronize(): void {
		if (!this.dirty.size && (!this.needsSummary || this.request)) { return; }
		if (!this.service || this.service.storeAvailable === false) { return; }
		const window = this.timer;
		let keys: Map<string, IssueTreeFileKey> | undefined;
		if (this.request?.keys) {
			// A superseded promise must not retain the batch after its successor completes.
			keys = this.request.keys;
			this.request.keys = undefined;
			for (const [id, key] of this.dirty) { keys.set(id, key); }
			this.dirty.clear();
		} else if (this.dirty.size) {
			keys = this.dirty;
			this.dirty = new Map();
		}
		const value = this.service.getIssueTreeSummary(this.mode);
		this.request = undefined;
		this.needsSummary = false;
		if (!(value instanceof Promise)) { this.applySummary(value, keys, window); return; }
		const request = this.request = { keys };
		void value.then(summary => {
			if (this.request !== request) { return; }
			this.request = undefined;
			this.applySummary(summary, request.keys, window);
			this.deliverWhenReady(window);
		}, () => {
			if (this.request !== request) { return; }
			this.request = undefined;
			this.needsSummary = true;
			if (!request.keys) { return; }
			for (const [id, key] of this.dirty) { request.keys.set(id, key); }
			this.dirty = request.keys;
		});
	}

	private applySummary(summary: IssueTreeSummary, keys: Map<string, IssueTreeFileKey> | undefined, window: NodeJS.Timeout | undefined): void {
		this.summary = summary;
		for (const [index, entry] of this.summary.groups.entries()) {
			const group = this.groups[index];
			this.setCount(group, entry.count);
			const rules = this.rules.peek(group);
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
				this.loadedFiles.delete(removed);
				rules.splice(rules.indexOf(removed), 1);
				membershipChanged = true;
			}
			if (membershipChanged) {
				rules.sort(ruleOrder);
				this.notifications.add(group);
			}
		}
		if (!keys) { return; }
		for (const [id, key] of keys) {
			if (this.dirty.has(id)) { continue; }
			const group = this.groups.find(node => node.key === key.groupKey);
			const rule = group && this.rules.peek(group)?.find(node => node.ruleId === key.ruleId);
			if (!rule) { continue; }
			const files = this.loadedFiles.get(rule) ?? this.files.peek(rule);
			if (!files) { continue; }
			if (this.service?.onStoreAvailability && !this.loadedFiles.has(rule)) {
				this.files.delete(rule);
				this.refresh(rule);
				continue;
			}
			this.updateFile(rule, files, id, key, window);
		}
	}

	private updateFile(rule: RuleNode, files: IssueTreeRuleFiles, id: string, key: IssueTreeFileKey, window: NodeJS.Timeout | undefined): void {
		const file = this.service!.getIssueTreeFile(key, true);
		if (!(file instanceof Promise)) { this.applyFile(files, id, file); return; }
		const request = { owner: files };
		this.updating.set(id, request);
		const finish = () => {
			if (this.updating.get(id) !== request) { return false; }
			this.updating.delete(id);
			return this.loadedFiles.get(rule) === files;
		};
		void file.then(value => {
			if (!finish()) { return; }
			this.applyFile(files, id, value);
			this.deliverWhenReady(window);
		}, () => { if (finish()) { this.dirty.set(id, key); } });
	}

	private filePending(file: FileNode): boolean {
		const update = this.updating.get(file.id);
		return this.dirty.has(file.id) || !!this.request?.keys?.has(file.id) ||
			(!!update && this.loadedFiles.get(file.rule) === update.owner);
	}

	private applyFile(files: IssueTreeRuleFiles, id: string, file?: IssueTreeFileSummary): void {
		const previous = files.files.get(id);
		const sameContext = previous && file && sameFileContext(previous.context, file.context);
		const metadata = sameContext ? previous.metadata : file && this.classifyFile(file.uri, file.context);
		if (previous) { this.releaseLeaves(previous); }
		if (previous && file && (sameContext || isDeepStrictEqual(previous.metadata, metadata))) {
			if (previous.count !== file.count || !sameContext) {
				this.items.delete(previous);
			}
			const changedOwner = files.update(previous, file);
			if (changedOwner) { this.refresh(changedOwner); }
			const owner = previous.owner;
			this.notifications.add(owner?.descriptionFile === previous ? owner : previous);
			return;
		}
		if (previous) {
			this.changeMembership(files, previous, false);
			this.items.delete(previous);
		}
		if (file) {
			this.changeMembership(files, files.createFile(file, metadata), true);
		}
	}

	private changeMembership(files: IssueTreeRuleFiles, file: FileNode, present: boolean): void {
		const { parent, before, after } = files.change(file, present);
		if (before) { this.items.delete(before); }
		if (after) { this.items.delete(after); }
		this.refresh(parent);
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
		if (node.kind === 'rule' || node.kind === 'group') {
			for (const rule of node.kind === 'rule' ? [node] : this.rules.peek(node) ?? []) {
				this.files.delete(rule);
				this.loadedFiles.delete(rule);
			}
		}
		for (const [file] of this.leaves.entries()) {
			if (file.owner === node || file.rule === node || file.rule.parent === node) { this.releaseLeaves(file); }
		}
	}

	private releaseLeaves(file: FileNode): void {
		for (const leaf of this.leaves.peek(file) ?? []) { this.items.delete(leaf); }
		this.leaves.delete(file);
	}

	getChildren(node?: IssuesTreeNode): IssuesTreeNode[] {
		if (!this.visible || node?.kind === 'issue') { return []; }
		if (node?.kind !== 'file' || this.dirty.has(node.id) || this.needsSummary) { this.synchronize(); }
		if (!node) { return this.groups; }
		const group = node.kind === 'group' ? node : node.kind === 'rule' ? node.parent :
			(node.kind === 'file' ? node.rule : node.parent).parent;
		if (!this.groups.includes(group) || !node.count) { return []; }
		switch (node.kind) {
			case 'group':
				return this.rules.getOrCompute(node);
			case 'rule':
				return (this.loadedFiles.get(node) ?? this.files.getOrCompute(node)).children;
			case 'object':
				if (!node.parent.count || objectDisplayNode(node) !== node || (this.service?.onStoreAvailability &&
					!this.loadedFiles.get(node.parent)?.owns(node))) { return []; }
				return node.descriptionFile && !this.filePending(node.descriptionFile)
					? [...node.modules, ...this.leaves.getOrCompute(node.descriptionFile)] : node.modules;
			case 'file':
				return node.rule.count && !this.filePending(node) && (!this.service?.onStoreAvailability ||
					this.loadedFiles.get(node.rule)?.files.get(node.id) === node) ? this.leaves.getOrCompute(node) : [];
		}
	}

	getTreeItem(node: IssuesTreeNode): vscode.TreeItem {
		return this.items.getOrCompute(node);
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
