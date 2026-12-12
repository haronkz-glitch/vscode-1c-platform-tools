import type * as vscode from 'vscode';
import { hasAdoptedProperties, isAdopted } from '../../metadata/isAdopted';
import { ensureMdSparrowRuntime } from '../../metadata/mdSparrowBootstrap';
import { runtimeSalt } from '../../metadata/mdSparrowCache';
import { persistedVersion, SourceDataError } from '../core/sourceVersion';
import type { MetadataDirection, MetadataObjectIdentity, MetadataObjectRef, MetadataProperties, MetadataPropertiesReadResult,
	MetadataRelationsReadResult, ProjectRef, SourceRef, TargetDescriptor } from '../core/types';
import { baseConfiguration } from './bslMetadataSource';
import type { MetadataSourceProvider } from './metadataSource';
import { fileUri, prepareProjectSources } from './projectSource';
import { addItem, metadataSource, order, resolve, stale, type Index, type Item } from './metadataInventory';
import { checkCancellation, shared, type Entry } from './sharedMetadataRead';

type Token = vscode.CancellationToken;
type FileVersion = (uri: string) => Promise<string>;
type Relations = { incomingComplete: boolean; uncertain: Set<string>; links: Map<string, MetadataObjectIdentity[]> };
type Composition = Index & {
	revision: number;
	complete: boolean;
	documents: Item[];
	unconfirmedSources: Set<string>;
	stamp: string;
	properties: Map<string, Entry<MetadataProperties | undefined>>;
	relations: Map<string, Entry<Relations>>;
	consumers: WeakMap<object, Promise<Relations>>;
};
const registers = new Set(['InformationRegister', 'AccumulationRegister', 'AccountingRegister', 'CalculationRegister']);
const incomplete = { key: 'metadata-composition', reason: 'Не подтверждён состав источников или действующие свойства метаданных.' };
const unavailable = { status: 'skipped' as const, reason: 'Объект метаданных отсутствует или неоднозначен.' };

function confirmed(composition: Composition, item: Item): boolean {
	return composition.complete && !composition.unconfirmedSources.has(item.object.sourceKey) &&
		resolve(composition, item.object.fullName) === item && !isAdopted(item.target.objectBelonging);
}

export class MetadataObjectSource {
	private readonly inventories = new WeakMap<ProjectRef, Map<string, Entry<Composition>>>();
	private readonly sessions = new WeakMap<object, Promise<Composition | undefined>>();

	constructor(private readonly context: vscode.ExtensionContext, private readonly metadata: MetadataSourceProvider,
		private readonly revision: (projectKey: string) => number) {}

	async properties(project: ProjectRef, target: TargetDescriptor, ref: MetadataObjectRef, fileVersion: FileVersion,
		token: Token, consumer?: object): Promise<MetadataPropertiesReadResult> {
		const composition = await this.composition(project, target, fileVersion, token, consumer);
		if (!composition) { return unavailable; }
		const item = resolve(composition, ref);
		if (!item) { return unavailable; }
		const version = await fileVersion(item.object.uri);
		const properties = await this.read(project, composition, item, version, token);
		if (await persistedVersion(item.object.uri) !== version || composition.revision !== this.revision(project.key)) { stale(); }
		checkCancellation(token);
		return properties ? { status: 'ready', object: item.object, properties, complete: true } :
			{ status: 'ready', object: item.object, complete: false, incomplete };
	}

	async relations(project: ProjectRef, target: TargetDescriptor, ref: MetadataObjectRef, relationKind: 'documentPostingRegisters',
		direction: MetadataDirection, fileVersion: FileVersion, token: Token, consumer?: object): Promise<MetadataRelationsReadResult> {
		const composition = await this.composition(project, target, fileVersion, token, consumer);
		if (!composition) { return unavailable; }
		const item = resolve(composition, ref);
		if (!item) { return unavailable; }
		const { object } = item;
		if (relationKind !== 'documentPostingRegisters' ||
			!(direction === 'incoming' && registers.has(object.kind) || direction === 'outgoing' && object.kind === 'Document')) {
			return { status: 'skipped', reason: 'Связь неприменима для этого объекта или направления.' };
		}
		const version = await fileVersion(object.uri);
		let pending = consumer && composition.consumers.get(consumer);
		if (!pending) {
			pending = this.captureRelations(project, composition, fileVersion, token);
			if (consumer) { composition.consumers.set(consumer, pending); }
		}
		const index = await pending;
		const objects = index.links.get(object.targetKey) ?? [];
		if (direction === 'outgoing') {
			for (const register of objects) { await fileVersion(register.uri); }
		}
		checkCancellation(token);
		if (await persistedVersion(object.uri) !== version || composition.revision !== this.revision(project.key)) { stale(); }
		const complete = (direction === 'outgoing' || index.incomingComplete) && !index.uncertain.has(object.targetKey) && confirmed(composition, item);
		return { status: 'ready', object, objects, complete, incomplete: complete ? undefined : incomplete };
	}

	private async composition(project: ProjectRef, target: TargetDescriptor, fileVersion: FileVersion, token: Token,
		consumer?: object): Promise<Composition | undefined> {
		checkCancellation(token);
		let pending = consumer && this.sessions.get(consumer);
		if (!pending) {
			pending = this.prepare(project, target, fileVersion, token);
			if (consumer) { this.sessions.set(consumer, pending); }
		}
		const result = await pending;
		if (result && result.revision !== this.revision(project.key)) { stale(); }
		checkCancellation(token);
		return result;
	}

