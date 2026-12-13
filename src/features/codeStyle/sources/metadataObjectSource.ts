import * as path from 'node:path';
import type * as vscode from 'vscode';
import { METADATA_TYPES, moduleFile, objectFile, typeDirectory, type ModuleKind } from '../../../shared/objectPaths';
import { declaredMembers, memberNodes, type DeclaredMember } from '../analysis/metadata/metadataMembers';
import { declareType, objectType, resolveValueType, supportsObjectRepresentation, typeCompositions, typeDescription, typeRecord, valueType, type MetadataTypeLookup } from '../analysis/metadata/resolveTypes';
import type { MetadataMember, MetadataTypeComposition, MetadataTypeDescription } from '../analysis/metadata/valueTypes';
import type { QueryTableSchema } from '../analysis/sdbl/queryTableSchema';
import { hasAdoptedProperties, isAdopted } from '../../metadata/isAdopted';
import { ensureMdSparrowRuntime } from '../../metadata/mdSparrowBootstrap';
import { runtimeSalt } from '../../metadata/mdSparrowCache';
import { persistedVersion, SourceDataError } from '../core/sourceVersion';
import { validMetadataRef } from '../core/targetData';
import type { MetadataApi, MetadataDirection, MetadataMembersReadResult, MetadataMembersSelection, MetadataObjectIdentity, MetadataObjectRef,
	MetadataProperties, MetadataPropertiesReadResult, MetadataPropertiesSelection, MetadataRelationsReadResult, MetadataResolvedTypeResult,
	MetadataTypeAddress, ProjectRef, SourceRef, TargetDescriptor } from '../core/types';
import { baseConfiguration, bslSource } from './metadataOwnership';
import { normalizeMetadataObjectType } from '../../metadata/metadataObjectSectionProfiles';
import { bslStandardAttributes } from './bslStandardAttributes';
import { queryTableObjectKind } from '../../metadata/queryObjectKinds';
import { metadataCompositionIncomplete as incomplete, projectMembers } from './metadataMemberProjection';
import type { MetadataSourceProvider } from './metadataSource';
import { filePath, fileUri, prepareProjectSources, sameFile } from './projectSource';
import { addItem, metadataSource, order, resolve, stale, type Index, type Item } from './metadataInventory';
import { fieldDefinition } from './queryMetadataDto';
import { checkCancellation, shared, type Entry } from './sharedMetadataRead';

