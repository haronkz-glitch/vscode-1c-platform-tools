import * as fs from 'node:fs/promises';
import { XMLParser } from 'fast-xml-parser';
import { objectType, typeDescription, typeRecord } from '../analysis/metadata/resolveTypes';
import type { MetadataTypeAlternative, MetadataTypeDescription } from '../analysis/metadata/valueTypes';
import type { MetadataObjectIdentity } from '../core/types';

const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false, processEntities: false });
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu;
const uuidOf = (value: unknown) => typeof value === 'string' && uuid.test(value) ? value.toLowerCase() : undefined;

export async function readMetadataInheritance(file: string, object: MetadataObjectIdentity):
	Promise<{ readonly uuid?: string; readonly base?: string }> {
	const xml = typeRecord(parser.parse(await fs.readFile(file, 'utf8')));
	const designer = typeRecord(typeRecord(xml.MetaDataObject)[object.kind]);
	const properties = typeRecord(designer.Properties);
	if (properties.Name === object.name) { return { uuid: uuidOf(designer['@_uuid']), base: uuidOf(properties.ExtendedConfigurationObject) }; }
	const edt = typeRecord(xml[object.kind]);
	return edt.name === object.name ? { uuid: uuidOf(edt['@_uuid']), base: uuidOf(edt.extendedConfigurationObject) } : {};
}

export async function readGeneratedTypes(file: string, object: MetadataObjectIdentity):
	Promise<readonly [string, MetadataTypeAlternative][]> {
	const xml = typeRecord(parser.parse(await fs.readFile(file, 'utf8')));
	const designer = typeRecord(typeRecord(xml.MetaDataObject)[object.kind]);
	const edt = typeRecord(xml[object.kind]);
	const result: [string, MetadataTypeAlternative][] = [];
	const add = (kind: 'reference' | 'object', id: unknown): void => {
		if (typeof id === 'string' && uuid.test(id)) { result.push([id.toLowerCase(), objectType(kind, object)]); }
	};
	if (typeRecord(designer.Properties).Name === object.name) {
		const generated = typeRecord(designer.InternalInfo).GeneratedType;
		for (const raw of Array.isArray(generated) ? generated : [generated]) {
			const item = typeRecord(raw);
			const category = item['@_category'];
			if ((category === 'Ref' || category === 'Object') && item['@_name'] === `${object.kind}${category}.${object.name}`) {
				add(category === 'Ref' ? 'reference' : 'object', item.TypeId);
			}
		}
	} else if (edt.name === object.name) {
		const produced = typeRecord(edt.producedTypes);
		add('reference', typeRecord(produced.refType)['@_typeId']);
		add('object', typeRecord(produced.objectType)['@_typeId']);
	}
	return result;
}

export async function readTypeDefinition(file: string, object: MetadataObjectIdentity): Promise<MetadataTypeDescription | undefined> {
	const xml = typeRecord(parser.parse(await fs.readFile(file, 'utf8')));
	const properties = typeRecord(typeRecord(typeRecord(xml.MetaDataObject)[object.kind]).Properties);
	const edt = typeRecord(xml[object.kind]);
	const declared = properties.Name === object.name ? properties.Type ?? properties.ValueType :
		edt.name === object.name ? edt.type ?? edt.valueType : undefined;
	const type = typeRecord(declared);
	const list = (value: unknown) => Array.isArray(value) ? value : value === undefined ? [] : [value];
	const strings = typeRecord(type.StringQualifiers ?? type.stringQualifiers);
	const numbers = typeRecord(type.NumberQualifiers ?? type.numberQualifiers);
	const dates = typeRecord(type.DateQualifiers ?? type.dateQualifiers);
	const description = typeDescription({
		types: list(type.Type ?? type.types), typeSets: list(type.TypeSet ?? type.typeSets), typeIds: list(type.TypeId ?? type.typeIds),
		stringQualifiers: { length: strings.Length ?? strings.length, allowedLength: strings.AllowedLength ?? strings.allowedLength },
		numberQualifiers: { digits: numbers.Digits ?? numbers.digits, fractionDigits: numbers.FractionDigits ?? numbers.fractionDigits,
			allowedSign: numbers.AllowedSign ?? numbers.allowedSign },
		dateQualifiers: { dateFractions: dates.DateFractions ?? dates.dateFractions },
	});
	return description.types?.length || description.typeSets?.length || description.typeIds?.length ? description : undefined;
}
