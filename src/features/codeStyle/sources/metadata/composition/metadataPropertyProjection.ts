import { typeRecord } from '../../../analysis/metadata/resolveTypes';
import { formRolePath, validFormRoleValue, propertyChecks } from '../../../core/metadata/metadataPropertySelection';
import type { MetadataObjectIdentity, MetadataProperties } from '../../../contracts/targets';
import type { MetadataPropertiesSelection } from '../../../contracts/metadata';
import type { MetadataGroup } from './metadataComposition';

export function scalarType(source: MetadataProperties, field: string): string | undefined {
	const values = typeRecord(source.scalars), descriptions = typeRecord(source.scalarMeta);
	if (!Object.hasOwn(source, 'scalars') || !Object.hasOwn(source, 'scalarMeta') ||
		!Object.hasOwn(values, field) || !Object.hasOwn(descriptions, field)) { return; }
	const value = values[field];
	const meta = typeRecord(descriptions[field]);
	if (!Object.hasOwn(meta, 'type')) { return; }
	switch (meta.type) {
		case 'boolean': return typeof value === 'boolean' ? meta.type : undefined;
		case 'string': return typeof value === 'string' ? meta.type : undefined;
		case 'number': return Number.isFinite(value) ? meta.type : undefined;
		case 'enum': return typeof value === 'string' && Object.hasOwn(meta, 'allowed') &&
			Array.isArray(meta.allowed) && meta.allowed.includes(value) ? meta.type : undefined;
	}
}

export function projectProperties(group: MetadataGroup, selection: MetadataPropertiesSelection, properties: MetadataProperties,
	origins: ReadonlyMap<string, MetadataObjectIdentity>, conflicts: ReadonlySet<string>) {
	const { kind, name: internalName } = group.object;
	const selected: Record<string, Record<string, unknown>> = {};
	const missing: string[] = [];
	const entries = new Map<string, MetadataObjectIdentity>();
	for (const path of [...new Set(selection.select)].sort()) {
		const [block, field] = path.split('.');
		const values = typeRecord(properties[block]);
		const value = values[field];
		const origin = origins.get(path);
		let known = !conflicts.has(path) && Object.hasOwn(properties, block) && Object.hasOwn(values, field);
		if (block === 'scalars') {
			const source = origin ? group.layers.find(layer => layer.item.object === origin) : group.layers[0];
			const special = kind[0].toLowerCase() + kind.slice(1);
			known &&= !!source && !properties[special] && !properties.register &&
				!!scalarType(source.properties, field) && typeRecord(source.properties.scalars)[field] === value;
		} else if (formRolePath(path)) {
			known &&= validFormRoleValue(kind,group.object.fullName,path,value) && (block!=='enumeration' || group.layers.length===1);
		} else {
			known &&= (block === 'register' ? kind === 'InformationRegister' : block.toLowerCase() === kind.toLowerCase()) &&
				propertyChecks[path as keyof typeof propertyChecks](value);
		}
		if (!known) { missing.push(path); continue; }
		(selected[block] ??= {})[field] = value;
		if (origin) { entries.set(path, origin); }
	}
	return { properties: { kind, internalName, ...selected }, origins: entries, missing };
}
