import * as path from 'node:path';
import { typeDirectory } from '../../../../../shared/objectPaths';
import { keyOfPath } from '../../../core/identity';
import { commonOwners } from '../queries/queryMetadataComposition';
import type { FileVersion } from '../../../contracts/inputs';
import type * as vscode from 'vscode';
import { objectType, unknownType, valueType } from '../../../analysis/metadata/resolveTypes';
import type { MetadataValueType } from '../../../analysis/metadata/valueTypes';
import { createCache, createWeakCache } from '../../../cache/cache';
import { documentMovements } from './documentMovements';
import { groupOf, InputGroup } from '../../freshness/inputGroups';
import { order, resolve, stale, type Item } from '../metadataInventory';
import { checkCancellation } from '../../../core/sourceError';
import type { MetadataDirection, MetadataRelationsReadResult } from '../../../contracts/metadata';
import type { MetadataObjectIdentity, MetadataObjectRef, ProjectRef, TargetDescriptor } from '../../../contracts/targets';
import type { MetadataRelationsConsumer } from '../../../contracts/sourceProvider';
import { metadataCompositionIncomplete as incomplete } from './metadataMemberProjection';
import type { MetadataSourceProvider } from '../metadataSource';
import { isAdopted } from '../isAdopted';
import { lookup, observeRoots, requiresGroup, type Composition, type MetadataGroup, type Relations } from './metadataComposition';

type Token = vscode.CancellationToken;
const registers = new Set(['InformationRegister', 'AccumulationRegister', 'AccountingRegister', 'CalculationRegister']);
const unavailable = { status: 'skipped' as const, reason: 'Объект метаданных отсутствует или неоднозначен.' };

function queryDependencies(composition: Composition) {
	return [...composition.byKey.values()].filter(item => item.object.kind === 'CommonAttribute');
}

/** Java also sees ordinary sibling descriptions outside the logical tree. */
function neighbors(composition: Composition) {
	return new Map(composition.roots.map((root, i) => {
		const survey = composition.inventories?.[i].survey;
		const siblings = createCache((kind: string) => {
			const dir = path.join(root.root, typeDirectory(kind)!);
			if (!survey?.includes(root.root, dir)) { return; }
			const prefix = keyOfPath(dir) + path.sep;
			for (const key of survey.excluded) {
				if (!key.startsWith(prefix)) { continue; }
				const parts = key.slice(prefix.length).split(path.sep);
				if (root.format === 'designer' ? parts.length === 1 && /\.xml$/i.test(key) :
					parts.length === 1 || parts.length === 2 && parts[1] === parts[0] + '.mdo') { return; }
			}
			const entries: [string, string][] = [];
			for (const pair of survey.versions) {
				if (!pair[0].startsWith(prefix)) { continue; }
				const relative = pair[0].slice(prefix.length);
				const parts = relative.split(path.sep);
				if (root.format === 'designer' ? parts.length === 1 && /\.xml$/i.test(relative) :
					parts.length === 2 && parts[1] === parts[0] + '.mdo') { entries.push(pair); }
			}
			entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
			return { stamp: JSON.stringify(entries), files: [dir, ...entries.map(([file]) => file)] };
		});
		return [root.key, { survey, siblings }] as const;
	}));
}

export class MetadataConsumers {
	private readonly neighbors = createWeakCache(neighbors);
	private readonly queryDependencies = createWeakCache(queryDependencies);

	constructor(private readonly metadata: MetadataSourceProvider, private readonly revision: (projectKey: string) => number) {}

