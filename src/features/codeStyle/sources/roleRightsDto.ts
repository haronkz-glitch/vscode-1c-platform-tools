import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { RoleRightRecord } from '../core/roleRights';
import { SourceDataError } from '../core/sourceError';

type RecordDto = Record<string, unknown>;
const xml = new XMLParser({
	removeNSPrefix: true, parseTagValue: false, processEntities: false,
	isArray: name => name === 'object' || name === 'right',
});

function record(value: unknown): value is RecordDto {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function invalid(): never {
	throw new SourceDataError('sourceReadFailed', 'Недопустимая структура файла прав или ответа md-sparrow.');
}

function boolean(value: unknown): boolean {
	if (value === 'true') { return true; }
	if (value === 'false') { return false; }
	return invalid();
}

function name(value: unknown): string {
	return typeof value === 'string' && value.trim() ? value.trim() : invalid();
}

const flags = ['setForNewObjects', 'setForAttributesByDefault', 'independentRightsOfChildObjects'] as const;
const rootFields = new Set([...flags, 'object', 'restrictionTemplate']);

/** md-sparrow 0.8.0 may silently skip space-indented blocks and flags beyond the first 600 characters. */
function recoverRights(text: string, check: () => void) {
	const parsed: unknown = xml.parse(text);
	if (!record(parsed)) { return invalid(); }
	const root = parsed.Rights === '' ? {} : parsed.Rights;
	if (!record(root)) { return invalid(); }
	if (Object.keys(root).some(key => !rootFields.has(key))) { return invalid(); }
	const objects = root.object ?? [];
	if (!Array.isArray(objects)) { return invalid(); }
	const flag = (key: string) => root[key] === undefined ? false : boolean(root[key]);
	return {
		setForNewObjects: flag('setForNewObjects'),
		setForAttributesByDefault: flag('setForAttributesByDefault'),
		independentRightsOfChildObjects: flag('independentRightsOfChildObjects'),
		objects: objects.map((object: unknown) => {
			check();
			if (!record(object) || Object.keys(object).some(key => key !== 'name' && key !== 'right')) { return invalid(); }
			const rights = object.right ?? [];
			if (!Array.isArray(rights)) { return invalid(); }
			return { name: object.name, rights: rights.map((right: unknown) => {
				check();
				if (!record(right) || Object.keys(right).some(key =>
					key !== 'name' && key !== 'value' && key !== 'restrictionByCondition')) { return invalid(); }
				return { name: right.name, value: boolean(right.value),
					restricted: right.restrictionByCondition !== undefined };
			}) };
		}),
	};
}

/** Validate the usual shape without materializing another tree of all rights. */
function matchesDto(text: string, dto: RecordDto, objects: readonly unknown[], check: () => void): boolean {
	if (!/^\s*(?:<\?xml[^>]*>\s*)?<Rights(?:\s|>)/u.test(text) || /<!--|<!\[CDATA\[/u.test(text)) { return false; }
	// Containers and gaps between elements may contain only whitespace.
	if (/<(?:Rights\b[^>]*|object|right|\/\w+)>\s*[^\s<]/u.test(text)) { return false; }
	let rightCount = 0;
	for (const object of objects) {
		check();
		if (!record(object) || !Array.isArray(object.rights)) { return invalid(); }
		rightCount += object.rights.length;
	}
	const count = (pattern: RegExp) => text.match(pattern)?.length ?? 0;
	if (count(/<object>/g) !== objects.length || count(/<right>/g) !== rightCount ||
		count(/<name>/g) !== objects.length + rightCount || count(/<value>(?:true|false)<\/value>/g) !== rightCount) {
		return false;
	}
	for (const flag of flags) {
		const tag = '<' + flag + '>';
		if (text.indexOf(tag) !== text.lastIndexOf(tag) || (text.includes(tag)
			? !text.includes(tag + dto[flag] + '</' + flag + '>') : dto[flag])) { return false; }
	}
	return !/<(?!\?xml\b|\/|Rights\b|object>|right>|name>|value>(?:true|false)<|setForNewObjects>|setForAttributesByDefault>|independentRightsOfChildObjects>)/u.test(text);
}

export function roleRightsData(dto: unknown, text: string, check: () => void) {
	check();
	if (!record(dto) || !Array.isArray(dto.objects) || flags.some(flag => typeof dto[flag] !== 'boolean') ||
		XMLValidator.validate(text) !== true) { return invalid(); }
	const data = matchesDto(text, dto, dto.objects, check) ? dto : recoverRights(text, check);
	const records: RoleRightRecord[] = [];
	const keys = new Set<string>();
	if (!Array.isArray(data.objects)) { return invalid(); }
	for (const object of data.objects) {
		check();
		if (!record(object) || !Array.isArray(object.rights)) { return invalid(); }
		const fullName = name(object.name);
		for (const right of object.rights) {
			check();
			if (!record(right) || typeof right.value !== 'boolean' || typeof right.restricted !== 'boolean') { return invalid(); }
			const rightName = name(right.name);
			const key = (fullName + ':' + rightName).toLowerCase();
			if (keys.has(key)) { return invalid(); }
			keys.add(key);
			records.push({ fullName, name: rightName, value: right.value, restricted: right.restricted });
		}
	}
	return {
		setForNewObjects: data.setForNewObjects as boolean,
		setForAttributesByDefault: data.setForAttributesByDefault as boolean,
		independentRightsOfChildObjects: data.independentRightsOfChildObjects as boolean,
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
		return { labels, rightsByKind, valid: true };
	}
	return { labels, rightsByKind, valid: false };
}
