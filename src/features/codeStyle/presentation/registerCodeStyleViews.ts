import * as vscode from 'vscode';
import type { CodeStyleService } from '../service';
import { getCodeStyleService } from '../registerCodeStyleFeature';
import { buildIssuesTree, type Grouping, type IssuesTreeNode } from './issuesTreeModel';
import { issuesTreeItem } from './issuesTreeItem';

const groupingKey = '1c-platform-tools.codeStyle.grouping';
type Results = Pick<CodeStyleService, 'getIssues' | 'listRules' | 'onDidChangeIssues' | 'onDidChangeRules'>;

export class IssuesTreeProvider implements vscode.TreeDataProvider<IssuesTreeNode>, vscode.Disposable {
	private readonly changed = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.changed.event;
	private readonly subscriptions: vscode.Disposable[] = [];
	private timer?: NodeJS.Timeout;
	private groups: ReturnType<typeof buildIssuesTree> = [];
	total = 0;

	constructor(private readonly service: Results | undefined, private readonly extensionUri: vscode.Uri,
		private mode: Grouping) {
		const schedule = () => {
			// A scan can commit many rule/target pairs in succession. Read one snapshot for the batch.
			this.timer ??= setTimeout(() => { this.timer = undefined; this.refresh(); }, 100);
		};
		if (service) { this.subscriptions.push(service.onDidChangeIssues(schedule), service.onDidChangeRules(schedule)); }
		this.refresh();
	}

	private refresh(): void {
		const issues = this.service?.getIssues({ status: 'current' }, { includeScans: false }).issues ?? [];
		this.groups = buildIssuesTree(this.mode, issues, this.service?.listRules() ?? []);
		this.total = issues.length;
		this.changed.fire();
	}

	setGrouping(mode: Grouping): void {
		if (this.mode === mode) { return; }
		this.mode = mode;
		this.refresh();
	}

	getChildren(node?: IssuesTreeNode): IssuesTreeNode[] {
		if (!node) { return this.groups; }
		return node.kind === 'issue' ? [] : node.children;
	}

	getTreeItem(node: IssuesTreeNode): vscode.TreeItem { return issuesTreeItem(node, this.extensionUri); }

	dispose(): void {
		clearTimeout(this.timer);
		for (const subscription of this.subscriptions) { subscription.dispose(); }
		this.changed.dispose();
	}
}

export function registerCodeStyleViews(context: vscode.ExtensionContext): vscode.Disposable[] {
	const stored = context.workspaceState.get<unknown>(groupingKey);
	const mode: Grouping = stored === 'area' || stored === 'category' ? stored : 'severity';
	const provider = new IssuesTreeProvider(getCodeStyleService(), context.extensionUri, mode);
	const view = vscode.window.createTreeView('1c-platform-tools-code-style-issues', { treeDataProvider: provider });
	const updateTitle = () => { view.title = `Ошибки (${provider.total})`; };
	updateTitle();
	void vscode.commands.executeCommand('setContext', groupingKey, mode);
	const select = async (grouping: Grouping) => {
		provider.setGrouping(grouping);
		await Promise.all([
			vscode.commands.executeCommand('setContext', groupingKey, grouping),
			context.workspaceState.update(groupingKey, grouping),
		]);
	};
	return [
		provider, view, provider.onDidChangeTreeData(updateTitle),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupByCategory', () => select('category')),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupByArea', () => select('area')),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupBySeverity', () => select('severity')),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupByCategoryActive', () => select('category')),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupByAreaActive', () => select('area')),
		vscode.commands.registerCommand('1c-platform-tools.codeStyle.groupBySeverityActive', () => select('severity')),
		vscode.window.registerTreeDataProvider<vscode.TreeItem>('1c-platform-tools-code-style-settings', {
			getTreeItem: (item) => item,
			getChildren: () => [],
		}),
	];
}
