import { propertyStateKey, propertyStatesOf } from '../../../../metadata/metadataObjectEditSpec';
import { memberCollections, memberNodes } from '../../../analysis/metadata/metadataMembers';
import { createWeakCache } from '../../../cache/cache';
import { memberPath } from '../../../core/metadata/metadataPropertyKeys';
import { validPropertyPath } from '../../../core/metadata/metadataPropertySelection';
import { typeDescription, typeRecord, valueType } from '../../../analysis/metadata/resolveTypes';
import type { MetadataValueType } from '../../../analysis/metadata/valueTypes';
import { compareText } from '../../../core/stableIdentity';
import type { MetadataObjectIdentity, MetadataProperties } from '../../../contracts/targets';
import type { MetadataGroup } from './metadataComposition';
import { borrowingConflict, matchesOriginal, ownership } from './metadataLayers';
import { documentMovements } from './documentMovements';
import { scalarType } from './metadataPropertyProjection';

type Layer = MetadataGroup['layers'][number];
type Node = Readonly<Record<string, unknown>>;
type Part = { layer: Layer; node: Node };

interface EffectiveProperties {
	properties: MetadataProperties;
	origins: Map<string, MetadataObjectIdentity>;
	conflicts: Set<string>;
	changedTypes: Set<string>;
	members: Map<string, { name: string; section?: string }>;
}

const effective = createWeakCache(computeEffectiveProperties);

export function identityConflict(conflicts: ReadonlySet<string>, path: string) {
	return [path + '.uuid', path + '.objectBelonging'].find(key => conflicts.has(key));
}

export function memberTypeConflict(conflicts: ReadonlySet<string>, path: string) {
	return identityConflict(conflicts, path) ?? (conflicts.has(path + '.type') ? path + '.type' : undefined);
}

export function withTypeConflict(type: MetadataValueType, path: string): MetadataValueType {
	return { ...type, ...valueType(type.declaration, type.alternatives, [...type.incomplete,
		{ key: 'metadata-property-conflict', reason: 'Противоречивое описание типа: ' + path }]) };
}

function extendedType(base: unknown, additions: unknown[], path: string, conflicts: Set<string>) {
	const descriptions = [base, ...additions].map(typeDescription);
	const entries = (key: 'types' | 'typeSets' | 'typeIds') => [...new Set(descriptions.flatMap(item => item[key] ?? []))];
	const merged = { ...descriptions[0], types: entries('types'), typeSets: entries('typeSets'), typeIds: entries('typeIds') };
	for (const key of ['stringQualifiers', 'numberQualifiers', 'dateQualifiers'] as const) {
		const values = descriptions.flatMap(item => item[key] ? [item[key]] : []);
		if (new Set(values.map(value => JSON.stringify(value))).size > 1) {
			delete merged[key];
			conflicts.add(path);
			continue;
		}
		if (values.length) { Object.assign(merged, { [key]: values[0] }); }
	}
	return merged;
}

// Порядок файлов не задаёт приоритет двух расширений одного назначения.
function overlay(result: EffectiveProperties, base: Node, parts: Part[], prefix: string, member = false): Node {
	const changes = new Map<string, (Part & { state: string })[]>();
	for (const part of parts) {
		const states = propertyStatesOf(part.layer.properties);
		const local = propertyStatesOf(part.node);
		for (const key of Object.keys(part.node)) {
			if (prefix === 'document' && key === 'registerRecords') { continue; }
			const state = local?.[propertyStateKey(key)] ?? (!member && states?.[propertyStateKey(key)]);
			if (state !== 'Extended' && state !== 'MultiState') { continue; }
			const values = changes.get(key) ?? [];
			values.push({ ...part, state });
			changes.set(key, values);
		}
	}
	if (!changes.size) { return base; }
	const merged = prefix === 'document'
		? Object.fromEntries(Object.keys(base).filter(key => key !== 'registerRecords').map(key => [key, base[key]]))
		: { ...base };
	for (const [key, changesForKey] of changes) {
		const memberType = member && key === 'type';
		const path = prefix ? prefix + '.' + key : key;
		if (memberType) { result.changedTypes.add(prefix); }
		const [first] = changesForKey;
		const value = first.node[key];
		const additive = prefix !== 'scalars' && (key === 'type' || key === 'valueType') && changesForKey.every(part => part.state === 'MultiState');
		const conflict = changesForKey.some(part => part.state !== first.state || JSON.stringify(part.node[key]) !== JSON.stringify(value) ||
			prefix === 'scalars' && scalarType(part.layer.properties, key) !== scalarType(first.layer.properties, key));
		const selected = additive ? extendedType(base[key], changesForKey.map(({ node }) => node[key]), path, result.conflicts) :
			conflict ? undefined : value;
		if (selected === undefined || selected === null) {
			delete merged[key];
			result.conflicts.add(path);
		} else {
			merged[key] = selected;
			if (!additive || changesForKey.length === 1) {
				// Равнозначные изменения имеют один проверяемый представитель независимо от обхода источников.
				const [origin] = changesForKey.map(part => part.layer.item.object).sort((a, b) => compareText(a.targetKey, b.targetKey));
				result.origins.set(memberType ? prefix : path, origin);
			}
		}
	}
	return merged;
}

