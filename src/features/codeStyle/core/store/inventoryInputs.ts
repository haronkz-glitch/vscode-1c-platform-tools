import { isDeepStrictEqual } from 'node:util';
import type { InventoryChange, InventorySlice, ListProjection } from '../../contracts/inputs';
import { canonicalFileUri } from '../identity';
import type { Basis } from './contracts';

export function localLists(input: Basis, root: string): readonly ListProjection[] | undefined {
	if (input.stale || !input.confirmed || input.ticket.target.sourceKind !== 'bsl' || !input.projections ||
		[...input.uris.locations.keys()].some(uri => input.uris.keys.get(uri) === root)) { return; }
	const projections = input.projections.filter(projection => canonicalFileUri(projection.uri) === root);
	if (!projections.length || projections.some(projection => projection.sourceKey !== input.ticket.target.sourceKey)) { return; }
	const reasons = input.ticket.dependencies.find(dep => input.uris.keys.get(dep.uri) === root)?.usages;
	if (reasons?.every(usage => usage.reason === 'version' ||
		usage.reason === 'kind' && usage.local && projections.some(list => list.kind === usage.kind))) { return projections; }
}

/** One comparison per pair of projections for this event, independent of the number of readers. */
export function compareLists(slice: InventorySlice) {
	const compared = new Map<ListProjection, ListProjection | undefined>();
	const current = new Map<string, ListProjection | undefined>();
	return (previous: ListProjection): ListProjection | undefined => {
		if (!compared.has(previous)) {
			if (!current.has(previous.kind)) {
				// Copy the observed projection once. Independent owned readers compare with the same immutable value.
				const list = slice.list(previous.kind);
				current.set(previous.kind, list && structuredClone(list));
			}
			const next = current.get(previous.kind);
			const equal = next && isDeepStrictEqual(next, previous);
			compared.set(previous, equal ? next : undefined);
		}
		return compared.get(previous);
	};
}

export function affectedBy(change: InventoryChange) {
	const { current, root, kind, name, key } = change;
	const compare = current && compareLists(current);
	return (input: Basis): boolean => {
		const dep = input.ticket.dependencies.find(dep => input.uris.keys.get(dep.uri) === root);
		if (!dep || !dep.usages?.length || !current?.complete || current.version !== dep.version) { return true; }
		return dep.usages.some(usage => {
			switch (usage.reason) {
				case 'all': return true;
				case 'content': return usage.kind === kind;
				case 'kind': {
					if (usage.kind !== kind) { return false; }
					const projection = input.projections?.find(list => list.kind === kind && canonicalFileUri(list.uri) === root);
					return !projection || !compare!(projection);
				}
				case 'lookup': return (usage.name === name || usage.key === key) &&
					(!usage.complete || current.coversLookup?.(usage.name, usage.key) === false ||
					 !isDeepStrictEqual(usage.candidates, current.lookup(usage.name, usage.key)));
				default: return false;
			}
		});
	};
}
