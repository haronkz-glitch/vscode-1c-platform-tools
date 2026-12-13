import { matchMember, memberResolution, unknownMember } from '../analysis/metadata/resolveTypes';
import type { MetadataMemberAlternative, MetadataValueType } from '../analysis/metadata/valueTypes';
import { freezeSnapshot } from './freezeSnapshot';
import { metadataIdentifier, validMetadataRef, validTypeDescription, type RequestSource } from './targetData';
import type { MetadataApi, MetadataMembersResult, MetadataObjectListResult, MetadataObjectRef, MetadataPropertiesReadResult,
	MetadataRelationsReadResult, MetadataResolvedTypeResult, TargetDescriptor } from './types';

const skipped = { status: 'skipped', reason: 'Цель, объект или описание типа метаданных недоступны.' } as const;

export function metadataReference(ref: MetadataObjectRef): MetadataObjectRef {
	return typeof ref === 'string' ? ref : { sourceKey: ref.sourceKey, targetKey: ref.targetKey };
}

export function rememberMetadataTypes(value: unknown, types: WeakSet<object>): void {
	const visited = new WeakSet<object>();
	const stack = [value];
	while (stack.length) {
		const item = stack.pop();
		if (item === null || typeof item !== 'object' || visited.has(item)) { continue; }
		visited.add(item);
		if ('declaration' in item && 'alternatives' in item && 'incomplete' in item && 'composite' in item) { types.add(item); }
		for (const child of Object.values(item)) { stack.push(child); }
	}
}

type MetadataMethods = Omit<MetadataApi, 'roleRights'>;

export function metadataMethods(target: TargetDescriptor, ruleId: string, source: RequestSource, known: WeakSet<object>,
	assertActive: () => void, track: <T>(promise: Promise<T>) => Promise<T>): MetadataMethods {
	const supported = target.sourceKind === 'bsl' || target.sourceKind === 'metadata';
	const read = <T>(promise: Promise<T>): Promise<T> => promise.then(result => {
		assertActive();
		const snapshot = freezeSnapshot(result);
		rememberMetadataTypes(snapshot, known);
		return snapshot;
	});
	const readMembers = (ref: MetadataObjectRef, section?: string) => read(source(ruleId, {
		kind: 'readMetadataMembers', object: metadataReference(ref), ...(section && { section }),
	}) as Promise<MetadataMembersResult>);
	const memberReads = new Map<string, Promise<MetadataMembersResult>>();
	const typeReads = new Map<string, Promise<MetadataResolvedTypeResult>>();
	const isKnown = (type: unknown): boolean => !!type && typeof type === 'object' && known.has(type);
	const typeSchemas = async (type: MetadataValueType) => Promise.all(type.alternatives.map(async alternative => {
		const { kind, object, section } = alternative;
		const applicable = kind === 'reference' || kind === 'object' || kind === 'row' || kind === 'table';
		let schema: MetadataMembersResult | undefined;
		if (applicable && object) {
			const cacheKey = JSON.stringify([object.targetKey, section]);
			let pending = memberReads.get(cacheKey);
			if (!pending) {
				pending = readMembers(object, section);
				memberReads.set(cacheKey, pending);
			}
			schema = await pending;
		}
		return { alternative, applicable, schema };
	}));
	const coverage = (type: MetadataValueType, name: string, schemas: Awaited<ReturnType<typeof typeSchemas>>) =>
		memberResolution(name, type, schemas.map(({ alternative, applicable, schema }): MetadataMemberAlternative => {
			if (!applicable) { return { alternative, state: 'not-applicable' }; }
			if (schema?.status !== 'ready') { return { alternative, state: 'unknown' }; }
			const member = matchMember(schema.members, name);
			return member ? { alternative, member, state: 'present' } :
				{ alternative, state: schema.complete && member === undefined ? 'absent' : 'unknown' };
		}));
	return {
		list: kind => track((async () => {
			assertActive();
			return supported && typeof kind === 'string' && metadataIdentifier.test(kind)
				? await read(source(ruleId, { kind: 'listMetadata', objectType: kind }) as Promise<MetadataObjectListResult>) : skipped;
		})()),
		properties: ref => track((async () => {
			assertActive();
			return supported && validMetadataRef(ref)
				? await read(source(ruleId, { kind: 'readMetadataProperties', object: metadataReference(ref) }) as Promise<MetadataPropertiesReadResult>) : skipped;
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
		resolveType: description => track((async (): Promise<MetadataResolvedTypeResult> => {
			assertActive();
			if (!supported) { return skipped; }
			if (isKnown(description) && 'alternatives' in description) {
				return freezeSnapshot({ status: 'ready', type: description, complete: description.complete, incomplete: description.incomplete[0] });
			}
			if (!validTypeDescription(description)) { return skipped; }
			const key = JSON.stringify(description);
			let pending = typeReads.get(key);
			if (!pending) {
				pending = read(source(ruleId, { kind: 'resolveMetadataType', description }) as Promise<MetadataResolvedTypeResult>);
				typeReads.set(key, pending);
			}
			return await pending;
		})()),
		members: ref => track((async (): Promise<MetadataMembersResult> => {
			assertActive();
			if (!supported) { return skipped; }
			if (validMetadataRef(ref as MetadataObjectRef)) { return await readMembers(ref as MetadataObjectRef); }
			if (!isKnown(ref) || typeof ref !== 'object' || !('alternatives' in ref)) { return skipped; }
			const schemas = await typeSchemas(ref);
			const names = new Map(schemas.flatMap(({ schema }) => schema?.status === 'ready'
				? schema.members.map(member => [member.name.toLowerCase(), member] as const) : []));
			const facts = [...names.values()].map(({ name }) => coverage(ref, name, schemas));
			const complete = ref.complete && schemas.every(({ applicable, schema }) => !applicable || schema?.status === 'ready' && schema.complete);
			assertActive();
			return await read(Promise.resolve({ status: 'ready', members: [...names.values()], coverage: facts, complete,
				incomplete: complete ? undefined : ref.incomplete[0] ?? unknownMember }));
		})()),
		resolveMember: (type, name) => track((async (): ReturnType<MetadataApi['resolveMember']> => {
			assertActive();
			if (!supported || !isKnown(type) || typeof name !== 'string' || !metadataIdentifier.test(name)) { return skipped; }
			const member = coverage(type, name, await typeSchemas(type));
			assertActive();
			return await read(Promise.resolve({ status: 'ready', member, complete: member.presenceComplete && member.typeComplete,
				incomplete: member.type.incomplete[0] }));
		})()),
	};
}
