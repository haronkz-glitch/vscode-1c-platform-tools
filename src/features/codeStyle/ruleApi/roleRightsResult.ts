import { freezeSnapshot } from '../core/freezeSnapshot';
import type { EffectiveRoleRight, RoleRightRecord, RoleRightsReadResult, RoleRightsSnapshot } from '../core/metadata/roleRights';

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
