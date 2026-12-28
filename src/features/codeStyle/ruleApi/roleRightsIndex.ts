import { freezeSnapshot } from '../core/freezeSnapshot';
import type {
	EffectiveRoleRight, RoleRightRecord, RoleRightsData, RoleRightsObject, RoleRightsSnapshot,
} from '../core/metadata/roleRights';

const asciiRightName = /^[a-z][a-z0-9_]*$/u;

interface AllowedPositions {
	readonly explicit: Map<string, number[]>;
	readonly unknown: readonly number[];
}

export class RoleRightsIndex {
	readonly data: RoleRightsData;
	private readonly extension;
	private readonly adopted;
	private readonly location;
	private readonly defaultValue;
	private readonly entries = new Map<string, RoleRightRecord>();
	private supported?: Map<string, Set<string>>;
	private candidates?: Map<string, RoleRightsObject[]>;
	private allowed?: AllowedPositions;

	constructor({ extension, ...data }: Extract<RoleRightsSnapshot, { status: 'ready' }>, check: () => void) {
		this.data = data;
		this.extension = extension;
		this.adopted = new Set(extension?.adopted);
		for (const record of data.records) {
			check();
			this.entries.set(rightKey(record.fullName, record.name), record);
		}
		const start = { line: 0, character: 0 };
		this.location = freezeSnapshot({ uri: data.rightsUri, range: { start, end: start } });
		this.defaultValue = !extension && data.incomplete?.key !== 'role-rights-source-unverified' &&
			(data.complete || data.incomplete?.key === 'role-rights-definitions') ? data.setForNewObjects : undefined;
	}

	requestedRight(rightName: string, check: () => void): string {
		check();
		const name = rightName.toLowerCase();
		if (this.data.selectedRights && !this.data.selectedRights.includes(name)) {
			throw new Error(`Право ${rightName} не было запрошено.`);
		}
		if (!this.supported) {
			const index = new Map<string, Set<string>>();
			for (const [kind, rights] of Object.entries(this.data.rightsByKind)) {
				check();
				const names = new Set<string>();
				for (const right of rights) {
					check();
					names.add(right.toLowerCase());
				}
				index.set(kind, names);
			}
			this.supported = index;
		}
		return name;
	}

	allowedObjects(name: string, check: () => void): Iterable<RoleRightsObject> | undefined {
		if (this.defaultValue !== false || !asciiRightName.test(name)) { return undefined; }
		const { explicit, unknown } = this.allowed ??= this.indexAllowedObjects(check);
		return objectsAt(this.data.objects, explicit.get(name) ?? [], unknown);
	}

	private indexAllowedObjects(check: () => void): AllowedPositions {
		const granted = new Map<string, string[]>();
		for (const [key, record] of this.entries) {
			check();
			if (!record.value) { continue; }
			const separator = key.lastIndexOf(':');
			const name = key.slice(separator + 1);
			if (!asciiRightName.test(name)) { continue; }
			const objectKey = key.slice(0, separator);
			const rights = granted.get(objectKey);
			if (rights) { rights.push(name); }
			else { granted.set(objectKey, [name]); }
		}
		const explicit = new Map<string, number[]>();
		const unknown: number[] = [];
		const { objects } = this.data;
		for (let position = 0; position < objects.length; position++) {
			check();
			const object = objects[position];
			const supported = this.supported!.get(object.kind);
			if (!supported) {
				unknown.push(position);
				continue;
			}
			if (!supported.size || !granted.size) { continue; }
			// Любая начальная ASCII-буква права даёт ту же форму сигмы в имени объекта.
			const rights = granted.get(rightKey(object.fullName, 'a').slice(0, -2));
			if (!rights) { continue; }
			for (const name of rights) {
				check();
				if (!supported.has(name)) { continue; }
				const positions = explicit.get(name);
				if (positions) { positions.push(position); }
				else { explicit.set(name, [position]); }
			}
		}
		return { explicit, unknown };
	}

	effectiveRow(object: RoleRightsObject, name: string, expectedKey?: string, omitDenied = false): EffectiveRoleRight | undefined {
		const { data, extension, entries, location, defaultValue } = this;
		const rights = this.supported!.get(object.kind);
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
		} else if (defaultValue !== undefined) {
			if (omitDenied && defaultValue === false) { return undefined; }
			return { ...object, key: key ?? rightKey(object.fullName, name), location, value: defaultValue, origin: 'default' };
		} else if (extension?.nativeDefaultRole && this.adopted.has(object.fullName)) {
			if (omitDenied) { return undefined; }
			return { ...object, key: key ?? rightKey(object.fullName, name), location, value: false, origin: 'default' };
		} else {
			return { ...object, key: key ?? rightKey(object.fullName, name), location, value: 'unknown', origin: 'unknown', reason: 'Не подтверждено наследование права в расширении.' };
		}
	}

	effectiveRight(fullName: string, name: string, check: () => void): EffectiveRoleRight | undefined {
		if (!this.candidates) {
			const index = new Map<string, RoleRightsObject[]>();
			for (const object of this.data.objects) {
				check();
				const key = candidateKey(object.fullName);
				const bucket = index.get(key);
				if (bucket) { bucket.push(object); }
				else { index.set(key, [object]); }
			}
			this.candidates = index;
		}
		const bucket = this.candidates.get(candidateKey(fullName));
		if (!bucket) { return undefined; }
		const key = rightKey(fullName, name);
		for (let i = bucket.length - 1; i >= 0; i--) {
			check();
			const row = this.effectiveRow(bucket[i], name, key);
			if (row) { return row; }
		}
		return undefined;
	}
}

function *objectsAt(objects: readonly RoleRightsObject[], explicit: readonly number[], unknown: readonly number[]): Iterable<RoleRightsObject> {
	let granted = 0, unresolved = 0;
	while (granted < explicit.length || unresolved < unknown.length) {
		if (unresolved === unknown.length || granted < explicit.length && explicit[granted] < unknown[unresolved]) {
			yield objects[explicit[granted++]];
		} else {
			yield objects[unknown[unresolved++]];
		}
	}
}

// Форма сигмы зависит от суффикса с правом. Точное совпадение проверяет rightKey.
function candidateKey(fullName: string): string {
	return fullName.toLowerCase().replace(/ς/gu, 'σ');
}

function rightKey(fullName: string, rightName: string): string {
	return (fullName + ':' + rightName).toLowerCase();
}
