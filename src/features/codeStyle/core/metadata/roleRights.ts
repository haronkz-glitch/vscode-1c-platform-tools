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

export interface RoleRightsSelection { readonly names: readonly string[] }
export function validRoleRightsSelection(value: unknown): value is RoleRightsSelection {
	return !!value && typeof value === 'object' && Object.keys(value).length === 1 && 'names' in value &&
		Array.isArray(value.names) && Array.from(value.names).every(name => typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/u.test(name));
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
		effectiveRights(rightName: string): Iterable<EffectiveRoleRight>;
		/** Последняя строка перечисления с тем же ключом объекта и права. */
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

export function selectRoleRights(snapshot: RoleRightsSnapshot, names: readonly string[] | undefined): RoleRightsSnapshot {
	if (snapshot.status !== 'ready' || names === undefined) { return snapshot; }
	const selectedRights = [...new Set(names.map(name => name.toLowerCase()))].sort();
	const includes = (name: string) => selectedRights.includes(name.toLowerCase());
	const rightsByKind = Object.fromEntries(Object.entries(snapshot.rightsByKind).map(([kind, rights]) => [kind, rights.filter(includes)]));
	const independent = snapshot.incomplete?.key === 'role-rights-definitions' && rightsByKind.DefinedType?.length === 0;
	return { ...snapshot, ...(independent && { complete: true, incomplete: undefined }),
		selectedRights, rightsByKind, records: snapshot.records.filter(record => includes(record.name)),
		objects: snapshot.objects.filter(object => selectedRights.length && rightsByKind[object.kind]?.length !== 0) };
}