	async queryObjects(project: ProjectRef, target: TargetDescriptor, fullName: string, fileVersion: FileVersion,
		token: Token, consumer?: object, local?: MetadataObjectIdentity) {
		const composition = await this.metadata.composition.snapshot(project, target, fileVersion, token, consumer, local);
		const item = composition && lookup(composition, fileVersion, local ?? fullName);
		if (!composition || !item || item.object.fullName.toLowerCase() !== fullName.toLowerCase() ||
			!local && isAdopted(item.target.objectBelonging)) { return undefined; }
		const layered = !local && requiresGroup(composition, item);
		const group = layered ? await this.metadata.composition.readGroup(project, composition, item, fileVersion, token) : undefined;
		if (group && group.ownerStatus !== 'known') { return undefined; }
		const applicable = commonOwners.has(item.object.kind);
		if (applicable) { observeRoots(composition, fileVersion, { reason: 'content', kind: 'CommonAttribute' }); }
		const dependencies = applicable ? this.queryDependencies.getOrCompute(composition) : [];
		const common = new Map<string, MetadataGroup | undefined>();
		for (const { object } of dependencies) {
			if (object.sourceKey === item.object.sourceKey) { continue; }
			const key = object.fullName.toLowerCase();
			if (common.has(key)) { continue; }
			const attribute = resolve(composition, key);
			common.set(key, attribute && await this.metadata.composition.readGroup(project, composition, attribute, fileVersion, token));
		}
		return { item, roots: composition.roots, complete: group?.complete ?? (composition.complete && composition.unconfirmedSources.size === 0),
			layers: composition.layers, neighbors: this.neighbors.getOrCompute(composition), ...(group && { group }), ...(common.size && { common }) };
	}

	async relations(project: ProjectRef, target: TargetDescriptor, ref: MetadataObjectRef, relationKind: 'documentPostingRegisters',
		direction: MetadataDirection, fileVersion: FileVersion, token: Token, consumer?: MetadataRelationsConsumer): Promise<MetadataRelationsReadResult> {
		const composition = await this.metadata.composition.snapshot(project, target, fileVersion, token, consumer, ref);
		if (!composition) { return unavailable; }
		const item = lookup(composition, fileVersion, ref);
		if (!item) { return unavailable; }
		const { object } = item;
		if (relationKind !== 'documentPostingRegisters' ||
			!(direction === 'incoming' && registers.has(object.kind) || direction === 'outgoing' && object.kind === 'Document')) {
			return { status: 'skipped', reason: 'Связь неприменима для этого объекта или направления.' };
		}
		const view = typeof ref === 'string' ? undefined : ref.view;
		const document = direction === 'outgoing'
			? await this.metadata.composition.readGroup(project, composition, item, fileVersion, token, view) : undefined;
		const registerEndpoint = async (item: Item): Promise<Omit<MetadataGroup, 'layers'>> => {
			const { object } = item;
			const base = composition.roots[0];
			if (base.kind !== 'configuration' || object.sourceKey !== base.key ||
				composition.layers.get(object.fullName.toLowerCase())?.length !== 1) {
				return this.metadata.composition.readGroup(project, composition, item, fileVersion, token, view);
			}
			return { object: view ? { ...object, view } : object, ownerStatus: 'known',
				complete: composition.complete && !composition.unconfirmedSources.size,
				provenance: { scope: view ?? 'sources', sources: [object], issues: [] } };
		};
		const group = document ?? await registerEndpoint(item);
		if (group.ownerStatus !== 'known') {
			return { status: 'ready', object: group.object, provenance: group.provenance, objects: [], complete: false, incomplete };
		}
		let complete = group.complete;
		const objects: MetadataObjectIdentity[] = [];
		if (document) {
			const records = documentMovements(document);
			complete &&= records.complete;
			for (const name of records.names) {
				checkCancellation(token);
				const register = lookup(composition, fileVersion, name);
				if (!register || !registers.has(register.object.kind)) { complete = false; continue; }
				const linked = await registerEndpoint(register);
				complete &&= linked.complete;
				if (linked.ownerStatus === 'known') { objects.push(linked.object); }
			}
			objects.sort(order);
		} else {
			const documents = consumer?.documentVersions?.(composition);
			const scope = documents ?? consumer;
			const versions = documents ?? fileVersion;
			let pending = scope && composition.consumers.get(scope);
			if (pending?.fileVersion !== versions) {
				const index = this.captureRelations(project, composition, versions, token, view).catch(error => {
					if (scope && composition.consumers.get(scope)?.index === index) { composition.consumers.delete(scope); }
					throw error;
				});
				pending = { fileVersion: versions, index };
				if (scope) { composition.consumers.set(scope, pending); }
			}
			const index = await pending.index;
			complete &&= index.incomingComplete;
			objects.push(...index.links.get(group.object.targetKey) ?? []);
		}
		checkCancellation(token);
		if (composition.revision !== this.revision(project.key)) { stale(); }
		return { status: 'ready', object: group.object, provenance: group.provenance, objects, complete, incomplete: complete ? undefined : incomplete };
	}