type Token = vscode.CancellationToken;
type FileVersion = (uri: string) => Promise<string>;
type MemberCache<T> = WeakMap<object, Map<string, { result: Promise<T>; uris: Set<string> }>>;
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
};
const registers = new Set(['InformationRegister', 'AccumulationRegister', 'AccountingRegister', 'CalculationRegister']);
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
	private readonly memberTypes: MemberCache<MetadataMember> = new WeakMap();
	private readonly memberTables: MemberCache<QueryTableSchema | undefined> = new WeakMap();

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
		const complete = !isAdopted(local.target.objectBelonging);
		return { status: 'ready', object: local.object, moduleKind: module.moduleKind, complete, ...(!complete && { incomplete }) };
	}

	async type(project: ProjectRef, target: TargetDescriptor, description: MetadataTypeDescription | MetadataTypeAddress, fileVersion: FileVersion,
		token: Token, consumer?: object, compositions?: readonly MetadataTypeComposition[], owner?: MetadataObjectIdentity): Promise<MetadataResolvedTypeResult> {
		let pending: Promise<Composition | undefined> | undefined;
		const composition = () => pending ??= this.composition(project, target, fileVersion, token, consumer);
		if ('representation' in description) {
			const { object, representation } = description;
			const snapshot = await composition();
			const ref = validMetadataRef(object) ? object : object.kind + '.' + object.name;
			const item = snapshot && resolve(snapshot, ref);
			const resolved = item?.object;
			const known = resolved && supportsObjectRepresentation(representation, resolved) &&
				(typeof ref !== 'string' || !isAdopted(item.target.objectBelonging));
			const complete = !!known && (typeof ref !== 'string' || !!snapshot && confirmed(snapshot, item));
			const type = valueType(undefined, known ? [objectType(representation, resolved)] : [], complete ? [] : [incomplete]);
			return { status: 'ready', type, complete, ...(!complete && { incomplete }) };
		}
		const ownerVersion = compositions?.length && owner ? await fileVersion(owner.uri) : undefined;
		const type = await resolveValueType(description, this.typeLookup(project, composition, fileVersion, token), compositions);
		if (ownerVersion && await persistedVersion(owner!.uri) !== ownerVersion) { stale(); }
		const snapshot = await pending;
		if (snapshot && snapshot.revision !== this.revision(project.key)) { stale(); }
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
		fileVersion: FileVersion, token: Token, consumer?: object, selection?: MetadataMembersSelection): Promise<MetadataMembersReadResult> {
		const composition = await this.composition(project, target, fileVersion, token, consumer);
		if (!composition) { return unavailable; }
		const item = resolve(composition, ref);
		if (!item) { return unavailable; }
		const owner = item.object;
		let complete = confirmed(composition, item) && composition.unconfirmedSources.size === 0;
		const version = await fileVersion(owner.uri);
		const properties = await this.read(project, composition, item, version, token, !complete);
		const adopted = isAdopted(item.target.objectBelonging) ||
			hasAdoptedProperties(properties, properties?.scalars, properties?.[owner.kind[0].toLowerCase() + owner.kind.slice(1)]);
		const local = declaredMembers(properties, section, adopted);
		const declared: DeclaredMember[] = local.fields.map(field => ({ ...field, compositions: properties?.typeCompositions }));
		complete &&= !!properties && !adopted && local.complete;
		if (properties && section === undefined) {
			const group = owner.kind[0].toLowerCase() + owner.kind.slice(1);
			let standardProperties: Readonly<Record<string, unknown>> = { ...typeRecord(properties[group]), ...properties.register };
			if (!adopted && owner.kind === 'Document' && standardProperties.numerator &&
				(!selection || selection.select === 'names' || selection.names.some(name => /^(?:номер|number)$/iu.test(name)))) {
				const { numberLength, numberType } = await this.numberingProperties(project, composition, standardProperties.numerator, fileVersion, token);
				standardProperties = { ...standardProperties, numberLength, numberType };
			}
			const standards = bslStandardAttributes(owner.kind, owner.name, standardProperties);
			const common: DeclaredMember[] = [];
			if (adopted) { declared.unshift(...standards.fields.filter(field => field.aliases.includes('Ref'))); }
			else {
				await this.commonMembers(project, composition, owner, common, fileVersion, token, selection);
				complete &&= standards.complete;
				declared.unshift(...standards.fields, ...common);
			}
		}
		const scope = consumer && 'metadataTarget' in consumer && consumer.metadataTarget;
		const cacheTarget = scope && typeof scope === 'object' ? scope : {};
		const result = await projectMembers(declared, complete, selection, field => this.memberFact(this.memberTypes, cacheTarget,
			JSON.stringify([owner.sourceKey, owner.targetKey, section, version, field.originObject?.targetKey, field.kind, field.name, field.aliases]),
			fileVersion, async recordVersion => {
			checkCancellation(token);
			const lookup = this.typeLookup(project, async () => composition, recordVersion, token, async (name, definition, definitionVersion) => {
				if (adopted || field.originObject || definition.object.sourceKey !== owner.sourceKey || !queryTableObjectKind(owner.kind)) { return; }
				const address = section ? [owner.kind, owner.name, section] : [owner.kind, owner.name];
				// Определение могло измениться после чтения схемы для соседнего поля.
				const changed = definition.target.metadata?.targetVersion !== definitionVersion;
				const table = await this.memberFact(this.memberTables, cacheTarget,
					JSON.stringify([owner.targetKey, version, section, changed && [definition.object.targetKey, definitionVersion]]), recordVersion,
					capture => this.metadata.queryMetadata.read(project, target, address, capture, token, consumer, true));
				if (table?.kind !== (section ? 'tabularSection' : 'main')) { return; }
				return fieldDefinition(table, owner, field.name, name);
			});
			const description = field.description();
			const type = field.kind === 'table' ? valueType(undefined, [objectType('table', owner, field.name)]) :
				field.kind === 'standardAttribute' && field.aliases.includes('Ref') ?
					valueType(declareType(description), [objectType('reference', owner)]) :
					await resolveValueType(description, lookup, typeCompositions(field.compositions));
			return { name: field.name, kind: field.kind, aliases: field.aliases, owner,
				origin: field.originObject?.fullName ?? owner.fullName, originObject: field.originObject ?? owner, type,
				...(field.kind === 'table' && { rowType: valueType(undefined, [objectType('row', owner, field.name)]) }) };
		}));
		if (await persistedVersion(owner.uri) !== version || composition.revision !== this.revision(project.key)) { stale(); }
		checkCancellation(token);
		return result;
	}

	private async numberingProperties(project: ProjectRef, composition: Composition, name: unknown, fileVersion: FileVersion, token: Token) {
		const item = typeof name === 'string' ? resolve(composition, name) : undefined;
		if (!item || item.object.kind !== 'DocumentNumerator' || !confirmed(composition, item)) { return {}; }
		const version = await fileVersion(item.object.uri);
		const properties = await this.read(project, composition, item, version, token);
		if (await persistedVersion(item.object.uri) !== version) { stale(); }
		return typeRecord(properties?.documentNumerator);
	}

	private async memberFact<T>(entries: MemberCache<T>, target: object, key: string, fileVersion: FileVersion,
		read: (fileVersion: FileVersion) => Promise<T>): Promise<T> {
		let cache = entries.get(target);
		if (!cache) { entries.set(target, cache = new Map()); }
		const pending = cache.get(key);
		if (!pending) {
			const uris = new Set<string>();
			const result = read(uri => { uris.add(uri); return fileVersion(uri); });
			cache.set(key, { uris, result });
			return result;
		}
		const result = await pending.result;
		for (const uri of pending.uris) {
			try { await fileVersion(uri); }
			catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; } }
		}
		return result;
	}

	private async commonMembers(project: ProjectRef, composition: Composition, owner: MetadataObjectIdentity,
		fields: DeclaredMember[], fileVersion: FileVersion, token: Token, selection?: MetadataMembersSelection): Promise<void> {
		const names = selection && 'names' in selection && new Set(selection.names.map(name => name.toLowerCase()));
		for (const item of composition.byKey.values()) {
			if (item.object.kind !== 'CommonAttribute' || names && !names.has(item.object.name.toLowerCase())) { continue; }
			const version = await fileVersion(item.object.uri);
			const dto = await this.read(project, composition, item, version, token);
			const props = typeRecord(dto?.commonAttribute);
			const modes = memberNodes(dto?.contentMembers).filter(member =>
				typeof member.ref === 'string' && member.ref.toLowerCase() === owner.fullName.toLowerCase()).map(member => member.mode);
			const [mode] = modes;
			const available = modes.length > 1 ? undefined : mode === 'USE' ? true : mode === 'DONT_USE' ? false :
				mode === undefined || mode === 'AUTO' ? props.autoUse === 'USE' ? true : props.autoUse === 'DONT_USE' ? false : undefined : undefined;
			if (available !== false) {
				fields.push({ name: item.object.name, aliases: [], kind: 'commonAttribute', description: () => typeDescription(props.type),
					originObject: item.object, compositions: dto?.typeCompositions, ...(available === undefined && { availability: 'unknown' }) });
			}
			if (await persistedVersion(item.object.uri) !== version) { stale(); }
		}
	}

	private typeLookup(project: ProjectRef, snapshot: () => Promise<Composition | undefined>, fileVersion: FileVersion, token: Token,
		fieldType?: (name: string, definition: Item, version: string) => Promise<ReturnType<typeof fieldDefinition>>): MetadataTypeLookup {
		const definition = async (type: string) => {
			const [family, name] = type.replace(/^cfg:/iu, '').split('.');
			if (!name || !identifier.test(name)) { return undefined; }
			const composition = await snapshot();
			if (!composition) { return undefined; }
			const kind = family === 'DefinedType' ? 'DefinedType' : 'ChartOfCharacteristicTypes';
			const item = resolve(composition, kind + '.' + name);
			if (item && confirmed(composition, item)) {
				return { composition, item, kind, version: await fileVersion(item.object.uri) };
			}
			const platformKind = kind === 'DefinedType' ? 'ОпределяемыйТип' : 'ПланВидовХарактеристик';
			for (const root of composition.roots) {
				const relative = objectFile(root.format, platformKind, name);
				if (!relative) { continue; }
				try { await fileVersion(fileUri(path.join(root.root, relative))); }
				catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; } }
			}
			return undefined;
		};
		return {
			checkCancellation: () => checkCancellation(token),
			identity: async (kind, name) => {
				const composition = await snapshot();
				const item = composition && resolve(composition, kind + '.' + name);
				return item && composition && confirmed(composition, item) ? item.object : undefined;
			},
			enumerate: async kind => {
				const composition = await snapshot();
				if (!composition) { return { objects: [], complete: false }; }
				return {
					objects: [...composition.byKey.values()].filter(item => (!kind || item.object.kind === kind) && confirmed(composition, item))
						.map(item => item.object).sort(order),
					complete: composition.complete && !composition.unconfirmedSources.size && ![...composition.byName.values()].includes(undefined),
				};
			},
			definitionVersion: async (name, nested) => {
				const found = await definition(name);
				if (nested && found && found.item.target.metadata?.targetVersion !== found.version) { stale(); }
			},
			definition: async name => {
				const found = await definition(name);
				if (!found) { return undefined; }
				const { composition, item, kind, version } = found;
				const dto = await this.read(project, composition, item, version, token);
				if (await persistedVersion(item.object.uri) !== version) { stale(); }
				if (!dto) { return undefined; }
				const properties = typeRecord(dto[kind[0].toLowerCase() + kind.slice(1)]);
				const description = typeDescription(properties.type ?? properties.valueType ?? dto.type ?? dto.valueType);
				if (declareType(description).entries.length) { return description; }
				if (kind !== 'DefinedType' || !fieldType) { return undefined; }
				const fallback = await fieldType(name, item, version);
				if (await persistedVersion(item.object.uri) !== version) { stale(); }
				return fallback;
			},
		};
	}

	async properties(project: ProjectRef, target: TargetDescriptor, ref: MetadataObjectRef, fileVersion: FileVersion,
		token: Token, consumer?: object, selection?: MetadataPropertiesSelection): Promise<MetadataPropertiesReadResult> {
		const composition = await this.composition(project, target, fileVersion, token, consumer);
		if (!composition) { return unavailable; }
		const item = resolve(composition, ref);
		if (!item) { return unavailable; }
		const version = await fileVersion(item.object.uri);
		const properties = await this.read(project, composition, item, version, token);
		if (await persistedVersion(item.object.uri) !== version || composition.revision !== this.revision(project.key)) { stale(); }
		checkCancellation(token);
		if (!properties) { return { status: 'ready', object: item.object, complete: false, incomplete }; }
		let complete = composition.unconfirmedSources.size === 0;
		if (!selection) { return { status: 'ready', object: item.object, properties, complete, ...(!complete && { incomplete }) }; }
		const selected: Record<string, Record<string, unknown>> = {};
		for (const key of selection.select) {
			const [group, field] = key.split('.');
			const value = typeRecord(properties[group])[field];
			const known = field === 'posting' ? value === 'ALLOW' || value === 'DENY' :
				field === 'writeMode' ? value === 'INDEPENDENT' || value === 'RECORDER_SUBORDINATE' : typeof value === 'boolean';
			if (known) { (selected[group] ??= {})[field] = value; }
			else { complete = false; }
		}
		return { status: 'ready', object: item.object,
			properties: { ...selected, kind: item.object.kind, internalName: item.object.name }, complete, ...(!complete && { incomplete }) };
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
		const complete = composition.unconfirmedSources.size === 0 && (direction === 'outgoing' || index.incomingComplete) &&
			!index.uncertain.has(object.targetKey) && confirmed(composition, item);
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
			properties: new Map(), relations: new Map(), consumers: new WeakMap(), roots };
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
