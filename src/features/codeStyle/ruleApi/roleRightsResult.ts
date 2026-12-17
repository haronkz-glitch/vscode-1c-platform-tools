import { freezeSnapshot } from '../core/freezeSnapshot';
import type { EffectiveRoleRight, RoleRightRecord, RoleRightsObject, RoleRightsReadResult, RoleRightsSnapshot } from '../core/metadata/roleRights';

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
	let candidates: Map<string, RoleRightsObject[]> | undefined;
	let supported: Map<string, Set<string>> | undefined;

	function requestedRight(rightName: string): string {
		check();
		const name = rightName.toLowerCase();
		if (data.selectedRights && !data.selectedRights.includes(name)) {
			throw new Error(`Право ${rightName} не было запрошено.`);
		}
		if (!supported) {
			const index = new Map<string, Set<string>>();
			for (const [kind, rights] of Object.entries(data.rightsByKind)) {
				check();
				const names = new Set<string>();
				for (const right of rights) {
					check();
					names.add(right.toLowerCase());
				}
				index.set(kind, names);
			}
			supported = index;
		}
		return name;
	}

	function effectiveRow(object: RoleRightsObject, name: string, expectedKey?: string): EffectiveRoleRight | undefined {
		const rights = supported!.get(object.kind);
		if (rights && !rights.has(name)) { return undefined; }
		const key = rightKey(object.fullName, name);
		if (expectedKey !== undefined && key !== expectedKey) { return undefined; }
		const row = { ...object, key, location };
		const entry = entries.get(key);
		if (!rights) {
			return { ...row, value: 'unknown', origin: 'unknown', reason: 'Неизвестна применимость права к виду объекта.' };
		} else if (entry) {
			return { ...row, value: entry.value, origin: 'explicit', restricted: entry.restricted };
		} else if (data.incomplete?.key === 'role-rights-source-unverified') {
			return { ...row, value: 'unknown', origin: 'unknown', code: data.incomplete.key, reason: data.incomplete.reason };
		} else if (!extension && (data.complete || data.incomplete?.key === 'role-rights-definitions') && data.setForNewObjects !== undefined) {
			return { ...row, value: data.setForNewObjects, origin: 'default' };
		} else if (extension?.nativeDefaultRole && adopted.has(object.fullName)) {
			return { ...row, value: false, origin: 'default' };
		} else {
			return { ...row, value: 'unknown', origin: 'unknown', reason: 'Не подтверждено наследование права в расширении.' };
		}
	}

	function *effectiveRights(rightName: string): Iterable<EffectiveRoleRight> {
		const name = requestedRight(rightName);
		for (const object of data.objects) {
			check();
			const row = effectiveRow(object, name);
			if (row) { yield row; }
		}
	}

	function effectiveRight(fullName: string, rightName: string): EffectiveRoleRight | undefined {
		const name = requestedRight(rightName);
		if (!candidates) {
			const index = new Map<string, RoleRightsObject[]>();
			for (const object of data.objects) {
				check();
				const key = candidateKey(object.fullName);
				const bucket = index.get(key);
				if (bucket) { bucket.push(object); }
				else { index.set(key, [object]); }
			}
			candidates = index;
		}
		const bucket = candidates.get(candidateKey(fullName));
		if (!bucket) { return undefined; }
		const key = rightKey(fullName, name);
		for (let i = bucket.length - 1; i >= 0; i--) {
			check();
			const row = effectiveRow(bucket[i], name, key);
			if (row) { return row; }
		}
		return undefined;
	}
	return Object.freeze({ ...data, effectiveRights, effectiveRight });
}

// Форма сигмы зависит от суффикса с правом. Точное совпадение проверяет rightKey.
function candidateKey(fullName: string): string {
	return fullName.toLowerCase().replace(/ς/gu, 'σ');
}

function rightKey(fullName: string, rightName: string): string {
	return (fullName + ':' + rightName).toLowerCase();
}
