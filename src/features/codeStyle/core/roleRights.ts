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
	| { readonly value: 'unknown'; readonly origin: 'unknown'; readonly reason: string }
);

export interface RoleRightsData {
	readonly status: 'ready';
	readonly roleName: string;
	readonly rightsUri: string;
	readonly setForNewObjects: boolean;
	readonly setForAttributesByDefault: boolean;
	readonly independentRightsOfChildObjects: boolean;
	readonly records: readonly RoleRightRecord[];
	readonly objects: readonly RoleRightsObject[];
	readonly rightsByKind: Readonly<Record<string, readonly string[]>>;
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
			} else if (!extension) {
				yield { ...row, value: data.setForNewObjects, origin: 'default' };
			} else if (extension.nativeDefaultRole && adopted.has(object.fullName)) {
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
