import { isAdopted } from '../../metadata/isAdopted';
import { typeRecord } from '../analysis/metadata/resolveTypes';
import type { MetadataProperties, MetadataProvenance } from '../core/types';
import type { Composition, MetadataGroup } from './metadataComposition';
import type { Item } from './metadataInventory';

type Layer = MetadataGroup['layers'][number];

export function ownership(properties: MetadataProperties, kind: string, treeBelonging?: string) {
	const group = properties[kind[0].toLowerCase() + kind.slice(1)];
	const holders = [properties, typeRecord(properties.scalars), typeRecord(group), properties.register];
	const belonging = [treeBelonging, ...holders.map(holder => holder?.objectBelonging ?? holder?.ObjectBelonging)]
		.filter(value => value !== undefined && value !== null && value !== '');
	const references = holders.map(holder => holder?.extendedConfigurationObject ?? holder?.ExtendedConfigurationObject)
		.filter(value => value !== undefined && value !== null && value !== '');
	return {
		adopted: belonging.length > 0 && belonging.every(isAdopted),
		own: !references.length && belonging.every(value => typeof value === 'string' && /^(own|native)$/iu.test(value)),
		explicit: !!belonging.length,
		references,
	};
}

export function matchesOriginal(uuid: unknown, references: readonly unknown[]): boolean {
	return references.every(value => typeof value === 'string' &&
		(typeof uuid !== 'string' || !uuid || value.toLowerCase() === uuid.toLowerCase()));
}

/** Индекс выбирает кандидата. Сверка принадлежности и UUID нужна только для запрошенного имени. */
export function composeLayers(composition: Composition, requested: Item, candidates: Layer[], view?: 'local'): MetadataGroup {
	const local = candidates.find(layer => layer.item === requested)!;
	const issues: string[] = [];
	const originals = candidates.filter(layer => layer.item.object.sourceKey === composition.roots[0].key &&
		composition.roots[0].kind === 'configuration');
	const original = originals.length === 1 ? originals[0] : undefined;
	const evidence = ({ properties, item, version }: Layer) => ownership(properties, item.object.kind,
		item.target.metadata?.targetVersion === version ? item.target.objectBelonging : undefined);
	const matchedByName: string[] = [];
	let ownerStatus: MetadataGroup['ownerStatus'] = 'known';
	let layers = [local];
	if (!view) {
		const localOwnership = evidence(local);
		const ownExtensionObject = composition.roots[0].kind === 'extension' && composition.inventoryComplete &&
			localOwnership.explicit && localOwnership.own;
		if (!composition.complete && !ownExtensionObject) { issues.push('incomplete-inventory'); }
		if (composition.unconfirmedSources.size) { issues.push('unconfirmed-source'); }
		if (original && evidence(original).own) {
			const accepted = [original];
			const referencesBySource = new Map(candidates.filter(layer => layer !== original).map(layer => [layer, evidence(layer)]));
			const ids = new Set([...referencesBySource.values()].filter(value => value.adopted)
				.flatMap(value => value.references).map(value => typeof value === 'string' && value.toLowerCase()));
			for (const [layer, { adopted, references }] of referencesBySource) {
				const sourceKey = layer.item.object.sourceKey;
				if (!adopted) {
					ownerStatus = 'ambiguous';
					issues.push('conflicting-owner:' + sourceKey);
				}
				else if (!original.properties.uuid && ids.size > 1 && references.length) { issues.push('conflicting-uuid:' + sourceKey); }
				else if (!matchesOriginal(original.properties.uuid, references)) { issues.push('uuid-mismatch:' + sourceKey); }
				else {
					if (!references.length || !original.properties.uuid) { matchedByName.push(sourceKey); }
					accepted.push(layer);
				}
			}
			if (accepted.includes(local)) { layers = accepted; }
			else if (localOwnership.adopted) { ownerStatus = 'missing'; }
		} else if (!localOwnership.own) {
			ownerStatus = 'missing';
			issues.push('missing-original');
		} else if (candidates.length > 1) {
			ownerStatus = 'ambiguous';
			issues.push('conflicting-owner');
		}
	}
	const provenance: MetadataProvenance = {
		scope: view ?? 'sources', sources: layers.map(layer => layer.item.object), issues,
		...(layers.length > 1 && matchedByName.length && { matchedByName }),
	};
	const identity = layers[0].item.object;
	const object = view ? { ...identity, view } : identity;
	return { object, ownerStatus, layers, complete: !issues.length, provenance };
}
