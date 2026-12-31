import type { RoleRightRecord } from '../../../core/metadata/roleRights';
import { SourceDataError } from '../../../core/sourceError';

type RecordDto = Record<string, unknown>;
function record(value: unknown): value is RecordDto {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function invalid(): never {
	throw new SourceDataError('sourceReadFailed', 'Недопустимая структура ответа md-sparrow о правах.');
}

function name(value: unknown): string {
	return typeof value === 'string' && value.trim() ? value.trim() : invalid();
}

const flags = ['setForNewObjects', 'setForAttributesByDefault', 'independentRightsOfChildObjects'] as const;
export function roleRightsData(dto: unknown, check: () => void) {
	check();
	if (!record(dto) || !Array.isArray(dto.objects) || flags.some(flag => typeof dto[flag] !== 'boolean')) { return invalid(); }
	const records: RoleRightRecord[] = [];
	const keys = new Set<string>();
	const objects = new Set<string>();
	for (const object of dto.objects) {
		check();
		if (!record(object) || !Array.isArray(object.rights)) { return invalid(); }
		const fullName = name(object.name);
		if (!fullName.split('.').every(part => /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(part))) { return invalid(); }
		const objectKey = fullName.toLowerCase();
		if (objects.has(objectKey)) { return invalid(); }
		objects.add(objectKey);
		for (const right of object.rights) {
			check();
			if (!record(right) || typeof right.value !== 'boolean' || typeof right.restricted !== 'boolean') { return invalid(); }
			const rightName = name(right.name);
			if (!/^[A-Za-z][A-Za-z0-9_]*$/u.test(rightName)) { return invalid(); }
			const key = (fullName + ':' + rightName).toLowerCase();
			if (keys.has(key)) { return invalid(); }
			keys.add(key);
			records.push({ fullName, name: rightName, value: right.value, restricted: right.restricted });
		}
	}
	return {
		setForNewObjects: dto.setForNewObjects as boolean,
		setForAttributesByDefault: dto.setForAttributesByDefault as boolean,
		independentRightsOfChildObjects: dto.independentRightsOfChildObjects as boolean,
		records,
	};
}

export function roleRightsCatalog(dto: unknown): {
	labels: Record<string, string>; rightsByKind: Record<string, string[]>; valid: boolean;
} {
	const rightsByKind: Record<string, string[]> = Object.create(null);
	const labels: Record<string, string> = Object.create(null);
	if (record(dto) && record(dto.objectKinds)) {
		for (const [kind, label] of Object.entries(dto.objectKinds)) {
			if (typeof label === 'string' && label.trim()) { labels[kind] = label; }
		}
	}
	if (record(dto) && record(dto.rightsByKind) && Object.keys(dto.rightsByKind).length) {
		for (const [kind, rights] of Object.entries(dto.rightsByKind)) {
			if (!Array.isArray(rights) || !rights.every(right => typeof right === 'string' && right.trim())) {
				return { labels, rightsByKind: {}, valid: false };
			}
			rightsByKind[kind] = rights;
		}
		for (const kind of Object.keys(labels)) { rightsByKind[kind] ??= []; }
		// В модели прав 1С:EDT у Language нет прав роли, а MD-Sparrow может пропустить вид в обоих словарях.
		rightsByKind.Language ??= [];
		return { labels, rightsByKind, valid: true };
	}
	return { labels, rightsByKind, valid: false };
}
