import { KnownBatch } from '../core/requests/knownBatch';
import { objectType, supportsObjectRepresentation, unknownType, valueType } from '../analysis/metadata/resolveTypes';
import type { MetadataValueType } from '../analysis/metadata/valueTypes';
import { createCache, createSourceCache } from '../cache/cache';
import { freezeSnapshot } from '../core/freezeSnapshot';
import { scopedMembers } from './metadataApiMembers';
import { roleRightsResult } from './roleRightsResult';
import { normalizeRoleRightsSelection, selectRoleRights, validRoleRightsSelection, type RoleRightsSelection } from '../core/metadata/roleRights';
import { restoreRoleRights } from '../core/requests/roleRightsTransport';
import { metadataMemberTransport } from '../core/requests/metadataMemberTransport';
import { SourceDataError } from '../core/sourceError';
import {
	isMetadataRepresentation, metadataRequestKey, roleRequestKey, validMembersSelection, validMetadataRef, validMetadataTypeAddress, propertiesSelection,
	validTypeDescription,
} from '../core/requests/metadataRequest';
import { emptyStorageStructure, storageSelection, storageSelectionNeedsRead } from '../core/metadata/metadataStorageSelection';
import { metadataIdentifier } from '../core/metadata/metadataPropertySelection';
import type { RequestSource, RoleRightsRead, RoleRightsResponse, SourceValue } from '../core/requests/targetData';
import type {
	MetadataAlternativeSelection, MetadataApi, MetadataMembersReadResult, MetadataMembersSelection,
	MetadataObjectListResult, MetadataPropertiesReadResult, MetadataStorageReadResult, MetadataRelationsReadResult, MetadataResolvedTypeResult,
} from '../contracts/metadata';
import type { MetadataObjectRef, ProjectRef, TargetDescriptor } from '../contracts/targets';

const skipped = { status: 'skipped', reason: 'Цель, объект или описание типа метаданных недоступны.' } as const;

function metadataReference(ref: MetadataObjectRef): MetadataObjectRef {
	return typeof ref === 'string' ? ref : { sourceKey: ref.sourceKey, targetKey: ref.targetKey, ...(ref.view && { view: ref.view }) };
}

export class TargetMetadata {
	private readonly metadataReads = createSourceCache<string, Promise<SourceValue>>();
	private readonly metadataTransport: ReturnType<typeof metadataMemberTransport>;
	private readonly settling = new WeakSet<Promise<unknown>>();
	private readonly rights = createCache<string, Promise<RoleRightsRead>>();
	private readonly fullRights = new Map<string, RoleRightsRead>();
	readonly known = new WeakSet<object>();
	private readonly visited = new WeakSet<object>();

