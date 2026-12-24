import { formAt } from '../../forms/formPaths';
import type { FileVersion, Usage } from '../../../contracts/inputs';
import * as path from 'node:path';
import type * as vscode from 'vscode';
import { METADATA_TYPES, moduleFile, typeDirectory, type ModuleKind } from '../../../../../shared/objectPaths';
import { isAdopted } from '../isAdopted';
import { sourceInputs } from '../../freshness/inputs';
import { createWeakCache } from '../../../cache/cache';
import { createHostCache } from '../../../cache/hostCache';
import { SourceDataError } from '../../../core/sourceVersion';
import { compositionSources, bslSource } from '../../project/sourceOwnership';
import { normalizeMetadataObjectType } from '../../../../metadata/metadataObjectSectionProfiles';
import { queryTableObjectKind } from '../queries/queryObjectKinds';
import type { MetadataSourceProvider } from '../metadataSource';
import { filePath, fileUri, sameFile } from '../../project/sourcePaths';
import { candidateIdentity, completeForKind, metadataSource, order, resolve, stale, topLevel, type Index, type Inventory, type Item } from '../metadataInventory';
import { checkCancellation } from '../../../core/sourceError';
import type { MetadataApi, MetadataObjectListResult } from '../../../contracts/metadata';
import type {
	MetadataObjectIdentity, MetadataObjectRef, MetadataProperties, MetadataProvenance, ProjectRef, SourceRef,
	TargetDescriptor,
} from '../../../contracts/targets';
import { metadataCompositionIncomplete as incomplete } from './metadataMemberProjection';
import { composeLayers } from './metadataLayers';
import { isMetadataObjectType } from '../../project/metadataObjectTypes';

type Token = vscode.CancellationToken;
export type Relations = { inputs: import('../../freshness/inputGroups').InputGroup; searches: readonly string[]; incomingComplete: boolean; links: Map<string, MetadataObjectIdentity[]> };
export type MetadataGroup = {
	ownerStatus: 'known' | 'ambiguous' | 'missing';
	object: MetadataObjectIdentity;
	layers: { item: Item; properties: MetadataProperties; version: string }[];
	complete: boolean;
	provenance: MetadataProvenance;
};
export type Composition = Index & {
	localOnly?: boolean;
	inventories?: readonly Inventory[];
	revision: number;
	complete: boolean;
	inventoryComplete: boolean;
	documents: Item[];
	unconfirmedSources: Set<string>;
	stamp: string;
	properties: ReturnType<typeof createHostCache<string, MetadataProperties>>;
	groups: ReturnType<typeof createHostCache<string, MetadataGroup>>;
	relations: ReturnType<typeof createHostCache<string, Relations>>;
	consumers: WeakMap<object, { fileVersion: FileVersion; index: Promise<Relations> }>;
	roots: readonly SourceRef[];
	layers: ReadonlyMap<string, readonly Item[]>;
};
const unavailable = { status: 'skipped' as const, reason: 'Объект метаданных отсутствует или неоднозначен.' };
const moduleKinds: readonly ModuleKind[] = ['object', 'manager', 'recordSet', 'valueManager', 'command', 'module'];
const kindsByDirectory = new Map(METADATA_TYPES.map(kind => {
	const directory = typeDirectory(kind)!;
	return [directory.toLowerCase(), { directory, kind }];
}));
const identifier = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;

function moduleOwner(source: SourceRef, file: string): { readonly fullName: string; readonly moduleKind: ModuleKind } | undefined {
	const [directory, name] = path.relative(source.root, file).split(path.sep);
	const type = kindsByDirectory.get(directory.toLowerCase());
	if (!type || !name || !identifier.test(name)) { return undefined; }
	const moduleKind = moduleKinds.find(module => {
		const relative = moduleFile(source.format, type.kind, name, module);
		return relative && sameFile(path.join(source.root, relative), file);
	});
	const kind = queryTableObjectKind(type.kind)?.en ?? (type.directory === 'CommonModules' ?
		'CommonModule' : normalizeMetadataObjectType(type.directory));
	return moduleKind && { fullName: `${kind}.${name}`, moduleKind };
}

