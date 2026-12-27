import type { FileVersion } from '../../contracts/inputs';
import type * as vscode from 'vscode';
import type { DeclaredMember } from '../../analysis/metadata/metadataMembers';
import { declareType, objectType, resolveValueType, supportsObjectRepresentation, typeCompositions, typeDescription, typeRecord, valueType, type MetadataTypeLookup } from '../../analysis/metadata/resolveTypes';
import type { MetadataMember, MetadataTypeComposition, MetadataTypeDescription } from '../../analysis/metadata/valueTypes';
import type { QueryTableSchema } from '../../analysis/sdbl/queryTableSchema';
import { isAdopted } from './isAdopted';
import { InputGroup, groupOf } from '../freshness/inputGroups';
import { createSourceCache, createWeakCache } from '../../cache/cache';
import { validMetadataRef, validPropertiesRequestSelection } from '../../core/requests/metadataRequest';
import { memberPath } from '../../core/metadata/metadataPropertyKeys';
import type { MetadataMemberConsumer } from '../../contracts/sourceProvider';
import type {
	MetadataMembersReadResult, MetadataMembersSelection, MetadataPropertiesReadResult, MetadataPropertiesSelection, MetadataPropertiesRequestSelection, MetadataStorageReadResult, MetadataStorageSelection,
	MetadataResolvedTypeResult, MetadataTypeAddress,
} from '../../contracts/metadata';
import type { MetadataObjectIdentity, MetadataObjectRef, ProjectRef, TargetDescriptor } from '../../contracts/targets';
import { bslStandardAttributes } from './bslStandardAttributes';
import { numberingType } from './composition/standardNumbering';
import { queryTableObjectKind } from './queries/queryObjectKinds';
import { metadataCompositionIncomplete as incomplete, projectMembers } from './composition/metadataMemberProjection';
import { fieldDefinition } from './queries/queryMetadataDto';
import { order, resolve, stale, type Item } from './metadataInventory';
import { checkCancellation } from '../../core/sourceError';
import type { MetadataSourceProvider } from './metadataSource';
import { commonAttributeUse, effectiveProperties, memberTypeConflict, publicProperties, withTypeConflict } from './composition/metadataEffectiveProperties';
import { metadataDeclaredMembers } from './composition/metadataDeclaredMembers';
import { metadataStorageStructure, storageKind } from './metadataStorageStructure';
import { emptyStorageStructure, storageSelection, storageSelectionNeedsRead } from '../../core/metadata/metadataStorageSelection';
import { projectProperties } from './composition/metadataPropertyProjection';
import { confirmed, lookup, observeRoots, requiresGroup, type Composition } from './composition/metadataComposition';

type Token = vscode.CancellationToken;
const unavailable = { status: 'skipped' as const, reason: 'Объект метаданных отсутствует или неоднозначен.' };
const identifier = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;

function memberCache<T>() {
	return createWeakCache((_: object) => createSourceCache<string, { result: Promise<T>; group: InputGroup }>());
}

