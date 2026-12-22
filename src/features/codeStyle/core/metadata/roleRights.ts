import type { IssueLocation } from '../../contracts/diagnostics';

export interface RoleRightRecord {
	readonly fullName: string;
	readonly name: string;
	readonly value: boolean;
	readonly restricted: boolean;
}

export interface RoleRightsObject {
	readonly kind: string;
	readonly name: string;
	readonly fullName: string;
	readonly displayName: string;
	readonly objectUri?: string;
}

export type EffectiveRoleRight = RoleRightsObject & {
	readonly key: string;
	readonly location: IssueLocation;
	readonly restricted?: boolean;
} & (
	| { readonly value: boolean; readonly origin: 'explicit' | 'default' }
	| { readonly value: 'unknown'; readonly origin: 'unknown'; readonly reason: string; readonly code?: string }
);

export type RoleRightsSelection =
	| { readonly names: readonly string[]; readonly objectKinds?: readonly string[] }
	| { readonly names?: readonly string[]; readonly objectKinds: readonly string[] };

export function validRoleRightsSelection(value: unknown): value is RoleRightsSelection {
	if (!value || typeof value !== 'object') { return false; }
	const keys = Object.keys(value);
	const valid = (items: unknown) => Array.isArray(items) && Array.from(items).every(name =>
		typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/u.test(name));
	return keys.length > 0 && keys.every(key => key === 'names' || key === 'objectKinds') &&
		(!('names' in value) || valid(value.names)) && (!('objectKinds' in value) || valid(value.objectKinds));
}

function normalized(items: readonly string[]): string[] {
	return [...new Set(items.map(item => item.toLowerCase()))].sort();
}

export function normalizeRoleRightsSelection({ names, objectKinds }: RoleRightsSelection): RoleRightsSelection {
	if (!names) { return { objectKinds: normalized(objectKinds!) }; }
	return { names: normalized(names), ...(objectKinds && { objectKinds: normalized(objectKinds) }) };
}

export interface RoleRightsData {
	readonly status: 'ready';
	readonly roleName: string;
	readonly rightsUri: string;
	readonly setForNewObjects?: boolean;
	readonly setForAttributesByDefault?: boolean;
	readonly independentRightsOfChildObjects?: boolean;
	readonly records: readonly RoleRightRecord[];
	readonly objects: readonly RoleRightsObject[];
	readonly rightsByKind: Readonly<Record<string, readonly string[]>>;
	readonly selectedRights?: readonly string[];
	readonly complete: boolean;
	readonly incomplete?: { readonly key: string; readonly reason: string };
}

export type RoleRightsReadResult =
	| { readonly status: 'skipped'; readonly reason: string }
	| (RoleRightsData & {
		effectiveRights(rightName: string, options?: { readonly includeDenied?: boolean }): Iterable<EffectiveRoleRight>;
		/** Последняя строка перечисления без отбора с тем же ключом объекта и права. */
		effectiveRight(fullName: string, rightName: string): EffectiveRoleRight | undefined;
	});

export type RoleRightsSnapshot =
	| Extract<RoleRightsReadResult, { status: 'skipped' }>
	| (RoleRightsData & {
		readonly extension?: {
			readonly nativeDefaultRole: boolean;
			readonly adopted: readonly string[];
		};
	});

function selectByName(snapshot: RoleRightsSnapshot, names: readonly string[] | undefined): RoleRightsSnapshot {
	if (snapshot.status !== 'ready' || names === undefined) { return snapshot; }
	const selectedRights = normalized(names);
	const includes = (name: string) => selectedRights.includes(name.toLowerCase());
	const rightsByKind = Object.fromEntries(Object.entries(snapshot.rightsByKind).map(([kind, rights]) => [kind, rights.filter(includes)]));
	const independent = snapshot.incomplete?.key === 'role-rights-definitions' && rightsByKind.DefinedType?.length === 0;
	return { ...snapshot, ...(independent && { complete: true, incomplete: undefined }),
		selectedRights, rightsByKind, records: snapshot.records.filter(record => includes(record.name)),
		objects: snapshot.objects.filter(object => selectedRights.length && rightsByKind[object.kind]?.length !== 0) };
}

export function selectRoleRights(snapshot: RoleRightsSnapshot, names: readonly string[] | undefined,
	objectKinds?: readonly string[]): RoleRightsSnapshot {
	const selected = selectByName(snapshot, names);
	if (selected.status !== 'ready' || !objectKinds) { return selected; }
	const kinds = new Set(objectKinds.map(kind => kind.toLowerCase()));
	const includes = (kind: string) => kinds.has(kind.toLowerCase());
	const includesOwner = (fullName: string) => includes(fullName.split('.', 1)[0]);
	const { extension } = selected;
	return {
		...selected,
		objects: selected.objects.filter(object => includes(object.kind)),
		rightsByKind: Object.fromEntries(Object.entries(selected.rightsByKind).filter(([kind]) => includes(kind))),
		records: selected.records.filter(record => includesOwner(record.fullName)),
		...(extension && { extension: { ...extension, adopted: extension.adopted.filter(includesOwner) } }),
	};
}
