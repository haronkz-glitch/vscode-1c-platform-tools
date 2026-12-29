import { compareText } from '../core/identity';
import type { IssueTreeFileSummary } from '../core/types';
import type { IssueFileMetadata } from './issueFileMetadata';
import { fileId, objectDisplayNode, type FileNode, type ObjectNode, type RuleChild, type RuleNode } from './issuesTreeModel';

function objectOrder(a: IssueFileMetadata, b: IssueFileMetadata): number {
	return a.objectType.localeCompare(b.objectType, 'ru') || a.objectName.localeCompare(b.objectName, 'ru');
}

function childOrder(a: RuleChild, b: RuleChild): number {
	if (a.kind === 'file' && b.kind === 'file' && !a.metadata && !b.metadata) {
		return compareText(a.projectKey, b.projectKey) || compareText(a.uri, b.uri);
	}
	const first = a.kind === 'file' ? a.owner?.metadata : a.metadata;
	const second = b.kind === 'file' ? b.owner?.metadata : b.metadata;
	if (!first) { return 1; }
	if (!second) { return -1; }
	return objectOrder(first, second) || compareText(a.projectKey, b.projectKey) ||
		compareText(first.sourceKey, second.sourceKey) || compareText(first.ownerKey, second.ownerKey);
}

function moduleOrder(a: FileNode, b: FileNode): number {
	return a.metadata!.order - b.metadata!.order || a.metadata!.label.localeCompare(b.metadata!.label, 'ru') ||
		compareText(a.uri, b.uri);
}

function position<T>(nodes: T[], node: T, order: (a: T, b: T) => number): number {
	let low = 0, high = nodes.length;
	while (low < high) {
		const mid = Math.floor((low + high) / 2);
		if (order(nodes[mid], node) < 0) { low = mid + 1; } else { high = mid; }
	}
	return low;
}

function ownerMetadata(current: IssueFileMetadata, incoming: IssueFileMetadata): IssueFileMetadata {
	if (incoming.nameFromCanonicalPath && !current.nameFromCanonicalPath) {
		return { ...incoming, objectName: current.objectName, objectLabel: current.objectLabel, nameFromCanonicalPath: undefined };
	}
	return incoming;
}

export class IssueTreeRuleFiles {
	readonly files = new Map<string, FileNode>();
	readonly children: RuleChild[];
	private readonly objects = new Map<string, ObjectNode>();

	constructor(private readonly rule: RuleNode, files: IssueTreeFileSummary[],
		classifyFile: (uri: string, context: IssueTreeFileSummary['context']) => IssueFileMetadata | undefined) {
		this.children = [];
		for (const file of files) {
			const node = this.createFile(file, classifyFile(file.uri, file.context));
			const owner = this.findOrCreateOwner(node);
			this.setMembership(node, owner, true);
			if (!owner) { this.children.push(node); }
		}
		for (const owner of this.objects.values()) { this.children.push(objectDisplayNode(owner)); }
		this.children.sort(childOrder);
	}

	owns(node: RuleChild): boolean {
		return node.kind === 'file' ? this.files.get(node.id) === node :
			this.objects.get(node.id) === node && objectDisplayNode(node) === node;
	}

	createFile(file: IssueTreeFileSummary, metadata?: IssueFileMetadata): FileNode {
		return { ...file, kind: 'file', id: fileId(file), rule: this.rule, metadata };
	}

	private findOrCreateOwner(file: FileNode): ObjectNode | undefined {
		const metadata = file.metadata;
		if (!metadata) { return undefined; }
		const { grouping, groupKey, ruleId, projectKey } = file;
		const id = JSON.stringify(['object', grouping, groupKey, ruleId, projectKey, metadata.sourceKey, metadata.ownerKey]);
		let owner = this.objects.get(id);
		if (!owner) {
			owner = { kind: 'object', id, parent: this.rule, projectKey, metadata, modules: [], count: 0 };
			this.objects.set(id, owner);
		}
		return owner;
	}

	private setMembership(file: FileNode, owner: ObjectNode | undefined, present: boolean): void {
		if (present) { this.files.set(file.id, file); }
		else { this.files.delete(file.id); }
		if (!owner) { return; }
		file.owner = owner;
		owner.count += present ? file.count : -file.count;
		if (present) { owner.metadata = ownerMetadata(owner.metadata, file.metadata!); }
		if (file.metadata!.kind === 'description') {
			// The canonical owner path is the description file's path.
			owner.descriptionFile = present ? file : undefined;
		} else {
			const index = position(owner.modules, file, moduleOrder);
			if (present) { owner.modules.splice(index, 0, file); }
			else { owner.modules.splice(index, 1); }
		}
		if (!owner.count) { this.objects.delete(owner.id); }
	}

	update(file: FileNode, current: IssueTreeFileSummary): ObjectNode | undefined {
		const delta = current.count - file.count;
		const { owner } = file;
		const visibleOwner = owner && objectDisplayNode(owner) === owner;
		file.context = current.context;
		file.count = current.count;
		if (owner) { owner.count += delta; }
		return delta && visibleOwner ? owner : undefined;
	}

	change(file: FileNode, present: boolean): { parent: RuleNode | ObjectNode; before?: RuleChild; after?: RuleChild } {
		const owner = present ? this.findOrCreateOwner(file) : file.owner;
		const before = owner ? owner.count ? objectDisplayNode(owner) : undefined : present ? undefined : file;
		const index = before ? position(this.children, before, childOrder) : -1;
		const oldMetadata = owner?.metadata;
		this.setMembership(file, owner, present);
		if (!present) { file.count = 0; }
		const after = owner ? owner.count ? objectDisplayNode(owner) : undefined : present ? file : undefined;
		if (owner && before === after && oldMetadata && !objectOrder(oldMetadata, owner.metadata)) { return { parent: owner }; }
		if (before) { this.children.splice(index, 1); }
		if (after) { this.children.splice(position(this.children, after, childOrder), 0, after); }
		return { parent: this.rule, before, after };
	}
}
