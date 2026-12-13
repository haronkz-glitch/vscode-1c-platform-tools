import type * as vscode from 'vscode';
import { persistedVersion } from '../core/sourceVersion';
import { order, resolve, stale, type Item } from './metadataInventory';
import { checkCancellation, shared } from './sharedMetadataRead';
import type { MetadataDirection, MetadataObjectIdentity, MetadataObjectRef, MetadataRelationsReadResult, ProjectRef, TargetDescriptor } from '../core/types';
import { metadataCompositionIncomplete as incomplete } from './metadataMemberProjection';
import type { MetadataSourceProvider } from './metadataSource';
import { isAdopted } from '../../metadata/isAdopted';
import { requiresGroup, type Composition, type MetadataGroup, type Relations } from './metadataComposition';

type Token = vscode.CancellationToken;
type FileVersion = (uri: string) => Promise<string>;
const registers = new Set(['InformationRegister', 'AccumulationRegister', 'AccountingRegister', 'CalculationRegister']);
const unavailable = { status: 'skipped' as const, reason: 'Объект метаданных отсутствует или неоднозначен.' };

export class MetadataConsumers {
	constructor(private readonly metadata: MetadataSourceProvider, private readonly revision: (projectKey: string) => number) {}

	async queryObjects(project: ProjectRef, target: TargetDescriptor, fullName: string, fileVersion: FileVersion,
		token: Token, consumer?: object, local?: MetadataObjectIdentity) {
		const composition = await this.metadata.composition.snapshot(project, target, fileVersion, token, consumer, local);
		const item = composition && resolve(composition, local ?? fullName);
		if (!composition || !item || item.object.fullName.toLowerCase() !== fullName.toLowerCase() ||
			!local && isAdopted(item.target.objectBelonging)) { return undefined; }
		const layered = !local && requiresGroup(composition, item);
		const group = layered ? await this.metadata.composition.readGroup(project, composition, item, fileVersion, token) : undefined;
		if (group && group.ownerStatus !== 'known') { return undefined; }
		const dependencies = [...composition.byKey.values()].filter(({ object }) => object.kind === 'CommonAttribute' ||
			object.kind === 'ChartOfAccounts' && item.object.kind === 'AccountingRegister');
		const common = new Map<string, MetadataGroup | undefined>();
		for (const { object } of dependencies) {
			if (object.kind !== 'CommonAttribute' || object.sourceKey === item.object.sourceKey) { continue; }
			const key = object.fullName.toLowerCase();
			if (common.has(key)) { continue; }
			const attribute = resolve(composition, key);
			common.set(key, attribute && await this.metadata.composition.readGroup(project, composition, attribute, fileVersion, token));
		}
		return { item, roots: composition.roots, complete: group?.complete ?? (composition.complete && composition.unconfirmedSources.size === 0),
			dependencies, ...(group && { group }), ...(common.size && { common }) };
	}

	async relations(project: ProjectRef, target: TargetDescriptor, ref: MetadataObjectRef, relationKind: 'documentPostingRegisters',
		direction: MetadataDirection, fileVersion: FileVersion, token: Token, consumer?: object): Promise<MetadataRelationsReadResult> {
		const composition = await this.metadata.composition.snapshot(project, target, fileVersion, token, consumer, ref);
		if (!composition) { return unavailable; }
		const item = resolve(composition, ref);
		if (!item) { return unavailable; }
		const { object } = item;
		if (relationKind !== 'documentPostingRegisters' ||
			!(direction === 'incoming' && registers.has(object.kind) || direction === 'outgoing' && object.kind === 'Document')) {
			return { status: 'skipped', reason: 'Связь неприменима для этого объекта или направления.' };
		}
		const view = typeof ref === 'string' ? undefined : ref.view;
		const group = await this.relationEndpoint(project, composition, item, fileVersion, token, view);
		if (group.ownerStatus !== 'known') {
			return { status: 'ready', object: group.object, provenance: group.provenance, objects: [], complete: false, incomplete };
		}
		let pending = consumer && composition.consumers.get(consumer);
		if (!pending) {
			pending = this.captureRelations(project, composition, fileVersion, token, view);
			if (consumer) { composition.consumers.set(consumer, pending); }
		}
		const index = await pending;
		const key = group.object.targetKey;
		let complete = group.complete && (direction === 'outgoing' || index.incomingComplete) && !index.uncertain.has(key);
		const linkedObjects = index.links.get(key) ?? [];
		const objects: MetadataObjectIdentity[] = [];
		if (direction === 'outgoing') {
			for (const register of linkedObjects) {
				const linked = await this.relationEndpoint(project, composition, composition.byKey.get(register.targetKey)!, fileVersion, token, view);
				complete &&= linked.complete;
				if (linked.ownerStatus === 'known') { objects.push(linked.object); }
			}
		} else { objects.push(...(view ? linkedObjects.map(object => ({ ...object, view })) : linkedObjects)); }
		checkCancellation(token);
		if (composition.revision !== this.revision(project.key)) { stale(); }
		return { status: 'ready', object: group.object, provenance: group.provenance, objects, complete, incomplete: complete ? undefined : incomplete };
	}