	constructor(private readonly target: Pick<TargetDescriptor, 'sourceKind' | 'objectType' | 'isSourceRoot'> & Partial<TargetDescriptor>,
		private readonly source: RequestSource, private readonly project?: ProjectRef) {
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
		const observe = <T>(promise: Promise<T>) => {
			this.settling.add(promise);
			const done = () => this.settling.delete(promise);
			void promise.then(done, done);
			return promise;
		};
		const metadataSource = (id: string, request: Parameters<RequestSource>[1], batch?: KnownBatch) => {
			const key = metadataRequestKey(request);
			if (!key) { return source(id, request); }
			if (!batch) { usedMetadataReads.add(key); }
			return metadataReads.getOrCompute(key, () => observe(metadataTransport(id, request, batch).then(freezeSnapshot)));
		};
		const supported = target.sourceKind === 'bsl' || target.sourceKind === 'metadata' || target.sourceKind === 'form';
		const read = <T>(promise: Promise<T>): Promise<T> => promise.then(result => {
			assertActive();
			const snapshot = freezeSnapshot(result);
			this.remember(snapshot);
			return snapshot;
		});
		const memberRequest = (ref: MetadataObjectRef, section?: string, selection?: MetadataMembersSelection) => ({
			kind: 'readMetadataMembers' as const, object: metadataReference(ref), ...(section && { section }), ...(selection && { selection }),
		});
		const scoped = scopedMembers((ref, section, selection) => observe(read(metadataSource(ruleId,
			memberRequest(ref, section, selection)) as Promise<MetadataMembersReadResult>)));
		const typeReads = createCache<string, Promise<MetadataResolvedTypeResult>>();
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
		const resolveMember: MetadataApi['resolveMember'] = (type, name) => track((async (): ReturnType<MetadataApi['resolveMember']> => {
			assertActive();
			if (!supported || !isKnown(type) || typeof name !== 'string' || !metadataIdentifier.test(name)) { return skipped; }
			const member = await scoped.readOne(type, name);
			assertActive();
			return await read(Promise.resolve({ status: 'ready', member, complete: member.presenceComplete && member.typeComplete,
				incomplete: member.type.incomplete[0] }));
		})());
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
			storageStructure: (ref, selection) => track((async () => {
				assertActive();
				const selected = storageSelection(selection);
				if (!supported || !validMetadataRef(ref) || typeof ref === 'string' || ref.view !== 'local' ||
					!selected ||
					target.sourceKind === 'metadata' && target.targetKey === ref.targetKey && target.sourceKey === ref.sourceKey &&
					target.objectType !== 'AccumulationRegister' && target.objectType !== 'InformationRegister') { return skipped; }
				if (!storageSelectionNeedsRead(selected)) {
					return read(Promise.resolve(emptyStorageStructure(target, ref, selected, this.project) ?? skipped));
				}
				return await read(metadataSource(ruleId, { kind: 'readMetadataProperties', object: metadataReference(ref),
					selection: { storageStructure: selected } }) as Promise<MetadataStorageReadResult>);
			})()),
			relations: (ref, relationKind, direction) => track((async () => {
				assertActive();
				return supported && validMetadataRef(ref) && relationKind === 'documentPostingRegisters' && (direction === 'incoming' || direction === 'outgoing')
					? await read(metadataSource(ruleId, { kind: 'readMetadataRelations', object: metadataReference(ref), relationKind, direction }) as Promise<MetadataRelationsReadResult>)
					: skipped;
			})()),
			owner: () => track((async () => {
				assertActive();
				return target.sourceKind === 'bsl' || target.sourceKind === 'form'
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
				const normalized = description;
				return await typeReads.getOrCompute(JSON.stringify(normalized), () =>
					read(metadataSource(ruleId, { kind: 'resolveMetadataType', description: normalized }) as Promise<MetadataResolvedTypeResult>));
			})()),
			members,
			resolveMember,
			resolveMembers: items => {
				assertActive();
				if (!supported || !Array.isArray(items)) { return undefined; }
				const plans = [];
				for (const item of items) {
					const { type, name } = item ?? {};
					if (!isKnown(type) || typeof name !== 'string' || !metadataIdentifier.test(name)) { return undefined; }
					const plan = scoped.planOne(type, name);
					if (!plan) { return undefined; }
					const request = plan.local ? undefined : memberRequest(plan.object, plan.section, plan.selection);
					const pending = plan.local ? plan.pending : metadataReads.peek(metadataRequestKey(request!)!);
					if (pending && this.settling.has(pending)) { return undefined; }
					plans.push({ type, name, request, pending });
				}
				const batch = new KnownBatch();
				for (const { request, pending } of plans) {
					if (request && !pending) { void metadataSource(ruleId, request, batch); }
				}
				const results = plans.map(({ type, name }) => resolveMember(type, name));
				void batch.send(source, ruleId);
				return results;
			},
			supportsRoleRightsObjectKinds: true,
			roleRights: (...args: [] | [MetadataObjectRef | RoleRightsSelection] | [MetadataObjectRef, RoleRightsSelection]) => track((async () => {
				assertActive();
				const currentRoleSelection = args.length === 1 && validRoleRightsSelection(args[0]);
				const object = currentRoleSelection ? undefined : args[0] as MetadataObjectRef | undefined;
				const selection = currentRoleSelection ? args[0] as RoleRightsSelection : args[1];
				if (args.length > 2 || !currentRoleSelection && selection !== undefined && !validRoleRightsSelection(selection)) {
					throw new Error('Некорректный отбор прав роли.');
				}
				if (target.sourceKind !== 'metadata' || (args.length && !currentRoleSelection ? !validMetadataRef(object!) :
					target.isSourceRoot || target.objectType !== 'Role')) {
					return freezeSnapshot({ status: 'skipped' as const, reason: 'Роль недоступна.' });
				}
				const ref = object && metadataReference(object);
				const normalized = selection && normalizeRoleRightsSelection(selection);
				const role = roleRequestKey(ref);
				usedMetadataReads.add(role);
				const key = JSON.stringify([role, normalized]);
				const result = await rights.getOrCompute(key, async () => {
					const full = fullRights.get(role);
					if (normalized && full) {
						return { uris: full.uris, snapshot: freezeSnapshot(selectRoleRights(full.snapshot, normalized.names, normalized.objectKinds)) };
					}
					const current = ref && !normalized ? fullRights.get(roleRequestKey(undefined)) : undefined;
					const response = await source(ruleId, { kind: 'readRoleRights', ...(ref && { object: ref }),
						...(normalized && { selection: normalized }), ...(current && { reuseCurrentRoleComposition: true }) }) as RoleRightsResponse;
					return freezeSnapshot(restoreRoleRights(response, current));
				});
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
