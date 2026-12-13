import { objectType, supportsObjectRepresentation, unknownType, valueType } from '../analysis/metadata/resolveTypes';
import type { MetadataValueType } from '../analysis/metadata/valueTypes';
import { freezeSnapshot } from './freezeSnapshot';
import { scopedMembers } from './metadataApiMembers';
import { comparePlatformToolsVersions } from './ruleVersions';
import { isMetadataRepresentation, metadataIdentifier, validMembersSelection, validMetadataRef, validMetadataTypeAddress,
	propertiesSelection, validTypeDescription, type RequestSource } from './targetData';
import type { MetadataAlternativeSelection, MetadataApi, MetadataMembersReadResult, MetadataMembersSelection, MetadataObjectListResult, MetadataObjectRef,
	MetadataPropertiesReadResult, MetadataRelationsReadResult, MetadataResolvedTypeResult, TargetDescriptor } from './types';

const skipped = { status: 'skipped', reason: 'Цель, объект или описание типа метаданных недоступны.' } as const;

export function metadataReference(ref: MetadataObjectRef): MetadataObjectRef {
	return typeof ref === 'string' ? ref : { sourceKey: ref.sourceKey, targetKey: ref.targetKey, ...(ref.view && { view: ref.view }) };
}

export class MetadataTypes {
	readonly known = new WeakSet<object>();
	private readonly visited = new WeakSet<object>();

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
}

type MetadataMethods = Omit<MetadataApi, 'roleRights'>;

export function metadataMethods(target: TargetDescriptor, ruleId: string, source: RequestSource, types: MetadataTypes,
	assertActive: () => void, track: <T>(promise: Promise<T>) => Promise<T>, minimumVersion = '0.9.40-rev8'): MetadataMethods {
	const supported = target.sourceKind === 'bsl' || target.sourceKind === 'metadata';
	const legacy = (comparePlatformToolsVersions(minimumVersion, '0.9.40-rev9') ?? -1) < 0;
	const read = <T>(promise: Promise<T>): Promise<T> => promise.then(result => {
		assertActive();
		const snapshot = freezeSnapshot(result);
		types.remember(snapshot);
		return snapshot;
	});
	const scoped = scopedMembers((ref, section, selection) => read(source(ruleId, {
		kind: 'readMetadataMembers', object: metadataReference(ref), ...(section && { section }), ...(selection && { selection }),
	}) as Promise<MetadataMembersReadResult>));
	const typeReads = new Map<string, Promise<MetadataResolvedTypeResult>>();
	const isKnown = (type: unknown): type is MetadataValueType => !!type && typeof type === 'object' && types.known.has(type);
	const ready = (type: MetadataValueType): Promise<MetadataResolvedTypeResult> =>
		read(Promise.resolve({ status: 'ready', type, complete: type.complete, incomplete: type.incomplete[0] }));
	const members = ((ref: MetadataObjectRef | MetadataValueType, selection?: MetadataMembersSelection) =>
		track((async (): Promise<MetadataMembersReadResult> => {
			assertActive();
			if (!supported || selection !== undefined && !validMembersSelection(selection)) { return skipped; }
			if (isKnown(ref)) { return read(scoped.readType(ref, selection, legacy)); }
			return validMetadataRef(ref) ? read(scoped.readOwner(ref, undefined, selection)) : skipped;
		})())) as MetadataApi['members'];
	return {
		list: (kind, options) => track((async () => {
			assertActive();
			if (options !== undefined && (!options || options.view !== 'composed' ||
				!Object.hasOwn(options, 'view') || Object.keys(options).length !== 1)) {
				return skipped;
			}
			return supported && typeof kind === 'string' && metadataIdentifier.test(kind)
				? await read(source(ruleId, { kind: 'listMetadata', objectType: kind,
					...(options && { view: 'composed' }) }) as Promise<MetadataObjectListResult>) : skipped;
		})()),
		properties: (ref, selection) => track((async () => {
			assertActive();
			const selected = propertiesSelection(selection);
			if (!supported || !validMetadataRef(ref) || selection !== undefined && !selected) { return skipped; }
			return await read(source(ruleId, { kind: 'readMetadataProperties', object: metadataReference(ref),
				...(selected && { selection: selected }) }) as
				Promise<MetadataPropertiesReadResult>);
		})()),
		relations: (ref, relationKind, direction) => track((async () => {
			assertActive();
			return supported && validMetadataRef(ref) && relationKind === 'documentPostingRegisters' && (direction === 'incoming' || direction === 'outgoing')
				? await read(source(ruleId, { kind: 'readMetadataRelations', object: metadataReference(ref), relationKind, direction }) as Promise<MetadataRelationsReadResult>)
				: skipped;
		})()),
		owner: () => track((async () => {
			assertActive();
			return target.sourceKind === 'bsl'
				? await read(source(ruleId, { kind: 'readMetadataOwner' }) as ReturnType<MetadataApi['owner']>) : skipped;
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
				pending = read(source(ruleId, { kind: 'resolveMetadataType', description }) as Promise<MetadataResolvedTypeResult>);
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
	};
}
