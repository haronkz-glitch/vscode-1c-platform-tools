import { declaredMembers } from '../analysis/metadata/metadataMembers';
import type { MetadataProperties } from '../core/types';
import type { Item } from './metadataInventory';
import { typeDescription, typeRecord } from '../analysis/metadata/resolveTypes';
import type { QueryTableField, QueryTableSchema } from '../analysis/sdbl/queryTableSchema';
import type { MetadataGroup } from './metadataComposition';
import { commonAttributeUse, effectiveProperties } from './metadataEffectiveProperties';

const commonOwners = new Set(['Catalog', 'Document', 'ChartOfCharacteristicTypes', 'ChartOfAccounts', 'ChartOfCalculationTypes',
	'ExchangePlan', 'BusinessProcess', 'Task', 'InformationRegister', 'AccumulationRegister', 'AccountingRegister', 'CalculationRegister']);

// Свойство задаёт видимость, а имена и типы остаются из соответствующей схемы языка запросов.
const standardProperties = new Map([
	['Code', 'codeLength'], ['Description', 'descriptionLength'], ['Number', 'numberLength'],
	['Parent', 'hierarchical'], ['IsFolder', 'hierarchical'], ['Owner', 'owners'], ['Posted', 'posting'],
	['Period', 'informationRegisterPeriodicity'], ['Recorder', 'writeMode'], ['LineNumber', 'writeMode'], ['Active', 'writeMode'],
]);

type Tables = readonly QueryTableSchema[] | undefined;
type Common = ReadonlyMap<string, MetadataGroup | undefined>;

function applyCommon(table: QueryTableSchema, fields: Map<string, QueryTableField>, common: Common): boolean {
	if (!table.owner || !commonOwners.has(table.objectKind) || table.kind !== 'main' && table.kind !== 'virtual') { return true; }
	const totals = table.kind === 'virtual' && ['AccumulationRegister', 'AccountingRegister'].includes(table.objectKind);
	let complete = true;
	for (const [key, group] of common) {
		const nameKey = key.slice(key.indexOf('.') + 1);
		if (fields.get(nameKey)?.source?.toLowerCase() === key) { fields.delete(nameKey); }
		if (group?.ownerStatus !== 'known') { complete = false; continue; }
		const { properties, conflicts } = effectiveProperties(group);
		const props = typeRecord(properties.commonAttribute);
		const separator = props.dataSeparation === 'SEPARATE';
		const used = commonAttributeUse(properties, table.owner);
		const { name, fullName } = group.object;
		if (!group.complete || conflicts.size || used === undefined) { complete = false; }
		if (!used || totals && !separator) { continue; }
		if (fields.has(nameKey)) { complete = false; continue; }
		fields.set(nameKey, { name, nameEn: name, kind: separator ? 'separator' : 'commonAttribute',
			source: fullName, get type() { return typeDescription(props.type); } });
	}
	return complete;
}

export async function composeQueryTables(item: Item, read: (item: Item, properties?: MetadataProperties) => Promise<Tables>,
	group?: MetadataGroup, common?: Common): Promise<Tables> {
	const effective = group && effectiveProperties(group);
	const used = new Set([...effective?.origins.values() ?? []].map(object => object.targetKey));
	const layers = group ? await Promise.all(group.layers.filter((layer, i) => !i || used.has(layer.item.object.targetKey))
		.map(layer => read(layer.item, layer.properties))) : [await read(item)];
	if (!layers[0]) { return undefined; }
	const tables = new Map<string, QueryTableSchema[]>();
	for (const layer of layers) {
		for (const table of layer ?? []) {
			const key = table.name.toLowerCase();
			const parts = tables.get(key) ?? [];
			parts.push(table);
			tables.set(key, parts);
		}
	}
	const result: QueryTableSchema[] = [];
	const complete = layers.every(Boolean) && !effective?.conflicts.size && (group?.complete ?? true);
	for (const [key, parts] of tables) {
		const [base] = parts;
		const section = base.kind === 'tabularSection' ? key.split('.')[2] : '';
		if (section && effective?.conflicts.has(section)) { continue; }
		if (group && base.owner?.targetKey !== group.object.targetKey &&
			(!section || effective?.origins.get(section)?.targetKey !== base.owner?.targetKey)) { continue; }
		const fields = new Map<string, QueryTableField>();
		const members = new Map(effective?.changedTypes.size ? declaredMembers(effective.properties, section || undefined).fields
			.map(member => [member.name.toLowerCase(), member]) : []);
		const prefix = base.objectKind.endsWith('Register') ? 'register.' :
			base.objectKind[0].toLowerCase() + base.objectKind.slice(1) + '.';
		for (const table of parts) {
			for (const field of table.fields) {
				const name = field.name.toLowerCase();
				const source = (field.source ?? field.name).toLowerCase();
				const path = (section ? section + '.' : '') + source;
				if (field.kind === 'standard') {
					const property = !section && field.nameEn && standardProperties.get(field.nameEn);
					const key = property && prefix + property;
					if (key && effective?.conflicts.has(key)) { continue; }
					const origin = key ? effective?.origins.get(key) : undefined;
					if (origin ? table.owner?.targetKey !== origin.targetKey : table !== base) { continue; }
					fields.set(name, field);
					continue;
				}
				if (effective?.conflicts.has(path)) { continue; }
				if (table !== base && effective?.origins.get(path)?.targetKey !== table.owner?.targetKey) { continue; }
				const member = effective?.changedTypes.has(path) && members.get(source);
				if (member && table.kind !== 'virtual') {
					const { name, nameEn, kind, source, balance } = field;
					fields.set(name.toLowerCase(), { name, nameEn, kind, source, balance, get type() { return member.description(); } });
				} else { fields.set(name, field); }
			}
		}
		const commonComplete = !common || applyCommon(base, fields, common);
		const { owner, name, nameEn, kind, object, objectKind, parameters } = base;
		result.push({ name, nameEn, kind, object, objectKind, parameters, owner: group ? { ...group.object, provenance: group.provenance } : owner,
			complete: complete && commonComplete && parts.every(table => table.complete), fields: [...fields.values()],
			get typeCompositions() {
				const types = parts.flatMap(part => part.typeCompositions ?? []);
				return types.length ? types : undefined;
			} });
	}
	const nestedTables = result.filter(table => table.kind === 'tabularSection' || table.kind === 'standardTabularSection');
	const nestedTablesComplete = complete && layers.every(layer => layer?.every(table => table.nestedTablesComplete !== false));
	return result.map(table => table.kind === 'main' ? Object.assign(table, { nestedTables, nestedTablesComplete }) : table);
}
