import * as vscode from 'vscode';
import { logger } from '../../../shared/logger';
import { isAdopted } from '../../metadata/objectBelonging';
import type { MetadataLeafTreeItem, MetadataObjectNodeTreeItem, MetadataObjectSectionTreeItem } from '../../metadata/metadataTreeView';
import { formatOfFile } from '../../../shared/objectPaths';
import { deepestProject, onDidChangeProjects, projectsSnapshot } from '../../../shared/workspaceProjects';
import { canonicalFileUri, projectKeyOf, sourceKeyOf, targetKeyOf } from '../core/identity';
import { isStoredFieldCollection, storedFieldCollection, storedFieldTypeKey, tabularSectionPath } from '../core/metadata/metadataPropertyKeys';
import type { SourceRef } from '../contracts/targets';
import { getCodeStyleService } from '../registerCodeStyleFeature';
import { codeStyleProjectRoots } from '../sources/project/projectSource';
import { MetadataBadgeCache } from './metadataBadge';
import { aggregateMetadataStatus, neutral, subtreeStatus, type MetadataPresentation, type PropertyDiagnostics } from './metadataStatus';

export type { PropertyDiagnostic, PropertyDiagnostics } from './metadataStatus';

export interface PresentationTarget {
	readonly objectType?: string;
	readonly projectKey: string;
	readonly sourceKey: string;
	readonly targetKey: string;
	readonly uri: string;
}

type MetadataSource = Pick<SourceRef, 'root' | 'kind' | 'format'>;
const targetSources = new WeakMap<PresentationTarget, MetadataSource>();

function projectKeyForMetadataSource(root: string): string | undefined {
	const project = deepestProject(codeStyleProjectRoots(projectsSnapshot()), root);
	return project && projectKeyOf(project.root);
}

export function withMetadataSource<T extends PresentationTarget>(owner: PresentationTarget, target: T): T {
	const source = targetSources.get(owner);
	if (source) { targetSources.set(target, source); }
	return target;
}

export function currentMetadataPresentationTarget(target: PresentationTarget): PresentationTarget {
	const source = targetSources.get(target);
	const projectKey = source && projectKeyForMetadataSource(source.root);
	if (!source || !projectKey || projectKey === target.projectKey) { return target; }
	const sourceKey = sourceKeyOf({ key: projectKey }, source);
	const targetKey = targetKeyOf({ key: sourceKey }, 'metadata', vscode.Uri.parse(target.uri).fsPath);
	return { ...target, projectKey, sourceKey, targetKey };
}

export function metadataPresentationTarget(projectRoot: string, uri: vscode.Uri | undefined,
	objectType: string, belonging: string | undefined, sourceKind: string, sourceRoot?: string): PresentationTarget | undefined {
	if (!uri || !sourceRoot || isAdopted(belonging) || !getCodeStyleService()) { return undefined; }
	const kind = sourceKind === 'main' ? 'configuration' : sourceKind;
	if (kind !== 'configuration' && kind !== 'extension') { return undefined; }
	const projectKey = projectKeyForMetadataSource(sourceRoot) ?? projectKeyOf(projectRoot);
	const source = { kind, format: formatOfFile(uri.fsPath), root: sourceRoot } satisfies MetadataSource;
	const sourceKey = sourceKeyOf({ key: projectKey }, source);
	const target = { projectKey, sourceKey, objectType, targetKey: targetKeyOf({ key: sourceKey }, 'metadata', uri.fsPath),
		uri: canonicalFileUri(uri.toString()) };
	targetSources.set(target, source);
	return target;
}

export function metadataPresentation(target: PresentationTarget): MetadataPresentation {
	const service = getCodeStyleService();
	if (!service) { return neutral; }
	try {
		if (target.objectType && !service.mayCheckMetadataObject(target.objectType)) { return neutral; }
		const { pairStates, issues } = service.getIssues({ ...currentMetadataPresentationTarget(target), status: 'current' }, { includeScans: false });
		const pairs = pairStates.filter(pair => pair.uri === target.uri);
		const [owner] = pairs;
		if (!owner) { return neutral; }
		const rules = service.applicableMetadataRules(owner);
		const status = aggregateMetadataStatus(rules.map(rule => rule.id), pairs, issues);
		return { ...status, showSuccessBadge: rules.some(rule => rule.showSuccessBadge) };
	} catch (error) {
		logger.warn(`Не удалось получить результат Code Style: ${String(error)}`);
		return neutral;
	}
}