export function observeRoots(composition: Composition, reader: FileVersion, usage: Usage): void {
	for (const root of composition.roots) { reader.observe?.(fileUri(root.entry), usage); }
}

export function lookup(composition: Composition, reader: FileVersion, ref: MetadataObjectRef): Item | undefined {
	const item = resolve(composition, ref);
	if (reader.observe) {
		const name = (typeof ref === 'string' ? ref : item?.object.fullName)?.toLowerCase();
		const key = typeof ref === 'string' ? undefined : ref.targetKey;
		for (const root of composition.roots) {
			const layers = name && composition.layers.get(name);
			const candidates = layers ? layers.filter(layer => layer.object.sourceKey === root.key).map(candidateIdentity) : [];
			reader.observe(fileUri(root.entry), { reason: 'lookup', name, key, candidates,
				...(composition.localOnly && { local: true }), complete: composition.complete && !composition.unconfirmedSources.has(root.key) });
		}
	}
	return item;
}

export function requiresGroup(snapshot: Composition, item: Item): boolean {
	return (snapshot.layers.get(item.object.fullName.toLowerCase())?.length ?? 0) > 1 ||
		isAdopted(item.target.objectBelonging) || !item.target.objectBelonging &&
		snapshot.roots.some(root => root.kind === 'extension' && root.key === item.object.sourceKey);
}

export function confirmed(composition: Composition, item: Item): boolean {
	const ownExtensionObject = composition.roots[0].kind === 'extension' && /^(own|native)$/iu.test(item.target.objectBelonging ?? '');
	return (composition.complete || ownExtensionObject) && !composition.unconfirmedSources.has(item.object.sourceKey) &&
		resolve(composition, item.object.fullName) === item && !isAdopted(item.target.objectBelonging);
}

export class MetadataComposition {
	private readonly inventories = createWeakCache((_: ProjectRef) => createHostCache<string, Composition>());
	private readonly sessions = new WeakMap<object, {
		project: ProjectRef; target: TargetDescriptor; snapshot: Promise<Composition | undefined>;
	}>();
	constructor(private readonly metadata: MetadataSourceProvider,
		private readonly revision: (projectKey: string) => number) {}

	async identities(project:ProjectRef,target:TargetDescriptor,names:readonly string[],fileVersion:FileVersion,token:Token,consumer?:object){
		const view=await this.snapshot(project,target,fileVersion,token,consumer), values=new Map<string,'present'|'absent'|'unknown'>();
		for(const name of names){checkCancellation(token);
			const item=view && lookup(view,fileVersion,name);
			values.set(name,view && item && confirmed(view,item) && !requiresGroup(view,item) && item.object.fullName.toLowerCase()===name.toLowerCase()
				?'present':view && !item && view.complete && !view.unconfirmedSources.size?'absent':'unknown');
		}
		return values;
	}
	async list(project: ProjectRef, target: TargetDescriptor, kind: string, fileVersion: FileVersion, token: Token,
		view?: 'composed'): Promise<MetadataObjectListResult> {
		if (!view) { return this.metadata.inventory.list(project, target, kind, fileVersion, token); }
		const composition = await this.snapshot(project, target, fileVersion, token);
		if (!composition) { return unavailable; }
		for (const [i, source] of composition.roots.entries()) {
			const local = composition.inventories?.[i];
			if (local) { this.metadata.inventory.projectList(local, source, kind, token); }
			fileVersion.observe?.(fileUri(source.entry), { reason: 'kind', kind }, local?.lists.get(kind)?.projection);
		}
		const objects: MetadataObjectIdentity[] = [];
		let complete = completeForKind(kind, composition.complete, composition.inventoryComplete) && !composition.unconfirmedSources.size;
		for (const candidates of composition.layers.values()) {
			checkCancellation(token);
			if (candidates[0].object.kind !== kind) { continue; }
			const seen = new Set<string>();
			for (const candidate of candidates) {
				if (seen.has(candidate.object.targetKey)) { continue; }
				const root = composition.roots.find(source => source.key === candidate.object.sourceKey)!;
				if (!topLevel(root, candidate.target)) { continue; }
				if (!requiresGroup(composition, candidate)) {
					objects.push(candidate.object);
					continue;
				}
				const group = await this.readGroup(project, composition, candidate, fileVersion, token);
				complete &&= group.complete;
				for (const source of group.provenance.sources) { seen.add(source.targetKey); }
				objects.push({ ...group.object, provenance: group.provenance });
			}
		}
		if (!objects.length && !isMetadataObjectType(kind)) { return unavailable; }
		objects.sort(order);
		return complete ? { status: 'ready', objects, complete } : { status: 'ready', objects, complete, incomplete };
	}

