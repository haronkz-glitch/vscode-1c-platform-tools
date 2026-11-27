import { normalizeMetadataObjectType } from '../../../metadata/metadataObjectSectionProfiles';
import { isAdopted } from '../../../metadata/objectBelonging';
import { storedFieldTypeKey, tabularSectionPath, type StoredFieldCollection } from '../../core/metadataPropertyKeys';
import { SourceDataError } from '../../core/sourceVersion';
import type { RuleContext, TargetDescriptor } from '../../core/types';

const objectLabels = new Map([
	['Catalog', 'Справочник'],
	['Document', 'Документ'],
	['ExchangePlan', 'План обмена'],
	['ChartOfAccounts', 'План счетов'],
	['ChartOfCharacteristicTypes', 'План видов характеристик'],
	['ChartOfCalculationTypes', 'План видов расчёта'],
	['BusinessProcess', 'Бизнес-процесс'],
	['Task', 'Задача'],
]);

const registerLabels = new Map([
	['InformationRegister', 'Регистр сведений'],
	['AccumulationRegister', 'Регистр накопления'],
	['AccountingRegister', 'Регистр бухгалтерии'],
	['CalculationRegister', 'Регистр расчёта'],
]);

const fieldLabels: Readonly<Record<StoredFieldCollection, string>> = {
	attributes: 'реквизит',
	dimensions: 'измерение',
	resources: 'ресурс',
	addressingAttributes: 'реквизит адресации',
};

const referenceFamilies = new Set([
	'CatalogRef',
	'DocumentRef',
	'ExchangePlanRef',
	'BusinessProcessRef',
	'BusinessProcessRoutePointRef',
	'ChartOfCalculationTypesRef',
	'TaskRef',
	'ChartOfCharacteristicTypesRef',
	'ChartOfAccountsRef',
]);

const nonReferences = new Set([
	'xs:string', 'xs:decimal', 'xs:boolean', 'xs:dateTime', 'v8:ValueStorage', 'v8:UUID', 'Null',
]);

const otherTypes = new Set(['xs:base64Binary', 'Undefined', 'v8:Undefined', 'cfg:Undefined']);
const otherFamilies = new Set([
	'EnumRef', 'DocumentJournalRef',
	...[...objectLabels.keys()].flatMap((owner) => [`${owner}Object`, `${owner}Manager`]),
	...[...registerLabels.keys()].map((owner) => `${owner}RecordSet`),
]);

const equivalentNames = new Map([
	['AnyRef', 'cfg:AnyIBRef'], ['cfg:AnyRef', 'cfg:AnyIBRef'],
	['String', 'xs:string'], ['Number', 'xs:decimal'], ['Boolean', 'xs:boolean'], ['Date', 'xs:dateTime'],
	['v8:Null', 'Null'], ['cfg:Null', 'Null'],
]);

type TypeClass = 'broadReference' | 'reference' | 'nonReference' | 'other' | 'opaque' | 'unrecognized';
interface StoredField {
	readonly propertyKey: string;
	readonly label: string;
	readonly types: readonly { readonly name: string; readonly kind: TypeClass }[];
	readonly opaque: boolean;
}

function canonicalType(name: string): string {
	const alias = equivalentNames.get(name);
	if (alias !== undefined) { return alias; }
	const family = name.split('.', 1)[0];
	return referenceFamilies.has(family) || otherFamilies.has(family) || family === 'DefinedType' || family === 'Characteristic'
		? `cfg:${name}` : name;
}

function classify(name: string): TypeClass {
	if (nonReferences.has(name)) { return 'nonReference'; }
	if (otherTypes.has(name)) { return 'other'; }
	if (name === 'cfg:AnyIBRef') { return 'broadReference'; }
	if (name.startsWith('cfg:')) {
		const local = name.slice(4);
		if (referenceFamilies.has(local)) { return 'broadReference'; }
		const qualified = /^([^.]+)\.([^\s.]+(?:\.[^\s.]+)*)$/.exec(local);
		if (qualified && referenceFamilies.has(qualified[1])) { return 'reference'; }
		if (qualified && (qualified[1] === 'DefinedType' || qualified[1] === 'Characteristic')) { return 'opaque'; }
		if (otherFamilies.has(qualified?.[1] ?? local)) { return 'other'; }
	}
	return 'unrecognized';
}

function invalid(detail: string): never {
	throw new SourceDataError('metadataPropertiesInvalid', `Некорректные свойства метаданных. ${detail}`);
}

function validateBelonging(value: unknown): void {
	if (value !== undefined && typeof value !== 'string') {
		invalid('Ожидалось строковое значение objectBelonging.');
	}
}

function isAdoptedNode(node: Readonly<Record<string, unknown>>): boolean {
	validateBelonging(node.objectBelonging);
	return isAdopted(node.objectBelonging);
}

function record(value: unknown, label: string): Readonly<Record<string, unknown>> {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) { return invalid(label); }
	return value as Readonly<Record<string, unknown>>;
}

