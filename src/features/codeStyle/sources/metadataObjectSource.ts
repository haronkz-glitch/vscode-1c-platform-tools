import * as path from 'node:path';
import type * as vscode from 'vscode';
import { METADATA_TYPES, moduleFile, objectFile, typeDirectory, type ModuleKind } from '../../../shared/objectPaths';
import { declaredMembers, memberNodes, type DeclaredMember } from '../analysis/metadata/metadataMembers';
import { declareType, objectType, resolveValueType, typeDescription, typeRecord, valueType, type MetadataTypeLookup } from '../analysis/metadata/resolveTypes';
import type { MetadataMember, MetadataTypeAlternative, MetadataTypeComposition, MetadataTypeDescription } from '../analysis/metadata/valueTypes';
import { hasAdoptedProperties, isAdopted } from '../../metadata/isAdopted';
import { ensureMdSparrowRuntime } from '../../metadata/mdSparrowBootstrap';
import { runtimeSalt } from '../../metadata/mdSparrowCache';
import { persistedVersion, SourceDataError } from '../core/sourceVersion';
import type { MetadataApi, MetadataDirection, MetadataMembersResult, MetadataObjectIdentity, MetadataObjectRef, MetadataProperties, MetadataPropertiesReadResult,
	MetadataRelationsReadResult, MetadataResolvedTypeResult, ProjectRef, SourceRef, TargetDescriptor } from '../core/types';
import { baseConfiguration, bslSource } from './metadataOwnership';
import { normalizeMetadataObjectType } from '../../metadata/metadataObjectSectionProfiles';
import { bslStandardAttributes } from './bslStandardAttributes';
import { queryTableObjectKind } from '../../metadata/queryObjectKinds';
import { readGeneratedTypes, readMetadataInheritance, readTypeDefinition } from './metadataGeneratedTypes';
import type { MetadataSourceProvider } from './metadataSource';
import { filePath, fileUri, prepareProjectSources, sameFile } from './projectSource';
import { addItem, metadataSource, order, resolve, stale, type Index, type Item } from './metadataInventory';
import { checkCancellation, shared, type Entry } from './sharedMetadataRead';

type Token = vscode.CancellationToken;
type FileVersion = (uri: string) => Promise<string>;
type Relations = { incomingComplete: boolean; uncertain: Set<string>; links: Map<string, MetadataObjectIdentity[]> };
type Composition = Index & {
	revision: number;
	complete: boolean;
	inventoryComplete: boolean;
	documents: Item[];
	unconfirmedSources: Set<string>;
	stamp: string;
	properties: Map<string, Entry<MetadataProperties | undefined>>;
	relations: Map<string, Entry<Relations>>;
	consumers: WeakMap<object, Promise<Relations>>;
	roots: readonly SourceRef[];
	layers: ReadonlyMap<string, readonly Item[]>;
	generated: Map<string, Entry<readonly [string, MetadataTypeAlternative][]>>;
	definitions: Map<string, Entry<MetadataTypeDescription | undefined>>;
	inheritance: Map<string, Entry<Awaited<ReturnType<typeof readMetadataInheritance>>>>;
};
const registers = new Set(['InformationRegister', 'AccumulationRegister', 'AccountingRegister', 'CalculationRegister']);
const incomplete = { key: 'metadata-composition', reason: 'Не подтверждён состав источников или действующие свойства метаданных.' };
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

function confirmed(composition: Composition, item: Item): boolean {
	return composition.complete && !composition.unconfirmedSources.has(item.object.sourceKey) &&
		resolve(composition, item.object.fullName) === item && !isAdopted(item.target.objectBelonging);
}

export class MetadataObjectSource {
	private readonly inventories = new WeakMap<ProjectRef, Map<string, Entry<Composition>>>();
	private readonly sessions = new WeakMap<object, Promise<Composition | undefined>>();

	constructor(private readonly context: vscode.ExtensionContext, private readonly metadata: MetadataSourceProvider,
		private readonly revision: (projectKey: string) => number) {}