/** A webview may still show an earlier save while its file watcher is re-reading the DTO. */
export function savedPropertyDiagnostics(target: PresentationTarget, displayedVersion?: string): PropertyDiagnostics {
	const result = metadataPresentation(target);
	return displayedVersion && result.sourceVersion === displayedVersion ? result.fields : {};
}

export function affectsPropertyDiagnostics(target: PresentationTarget, uris?: ReadonlySet<string>, projects?: readonly string[]): boolean {
	return !uris || (uris.has(target.uri) && projects?.includes(currentMetadataPresentationTarget(target).projectKey) === true);
}

export function onMetadataPresentationChange(listener: (uris?: ReadonlySet<string>, projects?: readonly string[]) => void): vscode.Disposable {
	const service = getCodeStyleService();
	if (!service) { return new vscode.Disposable(() => undefined); }
	return vscode.Disposable.from(
		service.onDidChangeIssues(event => listener(new Set(event.uris), event.projectKeys)),
		service.onDidChangeRules(() => listener()),
		onDidChangeProjects(() => listener()),
	);
}

type TreeItem = MetadataLeafTreeItem | MetadataObjectNodeTreeItem | MetadataObjectSectionTreeItem;

export class MetadataTreePresentation {
	private readonly icons: MetadataBadgeCache;
	private readonly rendered = new Map<string, Set<TreeItem>>();
	private cache = new WeakMap<PresentationTarget, MetadataPresentation>();

	constructor(context: vscode.ExtensionContext, refresh: (item: TreeItem) => void) {
		this.icons = new MetadataBadgeCache(context.globalStorageUri);
		context.subscriptions.push(onMetadataPresentationChange((uris, projects) => {
			for (const uri of uris ?? this.rendered.keys()) {
				for (const item of this.rendered.get(uri) ?? []) {
					const target = ('owner' in item ? item.owner : item).presentationTarget;
					if (target && (!projects || projects.includes(currentMetadataPresentationTarget(target).projectKey))) {
						this.cache.delete(target);
						refresh(item);
					}
				}
			}
		}));
	}

	clearRenderedItems(): void {
		this.rendered.clear();
		this.cache = new WeakMap();
	}

	decorate(item: TreeItem): vscode.TreeItem {
		const owner = 'owner' in item ? item.owner : item;
		const target = owner.presentationTarget;
		if (!target) { return item; }
		const collection = 'nodeKind' in item ? storedFieldCollection(item.nodeKind) : undefined;
		if ('nodeKind' in item && !collection && item.nodeKind !== 'tabularSection') { return item; }
		if ('sectionKind' in item && !isStoredFieldCollection(item.sectionKind) && item.sectionKind !== 'tabularSections') { return item; }
		let items = this.rendered.get(target.uri);
		if (!items) {
			items = new Set();
			this.rendered.set(target.uri, items);
		}
		items.add(item);
		let status = this.cache.get(target);
		if (!status) {
			status = metadataPresentation(target);
			this.cache.set(target, status);
		}
		let diagnostic: Pick<MetadataPresentation, 'state' | 'tooltip'> = status;
		if ('sectionKind' in item) {
			diagnostic = subtreeStatus(status, item.sectionKind);
		} else if ('nodeKind' in item) {
			if (item.nodeKind === 'tabularSection') {
				diagnostic = subtreeStatus(status, tabularSectionPath(item.name));
			} else if (collection) {
				diagnostic = status.fields[storedFieldTypeKey(collection, item.name, item.tabularSectionName)] ?? neutral;
			}
		}
		if (diagnostic.state === 'neutral' || (diagnostic.state === 'valid' && ('owner' in item || !status.showSuccessBadge))) { return item; }
		const icon = item.iconPath;
		const iconPath = icon && typeof icon === 'object' && 'light' in icon &&
			typeof icon.light !== 'string' && typeof icon.dark !== 'string'
			? this.icons.decorate({ light: icon.light, dark: icon.dark }, diagnostic.state) : icon;
		return Object.assign(Object.create(item) as vscode.TreeItem, {
			iconPath, tooltip: item.tooltip ? `${item.tooltip}\n${diagnostic.tooltip}` : diagnostic.tooltip,
		});
	}
}