function collection(value: unknown, label: string): readonly unknown[] {
	if (!Array.isArray(value)) { return invalid(`Ожидался список ${label}.`); }
	return value;
}

function text(value: unknown, label: string): string {
	if (typeof value !== 'string' || !value.trim()) { return invalid(`Ожидалось непустое значение ${label}.`); }
	return value;
}

export function checkCancellation(context: RuleContext): void {
	if (context.cancellation.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
}

function readTypes(value: unknown, context: RuleContext, label: string): Pick<StoredField, 'types' | 'opaque'> {
	const type = record(value, `Ожидалось описание типа (${label}).`);
	const typeIds = type.typeIds === undefined ? [] : collection(type.typeIds, `${label}: typeIds`);
	const types = new Map<string, StoredField['types'][number]>();
	let opaque = typeIds.length > 0;
	for (const typeId of typeIds) {
		checkCancellation(context);
		text(typeId, `${label}: typeIds`);
	}
	for (const part of ['types', 'typeSets'] as const) {
		for (const item of collection(type[part], `${label}: ${part}`)) {
			checkCancellation(context);
			const name = text(item, `${label}: ${part}`);
			const canonical = canonicalType(name);
			const kind = classify(canonical);
			if (!types.has(canonical)) { types.set(canonical, { name, kind }); }
			if (kind === 'opaque' || (part === 'typeSets' && kind === 'unrecognized')) { opaque = true; }
		}
	}
	if (types.size === 0 && !opaque) { return invalid(`Тип поля не заполнен (${label}).`); }
	return { types: [...types.values()], opaque };
}

export function supportsStoredObjectType(objectType: string): boolean {
	const type = normalizeMetadataObjectType(objectType);
	return objectLabels.has(type) || registerLabels.has(type);
}

export function supportsStoredFields(target: TargetDescriptor): boolean {
	return target.sourceKind === 'metadata' && !target.isSourceRoot && !isAdopted(target.objectBelonging) &&
		supportsStoredObjectType(target.objectType ?? '');
}

export async function readStoredFields(context: RuleContext): Promise<readonly StoredField[] | undefined> {
	if (!supportsStoredFields(context.target)) { return undefined; }
	checkCancellation(context);
	validateBelonging(context.target.objectBelonging);
	if (context.target.metadata?.schemaSupported === false) {
		throw new SourceDataError('unsupportedSource', 'Формат выгрузки метаданных не поддерживается.');
	}
	const snapshot = await context.read();
	checkCancellation(context);
	const dto = record(snapshot.dto, 'Ожидались свойства объекта метаданных.');
	if (isAdoptedNode(dto)) { return undefined; }
	const objectType = normalizeMetadataObjectType(context.target.objectType ?? '');
	if (normalizeMetadataObjectType(text(dto.kind, 'вида объекта')).toLowerCase() !== objectType.toLowerCase()) {
		return invalid('Вид объекта не соответствует цели проверки.');
	}
	const ownerLabel = `${objectLabels.get(objectType) ?? registerLabels.get(objectType)} ${text(dto.internalName, 'имени объекта')}`;
	const fields = new Map<string, StoredField>();
	const collectFields = (rows: unknown, part: StoredFieldCollection, section?: string): void => {
		for (const item of collection(rows, part)) {
			checkCancellation(context);
			const row = record(item, `Ожидалось описание поля (${part}).`);
			if (isAdoptedNode(row)) { continue; }
			const name = text(row.name, `имени поля (${part})`);
			const key = storedFieldTypeKey(part, name, section);
			if (fields.has(key)) { invalid(`Повторяющееся поле ${key}.`); }
			const label = `${ownerLabel}, ${section === undefined ? '' : `табличная часть ${section}, `}${fieldLabels[part]} ${name}`;
			fields.set(key, { propertyKey: key, label, ...readTypes(row.type, context, label) });
		}
	};
	collectFields(dto.attributes, 'attributes');
	if (registerLabels.has(objectType)) {
		collectFields(dto.dimensions, 'dimensions');
		collectFields(dto.resources, 'resources');
	} else {
		const sections = new Set<string>();
		for (const item of collection(dto.tabularSections, 'tabularSections')) {
			checkCancellation(context);
			const section = record(item, 'Ожидалось описание табличной части.');
			if (isAdoptedNode(section)) { continue; }
			const name = text(section.name, 'имени табличной части');
			const path = tabularSectionPath(name);
			if (sections.has(path)) { invalid(`Повторяющаяся табличная часть ${path}.`); }
			sections.add(path);
			// В XML DTO пустой список реквизитов табличной части пропускается.
			const attributes = section.attributes === undefined && context.target.format === 'designer' ? [] : section.attributes;
			collectFields(attributes, 'attributes', name);
		}
		if (objectType === 'Task') { collectFields(dto.addressingAttributes, 'addressingAttributes'); }
	}
	return [...fields.values()];
}
