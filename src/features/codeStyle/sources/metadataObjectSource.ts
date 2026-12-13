import * as path from 'node:path';
import type * as vscode from 'vscode';
import { declaredMembers, type DeclaredMember } from '../analysis/metadata/metadataMembers';
import { declareType, objectType, resolveValueType, supportsObjectRepresentation, typeCompositions, typeDescription, typeRecord, valueType, type MetadataTypeLookup } from '../analysis/metadata/resolveTypes';
import type { MetadataMember, MetadataTypeComposition, MetadataTypeDescription } from '../analysis/metadata/valueTypes';
import type { QueryTableSchema } from '../analysis/sdbl/queryTableSchema';
import { hasAdoptedProperties, isAdopted } from '../../metadata/isAdopted';
import { persistedVersion } from '../core/sourceVersion';
import { validMetadataRef } from '../core/targetData';
import type { MetadataMembersReadResult, MetadataMembersSelection, MetadataObjectIdentity, MetadataObjectRef,
	MetadataPropertiesReadResult, MetadataPropertiesSelection, MetadataResolvedTypeResult,
	MetadataTypeAddress, ProjectRef, TargetDescriptor } from '../core/types';
import { bslStandardAttributes } from './bslStandardAttributes';
import { queryTableObjectKind } from '../../metadata/queryObjectKinds';
import { metadataCompositionIncomplete as incomplete, projectMembers } from './metadataMemberProjection';
import { fieldDefinition } from './queryMetadataDto';
import { objectFile } from '../../../shared/objectPaths';
import { fileUri } from './projectSource';
import { order, resolve, stale, type Item } from './metadataInventory';
import { checkCancellation } from './sharedMetadataRead';
import type { MetadataSourceProvider } from './metadataSource';
import { commonAttributeUse, effectiveProperties } from './metadataEffectiveProperties';
import { confirmed, requiresGroup, type Composition } from './metadataComposition';

type Token = vscode.CancellationToken;
type FileVersion = (uri: string) => Promise<string>;
type MemberCache<T> = WeakMap<object, Map<string, { result: Promise<T>; uris: Set<string> }>>;
const unavailable = { status: 'skipped' as const, reason: 'Объект метаданных отсутствует или неоднозначен.' };
const identifier = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;

export class MetadataObjectSource {
	private readonly memberTypes: MemberCache<MetadataMember> = new WeakMap();
	private readonly memberTables: MemberCache<QueryTableSchema | undefined> = new WeakMap();

	constructor(private readonly metadata: MetadataSourceProvider, private readonly revision: (projectKey: string) => number) {}

