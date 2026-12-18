import { declareType, typeDescription } from '../../analysis/metadata/resolveTypes';
import { memberCollection, memberNodes } from '../../analysis/metadata/metadataMembers';
import type { MetadataDeclaredType, MetadataTypeDescription } from '../../analysis/metadata/valueTypes';
import { normalizeMetadataObjectType } from '../../../metadata/metadataObjectSectionProfiles';
import { isAdopted } from '../../sources/metadata/isAdopted';
import { storedFieldTypeKey, tabularSectionPath, type StoredFieldCollection } from '../../core/metadata/metadataPropertyKeys';
import { SourceDataError } from '../../core/sourceError';
import type { RuleContext } from '../../contracts/rule';
import type { TargetDescriptor } from '../../contracts/targets';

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

interface StoredField {
	readonly propertyKey: string;
	readonly label: string;
	readonly types: readonly MetadataDeclaredType[];
	readonly opaque: boolean;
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

function readDescription(value: unknown, context: RuleContext, label: string): MetadataTypeDescription {
	const type = record(value, `Ожидалось описание типа (${label}).`);
	for (const part of ['types', 'typeSets', 'typeIds'] as const) {
		if (part === 'typeIds' && type[part] === undefined) { continue; }
		for (const item of collection(type[part], `${label}: ${part}`)) {
			context.checkCancellation();
			text(item, `${label}: ${part}`);
		}
	}
	return typeDescription(type);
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
	context.checkCancellation();
	validateBelonging(context.target.objectBelonging);
	if (context.target.metadata?.schemaSupported === false) {
		throw new SourceDataError('unsupportedSource', 'Формат выгрузки метаданных не поддерживается.');
	}
	const snapshot = await context.read();
	context.checkCancellation();
	const dto = record(snapshot.dto, 'Ожидались свойства объекта метаданных.');
	if (isAdoptedNode(dto)) { return undefined; }
	const objectType = normalizeMetadataObjectType(context.target.objectType ?? '');
	if (normalizeMetadataObjectType(text(dto.kind, 'вида объекта')).toLowerCase() !== objectType.toLowerCase()) {
		return invalid('Вид объекта не соответствует цели проверки.');
	}
	const ownerLabel = `${objectLabels.get(objectType) ?? registerLabels.get(objectType)} ${text(dto.internalName, 'имени объекта')}`;
	const fields = new Map<string, StoredField>();
	const readMember = (item: unknown, description: string) => {
		context.checkCancellation();
		const row = record(item, description);
		validateBelonging(row.objectBelonging);
		return row;
	};
	const collectFields = (rows: unknown, part: StoredFieldCollection, section?: string): void => {
		const labelOf = (name: string) => `${ownerLabel}, ${section === undefined ? '' : `табличная часть ${section}, `}${fieldLabels[part]} ${name}`;
		const declared = memberCollection(collection(rows, part), part, {
			record: value => readMember(value, `Ожидалось описание поля (${part}).`),
			name: value => text(value, `имени поля (${part})`),
			description: (value, name) => readDescription(value, context, labelOf(name)),
		});
		for (const { name, description } of declared) {
			const key = storedFieldTypeKey(part, name, section);
			if (fields.has(key)) { invalid(`Повторяющееся поле ${key}.`); }
			const label = labelOf(name);
			const { entries: types } = declareType(description);
			if (!types.length) { invalid(`Тип поля не заполнен (${label}).`); }
			const opaque = types.some(type => type.kind === 'opaque' || type.part === 'typeSets' && type.kind === 'unrecognized');
			fields.set(key, { propertyKey: key, label, types, opaque });
		}
	};
	collectFields(dto.attributes, 'attributes');
	if (registerLabels.has(objectType)) {
		collectFields(dto.dimensions, 'dimensions');
		collectFields(dto.resources, 'resources');
	} else {
		const sections = new Set<string>();
		for (const section of memberNodes(collection(dto.tabularSections, 'tabularSections'),
			value => readMember(value, 'Ожидалось описание табличной части.'))) {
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
