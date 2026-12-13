import { objectType, supportsObjectRepresentation, unknownType, valueType } from '../analysis/metadata/resolveTypes';
import type { MetadataValueType } from '../analysis/metadata/valueTypes';
import { freezeSnapshot } from '../core/freezeSnapshot';
import { scopedMembers } from './metadataApiMembers';
import { roleRightsResult } from './roleRightsResult';
import { selectRoleRights, validRoleRightsSelection, type RoleRightsSelection } from '../core/metadata/roleRights';
import { metadataMemberTransport } from '../core/requests/metadataMemberTransport';
import { isStaleSource, SourceDataError } from '../core/sourceError';
import {
	isMetadataRepresentation, metadataRequestKey, validMembersSelection, validMetadataRef, validMetadataTypeAddress, propertiesSelection,
	validTypeDescription,
} from '../core/requests/metadataRequest';
import { metadataIdentifier } from '../core/metadata/metadataPropertySelection';
import type { RequestSource, RoleRightsRead, SourceValue } from '../core/requests/targetData';
import type {
	MetadataAlternativeSelection, MetadataApi, MetadataMembersReadResult, MetadataMembersSelection,
	MetadataObjectListResult, MetadataPropertiesReadResult, MetadataRelationsReadResult, MetadataResolvedTypeResult,
} from '../contracts/metadata';
import type { MetadataObjectRef, TargetDescriptor } from '../contracts/targets';

const skipped = { status: 'skipped', reason: 'Цель, объект или описание типа метаданных недоступны.' } as const;

function metadataReference(ref: MetadataObjectRef): MetadataObjectRef {
	return typeof ref === 'string' ? ref : { sourceKey: ref.sourceKey, targetKey: ref.targetKey, ...(ref.view && { view: ref.view }) };
}

export class TargetMetadata {
	private readonly metadataReads = new Map<string, Promise<SourceValue>>();
	private readonly metadataTransport: RequestSource;
	private readonly rights = new Map<string, Promise<RoleRightsRead>>();
	private readonly fullRights = new Map<string, RoleRightsRead>();
	readonly known = new WeakSet<object>();
	private readonly visited = new WeakSet<object>();

	constructor(private readonly target: Pick<TargetDescriptor, 'sourceKind' | 'objectType' | 'isSourceRoot'>, private readonly source: RequestSource) {
		this.metadataTransport = metadataMemberTransport(source);
	}

	remember(value: unknown): void {
		const stack = [value];
		while (stack.length) {
			const item = stack.pop();
			if (item === null || typeof item !== 'object' || this.visited.has(item)) { continue; }
			this.visited.add(item);
			if ('declaration' in item && 'alternatives' in item && 'incomplete' in item && 'composite' in item) { this.known.add(item); }
			for (const child of Object.values(item)) { stack.push(child); }
		}
	}

