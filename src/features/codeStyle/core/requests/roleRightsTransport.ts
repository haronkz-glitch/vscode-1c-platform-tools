import { SourceDataError } from '../sourceError';
import type { RoleRightsRead, RoleRightsResponse } from './targetData';

export function compactRoleRights(result: RoleRightsRead, current?: RoleRightsRead): RoleRightsResponse {
	const base = current?.snapshot;
	const { snapshot, uris } = result;
	if (base?.status !== 'ready' || base.extension || snapshot.status !== 'ready' || snapshot.extension) { return result; }
	const { objects, rightsByKind, ...individual } = snapshot;
	if (base.objects !== objects || base.rightsByKind !== rightsByKind) { return result; }
	return { sameAsCurrent: true, snapshot: individual, uris };
}

export function restoreRoleRights(response: RoleRightsResponse, current?: RoleRightsRead): RoleRightsRead {
	if (!('sameAsCurrent' in response)) { return response; }
	const base = current?.snapshot;
	if (base?.status !== 'ready' || base.extension) {
		throw new SourceDataError('workerFailed', 'Нет состава текущей роли для восстановления прав.');
	}
	return { snapshot: { ...response.snapshot, objects: base.objects, rightsByKind: base.rightsByKind }, uris: response.uris };
}