export class MetadataObjectSource {
	private readonly memberTypes = memberCache<MetadataMember>();
	private readonly memberTables = memberCache<QueryTableSchema | undefined>();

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
			const item = snapshot && lookup(snapshot, fileVersion, ref);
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
		if (compositions?.length && owner) { await fileVersion(owner.uri); }
		const type = await resolveValueType(description, this.typeLookup(project, composition, fileVersion, token), compositions);
		const snapshot = await pending;
		if (snapshot && snapshot.revision !== this.revision(project.key)) { stale(); }
		return { status: 'ready', type, complete: type.complete, incomplete: type.incomplete[0] };
	}

	async members(project: ProjectRef, target: TargetDescriptor, ref: MetadataObjectRef, section: string | undefined,
		fileVersion: FileVersion, token: Token, consumer?: MetadataMemberConsumer, selection?: MetadataMembersSelection): Promise<MetadataMembersReadResult> {
		const composition = await this.metadata.composition.snapshot(project, target, fileVersion, token, consumer, ref);
		if (!composition) { return unavailable; }
		const item = lookup(composition, fileVersion, ref);
		if (!item) { return unavailable; }
		const view = typeof ref === 'string' ? undefined : ref.view;
		const combined = await this.metadata.composition.readGroup(project, composition, item, fileVersion, token, view);
		if (typeof ref === 'string' && combined.ownerStatus === 'ambiguous') { return unavailable; }
		const { object: owner, layers } = combined;
		const cacheTarget = consumer?.metadataTarget ?? {};
		const { indexed, ambiguous, properties, conflicts, adopted, complete: declaredComplete } =
			metadataDeclaredMembers(cacheTarget, combined, section, view);
		let complete = declaredComplete;
		const additional: DeclaredMember[] = [];
		if (section === undefined) {
			const group = owner.kind[0].toLowerCase() + owner.kind.slice(1);
			let standardProperties: Readonly<Record<string, unknown>> = { ...typeRecord(properties[group]), ...properties.register };
			if (!adopted && owner.kind === 'Document' && (standardProperties.numerator || conflicts.has('document.numerator')) &&
				(!selection || selection.select === 'names' || selection.names.some(name => /^(?:номер|number)$/iu.test(name)))) {
				const { numberLength, numberType, numberAllowedLength } = await this.numberingProperties(project, composition,
					standardProperties.numerator, fileVersion, token, view);
				standardProperties = { ...standardProperties, numberLength, numberType, numberAllowedLength };
			}
			const standards = bslStandardAttributes(owner.kind, owner.name, standardProperties);
			if (adopted) { additional.push(...standards.fields.filter(field => field.aliases.includes('Ref'))); }
			else {
				additional.push(...standards.fields);
				await this.commonMembers(project, composition, owner, additional, fileVersion, token, selection);
				complete &&= standards.complete;
			}
		}
		const version = JSON.stringify([view, ...layers.map(layer => [layer.item.object.targetKey, layer.version])]);
		const result = await projectMembers(indexed, complete, selection, field => this.memberFact(this.memberTypes, cacheTarget,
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
			let type = resolved;
			if (field.kind === 'standardAttribute' && field.aliases.includes('Recorder')) {
				type = await this.metadata.consumers.recorderType(project, target, owner, resolved, recordVersion, token, consumer);
			} else if (conflicts.size && field.kind !== 'table') {
				const path = memberPath(field.kind, field.name, section);
				const issue = memberTypeConflict(conflicts, path);
				if (issue) { type = withTypeConflict(resolved, issue); }
			}
			return { name: field.name, kind: field.kind, aliases: field.aliases, owner,
				origin: field.originObject?.fullName ?? owner.fullName, originObject: field.originObject ?? owner, type,
				...(field.kind === 'table' && { rowType: valueType(undefined, [objectType('row', owner, field.name)]) }) };
		}), ambiguous, additional);
		if (composition.revision !== this.revision(project.key)) { stale(); }
		checkCancellation(token);
		return result;
	}

	async documentNumberType(project: ProjectRef, target: TargetDescriptor, owner: MetadataObjectIdentity, fileVersion: FileVersion,
		token: Token, consumer?: object): Promise<MetadataTypeDescription | undefined> {
		const composition = await this.metadata.composition.snapshot(project, target, fileVersion, token, consumer, owner);
		const item = composition && lookup(composition, fileVersion, owner);
		if (!composition || !item) { return {}; }
		const group = await this.metadata.composition.readGroup(project, composition, item, fileVersion, token, owner.view);
		const { properties, conflicts } = effectiveProperties(group);
		if (group.ownerStatus !== 'known' || conflicts.has('document.numerator')) { return {}; }
		const name = properties.document?.numerator;
		if (!name) { return undefined; }
		return numberingType('Number', await this.numberingProperties(project, composition, name, fileVersion, token, owner.view));
	}

	private async numberingProperties(project: ProjectRef, composition: Composition, name: unknown, fileVersion: FileVersion, token: Token,
		view?: 'local') {
		const item = typeof name === 'string' ? lookup(composition, fileVersion, name) : undefined;
		if (!item || item.object.kind !== 'DocumentNumerator' || !view && !confirmed(composition, item)) { return {}; }
		const group = await this.metadata.composition.readGroup(project, composition, item, fileVersion, token, view);
		return group.ownerStatus === 'known' ? typeRecord(effectiveProperties(group).properties.documentNumerator) : {};
	}

	private async memberFact<T>(entries: ReturnType<typeof memberCache<T>>, target: object, key: string, fileVersion: FileVersion,
		read: (fileVersion: FileVersion) => Promise<T>): Promise<T> {
		const current = groupOf(fileVersion);
		if (!current) { return read(fileVersion); }
		const pending = entries.getOrCompute(target).getOrCompute(key, () => {
			const group = new InputGroup(current.inputs);
			return { group, result: read(group.reader()) };
		});
		try { return await pending.result; }
		finally { current.include(pending.group); }
	}

	private async commonMembers(project: ProjectRef, composition: Composition, owner: MetadataObjectIdentity,
		fields: DeclaredMember[], fileVersion: FileVersion, token: Token, selection?: MetadataMembersSelection): Promise<void> {
		if (selection && 'names' in selection) {
			for (const name of selection.names) { lookup(composition, fileVersion, 'CommonAttribute.' + name); }
		} else { observeRoots(composition, fileVersion, { reason: 'kind', kind: 'CommonAttribute' }); }
		const groups = selection && 'names' in selection
			? [...new Set(selection.names.map(name => name.toLowerCase()))].map(name => composition.layers.get('commonattribute.' + name))
			: composition.layers.values();
		for (const layers of groups) {
			if (!layers) { continue; }
			const { kind, name } = layers[0].object;
			if (kind !== 'CommonAttribute') { continue; }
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
			const item = lookup(composition, fileVersion, kind + '.' + name);
			if (item && (view || confirmed(composition, item))) {
				return { composition, item, kind, version: await fileVersion(item.object.uri) };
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
				const item = lookup(composition, fileVersion, kind + '.' + name);
				return item && identity(composition, item);
			},
			enumerate: async kind => {
				const composition = await snapshot();
				if (!composition) { return { objects: [], complete: false }; }
				observeRoots(composition, fileVersion, kind ? { reason: 'kind', kind } : { reason: 'all' });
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
				return fieldType(name, item, version);
			},
		};
	}

	async properties(project: ProjectRef, target: TargetDescriptor, ref: MetadataObjectRef, fileVersion: FileVersion,
		token: Token, consumer?: object, selection?: MetadataPropertiesSelection): Promise<MetadataPropertiesReadResult>;
	async properties(project: ProjectRef, target: TargetDescriptor, ref: MetadataObjectRef, fileVersion: FileVersion,
		token: Token, consumer: object | undefined, selection: { readonly storageStructure: MetadataStorageSelection }): Promise<MetadataStorageReadResult>;
	async properties(project: ProjectRef, target: TargetDescriptor, ref: MetadataObjectRef, fileVersion: FileVersion,
		token: Token, consumer?: object, selection?: MetadataPropertiesRequestSelection): Promise<MetadataPropertiesReadResult | MetadataStorageReadResult>;
	async properties(project: ProjectRef, target: TargetDescriptor, ref: MetadataObjectRef, fileVersion: FileVersion,
		token: Token, consumer?: object, selection?: MetadataPropertiesRequestSelection): Promise<MetadataPropertiesReadResult | MetadataStorageReadResult> {
		const storage = selection && 'storageStructure' in selection ? storageSelection(selection.storageStructure) : undefined;
		if (selection && 'storageStructure' in selection && (!validPropertiesRequestSelection(selection) || !storage ||
			typeof ref === 'string' || ref.view !== 'local' ||
			target.sourceKind === 'metadata' && target.targetKey === ref.targetKey && !storageKind(target.objectType))) { return unavailable; }
		if (storage && !storageSelectionNeedsRead(storage)) {
			checkCancellation(token);
			return emptyStorageStructure(target, ref, storage, project) ?? unavailable;
		}
		const composition = await this.metadata.composition.snapshot(project, target, fileVersion, token, consumer, ref);
		if (!composition) { return unavailable; }
		// The current local descriptor is already selected by exact identity. Its owner/configuration
		// versions (and supplement files) are tracked directly; no inventory name lookup is needed.
		const localSelf = storage && typeof ref !== 'string' && ref.sourceKey === target.sourceKey &&
			ref.targetKey === target.targetKey && target.sourceKind === 'metadata';
		const item = localSelf ? resolve(composition, ref) : lookup(composition, fileVersion, ref);
		if (!item) { return unavailable; }
		if (storage && (!storageKind(item.object.kind) || composition.byName.get(item.object.fullName.toLowerCase()) !== item ||
			localSelf && item.object.uri !== target.uri)) { return unavailable; }
		const group = await this.metadata.composition.readGroup(project, composition, item, fileVersion, token, typeof ref === 'string' ? undefined : ref.view);
		if (storage) {
			return metadataStorageStructure(this.metadata.reads, project, group, storage, fileVersion, token, composition.revision, () => {
				if (composition.revision !== this.revision(project.key)) { stale(); }
			});
		}
		if (typeof ref === 'string' && group.ownerStatus === 'ambiguous') { return unavailable; }
		if (group.ownerStatus === 'missing') {
			return { status: 'ready', object: group.object, provenance: group.provenance, complete: false, incomplete };
		}
		const { properties, origins, conflicts } = publicProperties(group, !selection);
		const selected = selection && 'select' in selection ? projectProperties(group, selection, properties, origins, conflicts) : undefined;
		const issues = selected?.missing ?? [...conflicts];
		const entries = selected?.origins ?? origins;
		const provenance = issues.length ? { ...group.provenance, issues: [...group.provenance.issues, ...issues] } : group.provenance;
		const complete = group.complete && !issues.length;
		const reason = issues.length ? {
			key: issues.some(path => conflicts.has(path)) ? 'metadata-property-conflict' : 'metadata-property-unconfirmed',
			reason: 'Не подтверждены свойства: ' + issues.join(', '),
		} : incomplete;
		return { status: 'ready', object: group.object, provenance, properties: selected?.properties ?? properties,
			...(entries.size && { propertyOrigins: Object.fromEntries(entries) }), complete, ...(!complete && { incomplete: reason }) };
	}
}