	async owner(project: ProjectRef, target: TargetDescriptor, fileVersion: FileVersion, token: Token,
		consumer?: object): ReturnType<MetadataApi['owner']> {
		const source = bslSource(project, target);
		const file = source && filePath(target.uri);
		if (!source || !file) { return unavailable; }
		const form = target.sourceKind === 'form' ? formAt(source, file) : undefined;
		const module = target.sourceKind === 'form'
			? form?.role === 'content' && form.ownerFullName ? { fullName: form.ownerFullName, moduleKind: undefined } : undefined
			: moduleOwner(source, file);
		if (!module) { return unavailable; }
		const composition = await this.snapshot(project, target, fileVersion, token, consumer);
		if (!composition) { return unavailable; }
		lookup(composition, fileVersion, module.fullName);
		const candidates = composition.layers.get(module.fullName.toLowerCase()) ?? [];
		const matches = candidates.filter(item => item.object.sourceKey === source.key &&
			(!form?.ownerFile || sameFile(form.ownerFile, filePath(item.object.uri) ?? '')));
		if (matches.length !== 1) { return unavailable; }
		const [local] = matches;
		const group = !composition.complete || composition.unconfirmedSources.size || requiresGroup(composition, local)
			? await this.readGroup(project, composition, local, fileVersion, token) : undefined;
		const complete = group?.complete ?? true;
		const object = group ? { ...local.object, provenance: group.provenance } : local.object;
		return { status: 'ready', object, moduleKind: module.moduleKind, complete, ...(!complete && { incomplete }) };
	}

	async snapshot(project: ProjectRef, target: TargetDescriptor, fileVersion: FileVersion, token: Token,
		consumer?: object, ref?: MetadataObjectRef): Promise<Composition | undefined> {
		checkCancellation(token);
		const local = typeof ref === 'object' && ref.view === 'local' ? ref.sourceKey : undefined;
		const session = consumer && this.sessions.get(consumer);
		let pending = !local && session?.project === project && session.target === target && session.snapshot;
		const reused = !!pending;
		if (!pending) {
			pending = this.prepare(project, target, fileVersion, token, local);
			if (consumer && !local) { this.sessions.set(consumer, { project, target, snapshot: pending }); }
		}
		const result = await pending;
		if (reused && result) { observeRoots(result, fileVersion, { reason: 'version' }); }
		if (result && result.revision !== this.revision(project.key)) { stale(); }
		checkCancellation(token);
		return result;
	}

	private async prepare(project: ProjectRef, target: TargetDescriptor, fileVersion: FileVersion, token: Token,
		local?: string): Promise<Composition | undefined> {
		checkCancellation(token);
		const inputs = sourceInputs(project);
		const { paths, run } = inputs;
		const source = target.sourceKind === 'metadata' ? metadataSource(project, target, paths) : bslSource(project, target, paths);
		if (!source) { return undefined; }
		const { roots, unconfirmedSources } = compositionSources(project, source, paths, local);
		if (!roots.length) { return undefined; }
		const revision = this.revision(project.key);
		const identities = roots.map(root => [root.key, inputs.removedAt(root.key)]);
		const scope = JSON.stringify([revision, run, identities, [...unconfirmedSources]]);
		const cache = this.inventories.getOrCompute(project);
		const key = local ? 'local:' + local : roots[0].key;
		const previous = cache.peekReady(key);
		const result = await cache.getOrCompute(key, scope, token, async token => {
			const inventories = await Promise.all(roots.map(root => this.metadata.inventory.get(project, root, undefined, revision, token)));
			const stamp = JSON.stringify([identities, [...unconfirmedSources],
				inventories.map(local => local.root?.target.metadata?.configurationVersion)]);
			const current = this.inventory(roots, inventories, revision, token, stamp, unconfirmedSources, !!local);
			const prior = await previous;
			if (prior?.stamp === stamp && this.languages(prior) === this.languages(current)) {
				current.properties.copyReadyFrom(prior.properties, token, key => current.byKey.has(key));
			}
			return current;
		}, value => value.inventoryComplete);
		for (const [i, root] of roots.entries()) {
			const version = await fileVersion(fileUri(root.entry), { reason: 'version' });
			const known = result.inventories?.[i].root;
			if (known && version !== known.target.metadata?.configurationVersion) { stale(); }
		}
		return result;
	}