	private async relationEndpoint(project: ProjectRef, composition: Composition, item: Item, fileVersion: FileVersion, token: Token,
		view?: 'local'): Promise<Omit<MetadataGroup, 'layers'>> {
		const { object } = item;
		const base = composition.roots[0];
		if (object.kind === 'Document' || base.kind !== 'configuration' || object.sourceKey !== base.key ||
			composition.layers.get(object.fullName.toLowerCase())?.length !== 1) {
			return this.metadata.composition.readGroup(project, composition, item, fileVersion, token, view);
		}
		// Список движений хранится в документах. Для одиночного регистра достаточно проверить версию.
		if (await fileVersion(object.uri) !== await persistedVersion(object.uri)) { stale(); }
		return { object: view ? { ...object, view } : object, ownerStatus: 'known',
			complete: composition.complete && !composition.unconfirmedSources.size,
			provenance: { scope: view ?? 'sources', sources: [object], issues: [] } };
	}

	private async captureRelations(project: ProjectRef, composition: Composition, fileVersion: FileVersion, token: Token,
		view?: 'local'): Promise<Relations> {
		const { documents } = composition;
		const versions = await Promise.all(documents.map(doc => fileVersion(doc.object.uri)));
		const index = await shared(composition.relations, 'documentPostingRegisters', JSON.stringify(versions), token, async token => {
			const captured = new Map(documents.map((doc, i) => [doc.object.uri, versions[i]]));
			const capturedVersion = async (uri: string) => captured.get(uri) ?? fileVersion(uri);
			const links = new Map<string, MetadataObjectIdentity[]>();
			let incomingComplete = composition.complete;
			const uncertain = new Set<string>();
			for (const candidate of documents) {
				checkCancellation(token);
				const doc = resolve(composition, candidate.object.fullName);
				if (!doc) { incomingComplete = false; continue; }
				if (doc !== candidate) { continue; }
				const group = await this.metadata.composition.readGroup(project, composition, doc, capturedVersion, token, view);
				if (group.ownerStatus !== 'known') { incomingComplete = false; continue; }
				const outgoing = new Set<MetadataObjectIdentity>();
				for (const { properties } of group.layers) {
					const records = properties.document?.registerRecords;
					if (!Array.isArray(records)) {
						incomingComplete = false;
						uncertain.add(doc.object.targetKey);
						continue;
					}
					for (const name of records) {
						checkCancellation(token);
						const register = typeof name === 'string' && resolve(composition, name);
						if (!register || !registers.has(register.object.kind)) {
							uncertain.add(doc.object.targetKey);
							if (typeof name !== 'string' || !name.includes('.')) { incomingComplete = false; }
							continue;
						}
						outgoing.add(register.object);
					}
				}
				if (!group.complete) { incomingComplete = false; }
				links.set(doc.object.targetKey, [...outgoing].sort(order));
				for (const register of outgoing) {
					let incoming = links.get(register.targetKey);
					if (!incoming) { links.set(register.targetKey, incoming = []); }
					incoming.push(doc.object);
				}
			}
			return { incomingComplete, uncertain, links };
		}, () => true);
		await Promise.all(documents.map(async (doc, i) => {
			if (await persistedVersion(doc.object.uri) !== versions[i]) { stale(); }
		}));
		checkCancellation(token);
		return index;
	}
}