	async owner(project: ProjectRef, target: TargetDescriptor, fileVersion: FileVersion, token: Token,
		consumer?: object): ReturnType<MetadataApi['owner']> {
		const source = bslSource(project, target);
		const file = source && filePath(target.uri);
		if (!source || !file) { return unavailable; }
		const module = moduleOwner(source, file);
		if (!module) { return unavailable; }
		const composition = await this.composition(project, target, fileVersion, token, consumer);
		if (!composition) { return unavailable; }
		const local = composition.layers.get(module.fullName.toLowerCase())?.find(item => item.object.sourceKey === source.key);
		if (!local) { return unavailable; }
		const layers = isAdopted(local.target.objectBelonging) &&
			await this.memberLayers(composition, local.object, source.key, fileVersion, token);
		if (layers === undefined) { return unavailable; }
		return { status: 'ready', object: layers ? layers.owner.object : local.object, moduleKind: module.moduleKind, complete: true };
	}

	async type(project: ProjectRef, target: TargetDescriptor, description: MetadataTypeDescription, fileVersion: FileVersion,
		token: Token, consumer?: object, compositions?: readonly MetadataTypeComposition[], owner?: MetadataObjectIdentity): Promise<MetadataResolvedTypeResult> {
		const composition = await this.composition(project, target, fileVersion, token, consumer);
		if (!composition) { return unavailable; }
		const source = bslSource(project, target);
		const file = source && filePath(target.uri);
		const base = owner ?? (source && file ? moduleOwner(source, file)?.fullName : `${target.objectType}.${target.name}`);
		const item = base && (await this.memberLayers(composition, base, source && source.key, fileVersion, token))?.owner;
		const type = await resolveValueType(description, this.typeLookup(project, composition, fileVersion, token, source && source.key,
			item || undefined, description, compositions), compositions);
		if (composition.revision !== this.revision(project.key)) { stale(); }
		return { status: 'ready', type, complete: type.complete, incomplete: type.incomplete[0] };
	}

	async queryObjects(project: ProjectRef, target: TargetDescriptor, fullName: string, fileVersion: FileVersion,
		token: Token, consumer?: object) {
		const composition = await this.composition(project, target, fileVersion, token, consumer);
		const item = composition && resolve(composition, fullName);
		if (!composition || !item || !confirmed(composition, item)) { return undefined; }
		return { item, roots: composition.roots, complete: composition.complete && composition.unconfirmedSources.size === 0,
			dependencies: [...composition.byKey.values()].filter(({ object }) => object.kind === 'CommonAttribute' ||
				object.kind === 'ChartOfAccounts' && object.sourceKey === item.object.sourceKey) };
	}