	forRule(ruleId: string, usedMetadataReads: Set<string>, usedRoleUris: Set<string>, assertActive: () => void,
		track: <T>(promise: Promise<T>) => Promise<T>, revision9: boolean): Readonly<MetadataApi> {
		const { target, source, metadataReads, metadataTransport, rights, fullRights } = this;
		const metadataSource: RequestSource = (id, request) => {
			const key = metadataRequestKey(request);
			if (!key) { return source(id, request); }
			usedMetadataReads.add(key);
			let result = metadataReads.get(key);
			if (!result) {
				result = metadataTransport(id, request).then(freezeSnapshot).catch(error => {
					if (!isStaleSource(error)) { metadataReads.delete(key); }
					throw error;
				});
				metadataReads.set(key, result);
			}
			return result;
		};
		const supported = target.sourceKind === 'bsl' || target.sourceKind === 'metadata';
		const read = <T>(promise: Promise<T>): Promise<T> => promise.then(result => {
			assertActive();
			const snapshot = freezeSnapshot(result);
			this.remember(snapshot);
			return snapshot;
		});
		const scoped = scopedMembers((ref, section, selection) => read(metadataSource(ruleId, {
			kind: 'readMetadataMembers', object: metadataReference(ref), ...(section && { section }), ...(selection && { selection }),
		}) as Promise<MetadataMembersReadResult>));
		const typeReads = new Map<string, Promise<MetadataResolvedTypeResult>>();
		const isKnown = (type: unknown): type is MetadataValueType => !!type && typeof type === 'object' && this.known.has(type);
		const ready = (type: MetadataValueType): Promise<MetadataResolvedTypeResult> =>
			read(Promise.resolve({ status: 'ready', type, complete: type.complete, incomplete: type.incomplete[0] }));
		const members = ((ref: MetadataObjectRef | MetadataValueType, selection?: MetadataMembersSelection) =>
			track((async (): Promise<MetadataMembersReadResult> => {
				assertActive();
				if (!supported || selection !== undefined && !validMembersSelection(selection)) { return skipped; }
				if (isKnown(ref)) { return read(scoped.readType(ref, selection, !revision9)); }
				return validMetadataRef(ref) ? read(scoped.readOwner(ref, undefined, selection)) : skipped;
			})())) as MetadataApi['members'];
		return Object.freeze<MetadataApi>({
			list: (kind, options) => track((async () => {
				assertActive();
				if (options !== undefined && (!options || options.view !== 'composed' ||
					!Object.hasOwn(options, 'view') || Object.keys(options).length !== 1)) {
					return skipped;
				}
				return supported && typeof kind === 'string' && metadataIdentifier.test(kind)
					? await read(metadataSource(ruleId, { kind: 'listMetadata', objectType: kind,
						...(options && { view: 'composed' }) }) as Promise<MetadataObjectListResult>) : skipped;
			})()),
			properties: (ref, selection) => track((async () => {
				assertActive();
				const selected = propertiesSelection(selection);
				if (!supported || !validMetadataRef(ref) || selection !== undefined && !selected) { return skipped; }
				return await read(metadataSource(ruleId, { kind: 'readMetadataProperties', object: metadataReference(ref),
					...(selected && { selection: selected }) }) as
					Promise<MetadataPropertiesReadResult>);
			})()),
			relations: (ref, relationKind, direction) => track((async () => {
				assertActive();
				return supported && validMetadataRef(ref) && relationKind === 'documentPostingRegisters' && (direction === 'incoming' || direction === 'outgoing')
					? await read(metadataSource(ruleId, { kind: 'readMetadataRelations', object: metadataReference(ref), relationKind, direction }) as Promise<MetadataRelationsReadResult>)
					: skipped;
			})()),
			owner: () => track((async () => {
				assertActive();
				return target.sourceKind === 'bsl'
					? await read(metadataSource(ruleId, { kind: 'readMetadataOwner' }) as ReturnType<MetadataApi['owner']>) : skipped;
			})()),
			resolveType: (description, selection?: MetadataAlternativeSelection) => track((async (): Promise<MetadataResolvedTypeResult> => {
				assertActive();
				if (!supported) { return skipped; }
				if (isKnown(description)) {
					if (selection === undefined) { return ready(description); }
					if (!selection || typeof selection !== 'object' || typeof selection.alternative !== 'string' ||
						Object.keys(selection).some(key => key !== 'alternative' && key !== 'representation')) { return skipped; }
					const alternative = description.alternatives.find(entry => entry.key === selection.alternative);
					if (!alternative) { return skipped; }
					const { representation } = selection;
					if (representation === undefined) {
						const unidentified = !alternative.object && (alternative.kind === 'reference' || alternative.kind === 'object');
						const reason = description.incomplete.find(value => value.key === 'type-object:' + alternative.key);
						return ready(valueType(description.declaration, [alternative], unidentified ? [reason ?? unknownType] : []));
					}
					return isMetadataRepresentation(representation) && alternative.object &&
						(alternative.kind === 'reference' || alternative.kind === 'object') && supportsObjectRepresentation(representation, alternative.object) ?
						ready(valueType(undefined, [objectType(representation, alternative.object)])) : skipped;
				}
				if (selection !== undefined) { return skipped; }
				if (validMetadataTypeAddress(description)) {
					const { object, representation } = description;
					description = { object: validMetadataRef(object) ? metadataReference(object) : object, representation };
				} else if (!validTypeDescription(description)) { return skipped; }
				const key = JSON.stringify(description);
				let pending = typeReads.get(key);
				if (!pending) {
					pending = read(metadataSource(ruleId, { kind: 'resolveMetadataType', description }) as Promise<MetadataResolvedTypeResult>);
					typeReads.set(key, pending);
				}
				return await pending;
			})()),
			members,
			resolveMember: (type, name) => track((async (): ReturnType<MetadataApi['resolveMember']> => {
				assertActive();
				if (!supported || !isKnown(type) || typeof name !== 'string' || !metadataIdentifier.test(name)) { return skipped; }
				const member = await scoped.readOne(type, name);
				assertActive();
				return await read(Promise.resolve({ status: 'ready', member, complete: member.presenceComplete && member.typeComplete,
					incomplete: member.type.incomplete[0] }));
			})()),
			roleRights: (...args: [] | [MetadataObjectRef | RoleRightsSelection] | [MetadataObjectRef, RoleRightsSelection]) => track((async () => {
				assertActive();
				const currentRoleSelection = args.length === 1 && validRoleRightsSelection(args[0]);
				const object = currentRoleSelection ? undefined : args[0] as MetadataObjectRef | undefined;
				const selection = currentRoleSelection ? args[0] as RoleRightsSelection : args[1];
				if (args.length > 2 || selection !== undefined && !validRoleRightsSelection(selection)) {
					throw new Error('Некорректный отбор прав роли.');
				}
				if (target.sourceKind !== 'metadata' || (args.length && !currentRoleSelection ? !validMetadataRef(object!) :
					target.isSourceRoot || target.objectType !== 'Role')) {
					return freezeSnapshot({ status: 'skipped' as const, reason: 'Роль недоступна.' });
				}
				const ref = object && metadataReference(object);
				const normalized = selection && { names: [...new Set(selection.names.map(name => name.toLowerCase()))].sort() };
				const role = JSON.stringify(typeof ref === 'string' ? ref.toLowerCase() : ref ?? null);
				const key = JSON.stringify([role, normalized]);
				let read = rights.get(key);
				if (!read) {
					const full = normalized && fullRights.get(role);
					read = full ? Promise.resolve({ uris: full.uris, snapshot: freezeSnapshot(selectRoleRights(full.snapshot, normalized.names)) }) :
						(source(ruleId, { kind: 'readRoleRights', ...(ref && { object: ref }),
							...(normalized && { selection: normalized }) }) as Promise<RoleRightsRead>).then(freezeSnapshot);
					rights.set(key, read);
				}
				const result = await read;
				const { snapshot, uris } = result;
				if (!normalized && snapshot.status === 'ready') { fullRights.set(role, result); }
				assertActive();
				if (!revision9 && snapshot.status === 'ready' && snapshot.incomplete?.key === 'role-rights-source-unverified') {
					throw new SourceDataError('ruleApiMigrationRequired', 'Обновите скрипт правила для работы с неполными правами роли в 0.9.40-rev9.');
				}
				for (const uri of uris) { usedRoleUris.add(uri); }
				return roleRightsResult(snapshot, assertActive);
			})()),
		});
	}
}
