import { hasAdoptedProperties } from '../../metadata/isAdopted';
import { propertyStateKey, propertyStatesOf } from '../../metadata/metadataObjectEditSpec';
import { memberCollections, memberNodes, ownMember } from '../analysis/metadata/metadataMembers';
import { typeDescription, typeRecord } from '../analysis/metadata/resolveTypes';
import { compareText } from '../core/stableIdentity';
import type { MetadataObjectIdentity, MetadataProperties } from '../core/types';
import type { MetadataGroup } from './metadataComposition';
import { matchesOriginal } from './metadataLayers';

type Layer = MetadataGroup['layers'][number];
type Node = Readonly<Record<string, unknown>>;
type Part = { layer: Layer; node: Node };

interface EffectiveProperties {
	properties: MetadataProperties;
	origins: Map<string, MetadataObjectIdentity>;
	conflicts: Set<string>;
	changedTypes: Set<string>;
}

const effective = new WeakMap<MetadataGroup, EffectiveProperties>();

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
			const state = local?.[propertyStateKey(key)] ?? (!member && states?.[propertyStateKey(key)]);
			if (state !== 'Extended' && state !== 'MultiState') { continue; }
			const values = changes.get(key) ?? [];
			values.push({ ...part, state });
			changes.set(key, values);
		}
	}
	if (!changes.size) { return base; }
	const merged = { ...base };
	for (const [key, changesForKey] of changes) {
		const memberType = member && key === 'type';
		const path = prefix ? prefix + '.' + key : key;
		if (memberType) { result.changedTypes.add(prefix); }
		const [first] = changesForKey;
		const value = first.node[key];
		const additive = (key === 'type' || key === 'valueType') && changesForKey.every(part => part.state === 'MultiState');
		const conflict = changesForKey.some(part => part.state !== first.state || JSON.stringify(part.node[key]) !== JSON.stringify(value));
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

function collection(result: EffectiveProperties, sources: Part[], key: string, section = ''): Node[] {
	const entries = new Map<string, Part[]>();
	for (const source of sources) {
		const nodes = source.node[key];
		if (!Array.isArray(nodes)) { continue; }
		for (const raw of nodes) {
			const node = typeRecord(raw);
			if (typeof node.name !== 'string' || !node.name.trim()) { result.conflicts.add(section + key); continue; }
			const name = section + node.name.toLowerCase();
			const group = entries.get(name) ?? [];
			group.push({ layer: source.layer, node });
			entries.set(name, group);
		}
	}
	return [...entries].flatMap(([name, group]) => {
		const own = group.filter(({ node }) => !hasAdoptedProperties(node, node.scalars));
		const [base] = own;
		if (own.length !== 1 || base.layer !== sources[0].layer && !ownMember(base.node)) {
			result.conflicts.add(name);
			return [];
		}
		const uuid = base.node.uuid ?? typeRecord(base.node.scalars).UUID;
		const borrowed = group.filter(({ node }) => {
			if (node === base.node) { return false; }
			const reference = node.extendedConfigurationObject ?? typeRecord(node.scalars).ExtendedConfigurationObject;
			if (!reference || matchesOriginal(uuid, [reference])) { return true; }
			result.conflicts.add(name + '.uuid');
			return false;
		});
		result.origins.set(name, base.layer.item.object);
		const node = overlay(result, base.node, borrowed, name, true);
		if (key !== 'tabularSections') { return [node]; }
		return [{ ...node, attributes: collection(result, [base, ...borrowed], 'attributes', name + '.') }];
	});
}

export function effectiveProperties(group: MetadataGroup): EffectiveProperties {
	const cached = effective.get(group);
	if (cached) { return cached; }
	const [base, ...extensions] = group.layers;
	const result: EffectiveProperties = { properties: base.properties, origins: new Map(), conflicts: new Set(), changedTypes: new Set() };
	if (!extensions.length) { return result; }
	const sources = group.layers.map(layer => ({ layer, node: layer.properties }));
	const properties = { ...overlay(result, base.properties, sources.slice(1), '') };
	const kind = group.object.kind;
	for (const key of new Set([kind[0].toLowerCase() + kind.slice(1), 'register', 'scalars'])) {
		if (!sources.some(({ node }) => node[key])) { continue; }
		properties[key] = overlay(result, typeRecord(properties[key]),
			extensions.map(layer => ({ layer, node: typeRecord(layer.properties[key]) })), key);
	}
	for (const key of Object.keys(memberCollections)) {
		if (sources.some(({ node }) => Array.isArray(node[key]))) { properties[key] = collection(result, sources, key); }
	}
	if (kind === 'CommonAttribute') {
		properties.contentMembers = sources.flatMap(({ node }) => memberNodes(node.contentMembers));
	}
	result.properties = properties as MetadataProperties;
	effective.set(group, result);
	return result;
}

export function commonAttributeUse(properties: MetadataProperties, owner: MetadataObjectIdentity): boolean | undefined {
	const modes = new Set(memberNodes(properties.contentMembers).filter(member =>
		typeof member.ref === 'string' && member.ref.toLowerCase() === owner.fullName.toLowerCase()).map(member => member.mode));
	const [mode] = modes;
	const auto = typeRecord(properties.commonAttribute).autoUse;
	const value = mode === undefined || mode === 'AUTO' ? auto : mode;
	return modes.size > 1 ? undefined : value === 'USE' ? true : value === 'DONT_USE' ? false : undefined;
}