	async members(project: ProjectRef, target: TargetDescriptor, ref: MetadataObjectRef, section: string | undefined,
		fileVersion: FileVersion, token: Token, consumer?: object): Promise<MetadataMembersResult> {
		const composition = await this.composition(project, target, fileVersion, token, consumer);
		if (!composition) { return unavailable; }
		const sourceKey = target.sourceKind === 'bsl' ? target.sourceKey : undefined;
		const layer = await this.memberLayers(composition, ref, sourceKey, fileVersion, token);
		if (!layer) {
			return typeof ref !== 'string' && resolve(composition, ref) ?
				{ status: 'ready', members: [], complete: false, incomplete } : unavailable;
		}
		const { owner: item } = layer;
		const owner = item.object;
		const version = await fileVersion(owner.uri);
		const properties = await this.read(project, composition, item, version, token, !confirmed(composition, item));
		if (!properties) { return { status: 'ready', members: [], complete: false, incomplete }; }
		const declared = declaredMembers(properties, section);
		let complete = layer.complete;
		if (section === undefined) {
			const group = owner.kind[0].toLowerCase() + owner.kind.slice(1);
			const common: DeclaredMember[] = [];
			complete = await this.commonMembers(project, composition, owner, common, fileVersion, token) && complete;
			const standards = bslStandardAttributes(owner.kind, owner.name, { ...typeRecord(properties[group]), ...properties.register });
			complete &&= standards.complete;
			declared.unshift(...standards.fields.map(field =>
				({ name: field.name, aliases: field.aliases, kind: 'standardAttribute' as const, description: { types: field.types } })), ...common);
		}
		for (const addition of layer.additions) {
			const extraVersion = await fileVersion(addition.object.uri);
			const properties = await this.read(project, composition, addition, extraVersion, token, true);
			if (!properties) { complete = false; continue; }
			declared.push(...declaredMembers(properties, section, true).map(member => ({ ...member, originObject: addition.object })));
			if (await persistedVersion(addition.object.uri) !== extraVersion) { stale(); }
		}
		const members = new Map<string, MetadataMember>();
		for (const field of declared) {
			checkCancellation(token);
			const type = field.kind === 'table' ? valueType(undefined, [objectType('table', owner, field.name)]) :
				await resolveValueType(field.description, this.typeLookup(project, composition, fileVersion, token, sourceKey, item, field.description));
			members.set(field.name.toLowerCase(), { name: field.name, kind: field.kind, aliases: field.aliases, owner,
				origin: field.originObject?.fullName ?? owner.fullName, originObject: field.originObject ?? owner, type,
				...(field.kind === 'table' && { rowType: valueType(undefined, [objectType('row', owner, field.name)]) }) });
		}
		if (await persistedVersion(owner.uri) !== version || composition.revision !== this.revision(project.key)) { stale(); }
		return { status: 'ready', members: [...members.values()], complete, ...(!complete && { incomplete }) };
	}

	private async commonMembers(project: ProjectRef, composition: Composition, owner: MetadataObjectIdentity,
		fields: DeclaredMember[], fileVersion: FileVersion, token: Token): Promise<boolean> {
		let complete = true;
		for (const item of composition.byKey.values()) {
			if (item.object.kind !== 'CommonAttribute') { continue; }
			const dto = await this.read(project, composition, item, await fileVersion(item.object.uri), token);
			if (!dto) { complete = false; continue; }
			const props = typeRecord(dto.commonAttribute);
			const mode = memberNodes(dto.contentMembers).find(member =>
				typeof member.ref === 'string' && member.ref.toLowerCase() === owner.fullName.toLowerCase())?.mode;
			if (mode === 'USE' || (mode === undefined || mode === 'AUTO') && props.autoUse === 'USE') {
				fields.push({ name: item.object.name, aliases: [], kind: 'commonAttribute', description: typeDescription(props.type), originObject: item.object });
			}
		}
		return complete;
	}

	private async memberLayers(composition: Composition, ref: MetadataObjectRef, sourceKey: string | undefined,
		fileVersion: FileVersion, token: Token): Promise<{ readonly owner: Item; readonly additions: readonly Item[]; readonly complete: boolean } | undefined> {
		const exact = resolve(composition, ref);
		if (exact && confirmed(composition, exact)) { return { owner: exact, additions: [], complete: true }; }
		if (!sourceKey || !composition.complete || typeof ref !== 'string' && !exact) { return undefined; }
		const candidates = composition.layers.get((typeof ref === 'string' ? ref : exact!.object.fullName).toLowerCase()) ?? [];
		const owners = candidates.filter(item => !isAdopted(item.target.objectBelonging));
		const [owner] = owners;
		if (owners.length !== 1 || owner.object.sourceKey !== composition.roots[0].key ||
			typeof ref !== 'string' && exact !== owner && exact!.object.sourceKey !== sourceKey ||
			candidates.some(item => composition.unconfirmedSources.has(item.object.sourceKey))) { return undefined; }
		const additions = candidates.filter(item => item !== owner && item.object.sourceKey === sourceKey);
		if (additions.length) {
			const inheritance = (item: Item) => this.inheritance(composition, item, fileVersion, token);
			const base = await inheritance(owner);
			if (!base.uuid || !(await Promise.all(additions.map(async item => (await inheritance(item)).base === base.uuid))).every(Boolean)) {
				return undefined;
			}
		}
		return { owner, additions, complete: additions.length + 1 === candidates.length };
	}

