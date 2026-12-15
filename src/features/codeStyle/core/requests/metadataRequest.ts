import type { MetadataTypeDescription } from '../../analysis/metadata/valueTypes';
import type { MetadataMembersSelection, MetadataPropertiesSelection, MetadataTypeAddress } from '../../contracts/metadata';
import type { MetadataObjectRef } from '../../contracts/targets';
import { metadataIdentifier, validPropertyPath } from '../metadata/metadataPropertySelection';
import { stableHash } from '../stableIdentity';
import type { SourceRequest } from './targetData';

export function validMetadataRef(value: unknown): value is MetadataObjectRef {
	return typeof value === 'string' ? /^[A-Za-z]+\.[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(value) : !!value && typeof value === 'object' && !Array.isArray(value) &&
		'sourceKey' in value && typeof value.sourceKey === 'string' && !!value.sourceKey &&
		'targetKey' in value && typeof value.targetKey === 'string' && !!value.targetKey &&
		(!('view' in value) || value.view === 'local');
}

export function validMembersSelection(value: unknown): value is MetadataMembersSelection {
	if (!value || typeof value !== 'object' || !('select' in value) || Array.isArray(value)) { return false; }
	return value.select === 'names' ? Object.keys(value).length === 1 :
		(value.select === 'presence' || value.select === 'types') && Object.keys(value).length === 2 && 'names' in value &&
		Array.isArray(value.names) && [...value.names].every(name => typeof name === 'string' && metadataIdentifier.test(name));
}

export function propertiesSelection(value: unknown): MetadataPropertiesSelection | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value) || !('select' in value) ||
		!Object.hasOwn(value, 'select') || Object.keys(value).length !== 1) { return undefined; }
	const { select } = value;
	if (!Array.isArray(select)) { return undefined; }
	const paths: unknown[] = [...select];
	return paths.every(validPropertyPath) ? { select: paths } : undefined;
}

export function validPropertiesSelection(value: unknown): value is MetadataPropertiesSelection {
	return propertiesSelection(value) !== undefined;
}

export function isMetadataRepresentation(value: unknown): value is MetadataTypeAddress['representation'] {
	return value === 'reference' || value === 'object';
}

export function validMetadataTypeAddress(value: unknown): value is MetadataTypeAddress {
	if (!value || typeof value !== 'object' || Object.keys(value).length !== 2 || !('object' in value) ||
		!('representation' in value) || !isMetadataRepresentation(value.representation)) { return false; }
	const { object } = value;
	return validMetadataRef(object) || !!object && typeof object === 'object' && Object.keys(object).length === 2 &&
		'kind' in object && typeof object.kind === 'string' && /^[A-Za-z]+$/u.test(object.kind) &&
		'name' in object && typeof object.name === 'string' && metadataIdentifier.test(object.name);
}

const typeNamePattern = /^[\p{L}\p{N}_-]+(?::[\p{L}\p{N}_-]+)?(?:\.[\p{L}\p{M}\p{N}_-]+)*$/u;
export function validTypeDescription(description: unknown): description is MetadataTypeDescription {
	if (!description || typeof description !== 'object' || Array.isArray(description)) { return false; }
	return Object.entries(description).every(([key, value]) => {
		switch (key) {
			case 'types': case 'typeSets': case 'typeIds':
				return value === undefined || Array.isArray(value) && [...value].every(name => typeof name === 'string' && typeNamePattern.test(name));
			case 'stringQualifiers': case 'numberQualifiers': case 'dateQualifiers':
				return value === undefined || value !== null && typeof value === 'object' && !Array.isArray(value) &&
					Object.values(value).every(entry => entry === undefined || typeof entry === 'string' ||
						typeof entry === 'number' && Number.isFinite(entry));
			default: return false;
		}
	});
}

export type MetadataRequest = Extract<SourceRequest, { kind: 'listMetadata' | 'readMetadataProperties' | 'readMetadataRelations' |
	'readMetadataOwner' | 'readMetadataMembers' | 'resolveMetadataType' }>;

export function roleRequestKey(ref?: MetadataObjectRef): string {
	return 'role:' + JSON.stringify(typeof ref === 'string' ? ref.toLowerCase() : ref ? [ref.sourceKey, ref.targetKey, ref.view] : null);
}

export function metadataRequestKey(request: SourceRequest): string | undefined {
	const ref = (value: MetadataObjectRef) => typeof value === 'string' ? value.toLowerCase() : [value.sourceKey, value.targetKey, value.view];
	const unique = (values: readonly string[]) => [...new Set(values)].sort();
	const { kind } = request;
	switch (kind) {
		case 'listMetadata': return stableHash(kind, request.objectType, request.view ?? 'local');
		case 'readMetadataOwner': return stableHash(kind);
		case 'readMetadataProperties': return stableHash(kind, JSON.stringify([ref(request.object), request.selection && unique(request.selection.select)]));
		case 'readMetadataRelations': return stableHash(kind, JSON.stringify(ref(request.object)), request.relationKind, request.direction);
		case 'readMetadataMembers': return stableHash(kind, JSON.stringify([ref(request.object), request.section?.toLowerCase(), request.selection?.select,
			request.selection && 'names' in request.selection ? unique(request.selection.names.map(name => name.toLowerCase())) : undefined]));
		case 'resolveMetadataType': {
			const { description } = request;
			if (!('representation' in description)) { return stableHash(kind, JSON.stringify(description)); }
			const { object } = description;
			const address = validMetadataRef(object) ? ref(object) : [object.kind.toLowerCase(), object.name.toLowerCase()];
			return stableHash(kind, description.representation, JSON.stringify(address));
		}
		default: return undefined;
	}
}