	private languages(composition: Composition) {
		return JSON.stringify([...composition.byKey.values()].filter(item => item.object.kind === 'Language')
			.map(item => [item.object.targetKey, item.target.metadata?.targetVersion]));
	}

	private inventory(roots: SourceRef[], inventories: Inventory[], revision: number, token: Token,
		stamp: string, unconfirmedSources: Set<string>, localOnly: boolean): Composition {
		const index: Index = { byKey: new Map(), byName: new Map() };
		const documents: Item[] = [];
		const layers = new Map<string, Item[]>();
		let complete = localOnly || roots[0].kind === 'configuration';
		let inventoryComplete = true;
		for (const local of inventories) {
			complete &&= local.objectsComplete;
			inventoryComplete &&= local.complete;
			for (const item of local.byKey.values()) {
				checkCancellation(token);
				index.byKey.set(item.object.targetKey, item);
				const key = item.object.fullName.toLowerCase();
				const group = layers.get(key) ?? [];
				group.push(item);
				layers.set(key, group);
				if (item.object.kind === 'Document') { documents.push(item); }
			}
		}
		for (const [key, items] of layers) {
			// При совпадении имён проверка принадлежности в readGroup также фиксирует зависимости от конфликтных описаний.
			const originals = items.filter(item => item.object.sourceKey === roots[0].key);
			index.byName.set(key, items.length === 1 ? items[0] : originals.length === 1 ? originals[0] : undefined);
		}
		documents.sort((a, b) => order(a.object, b.object));
		return { inventories, localOnly, revision, stamp, complete, inventoryComplete, ...index, layers, documents, unconfirmedSources,
			properties: createHostCache(), groups: createHostCache(), relations: createHostCache(), consumers: new WeakMap(), roots };
	}

	async readGroup(project: ProjectRef, composition: Composition, item: Item, fileVersion: FileVersion, token: Token,
		view?: 'local'): Promise<MetadataGroup> {
		const name = item.object.fullName.toLowerCase();
		const candidates = view ? [item] : composition.layers.get(name)!;
		const versions = await Promise.all(candidates.map(candidate => fileVersion(candidate.object.uri)));
		const key = JSON.stringify([view, item.object.targetKey]);
		const group = await composition.groups.getOrCompute(key, JSON.stringify(versions), token, async token => {
			const layers = await Promise.all(candidates.map(async (candidate, i) => {
				const version = versions[i];
				const properties = await this.read(project, composition, candidate, version, token);
				return { item: candidate, properties, version };
			}));
			return composeLayers(composition, item, layers, view);
		}, () => true);
		if (composition.revision !== this.revision(project.key)) { stale(); }
		checkCancellation(token);
		return group;
	}

	private async read(project: ProjectRef, composition: Composition, item: Item, version: string, token: Token): Promise<MetadataProperties> {
		const { target, object } = item;
		return composition.properties.getOrCompute(object.targetKey, version, token, async token => {
			const { dto } = await this.metadata.read(project, target, token);
			if (!dto || dto.internalName !== object.name || typeof dto.kind !== 'string' || dto.kind.toLowerCase() !== object.kind.toLowerCase()) {
				throw new SourceDataError('sourceReadFailed', 'Ответ md-sparrow не соответствует объекту метаданных.');
			}
			return dto;
		}, () => true);
	}
}
