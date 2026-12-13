import { freezeSnapshot } from './freezeSnapshot';
import type { IssueLocation } from './types';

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
	| (RoleRightsData & { effectiveRights(rightName: string): Iterable<EffectiveRoleRight> });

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

export function roleRightsResult(snapshot: RoleRightsSnapshot, check: () => void): RoleRightsReadResult {
	if (snapshot.status === 'skipped') { return snapshot; }
	const { extension, ...data } = snapshot;
	const entries = new Map<string, RoleRightRecord>();
	const adopted = new Set(extension?.adopted);
	for (const record of data.records) {
		check();
		entries.set(rightKey(record.fullName, record.name), record);
	}
	const start = { line: 0, character: 0 };
	const location = freezeSnapshot({ uri: data.rightsUri, range: { start, end: start } });
	function *effectiveRights(rightName: string): Iterable<EffectiveRoleRight> {
		check();
		const name = rightName.toLowerCase();
		if (data.selectedRights && !data.selectedRights.includes(name)) {
			throw new Error(`Право ${rightName} не было запрошено.`);
		}
		const supported = new Map<string, boolean>();
		for (const [kind, rights] of Object.entries(data.rightsByKind)) {
			supported.set(kind, rights.some(right => right.toLowerCase() === name));
		}
		for (const object of data.objects) {
			check();
			if (supported.get(object.kind) === false) { continue; }
			const key = rightKey(object.fullName, name);
			const row = { ...object, key, location };
			const entry = entries.get(key);
			if (!supported.has(object.kind)) {
				yield { ...row, value: 'unknown', origin: 'unknown', reason: 'Неизвестна применимость права к виду объекта.' };
			} else if (entry) {
				yield { ...row, value: entry.value, origin: 'explicit', restricted: entry.restricted };
			} else if (data.incomplete?.key === 'role-rights-source-unverified') {
				yield { ...row, value: 'unknown', origin: 'unknown', code: data.incomplete.key, reason: data.incomplete.reason };
			} else if (!extension && (data.complete || data.incomplete?.key === 'role-rights-definitions') && data.setForNewObjects !== undefined) {
				yield { ...row, value: data.setForNewObjects, origin: 'default' };
			} else if (extension?.nativeDefaultRole && adopted.has(object.fullName)) {
				yield { ...row, value: false, origin: 'default' };
			} else {
				yield { ...row, value: 'unknown', origin: 'unknown', reason: 'Не подтверждено наследование права в расширении.' };
			}
		}
	}
	return Object.freeze({ ...data, effectiveRights });
}

function rightKey(fullName: string, rightName: string): string {
	return (fullName + ':' + rightName).toLowerCase();
}