function collection(result: EffectiveProperties, sources: Part[], key: keyof typeof memberCollections, section?: string): Node[] {
	const entries = new Map<string, Part[]>();
	for (const source of sources) {
		const nodes = source.node[key];
		if (!Array.isArray(nodes)) { continue; }
		for (const raw of nodes) {
			const node = typeRecord(raw);
			if (typeof node.name !== 'string' || !node.name.trim()) { result.conflicts.add((section ? section + '.' : '') + key); continue; }
			const name = node.name.toLowerCase();
			const group = entries.get(name) ?? [];
			group.push({ layer: source.layer, node });
			entries.set(name, group);
		}
	}
	return [...entries].flatMap(([name, group]) => {
		const path = memberPath(memberCollections[key], name, section);
		result.members.set(path, { name, section });
		const candidates = group.map(part => ({ ...part, evidence: ownership(part.node) }));
		const own = candidates.filter(part => part.evidence.own);
		const [base] = own;
		if (own.length !== 1 || base.layer !== sources[0].layer && !base.evidence.explicit) {
			result.conflicts.add(path);
			return [];
		}
		if (!matchesOriginal(base.evidence.uuids, [])) { result.conflicts.add(path + '.uuid'); }
		const conflict = borrowingConflict(base.evidence, candidates.map(part => part.evidence));
		const borrowed = candidates.filter(part => {
			if (part === base) { return false; }
			const issue = conflict(part.evidence);
			if (!issue) { return true; }
			result.conflicts.add(path + (issue === 'conflicting-owner' ? '.objectBelonging' : '.uuid'));
			return false;
		});
		result.origins.set(path, base.layer.item.object);
		const node = overlay(result, base.node, borrowed, path, true);
		if (key !== 'tabularSections') { return [node]; }
		return [{ ...node, attributes: collection(result, [base, ...borrowed], 'attributes', name) }];
	});
}

export function effectiveProperties(group: MetadataGroup): EffectiveProperties {
	return group.layers.length > 1
		? effective.getOrCompute(group)
		: computeEffectiveProperties(group);
}

function computeEffectiveProperties(group: MetadataGroup): EffectiveProperties {
	const [base, ...extensions] = group.layers;
	const result: EffectiveProperties = { properties: base.properties, origins: new Map(), conflicts: new Set(),
		changedTypes: new Set(), members: new Map() };
	if (!extensions.length) { return result; }
	const sources = group.layers.map(layer => ({ layer, node: layer.properties }));
	const properties = { ...overlay(result, base.properties, sources.slice(1), '') };
	const kind = group.object.kind;
	for (const key of new Set([kind[0].toLowerCase() + kind.slice(1), 'register', 'scalars'])) {
		if (!sources.some(({ node }) => node[key])) { continue; }
		properties[key] = overlay(result, typeRecord(properties[key]),
			extensions.map(layer => ({ layer, node: typeRecord(layer.properties[key]) })), key);
	}
	for (const key of Object.keys(memberCollections) as (keyof typeof memberCollections)[]) {
		if (sources.some(({ node }) => Array.isArray(node[key]))) { properties[key] = collection(result, sources, key); }
	}
	if (kind === 'CommonAttribute') {
		properties.contentMembers = sources.flatMap(({ node }) => memberNodes(node.contentMembers));
	}
	result.properties = properties as MetadataProperties;
	return result;
}

export function publicProperties(group: MetadataGroup, full: boolean) {
	const effective = effectiveProperties(group);
	if (!full) { return effective; }
	const origins = new Map(effective.origins);
	const conflicts = new Set(effective.conflicts);
	let { properties } = effective;
	const aliases = new Map<string, MetadataObjectIdentity | undefined>();
	for (const [path, origin] of effective.origins) {
		const prefix = effective.members.has(path) ? path : path.slice(0, path.lastIndexOf('.'));
		const member = effective.members.get(prefix);
		if (!member) { continue; }
		origins.delete(path);
		const { name, section } = member;
		const key = (section ? section + '.' + name : name) + path.slice(prefix.length);
		const [block, field] = key.split('.');
		if (validPropertyPath(key) || (field ? Object.hasOwn(typeRecord(properties[block]), field) : Object.hasOwn(properties, block))) { continue; }
		aliases.set(key, aliases.has(key) ? undefined : origin);
	}
	for (const [key, origin] of aliases) {
		if (origin && !origins.has(key) && !conflicts.has(key)) { origins.set(key, origin); }
	}
	if (group.object.kind === 'Document') {
		const records = documentMovements(group);
		if (!records.complete) { conflicts.add('document.registerRecords'); }
		if (records.available) { properties = { ...properties, document: { ...properties.document, registerRecords: records.names } }; }
	}
	return { properties, origins, conflicts };
}

export function commonAttributeUse(properties: MetadataProperties, owner: MetadataObjectIdentity): boolean | undefined {
	const modes = new Set(memberNodes(properties.contentMembers).filter(member =>
		typeof member.ref === 'string' && member.ref.toLowerCase() === owner.fullName.toLowerCase()).map(member => member.mode));
	const [mode] = modes;
	const auto = typeRecord(properties.commonAttribute).autoUse;
	const value = mode === undefined || mode === 'AUTO' ? auto : mode;
	return modes.size > 1 ? undefined : value === 'USE' ? true : value === 'DONT_USE' ? false : undefined;
}