	private async inheritance(composition: Composition, item: Item, fileVersion: FileVersion, token: Token) {
		const version = await fileVersion(item.object.uri);
		return shared(composition.inheritance, item.object.targetKey, version, token, async token => {
			const identity = await readMetadataInheritance(item.target.metadata!.objectFile, item.object);
			if (await persistedVersion(item.object.uri) !== version) { stale(); }
			checkCancellation(token);
			return identity;
		}, () => true);
	}

	private typeLookup(project: ProjectRef, composition: Composition, fileVersion: FileVersion, token: Token, sourceKey?: string,
		owner?: Item, description?: MetadataTypeDescription, compositions: readonly MetadataTypeComposition[] = []): MetadataTypeLookup {
		let generated: Promise<Map<string, MetadataTypeAlternative | undefined>> | undefined;
		return {
			checkCancellation: () => checkCancellation(token),
			identity: async (kind, name) => (await this.memberLayers(composition, `${kind}.${name}`, sourceKey, fileVersion, token))?.owner.object,
			enumerate: async kind => ({
				objects: [...composition.byKey.values()].filter(item => (!kind || item.object.kind === kind) && confirmed(composition, item))
					.map(item => item.object).sort(order),
				complete: composition.complete && !composition.unconfirmedSources.size && ![...composition.byName.values()].includes(undefined),
			}),
			typeId: async id => {
				generated ??= this.generatedTypes(project, composition, fileVersion, token, sourceKey, owner, description, compositions);
				return (await generated).get(id);
			},
			definition: async type => {
				const [family, name] = type.replace(/^cfg:/iu, '').split('.');
				if (!name || !identifier.test(name)) { return undefined; }
				const kind = family === 'DefinedType' ? 'DefinedType' : 'ChartOfCharacteristicTypes';
				const item = resolve(composition, `${kind}.${name}`);
				if (!item) {
					const type = kind === 'DefinedType' ? 'ОпределяемыйТип' : 'ПланВидовХарактеристик';
					for (const root of composition.roots) {
						const relative = objectFile(root.format, type, name);
						if (!relative) { continue; }
						try { await fileVersion(fileUri(path.join(root.root, relative))); }
						catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; } }
					}
					return undefined;
				}
				if (!confirmed(composition, item)) { return undefined; }
				const version = await fileVersion(item.object.uri);
				return shared(composition.definitions, item.object.targetKey, version, token, async token => {
					const dto = await this.read(project, composition, item, version, token);
					if (!dto) { return undefined; }
					const properties = typeRecord(dto?.[kind[0].toLowerCase() + kind.slice(1)]);
					const description = typeDescription(properties.type ?? properties.valueType ?? dto.type ?? dto.valueType);
					const value = declareType(description).entries.length ? description :
						await readTypeDefinition(item.target.metadata!.objectFile, item.object);
					if (await persistedVersion(item.object.uri) !== version) { stale(); }
					checkCancellation(token);
					return value;
				}, () => true);
			},
		};
	}

	private async generatedTypes(project: ProjectRef, composition: Composition, fileVersion: FileVersion, token: Token,
		sourceKey?: string, owner?: Item, description?: MetadataTypeDescription, compositions: readonly MetadataTypeComposition[] = []):
		Promise<Map<string, MetadataTypeAlternative | undefined>> {
		const objects = new Set<Item>();
		const declarations = [description ?? {}, ...compositions];
		if (owner) {
			objects.add(owner);
			const properties = await this.read(project, composition, owner, await fileVersion(owner.object.uri), token, !confirmed(composition, owner));
			for (const field of declaredMembers(properties)) {
				if (field.kind === 'table') {
					declarations.push(...declaredMembers(properties, field.name).map(member => member.description));
				} else { declarations.push(field.description); }
			}
		}
		for (const { canonicalName } of declarations.flatMap(declaration => declareType(declaration).entries)) {
			const found = /^cfg:([a-z]+?)(?:ref|object)\.(.+)$/iu.exec(canonicalName);
			const item = found && (await this.memberLayers(composition, `${found[1]}.${found[2]}`, sourceKey, fileVersion, token))?.owner;
			if (item) { objects.add(item); }
		}
		const result = new Map<string, MetadataTypeAlternative | undefined>();
		for (const item of objects) {
			checkCancellation(token);
			if ((await this.memberLayers(composition, item.object, sourceKey, fileVersion, token))?.owner !== item) { continue; }
			const { object, target } = item;
			const version = await fileVersion(object.uri);
			const entries = await shared(composition.generated, object.targetKey, version, token,
				async token => {
					const value = await readGeneratedTypes(target.metadata!.objectFile, object);
					checkCancellation(token);
					if (await persistedVersion(object.uri) !== version) { stale(); }
					return value;
				}, () => true);
			for (const [id, value] of entries) { result.set(id, result.has(id) ? undefined : value); }
		}
		return result;
	}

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
		const source = metadataSource(project, target, paths) ?? bslSource(project, target, paths);
		if (!source) { return undefined; }
		const base = source.kind === 'configuration' ? source : baseConfiguration(project, source, paths);
		const roots = base ? [base] : source.kind === 'extension' ? [source] : [];
		if (!roots.length) { return undefined; }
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
		}, value => value.inventoryComplete);
	}

	private async inventory(project: ProjectRef, roots: SourceRef[], versions: string[], revision: number, token: Token,
		stamp: string, unconfirmedSources: Set<string>): Promise<Composition> {
		let index: Index = { byKey: new Map(), byName: new Map() };
		const documents: Item[] = [];
		const layers = new Map<string, Item[]>();
		let complete = roots[0].kind === 'configuration';
		let inventoryComplete = complete;
		for (const [i, root] of roots.entries()) {
			const local = await this.metadata.inventory.get(project, root, versions[i], revision, token);
			complete &&= local.objectsComplete;
			inventoryComplete &&= local.complete;
			if (roots.length === 1) { index = { byKey: local.byKey, byName: local.byName }; }
			for (const item of local.byKey.values()) {
				checkCancellation(token);
				if (roots.length > 1) { addItem(index, item); }
				const key = item.object.fullName.toLowerCase();
				const group = layers.get(key) ?? [];
				group.push(item);
				layers.set(key, group);
				if (item.object.kind === 'Document') { documents.push(item); }
			}
		}
		documents.sort((a, b) => order(a.object, b.object));
		return { revision, stamp, complete, inventoryComplete, ...index, layers, documents, unconfirmedSources,
			properties: new Map(), relations: new Map(), consumers: new WeakMap(), roots, generated: new Map(), definitions: new Map(), inheritance: new Map() };
	}

	private async read(project: ProjectRef, composition: Composition, item: Item, version: string, token: Token,
		layered = false): Promise<MetadataProperties | undefined> {
		if (!layered && !confirmed(composition, item)) { return undefined; }
		const { target, object } = item;
		const key = layered ? `layer:${object.targetKey}` : object.targetKey;
		return shared(composition.properties, key, version, token, async token => {
			const { dto } = await this.metadata.read(project, {
				...target, metadata: { ...target.metadata!, targetVersion: version },
			}, token);
			if (!dto || dto.internalName !== object.name || typeof dto.kind !== 'string' || dto.kind.toLowerCase() !== object.kind.toLowerCase()) {
				throw new SourceDataError('sourceReadFailed', 'Ответ md-sparrow не соответствует объекту метаданных.');
			}
			if (!layered && hasAdoptedProperties(dto, dto.scalars, dto[dto.kind], dto.register)) { return undefined; }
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
