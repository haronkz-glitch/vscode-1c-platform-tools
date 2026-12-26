import type { MetadataStorageSelection } from '../../contracts/metadata';
import { metadataIdentifier } from './metadataPropertySelection';

const dimensionFields = ['position', 'indexing', 'master'] as const;
const registerFields = ['writeMode', 'informationRegisterPeriodicity', 'registerType'] as const;
type DimensionField = typeof dimensionFields[number];
type RegisterField = typeof registerFields[number];

function record(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value) &&
		(Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) &&
		Reflect.ownKeys(value).every(key => typeof key === 'string' && keys.includes(key) &&
			'value' in Object.getOwnPropertyDescriptor(value, key)!);
}
function names(value: unknown): string[] | undefined {
	return Array.isArray(value) && [...value].every(item => typeof item === 'string' && metadataIdentifier.test(item))
		? [...new Set(value.map((item: string) => item.toLowerCase()))].sort() : undefined;
}
function fields<T extends string>(value: unknown, allowed: readonly T[]): T[] | undefined {
	return Array.isArray(value) && [...value].every(item => allowed.includes(item))
		? [...new Set<T>(value)].sort() : undefined;
}
export function storageSelection(value: unknown): MetadataStorageSelection | undefined {
	if (!record(value, ['dimensions', 'register', 'additionalIndexes'])) { return undefined; }
	let dimensions: MetadataStorageSelection['dimensions'];
	let register: readonly RegisterField[] | undefined;
	let additionalIndexes: MetadataStorageSelection['additionalIndexes'];
	if (Object.hasOwn(value, 'dimensions')) {
		const selected = value.dimensions;
		if (!record(selected, ['names', 'fields']) || !Object.hasOwn(selected, 'names') || !Object.hasOwn(selected, 'fields')) { return; }
		const selectedNames = names(selected.names);
		const selectedFields = fields<DimensionField>(selected.fields, dimensionFields);
		if (!selectedNames || !selectedFields) { return; }
		dimensions = { names: selectedNames, fields: selectedFields };
	}
	if (Object.hasOwn(value, 'register')) {
		register = fields<RegisterField>(value.register, registerFields);
		if (!register) { return; }
	}
	if (Object.hasOwn(value, 'additionalIndexes')) {
		const selected = value.additionalIndexes;
		if (!record(selected, ['leadingFields'])) { return; }
		const leadingFields = Object.hasOwn(selected, 'leadingFields') ? names(selected.leadingFields) : undefined;
		if (Object.hasOwn(selected, 'leadingFields') && !leadingFields) { return; }
		additionalIndexes = leadingFields ? { leadingFields } : {};
	}
	return { ...(dimensions && { dimensions }), ...(register && { register }), ...(additionalIndexes && { additionalIndexes }) };
}
export function storageSelectionNeedsRead(selection: MetadataStorageSelection): boolean {
	return !!(selection.dimensions?.names.length && selection.dimensions.fields.length || selection.register?.length ||
		selection.additionalIndexes && selection.additionalIndexes.leadingFields?.length !== 0);
}
