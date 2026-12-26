import type { MetadataStorageReadResult, MetadataStorageSelection } from '../../contracts/metadata';
import type { MetadataObjectRef, ProjectRef, TargetDescriptor } from '../../contracts/targets';
import { sourceDirectory } from '../../../../shared/objectPaths';
import { keyOfPath } from '../identity';
import { metadataIdentifier } from './metadataPropertySelection';

const dimensionFields = ['position', 'indexing', 'master'] as const;
const registerFields = ['writeMode', 'informationRegisterPeriodicity', 'registerType'] as const;
type DimensionField = typeof dimensionFields[number];
type RegisterField = typeof registerFields[number];

function record(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) { return false; }
	const proto = Object.getPrototypeOf(value);
	const ctor = proto && Object.getOwnPropertyDescriptor(proto, 'constructor')?.value;
	const plain = proto === null || Object.getPrototypeOf(proto) === null &&
		typeof ctor === 'function' && Function.prototype.toString.call(ctor) === Function.prototype.toString.call(Object);
	return plain && Reflect.ownKeys(value).every(key => typeof key === 'string' && keys.includes(key) &&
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

type StorageTarget = Pick<TargetDescriptor, 'sourceKind' | 'objectType' | 'isSourceRoot'> &
	Partial<Pick<TargetDescriptor, 'targetKey' | 'sourceKey' | 'uri' | 'name' | 'objectBelonging' | 'sourceRoot' | 'metadata'>>;

/** Empty selectors need no Data request. Use only current identity already known to the caller. */
export function emptyStorageStructure(target: StorageTarget, ref: MetadataObjectRef, selection: MetadataStorageSelection,
	project?: ProjectRef): MetadataStorageReadResult | undefined {
	if (storageSelectionNeedsRead(selection) || typeof ref === 'string' || ref.view !== 'local' ||
		target.sourceKind !== 'metadata' || target.isSourceRoot || target.targetKey !== ref.targetKey || target.sourceKey !== ref.sourceKey ||
		!target.uri || !target.name || !metadataIdentifier.test(target.name) ||
		!target.metadata?.targetVersion || target.metadata.schemaSupported === false) { return; }
	const kind = target.objectType;
	if (kind !== 'InformationRegister' && kind !== 'AccumulationRegister') { return; }
	const belonging = target.objectBelonging;
	const main = !belonging && project && target.sourceRoot &&
		[project.layout.configuration, ...project.layout.others].some(root => root && !root.isExtension &&
			keyOfPath(sourceDirectory(root)) === keyOfPath(target.sourceRoot!));
	if (!main && !/^(own|native)$/iu.test(belonging ?? '')) { return; }
	const internalName = target.name;
	const label = kind === 'InformationRegister' ? 'РегистрСведений' : 'РегистрНакопления';
	const object = { sourceKey: ref.sourceKey, targetKey: ref.targetKey, view: 'local' as const,
		kind, name: internalName, fullName: kind + '.' + internalName, displayName: label + '.' + internalName, uri: target.uri };
	return { status: 'ready', object, complete: true, properties: { kind, internalName,
		...(selection.dimensions && { dimensions: [] }), ...(selection.register && { register: {} }),
		...(selection.additionalIndexes && { additionalIndexes: { declarations: [], complete: true } }) } };
}
