import type { FileVersion, InventorySlice, ListProjection } from '../../contracts/inputs';
import * as path from 'node:path';
import type * as vscode from 'vscode';
import { isMetadataObjectType } from '../project/metadataObjectTypes';
import { queryTableObjectKind } from './queries/queryObjectKinds';
import { createWeakCache } from '../../cache/cache';
import { createHostCache } from '../../cache/hostCache';
import { freezeSnapshot, SourceDataError } from '../../core/sourceVersion';
import { compareText } from '../../core/stableIdentity';
import type { MetadataObjectIdentity, MetadataObjectRef, ProjectRef, SourceRef, TargetDescriptor } from '../../contracts/targets';
import type { MetadataObjectListResult } from '../../contracts/metadata';
import type { MetadataSourceProvider } from './metadataSource';
import { bslSource } from '../project/sourceOwnership';
import { sourceInputs, stale, type Survey } from '../freshness/inputs';
import { filePath, fileUri, sameFile } from '../project/sourcePaths';
import { checkCancellation } from '../../core/sourceError';

type Token = vscode.CancellationToken;
export type Item = { target: TargetDescriptor; object: MetadataObjectIdentity };
export type Index = { byKey: Map<string, Item>; byName: Map<string, Item | undefined> };
export type Inventory = Index & {
	root?: Item;
	survey?: Survey;
	revision?: number;
	complete: boolean;
	objectsComplete: boolean;
	lists: Map<string, { result: MetadataObjectListResult; projection?: ListProjection }>;
};

export { stale };

export function completeForKind(kind: string, objectsComplete: boolean, inventoryComplete: boolean): boolean {
	return objectsComplete && (kind !== 'DefinedType' || inventoryComplete);
}

export function metadataSource(project: ProjectRef, target: TargetDescriptor, paths = sourceInputs(project).paths): SourceRef | undefined {
	const accepted = sourceInputs(project).descriptors.get(target);
	if (accepted) {
		const source = accepted.source;
		return source?.kind === 'configuration' || source?.kind === 'extension' ? source : undefined;
	}
	const file = filePath(target.uri);
	const candidate = file && paths.resolve(file);
	const source = candidate && !candidate.excluded && candidate.source;
	if (!source || !target.metadata || target.metadata.schemaSupported === false || !sameFile(file, target.metadata.objectFile) ||
		target.sourceKind !== 'metadata' || target.projectKey !== project.key || source.key !== target.sourceKey ||
		!sameFile(source.entry, target.metadata.configurationFile) || (source.kind !== 'configuration' && source.kind !== 'extension')) {
		return undefined;
	}
	return source;
}

export function resolve(index: Index, ref: MetadataObjectRef): Item | undefined {
	if (typeof ref === 'string') { return index.byName.get(ref.toLowerCase()); }
	const item = ref && index.byKey.get(ref.targetKey);
	return item && item.object.sourceKey === ref.sourceKey ? item : undefined;
}

export function candidateIdentity({ object, target }: Item): string {
	return JSON.stringify([object.sourceKey, object.targetKey, object.fullName, object.uri, object.displayName,
		target.objectBelonging, target.format, target.metadata?.schemaVersion, target.metadata?.schemaSupported]);
}

export function observeLookup(reader: FileVersion, source: SourceRef, index: Inventory, ref: MetadataObjectRef): void {
	if (!reader.observe) { return; }
	const item = resolve(index, ref);
	const name = (typeof ref === 'string' ? ref : item?.object.fullName)?.toLowerCase();
	reader.observe(fileUri(source.entry), { reason: 'lookup', local: true, name,
		key: typeof ref === 'string' ? undefined : ref.targetKey, candidates: item ? [candidateIdentity(item)] : [],
		complete: index.objectsComplete && !(name && index.byName.has(name) && !item) });
}

export function order(a: MetadataObjectIdentity, b: MetadataObjectIdentity): number {
	return compareText(a.fullName, b.fullName) || compareText(a.targetKey, b.targetKey);
}

export function topLevel(source: SourceRef, target: TargetDescriptor): boolean {
	const segments = path.relative(source.root, target.metadata!.objectFile).split(path.sep);
	return segments.length === (source.format === 'edt' ? 3 : 2);
}

export function addItem(index: Index, item: Item): void {
	const { targetKey, fullName } = item.object;
	if (index.byKey.has(targetKey)) { return; }
	index.byKey.set(targetKey, item);
	const name = fullName.toLowerCase();
	index.byName.set(name, index.byName.has(name) ? undefined : item);
}

export class MetadataInventory {
	private readonly sources = createWeakCache((_: ProjectRef) => createHostCache<string, Inventory>());

	constructor(private readonly provider: MetadataSourceProvider, private readonly revision: (projectKey: string) => number) {}

	async list(project: ProjectRef, target: TargetDescriptor, kind: string, fileVersion: FileVersion, token: Token): Promise<MetadataObjectListResult> {
		const source = target.sourceKind === 'metadata' ? metadataSource(project, target) : bslSource(project, target);
		if (!source) { return { status: 'skipped', reason: 'Источник метаданных недоступен.' }; }
		if (source.kind !== 'configuration' && source.kind !== 'extension') {
			return { status: 'skipped', reason: 'У источника нет локального состава метаданных.' };
		}
		const local = await this.local(project, source, fileVersion, token);
		const result = this.projectList(local, source, kind, token);
		fileVersion.observe?.(fileUri(source.entry), { reason: 'kind', local: true, kind }, local.lists.get(kind)?.projection);
		return result;
	}

