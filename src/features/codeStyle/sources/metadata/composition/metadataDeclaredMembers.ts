import { declaredMembers, memberNodes, type DeclaredMember } from '../../../analysis/metadata/metadataMembers';
import { typeRecord } from '../../../analysis/metadata/resolveTypes';
import { memberPath, tabularSectionPath } from '../../../core/metadata/metadataPropertyKeys';
import { bslTableRowStandards } from '../bslStandardAttributes';
import { hasAdoptedProperties, isAdopted } from '../isAdopted';
import type { MetadataGroup } from './metadataComposition';
import { effectiveProperties, identityConflict } from './metadataEffectiveProperties';
import { matchesOriginal, ownership } from './metadataLayers';
import { indexMembers } from './metadataMemberProjection';

const projections = new WeakMap<object, {
	readonly group: MetadataGroup;
	readonly section?: string;
	readonly view?: 'local';
	readonly members: ReturnType<typeof prepareMembers>;
}>();

export function metadataDeclaredMembers(target: object, group: MetadataGroup, section?: string, view?: 'local') {
	const key = section?.toLowerCase();
	const previous = projections.get(target);
	if (previous?.group === group && previous.section === key && previous.view === view) { return previous.members; }
	const members = prepareMembers(group, key, view);
	// Wide modules can visit hundreds of objects within one active target.
	projections.set(target, { group, section: key, view, members });
	return members;
}

function prepareMembers(group: MetadataGroup, section?: string, view?: 'local') {
	const { object: owner, layers } = group;
	const { properties, origins, conflicts, members } = effectiveProperties(group);
	const adopted = group.ownerStatus === 'missing' || isAdopted(layers[0].item.target.objectBelonging) ||
		hasAdoptedProperties(properties, properties.scalars, properties[owner.kind[0].toLowerCase() + owner.kind.slice(1)]);
	const local = declaredMembers(properties, section, view ?? (adopted ? 'own' : undefined));
	const fields: DeclaredMember[] = local.fields.map(field => {
		const originObject = origins.get(memberPath(field.kind, field.name, section));
		const source = originObject ? layers.find(layer => layer.item.object === originObject)?.properties : properties;
		return { ...field, originObject, compositions: source?.typeCompositions };
	});
	const ambiguous = new Set([...conflicts].flatMap(key => {
		const member = members.get(key);
		return member && member.section === section ? [member.name] : [];
	}));
	let complete = group.complete && (!adopted || !!view) && local.complete;
	if (section !== undefined) {
		const path = tabularSectionPath(section);
		complete &&= !identityConflict(conflicts, path) && !conflicts.has(path);
		const evidence = local.sectionNode && ownership(local.sectionNode);
		const base = layers[0];
		const ownerEvidence = ownership(base.properties, owner.kind,
			base.item.target.metadata?.targetVersion === base.version ? base.item.target.objectBelonging : undefined);
		// Matching borrowed section names alone cannot prove the identity of the original row.
		const origin = origins.get(path) ?? owner;
		const borrowedConfirmed = layers.every(layer => {
			if (layer.item.object.targetKey === origin.targetKey) { return true; }
			const matching = memberNodes(layer.properties.tabularSections, typeRecord, true).filter(node =>
				typeof node.name === 'string' && node.name.toLowerCase() === section);
			if (!matching.length) { return true; }
			const borrowed = ownership(matching[0]);
			return matching.length === 1 && borrowed.adopted && !!evidence?.uuids.length && !!borrowed.references.length &&
				matchesOriginal(evidence.uuids, borrowed.references) && matchesOriginal(borrowed.uuids, []);
		});
		const sectionKnown = group.ownerStatus === 'known' && !group.provenance.matchedByName?.length && !adopted && !view && complete &&
			ownerEvidence.own && matchesOriginal(ownerEvidence.uuids, []) && evidence?.own && matchesOriginal(evidence.uuids, []) &&
			borrowedConfirmed;
		// Preserve unrelated member presence/absence when the standard member's applicability is uncertain.
		if (sectionKnown || complete) {
			fields.unshift(...bslTableRowStandards(owner.kind).map(field => ({ ...field, originObject: origin,
				...(!sectionKnown && { availability: 'unknown' as const }) })));
		}
	}
	return { indexed: indexMembers(fields), complete, ambiguous, conflicts, properties, adopted };
}
