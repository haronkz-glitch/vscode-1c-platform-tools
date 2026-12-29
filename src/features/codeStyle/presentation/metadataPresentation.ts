import * as vscode from 'vscode';
import { logger } from '../../../shared/logger';
import { isAdopted } from '../sources/metadata/isAdopted';
import type { MetadataLeafTreeItem, MetadataObjectNodeTreeItem, MetadataObjectSectionTreeItem } from '../../metadata/metadataTreeView';
import { formatOfFile } from '../../../shared/objectPaths';
import { deepestProject, onDidChangeProjects, projectsSnapshot } from '../../../shared/workspaceProjects';
import { createCache, createWeakCache } from '../cache/cache';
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
const projectKeys = createWeakCache((snapshot: ReturnType<typeof projectsSnapshot>) => {
	const roots = codeStyleProjectRoots(snapshot);
	return createCache((root: string) => {
		const project = deepestProject(roots, root);
		return project && projectKeyOf(project.root);
	});
});

function projectKeyForMetadataSource(root: string): string | undefined {
	return projectKeys.getOrCompute(projectsSnapshot()).getOrCompute(root);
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

const ready = new vscode.EventEmitter<PresentationTarget>();
interface SliceEntry {
	value: MetadataPresentation;
	/** Undefined after completion; true while a property view is waiting. */
	waitingForProperties?: boolean;
}
type PresentationRead = MetadataPresentation | SliceEntry;
let cache = new WeakMap<PresentationTarget, SliceEntry>();
const visible = new Map<string, Set<WeakRef<PresentationTarget>>>();
let lastProjects: WeakRef<ReturnType<typeof projectsSnapshot>> | undefined;

function reset() { cache = new WeakMap(); visible.clear(); }
function invalidate(uri: string, projects?: readonly string[], keepPropertyReads = false) {
	const targets = visible.get(uri);
	if (!targets) { return; }
	for (const ref of targets) {
		const target = ref.deref();
		if (target && projects && !projects.includes(currentMetadataPresentationTarget(target).projectKey)) { continue; }
		if (target && keepPropertyReads && cache.get(target)?.waitingForProperties) { continue; }
		if (target) { cache.delete(target); }
		targets.delete(ref);
	}
	if (!targets.size) { visible.delete(uri); }
}

type Service = NonNullable<ReturnType<typeof getCodeStyleService>>;
let owner: WeakRef<Service> | undefined;
function track(service: Service) {
	if (owner?.deref() === service) { return; }
	owner = new WeakRef(service);
	lastProjects = undefined;
	reset();
	service.onDidChangeIssues(event => {
		for (const uri of event.uris) { invalidate(uri, event.projectKeys); }
	});
	service.onDidChangeRules(reset);
	service.onStoreAvailability?.(reset);
}

function readMetadataPresentation(target: PresentationTarget, properties = false): PresentationRead {
	const service = getCodeStyleService();
	if (!service || !service.storeAvailable || target.objectType && !service.mayCheckMetadataObject(target.objectType)) { return neutral; }
	track(service);
	const existing = cache.get(target);
	if (existing) {
		if (properties && existing.waitingForProperties !== undefined) { existing.waitingForProperties = true; }
		return existing;
	}
	const current = currentMetadataPresentationTarget(target);
	const result = service.metadataSlice(current);
	const render = ({ pairStates, issues, target: descriptor }: Awaited<typeof result>) => {
		const [owner] = pairStates;
		if (!owner) { return neutral; }
		const rules = service.applicableMetadataRules(owner, descriptor);
		const status = aggregateMetadataStatus(rules.map(rule => rule.id), pairStates, issues);
		return { ...status, showSuccessBadge: rules.some(rule => rule.showSuccessBadge) };
	};
	if (!(result instanceof Promise)) { return render(result); }
	const entry: SliceEntry = { value: neutral, waitingForProperties: properties };
	cache.set(target, entry);
	let targets = visible.get(target.uri);
	if (!targets) { visible.set(target.uri, targets = new Set()); }
	const ref = new WeakRef(target);
	targets.add(ref);
	const forget = () => {
		if (cache.get(target) !== entry) { return; }
		cache.delete(target);
		targets.delete(ref);
		if (!targets.size && visible.get(target.uri) === targets) { visible.delete(target.uri); }
	};
	void result.then(value => {
		if (cache.get(target) !== entry) { return; }
		if (getCodeStyleService() !== service || !service.storeAvailable ||
			currentMetadataPresentationTarget(target).targetKey !== current.targetKey) {
			forget();
			return;
		}
		entry.value = render(value);
		entry.waitingForProperties = undefined;
		ready.fire(target);
	}).catch(error => {
		forget();
		logger.warn(`Не удалось получить результат Code Style: ${String(error)}`);
	});
	return entry;
}

function presentationValue(read: PresentationRead): MetadataPresentation {
	return 'value' in read ? read.value : read;
}

export function metadataPresentation(target: PresentationTarget): MetadataPresentation {
	return presentationValue(readMetadataPresentation(target));
}

/** A webview may still show an earlier save while its file watcher is re-reading the DTO. */
export function savedPropertyDiagnostics(target: PresentationTarget, displayedVersion?: string): PropertyDiagnostics {
	const result = presentationValue(readMetadataPresentation(target, true));
	return displayedVersion && result.sourceVersion === displayedVersion ? result.fields : {};
}

export function affectsPropertyDiagnostics(target: PresentationTarget, uris?: ReadonlySet<string>, projects?: readonly string[],
	readyTarget?: PresentationTarget): boolean {
	return (!readyTarget || readyTarget === target) &&
		(!uris || (uris.has(target.uri) && projects?.includes(currentMetadataPresentationTarget(target).projectKey) === true));
}

export function onMetadataPresentationChange(listener: (uris?: ReadonlySet<string>, projects?: readonly string[],
	readyTarget?: PresentationTarget) => void): vscode.Disposable {
	const service = getCodeStyleService();
	if (!service) { return new vscode.Disposable(() => undefined); }
	track(service);
	const notify = () => listener();
	return vscode.Disposable.from(
		ready.event(target => listener(new Set([target.uri]), [currentMetadataPresentationTarget(target).projectKey], target)),
		...(service.onStoreAvailability ? [service.onStoreAvailability(notify)] : []),
		service.onDidChangeIssues(event => listener(new Set(event.uris), event.projectKeys)),
		service.onDidChangeRules(notify),
		onDidChangeProjects(() => {
			const snapshot = projectsSnapshot();
			if (lastProjects?.deref() !== snapshot) {
				lastProjects = new WeakRef(snapshot);
				reset();
			}
			listener();
		}),
	);
}

type TreeItem = MetadataLeafTreeItem | MetadataObjectNodeTreeItem | MetadataObjectSectionTreeItem;

export class MetadataTreePresentation {
	private readonly icons: MetadataBadgeCache;
	private readonly rendered = new Map<string, Set<TreeItem>>();
	private cache = new WeakMap<PresentationTarget, PresentationRead>();

	constructor(context: vscode.ExtensionContext, refresh: (item: TreeItem) => void) {
		this.icons = new MetadataBadgeCache(context.globalStorageUri);
		context.subscriptions.push(onMetadataPresentationChange((uris, projects, readyTarget) => {
			for (const uri of uris ?? this.rendered.keys()) {
				for (const item of this.rendered.get(uri) ?? []) {
					const target = ('owner' in item ? item.owner : item).presentationTarget;
					if (target && (!readyTarget || readyTarget === target) &&
						(!projects || projects.includes(currentMetadataPresentationTarget(target).projectKey))) {
						this.cache.delete(target);
						refresh(item);
					}
				}
			}
		}));
	}

	clearRenderedItems(): void {
		for (const uri of this.rendered.keys()) { invalidate(uri, undefined, true); }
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
		let read = this.cache.get(target);
		if (!read || ('value' in read && cache.get(target) !== read)) {
			read = readMetadataPresentation(target);
			this.cache.set(target, read);
		}
		const status = presentationValue(read);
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
