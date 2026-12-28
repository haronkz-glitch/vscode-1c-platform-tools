import { getOrCreate } from '../cache/internal';
import type {
	EffectiveRoleRight, RoleRightsData, RoleRightsReadResult, RoleRightsSnapshot,
} from '../core/metadata/roleRights';
import { RoleRightsIndex } from './roleRightsIndex';

export function roleRightsResult(snapshot: RoleRightsSnapshot, check: () => void,
	indexes?: WeakMap<RoleRightsData, RoleRightsIndex>): RoleRightsReadResult {
	if (snapshot.status === 'skipped') { return snapshot; }
	const index = indexes ? getOrCreate(indexes, snapshot, () => new RoleRightsIndex(snapshot, check)) : new RoleRightsIndex(snapshot, check);

	function *effectiveRights(rightName: string, options?: { readonly includeDenied?: boolean }): Iterable<EffectiveRoleRight> {
		const name = index.requestedRight(rightName, check);
		const omitDenied = options?.includeDenied === false;
		const candidates = omitDenied ? index.allowedObjects(name, check) : undefined;
		for (const object of candidates ?? index.data.objects) {
			check();
			const row = index.effectiveRow(object, name, undefined, omitDenied);
			if (row) { yield row; }
		}
	}

	function effectiveRight(fullName: string, rightName: string): EffectiveRoleRight | undefined {
		return index.effectiveRight(fullName, index.requestedRight(rightName, check), check);
	}
	return Object.freeze({ ...index.data, effectiveRights, effectiveRight });
}