	async type(project: ProjectRef, target: TargetDescriptor, description: MetadataTypeDescription | MetadataTypeAddress, fileVersion: FileVersion,
		token: Token, consumer?: object, compositions?: readonly MetadataTypeComposition[], owner?: MetadataObjectIdentity): Promise<MetadataResolvedTypeResult> {
		let pending: Promise<Composition | undefined> | undefined;
		const address = 'representation' in description && validMetadataRef(description.object) ? description.object : undefined;
		const composition = () => pending ??= this.metadata.composition.snapshot(project, target, fileVersion, token, consumer, address);
		if ('representation' in description) {
			const { object, representation } = description;
			const snapshot = await composition();
			const ref = validMetadataRef(object) ? object : object.kind + '.' + object.name;
			const item = snapshot && resolve(snapshot, ref);
			const view = typeof ref === 'string' ? undefined : ref.view;
			const group = item && snapshot && !view && requiresGroup(snapshot, item)
				? await this.metadata.composition.readGroup(project, snapshot, item, fileVersion, token) : undefined;
			const resolved = group ? { ...group.object, provenance: group.provenance } : item && view ? { ...item.object, view } : item?.object;
			const known = resolved && supportsObjectRepresentation(representation, resolved) &&
				(typeof ref !== 'string' || (group ? group.ownerStatus === 'known' : !isAdopted(item?.target.objectBelonging)));
			const complete = !!known && (typeof ref !== 'string' || !!item && !!snapshot && confirmed(snapshot, item) && group?.complete !== false);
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

	async members(project: ProjectRef, target: TargetDescriptor, ref: MetadataObjectRef, section: string | undefined,
		fileVersion: FileVersion, token: Token, consumer?: object, selection?: MetadataMembersSelection): Promise<MetadataMembersReadResult> {
		const composition = await this.metadata.composition.snapshot(project, target, fileVersion, token, consumer, ref);
		if (!composition) { return unavailable; }
		const item = resolve(composition, ref);
		if (!item) { return unavailable; }
		const view = typeof ref === 'string' ? undefined : ref.view;
		const combined = await this.metadata.composition.readGroup(project, composition, item, fileVersion, token, view);
		if (typeof ref === 'string' && combined.ownerStatus === 'ambiguous') { return unavailable; }
		const { object: owner, layers } = combined;
		const { properties, origins, conflicts } = effectiveProperties(combined);
		const adopted = combined.ownerStatus === 'missing' || isAdopted(layers[0].item.target.objectBelonging) ||
			hasAdoptedProperties(properties, properties.scalars, properties[owner.kind[0].toLowerCase() + owner.kind.slice(1)]);
		const local = declaredMembers(properties, section, view ?? (adopted ? 'own' : undefined));
		const prefix = section ? section.toLowerCase() + '.' : '';
		const declared: DeclaredMember[] = local.fields.map(field => {
			const originObject = origins.get(prefix + field.name.toLowerCase());
			const source = originObject ? layers.find(layer => layer.item.object === originObject)?.properties : properties;
			return { ...field, originObject, compositions: source?.typeCompositions };
		});
		const ambiguous = [...conflicts].filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length))
			.filter(key => !key.includes('.') && !declared.some(field => field.name.toLowerCase() === key));
		let complete = combined.complete && (!adopted || !!view) && local.complete;
		if (section === undefined) {
			const group = owner.kind[0].toLowerCase() + owner.kind.slice(1);
			let standardProperties: Readonly<Record<string, unknown>> = { ...typeRecord(properties[group]), ...properties.register };
			if (!adopted && owner.kind === 'Document' && standardProperties.numerator &&
				(!selection || selection.select === 'names' || selection.names.some(name => /^(?:номер|number)$/iu.test(name)))) {
				const { numberLength, numberType } = await this.numberingProperties(project, composition, standardProperties.numerator, fileVersion, token, view);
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
		const version = JSON.stringify([view, ...layers.map(layer => [layer.item.object.targetKey, layer.version])]);
		const result = await projectMembers(declared, complete, selection, field => this.memberFact(this.memberTypes, cacheTarget,
			JSON.stringify([owner.sourceKey, owner.targetKey, section, version, field.originObject?.targetKey, field.kind, field.name, field.aliases]),
			fileVersion, async recordVersion => {
			checkCancellation(token);
			const lookup = this.typeLookup(project, async () => composition, recordVersion, token, async (name, definition, definitionVersion) => {
				if (adopted || field.kind === 'commonAttribute' || definition.object.sourceKey !== (field.originObject ?? owner).sourceKey || !queryTableObjectKind(owner.kind)) { return; }
				const address = section ? [owner.kind, owner.name, section] : [owner.kind, owner.name];
				// Определение могло измениться после чтения схемы для соседнего поля.
				const changed = definition.target.metadata?.targetVersion !== definitionVersion;
				const table = await this.memberFact(this.memberTables, cacheTarget,
					JSON.stringify([owner.targetKey, version, section, changed && [definition.object.targetKey, definitionVersion]]), recordVersion,
					capture => this.metadata.queryMetadata.read(project, target, address, capture, token, consumer, true, view ? owner : undefined));
				if (table?.kind !== (section ? 'tabularSection' : 'main')) { return; }
				return fieldDefinition(table, owner, field.name, name);
			}, view);
			const description = field.description();
			const resolved = field.kind === 'table' ? valueType(undefined, [objectType('table', owner, field.name)]) :
				field.kind === 'standardAttribute' && field.aliases.includes('Ref') ?
					valueType(declareType(description), [objectType('reference', owner)]) :
					await resolveValueType(description, lookup, typeCompositions(field.compositions));
			const path = prefix + field.name.toLowerCase() + '.type';
			const type = conflicts.has(path) ? valueType(resolved.declaration, resolved.alternatives,
				[{ key: 'metadata-property-conflict', reason: 'Противоречивое описание типа: ' + path }]) : resolved;
			return { name: field.name, kind: field.kind, aliases: field.aliases, owner,
				origin: field.originObject?.fullName ?? owner.fullName, originObject: field.originObject ?? owner, type,
				...(field.kind === 'table' && { rowType: valueType(undefined, [objectType('row', owner, field.name)]) }) };
		}), ambiguous);
		for (const layer of layers) {
			if (await persistedVersion(layer.item.object.uri) !== layer.version) { stale(); }
		}
		if (composition.revision !== this.revision(project.key)) { stale(); }
		checkCancellation(token);
		return result;
	}

	private async numberingProperties(project: ProjectRef, composition: Composition, name: unknown, fileVersion: FileVersion, token: Token,
		view?: 'local') {
		const item = typeof name === 'string' ? resolve(composition, name) : undefined;
		if (!item || item.object.kind !== 'DocumentNumerator' || !view && !confirmed(composition, item)) { return {}; }
		const group = await this.metadata.composition.readGroup(project, composition, item, fileVersion, token, view);
		return group.ownerStatus === 'known' ? typeRecord(effectiveProperties(group).properties.documentNumerator) : {};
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
		for (const layers of composition.layers.values()) {
			const { kind, name } = layers[0].object;
			if (kind !== 'CommonAttribute' || names && !names.has(name.toLowerCase())) { continue; }
			const item = resolve(composition, layers[0].object.fullName);
			if (!item) {
				if (!owner.view) { fields.push({ name, aliases: [], kind: 'commonAttribute', description: () => ({}), availability: 'unknown' }); }
				continue;
			}
			const group = await this.metadata.composition.readGroup(project, composition, item, fileVersion, token, owner.view);
			const { properties, origins } = effectiveProperties(group);
			const available = group.ownerStatus === 'known' ? commonAttributeUse(properties, owner) : undefined;
			if (available !== false) {
				fields.push({ name, aliases: [], kind: 'commonAttribute', description: () => typeDescription(typeRecord(properties.commonAttribute).type),
					originObject: origins.get('commonAttribute.type') ?? group.object, compositions: properties.typeCompositions,
					...(available === undefined && { availability: 'unknown' }) });
			}
		}
	}

	private typeLookup(project: ProjectRef, snapshot: () => Promise<Composition | undefined>, fileVersion: FileVersion, token: Token,
		fieldType?: (name: string, definition: Item, version: string) => Promise<ReturnType<typeof fieldDefinition>>, view?: 'local'): MetadataTypeLookup {
		const definition = async (type: string) => {
			const [family, name] = type.replace(/^cfg:/iu, '').split('.');
			if (!name || !identifier.test(name)) { return undefined; }
			const composition = await snapshot();
			if (!composition) { return undefined; }
			const kind = family === 'DefinedType' ? 'DefinedType' : 'ChartOfCharacteristicTypes';
			const item = resolve(composition, kind + '.' + name);
			if (item && (view || confirmed(composition, item))) {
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
		const readDefinition = async ({ composition, item, kind }: NonNullable<Awaited<ReturnType<typeof definition>>>) => {
			const group = await this.metadata.composition.readGroup(project, composition, item, fileVersion, token, view);
			const { properties: dto, conflicts } = effectiveProperties(group);
			if (conflicts.size || group.ownerStatus !== 'known') { return {}; }
			const properties = typeRecord(dto[kind[0].toLowerCase() + kind.slice(1)]);
			const description = typeDescription(properties.type ?? properties.valueType ?? dto.type ?? dto.valueType);
			return declareType(description).entries.length ? description : undefined;
		};
		const identity = async (composition: Composition, item: Item) => {
			if (view) { return { ...item.object, view }; }
			if (!confirmed(composition, item)) { return undefined; }
			if (!requiresGroup(composition, item)) { return item.object; }
			const group = await this.metadata.composition.readGroup(project, composition, item, fileVersion, token);
			return group.ownerStatus === 'known' ? { ...group.object, provenance: group.provenance } : undefined;
		};
		return {
			checkCancellation: () => checkCancellation(token),
			identity: async (kind, name) => {
				const composition = await snapshot();
				if (!composition) { return undefined; }
				const item = resolve(composition, kind + '.' + name);
				return item && identity(composition, item);
			},
			enumerate: async kind => {
				const composition = await snapshot();
				if (!composition) { return { objects: [], complete: false }; }
				const objects: MetadataObjectIdentity[] = [];
				let complete = composition.complete && !composition.unconfirmedSources.size;
				for (const [key, layers] of composition.layers) {
					const { object } = layers[0];
					if (kind ? object.kind !== kind : !supportsObjectRepresentation('reference', object)) { continue; }
					const item = composition.byName.get(key);
					const resolved = item && await identity(composition, item);
					if (resolved) { objects.push(resolved); }
					else { complete = false; }
				}
				return { objects: objects.sort(order), complete };
			},
			embeddedDefinition: async (name, nested) => {
				const found = await definition(name);
				if (!found) { return undefined; }
				if (nested && found.item.target.metadata?.targetVersion !== found.version) { stale(); }
				const layers = found.composition.layers.get(found.item.object.fullName.toLowerCase());
				return layers && layers.length > 1 ? readDefinition(found) : undefined;
			},
			definition: async name => {
				const found = await definition(name);
				if (!found) { return undefined; }
				const { item, kind, version } = found;
				const description = await readDefinition(found);
				if (description) { return description; }
				if (kind !== 'DefinedType' || !fieldType) { return undefined; }
				const fallback = await fieldType(name, item, version);
				if (await persistedVersion(item.object.uri) !== version) { stale(); }
				return fallback;
			},
		};
	}

	async properties(project: ProjectRef, target: TargetDescriptor, ref: MetadataObjectRef, fileVersion: FileVersion,
		token: Token, consumer?: object, selection?: MetadataPropertiesSelection): Promise<MetadataPropertiesReadResult> {
		const composition = await this.metadata.composition.snapshot(project, target, fileVersion, token, consumer, ref);
		if (!composition) { return unavailable; }
		const item = resolve(composition, ref);
		if (!item) { return unavailable; }
		const group = await this.metadata.composition.readGroup(project, composition, item, fileVersion, token, typeof ref === 'string' ? undefined : ref.view);
		if (typeof ref === 'string' && group.ownerStatus === 'ambiguous') { return unavailable; }
		if (group.ownerStatus === 'missing') {
			return { status: 'ready', object: group.object, provenance: group.provenance, complete: false, incomplete };
		}
		const { properties, origins, conflicts } = effectiveProperties(group);
		const selectedPaths = selection && new Set<string>(selection.select);
		const issues = [...conflicts].filter(path => !selectedPaths || selectedPaths.has(path));
		const entries = [...origins].filter(([path]) => !selectedPaths || selectedPaths.has(path));
		const provenance = issues.length ? { ...group.provenance, issues: [...group.provenance.issues, ...issues] } : group.provenance;
		const details = { status: 'ready' as const, object: group.object, provenance,
			...(entries.length && { propertyOrigins: Object.fromEntries(entries) }) };
		let complete = group.complete && !issues.length;
		const reason = issues.length ? { key: 'metadata-property-conflict', reason: 'Неоднозначные свойства: ' + issues.join(', ') } : incomplete;
		if (!selection) { return { ...details, properties, complete, ...(!complete && { incomplete: reason }) }; }
		const selected: Record<string, Record<string, unknown>> = {};
		for (const key of selection.select) {
			const [group, field] = key.split('.');
			const value = typeRecord(properties[group])[field];
			const known = field === 'posting' ? value === 'ALLOW' || value === 'DENY' :
				field === 'writeMode' ? value === 'INDEPENDENT' || value === 'RECORDER_SUBORDINATE' : typeof value === 'boolean';
			if (known) { (selected[group] ??= {})[field] = value; }
			else { complete = false; }
		}
		return { ...details,
			properties: { ...selected, kind: item.object.kind, internalName: item.object.name }, complete, ...(!complete && { incomplete: reason }) };
	}
}
