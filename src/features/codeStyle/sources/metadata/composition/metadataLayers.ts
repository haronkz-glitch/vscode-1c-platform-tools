import { isAdopted } from '../../../../metadata/isAdopted';
import { typeRecord } from '../../../analysis/metadata/resolveTypes';
import type { MetadataProvenance } from '../../../contracts/targets';
import type { Composition, MetadataGroup } from './metadataComposition';
import type { Item } from '../metadataInventory';

type Layer = MetadataGroup['layers'][number];

export function ownership(properties: Readonly<Record<string, unknown>>, kind?: string, treeBelonging?: string) {
	const holders = [properties, typeRecord(properties.scalars)];
	if (kind) { holders.push(typeRecord(properties[kind[0].toLowerCase() + kind.slice(1)]), typeRecord(properties.register)); }
	const present = (value: unknown) => value !== undefined && value !== null && value !== '';
	const values = (...keys: string[]) => holders.flatMap(holder => keys.map(key => holder[key])).filter(present);
	const belonging = [treeBelonging, ...values('objectBelonging', 'ObjectBelonging')].filter(present);
	const references = values('extendedConfigurationObject', 'ExtendedConfigurationObject');
	return {
		adopted: belonging.length > 0 && belonging.every(isAdopted),
		own: !references.length && belonging.every(value => typeof value === 'string' && /^(own|native)$/iu.test(value)),
		explicit: !!belonging.length,
		uuids: values('uuid', 'UUID'),
		references,
	};
}

export function matchesOriginal(uuids: readonly unknown[], references: readonly unknown[]): boolean {
	const ids = [...uuids, ...references];
	const first = ids[0];
	return !ids.length || typeof first === 'string' && !!first.trim() &&
		ids.every(value => typeof value === 'string' && value.toLowerCase() === first.toLowerCase());
}

type Evidence = ReturnType<typeof ownership>;

export function borrowingConflict(base: Evidence, candidates: Evidence[]) {
	const disputed = !base.uuids.length && !matchesOriginal([], candidates.filter(item => item.adopted).flatMap(item => item.references));
	return (item: Evidence) => {
		if (!item.adopted) { return 'conflicting-owner'; }
		if (disputed && item.references.length) { return 'conflicting-uuid'; }
		if (!matchesOriginal(base.uuids, item.references) || !matchesOriginal(item.uuids, [])) { return 'uuid-mismatch'; }
	};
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
		const base = original && evidence(original);
		if (!matchesOriginal(localOwnership.uuids, [])) { issues.push('conflicting-uuid:' + requested.object.sourceKey); }
		if (original && base?.own) {
			const accepted = [original];
			const referencesBySource = new Map(candidates.filter(layer => layer !== original).map(layer => [layer, evidence(layer)]));
			const conflict = borrowingConflict(base, [...referencesBySource.values()]);
			for (const [layer, item] of referencesBySource) {
				const sourceKey = layer.item.object.sourceKey;
				const issue = conflict(item);
				if (issue) {
					if (issue === 'conflicting-owner') { ownerStatus = 'ambiguous'; }
					issues.push(issue + ':' + sourceKey);
				}
				else {
					if (!item.references.length || !base.uuids.length) { matchedByName.push(sourceKey); }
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