	projectList(local: Inventory, source: SourceRef, kind: string, token: Token): MetadataObjectListResult {
		const cached = local.lists.get(kind);
		if (cached) { return cached.result; }
		const objects: MetadataObjectIdentity[] = [];
		for (const { object, target } of local.byKey.values()) {
			checkCancellation(token);
			if (object.kind === kind && topLevel(source, target)) { objects.push(object); }
		}
		if (!objects.length && !isMetadataObjectType(kind)) {
			return { status: 'skipped', reason: 'Неизвестный вид метаданных.' };
		}
		objects.sort(order);
		const result: MetadataObjectListResult = completeForKind(kind, local.objectsComplete, local.complete) ? { status: 'ready', objects, complete: true } :
			{ status: 'ready', objects, complete: false, incomplete: { key: 'metadata-inventory', reason: 'Не подтверждён состав источника.' } };
		freezeSnapshot(result);
		const projection = result.complete && local.root && objects.every(object => local.byName.get(object.fullName.toLowerCase()))
			? Object.freeze({ uri: fileUri(source.entry), sourceKey: source.key, kind, schema: local.root.target.metadata?.schemaVersion, objects,
				ownership: Object.freeze(objects.map(object => local.byKey.get(object.targetKey)?.target.objectBelonging)) })
			: undefined;
		local.lists.set(kind, { result, projection });
		return result;
	}

	async slice(project: ProjectRef, source: SourceRef, revision: number, token: Token, known?: string): Promise<InventorySlice> {
		const local = await this.get(project, source, known, revision, token);
		const version = local.root?.target.metadata?.configurationVersion;
		if (!version) { throw new SourceDataError('sourceReadFailed', 'Нет версии корня источника.'); }
		return {
			version, complete: local.complete,
			list: kind => {
				this.projectList(local, source, kind, token);
				return local.lists.get(kind)?.projection;
			},
			lookup: (name, key) => {
				const item = name ? local.byName.get(name) : key ? local.byKey.get(key) : undefined;
				if (item) { return [candidateIdentity(item)]; }
				if (!name || !local.byName.has(name)) { return []; }
				return [...local.byKey.values()].filter(item => item.object.fullName.toLowerCase() === name).map(candidateIdentity);
			},
		};
	}

	async resolveRole(project: ProjectRef, target: TargetDescriptor, ref: MetadataObjectRef, fileVersion: FileVersion,
		token: Token): Promise<TargetDescriptor | undefined> {
		const source = metadataSource(project, target);
		if (!source) { return undefined; }
		const local = await this.local(project, source, fileVersion, token);
		observeLookup(fileVersion, source, local, ref);
		const item = resolve(local, ref);
		return item?.object.kind === 'Role' ? item.target : undefined;
	}

	private async local(project: ProjectRef, source: SourceRef, fileVersion: FileVersion, token: Token): Promise<Inventory> {
		checkCancellation(token);
		const revision = this.revision(project.key);
		const local = await this.get(project, source, undefined, revision, token);
		const version = await fileVersion(fileUri(source.entry), { reason: 'version' });
		if (local.root && local.root.target.metadata?.configurationVersion !== version) { stale(); }
		return local;
	}

	async get(project: ProjectRef, source: SourceRef, version: string | undefined, revision: number, token: Token): Promise<Inventory> {
		const cache = this.sources.getOrCompute(project);
		const inputs = sourceInputs(project);
		const removed = inputs.removedAt(source.key);
		const stamp = revision + ':' + inputs.run + ':' + removed;
		if (revision !== this.revision(project.key)) { stale(); }
		const result = await cache.getOrCompute(source.key, stamp, token, async token => {
			const inventory = await this.provider.sourceInventory(project, source.key, version, revision, token);
			checkCancellation(token);
			if (inventory.errors.some(error => error.code === 'sourceInventoryChanged')) { stale(); }
			const failure = inventory.errors.find(error => error.code !== 'metadataSchemaUnsupported' &&
				error.code !== 'metadataRootNotEnumerated' && error.code !== 'metadataTypeDefinitionMissing');
			if (failure) { throw new SourceDataError('sourceReadFailed', failure.message); }
			const index: Inventory = { revision, byKey: new Map(), byName: new Map(), complete: inventory.complete, lists: new Map(),
				objectsComplete: inventory.complete || inventory.errors.length > 0 &&
					inventory.errors.every(error => error.code === 'metadataTypeDefinitionMissing') };
			index.survey = inventory.surveys?.get(source.key);
			if (index.survey && index.survey !== inputs.survey(source)) { stale(); }
			for (const target of inventory.targets) {
				checkCancellation(token);
				const { sourceKey, targetKey, objectType: kind, name, uri } = target;
				if (sourceKey !== source.key) { continue; }
				if (!kind || !name || !target.metadata) {
					index.complete = index.objectsComplete = false;
					continue;
				}
				if (version && target.metadata.configurationVersion !== version) { stale(); }
				const fullName = kind + '.' + name;
				const displayName = (queryTableObjectKind(kind)?.ru ?? kind) + '.' + name;
				const item = { target, object: { sourceKey, targetKey, kind, name, fullName, displayName, uri } };
				if (target.isSourceRoot) { index.root = item; }
				else { addItem(index, item); }
			}
			if (!index.root) { index.complete = index.objectsComplete = false; }
			return index;
		}, value => value.complete);
		checkCancellation(token);
		if (removed !== inputs.removedAt(source.key) || revision !== this.revision(project.key) || version && result.root && result.root.target.metadata?.configurationVersion !== version) { stale(); }
		return result;
	}
}