	async recorderType(project: ProjectRef, target: TargetDescriptor, owner: MetadataObjectIdentity, direct: MetadataValueType,
		fileVersion: FileVersion, token: Token, consumer?: object): Promise<MetadataValueType> {
		if (direct.complete || !registers.has(owner.kind)) { return direct; }
		const relations = await this.relations(project, target, owner, 'documentPostingRegisters', 'incoming', fileVersion, token, consumer);
		if (relations.status !== 'ready' || !relations.objects.length) { return direct; }
		const alternatives = relations.objects.map(object => objectType('reference', object));
		const matching = direct.alternatives.every(value => alternatives.some(alternative => alternative.key === value.key));
		const remaining = relations.complete && matching && direct.declaration.entries.length === 0
			? direct.incomplete.filter(reason => reason.key !== unknownType.key) : direct.incomplete;
		return { ...valueType(direct.declaration, [...direct.alternatives, ...alternatives],
			[...remaining, ...(!relations.complete || !matching ? [relations.incomplete ?? unknownType] : [])]),
			origins: [...direct.origins ?? [], { kind: 'relation', name: 'documentPostingRegisters' }] };
	}

	private async captureRelations(project: ProjectRef, composition: Composition, fileVersion: FileVersion, token: Token,
		view?: 'local'): Promise<Relations> {
		observeRoots(composition, fileVersion, { reason: 'kind', kind: 'Document' });
		const { documents } = composition;
		const index = await composition.relations.getOrCompute('documentPostingRegisters', view ?? 'sources', token, async token => {
			const inputs = new InputGroup();
			for (const doc of documents) {
				const version = await fileVersion(doc.object.uri);
				inputs.record(doc.object.uri, version);
			}
			const capturedVersion = async (uri: string) => inputs.versions.get(uri)!;
			const searches = new Set<string>();
			const links = new Map<string, MetadataObjectIdentity[]>();
			let incomingComplete = composition.complete;
			for (const candidate of documents) {
				checkCancellation(token);
				const doc = resolve(composition, candidate.object.fullName);
				if (!doc) { incomingComplete = false; continue; }
				if (doc !== candidate) { continue; }
				const group = await this.metadata.composition.readGroup(project, composition, doc, capturedVersion, token, view);
				if (group.ownerStatus !== 'known') { incomingComplete = false; continue; }
				const records = documentMovements(group);
				incomingComplete &&= group.complete && records.complete;
				for (const name of records.names) {
					checkCancellation(token);
					searches.add(name);
					const register = resolve(composition, name);
					if (!register || !registers.has(register.object.kind)) {
						if (!name.includes('.')) { incomingComplete = false; }
						continue;
					}
					let incoming = links.get(register.object.targetKey);
					if (!incoming) { links.set(register.object.targetKey, incoming = []); }
					incoming.push(group.object);
				}
			}
			return { incomingComplete, links, inputs, searches: [...searches] };
		}, () => true);
		for (const name of index.searches) { lookup(composition, fileVersion, name); }
		const reader = groupOf(fileVersion);
		if (reader) { reader.include(index.inputs); }
		else { for (const doc of documents) { await fileVersion(doc.object.uri); } }
		checkCancellation(token);
		return index;
	}
}