	private async prepare(project: ProjectRef, target: TargetDescriptor, fileVersion: FileVersion, token: Token): Promise<Composition | undefined> {
		checkCancellation(token);
		const paths = prepareProjectSources(project);
		const source = metadataSource(project, target, paths);
		if (!source) { return undefined; }
		const base = source.kind === 'configuration' ? source : baseConfiguration(project, source, paths);
		const roots = base ? [base] : [source];
		const unconfirmedSources = new Set<string>();
		for (const root of paths.roots) {
			if (root.kind !== 'extension' || root.format !== source.format || !base) { continue; }
			const owner = baseConfiguration(project, root, paths);
			if (!owner) { unconfirmedSources.add(root.key); }
			if (!owner || owner.key === base.key) { roots.push(root); }
		}
		const revision = this.revision(project.key);
		const versions = await Promise.all(roots.map(root => fileVersion(fileUri(root.entry))));
		const runtime = await ensureMdSparrowRuntime(this.context, project.root);
		const stamp = JSON.stringify([roots.map(root => root.key), [...unconfirmedSources], versions, runtime.jarPath, await runtimeSalt(runtime)]);
		let cache = this.inventories.get(project);
		if (!cache) { this.inventories.set(project, cache = new Map()); }
		const previous = cache.get(roots[0].key)?.value;
		return shared(cache, roots[0].key, revision + stamp, token, async token => {
			const current = await this.inventory(project, roots, versions, revision, token, stamp, unconfirmedSources);
			const prior = await previous?.catch(() => undefined);
			if (prior?.stamp === stamp) {
				for (const [key, entry] of prior.properties) {
					checkCancellation(token);
					if (current.byKey.has(key)) { current.properties.set(key, entry); }
				}
			}
			return current;
		}, value => value.complete);
	}

	private async inventory(project: ProjectRef, roots: SourceRef[], versions: string[], revision: number, token: Token,
		stamp: string, unconfirmedSources: Set<string>): Promise<Composition> {
		let index: Index = { byKey: new Map(), byName: new Map() };
		const documents: Item[] = [];
		let complete = roots[0].kind === 'configuration';
		for (const [i, root] of roots.entries()) {
			const local = await this.metadata.inventory.get(project, root, versions[i], revision, token);
			complete &&= local.complete;
			if (roots.length === 1) { index = { byKey: local.byKey, byName: local.byName }; }
			for (const item of local.byKey.values()) {
				checkCancellation(token);
				if (roots.length > 1) { addItem(index, item); }
				if (item.object.kind === 'Document') { documents.push(item); }
			}
		}
		documents.sort((a, b) => order(a.object, b.object));
		return { revision, stamp, complete, ...index, documents, unconfirmedSources,
			properties: new Map(), relations: new Map(), consumers: new WeakMap() };
	}

	private async read(project: ProjectRef, composition: Composition, item: Item, version: string, token: Token): Promise<MetadataProperties | undefined> {
		if (!confirmed(composition, item)) { return undefined; }
		const { target, object } = item;
		return shared(composition.properties, object.targetKey, version, token, async token => {
			const { dto } = await this.metadata.read(project, {
				...target, metadata: { ...target.metadata!, targetVersion: version },
			}, token);
			if (!dto || dto.internalName !== object.name || typeof dto.kind !== 'string' || dto.kind.toLowerCase() !== object.kind.toLowerCase()) {
				throw new SourceDataError('sourceReadFailed', 'Ответ md-sparrow не соответствует объекту метаданных.');
			}
			if (hasAdoptedProperties(dto, dto.scalars, dto[dto.kind], dto.register)) { return undefined; }
			return dto;
		}, () => true);
	}

	private async captureRelations(project: ProjectRef, composition: Composition, fileVersion: FileVersion, token: Token): Promise<Relations> {
		const { documents } = composition;
		const versions = await Promise.all(documents.map(doc => fileVersion(doc.object.uri)));
		const index = await shared(composition.relations, 'documentPostingRegisters', JSON.stringify(versions), token, async token => {
			const links = new Map<string, MetadataObjectIdentity[]>();
			let incomingComplete = composition.complete;
			const uncertain = new Set<string>();
			for (const [i, doc] of documents.entries()) {
				checkCancellation(token);
				const records = (await this.read(project, composition, doc, versions[i], token))?.document?.registerRecords;
				if (!Array.isArray(records)) {
					incomingComplete = false;
					uncertain.add(doc.object.targetKey);
					continue;
				}
				const outgoing = new Set<MetadataObjectIdentity>();
				for (const name of records) {
					checkCancellation(token);
					const register = typeof name === 'string' && resolve(composition, name);
					if (!register || !registers.has(register.object.kind) || !confirmed(composition, register)) {
						uncertain.add(doc.object.targetKey);
						if (typeof name !== 'string' || !name.includes('.')) { incomingComplete = false; }
						continue;
					}
					if (doc.object.sourceKey !== register.object.sourceKey) {
						uncertain.add(register.object.targetKey);
						uncertain.add(doc.object.targetKey);
						continue;
					}
					outgoing.add(register.object);
				}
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
