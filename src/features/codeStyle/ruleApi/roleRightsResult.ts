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

	function effectiveRow(object: RoleRightsObject, name: string, expectedKey?: string, omitDenied = false): EffectiveRoleRight | undefined {
		const rights = supported!.get(object.kind);
		if (rights && !rights.has(name)) { return undefined; }
		const key = entries.size || expectedKey !== undefined ? rightKey(object.fullName, name) : undefined;
		if (expectedKey !== undefined && key !== expectedKey) { return undefined; }
		const entry = key === undefined ? undefined : entries.get(key);
		if (!rights) {
			return { ...object, key: key ?? rightKey(object.fullName, name), location, value: 'unknown', origin: 'unknown', reason: 'Неизвестна применимость права к виду объекта.' };
		} else if (entry) {
			if (omitDenied && entry.value === false) { return undefined; }
			return { ...object, key: key ?? rightKey(object.fullName, name), location, value: entry.value, origin: 'explicit', restricted: entry.restricted };
		} else if (data.incomplete?.key === 'role-rights-source-unverified') {
			return { ...object, key: key ?? rightKey(object.fullName, name), location, value: 'unknown', origin: 'unknown', code: data.incomplete.key, reason: data.incomplete.reason };
		} else if (!extension && (data.complete || data.incomplete?.key === 'role-rights-definitions') && data.setForNewObjects !== undefined) {
			if (omitDenied && data.setForNewObjects === false) { return undefined; }
			return { ...object, key: key ?? rightKey(object.fullName, name), location, value: data.setForNewObjects, origin: 'default' };
		} else if (extension?.nativeDefaultRole && adopted.has(object.fullName)) {
			if (omitDenied) { return undefined; }
			return { ...object, key: key ?? rightKey(object.fullName, name), location, value: false, origin: 'default' };
		} else {
			return { ...object, key: key ?? rightKey(object.fullName, name), location, value: 'unknown', origin: 'unknown', reason: 'Не подтверждено наследование права в расширении.' };
		}
	}

	function *effectiveRights(rightName: string, options?: { readonly includeDenied?: boolean }): Iterable<EffectiveRoleRight> {
		const name = requestedRight(rightName);
		for (const object of data.objects) {
			check();
			const row = effectiveRow(object, name, undefined, options?.includeDenied === false);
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
