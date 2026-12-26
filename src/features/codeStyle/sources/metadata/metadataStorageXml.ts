import { XMLParser } from 'fast-xml-parser';
import type { MetadataIndexDeclaration } from '../../contracts/metadata';
import { metadataIdentifier } from '../../core/metadata/metadataPropertySelection';

type Format = 'designer' | 'edt';
const designerMd = 'http://v8.1c.ru/8.3/MDClasses';
const edtMd = 'http://g5.1c.ru/v8/dt/metadata/mdclass';
const designerIndex = 'http://v8.1c.ru/8.3/xcf/extrnprops';
const edtIndex = 'http://g5.1c.ru/v8/dt/md/aindex';
const xmlNs = 'http://www.w3.org/XML/1998/namespace';
const xmlnsNs = 'http://www.w3.org/2000/xmlns/';
const indexId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface XmlAttribute {
	readonly name: string;
	readonly namespace: string;
	readonly value: string;
}
interface XmlElement {
	readonly name: string;
	readonly namespace: string | undefined;
	readonly attributes: readonly XmlAttribute[];
	readonly children: readonly XmlElement[];
	readonly text: string;
	readonly malformed: boolean;
}

function objectMap(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function qualifiedName(name: string, scope: ReadonlyMap<string, string>, attribute = false) {
	const parts = name.split(':');
	if (parts.length === 1 && parts[0]) {
		return { name, namespace: attribute ? '' : scope.get('') ?? '' };
	}
	if (parts.length === 2 && parts.every(Boolean) && parts[0] !== 'xmlns') {
		return { name: parts[1], namespace: scope.get(parts[0]) };
	}
	return { name, namespace: undefined };
}

/** Keep prefixes and declaration order, then resolve each expanded name in its actual scope. */
function xmlElement(raw: unknown, inherited: ReadonlyMap<string, string>, check: () => void): XmlElement | undefined {
	check();
	if (!objectMap(raw)) { return undefined; }
	const keys = Object.keys(raw).filter(key => key !== ':@');
	if (keys.length !== 1 || keys[0].startsWith('#') || keys[0].startsWith('?')) { return undefined; }
	const content = raw[keys[0]];
	if (!Array.isArray(content)) { return undefined; }

	let malformed = false;
	const scope = new Map(inherited), attributes: XmlAttribute[] = [];
	const rawAttributes = raw[':@'] ?? {};
	if (!objectMap(rawAttributes)) { return undefined; }
	for (const [key, value] of Object.entries(rawAttributes)) {
		if (!key.startsWith('@_') || typeof value !== 'string') { malformed = true; continue; }
		const name = key.slice(2);
		if (name !== 'xmlns' && !name.startsWith('xmlns:')) { continue; }
		const prefix = name === 'xmlns' ? '' : name.slice(6);
		if ((name !== 'xmlns' && (!prefix || prefix.includes(':') || !value)) || prefix === 'xmlns' ||
			value === xmlnsNs || (prefix === 'xml' ? value !== xmlNs : value === xmlNs)) {
			malformed = true;
			continue;
		}
		scope.set(prefix, value);
	}
	const expandedName = qualifiedName(keys[0], scope);
	if (expandedName.namespace === undefined) { malformed = true; }
	const seen = new Set<string>();
	for (const [key, value] of Object.entries(rawAttributes)) {
		if (!key.startsWith('@_') || typeof value !== 'string') { continue; }
		const name = key.slice(2);
		if (name === 'xmlns' || name.startsWith('xmlns:')) { continue; }
		const expanded = qualifiedName(name, scope, true);
		const identity = JSON.stringify([expanded.namespace, expanded.name]);
		if (expanded.namespace === undefined || seen.has(identity)) { malformed = true; continue; }
		seen.add(identity);
		attributes.push({ name: expanded.name, namespace: expanded.namespace, value });
	}

	const children: XmlElement[] = [];
	let text = '';
	for (const part of content) {
		check();
		if (objectMap(part) && Object.keys(part).length === 1 && typeof part['#text'] === 'string') {
			text += part['#text'];
		} else {
			const child = xmlElement(part, scope, check);
			if (child) { children.push(child); }
			else { malformed = true; }
		}
	}
	return { ...expandedName, attributes, children, text, malformed };
}
function parseXml(text: string, check: () => void): XmlElement | undefined {
	check();
	// A DTD is never needed by either export. Entity expansion and PI/CDATA-as-text coercion are disabled.
	if (text.includes('<!DOCTYPE')) { return undefined; }
	let parsed: unknown;
	try {
		parsed = new XMLParser({
			ignoreAttributes: false, parseTagValue: false, parseAttributeValue: false,
			trimValues: true, preserveOrder: true, processEntities: false, removeNSPrefix: false,
			ignoreDeclaration: true, ignorePiTags: false, cdataPropName: '#cdata', maxNestedTags: 100,
		}).parse(text, true);
	} catch {
		return undefined;
	}
	check();
	if (!Array.isArray(parsed) || parsed.length !== 1) { return undefined; }
	return xmlElement(parsed[0], new Map([['xml', xmlNs]]), check);
}

function isElement(node: XmlElement | undefined, name: string, namespace: string): node is XmlElement {
	return !!node && !node.malformed && node.name === name && node.namespace === namespace;
}
function attrsOnly(node: XmlElement, allowed: readonly string[] = []): boolean {
	return node.attributes.every(attr => attr.namespace === '' && allowed.includes(attr.name));
}
function supportedDesignerIndexVersion(node: XmlElement): boolean {
	const version = node.attributes.find(attr => attr.namespace === '' && attr.name === 'version')?.value;
	// 2.19 and 2.20 are confirmed native AdditionalIndexes exports.
	return version === '2.19' || version === '2.20';
}
function container(node: XmlElement | undefined, namespace: string): node is XmlElement {
	return !!node && !node.malformed && !node.text &&
		node.children.every(child => child.namespace === namespace && !child.malformed);
}
function named(node: XmlElement, name: string): readonly XmlElement[] {
	return node.children.filter(child => child.name.toLowerCase() === name.toLowerCase());
}
function one(node: XmlElement, name: string, namespace: string): XmlElement | undefined {
	const matches = named(node, name);
	return matches.length === 1 && isElement(matches[0], name, namespace) ? matches[0] : undefined;
}
function scalar(node: XmlElement | undefined): string | undefined {
	return node && !node.malformed && attrsOnly(node) && !node.children.length && node.text.length ?
		node.text : undefined;
}
function objectName(node: XmlElement, name: string, namespace: string): string | undefined {
	const value = scalar(one(node, name, namespace));
	return value && metadataIdentifier.test(value) ? value : undefined;
}
function uniqueLower(values: readonly string[]): boolean {
	return new Set(values.map(value => value.toLowerCase())).size === values.length;
}
function nestedProperty(node: XmlElement, name: string, check: () => void): boolean {
	const stack = [...node.children];
	while (stack.length) {
		check();
		const current = stack.pop()!;
		if (current.name.toLowerCase() === name.toLowerCase()) { return true; }
		for (const child of current.children) { stack.push(child); }
	}
	return false;
}
function readMaster(node: XmlElement, format: Format, ns: string, trustedDefault: boolean, check: () => void): boolean | undefined {
	const name = format === 'edt' ? 'master' : 'Master';
	const fields = named(node, name);
	if (!container(node, ns)) { return undefined; }
	// A misplaced property within a dimension isn't a valid omitted/default declaration.
	if (node.children.some(child => nestedProperty(child, name, check))) { return undefined; }
	if (!fields.length) { return format === 'edt' && trustedDefault ? false : undefined; }
	const value = scalar(one(node, name, ns));
	if (value === 'true' || (format === 'designer' && value === '1')) { return true; }
	if (value === 'false' || (format === 'designer' && value === '0')) { return false; }
	return undefined;
}

/** Identity and complete declaration order must agree with the owner DTO before supplementing its dimensions. */
export function readMasterSnapshot(
	text: string, format: Format, expectedName: string, dimensionNames: readonly string[],
	edtDefaultConfirmed: boolean, check: () => void,
): ReadonlyMap<string, boolean> | undefined {
	const edt = format === 'edt';
	const root = parseXml(text, check);
	const ns = edt ? '' : designerMd;
	if (edt ? !isElement(root, 'InformationRegister', edtMd) :
		!isElement(root, 'MetaDataObject', designerMd)) {
		return undefined;
	}
	if (!root) { return undefined; }
	const owner = edt ? root : one(root, 'InformationRegister', ns);
	if (!owner || !container(root, ns) || (!edt && (root.children.length !== 1 || !attrsOnly(root, ['version']))) ||
		!container(owner, ns) || !attrsOnly(owner, ['uuid'])) { return undefined; }
	const properties = edt ? owner : one(owner, 'Properties', ns);
	const children = edt ? owner : one(owner, 'ChildObjects', ns);
	if (!container(properties, ns) || !container(children, ns) ||
		(!edt && (!attrsOnly(properties) || !attrsOnly(children)))) { return undefined; }
	const name = objectName(properties, edt ? 'name' : 'Name', ns);
	if (!name || name.toLowerCase() !== expectedName.toLowerCase()) { return undefined; }

	const dimensionTag = edt ? 'dimensions' : 'Dimension';
	const dimensions = named(children, dimensionTag);
	if (dimensions.length !== dimensionNames.length || !uniqueLower(dimensionNames)) { return undefined; }
	const result = new Map<string, boolean>();
	for (let i = 0; i < dimensions.length; i++) {
		check();
		const dimension = dimensions[i];
		if (!isElement(dimension, dimensionTag, ns) || !!dimension.text ||
			!attrsOnly(dimension, ['uuid']) || (!edt && !container(dimension, ns))) { return undefined; }
		const row = edt ? dimension : one(dimension, 'Properties', ns);
		if (!row || row.malformed || !!row.text || (!edt && !attrsOnly(row))) { return undefined; }
		const dimensionName = objectName(row, edt ? 'name' : 'Name', ns)?.toLowerCase();
		if (!dimensionName || dimensionName !== dimensionNames[i].toLowerCase()) { return undefined; }
		const master = readMaster(row, format, ns, edtDefaultConfirmed, check);
		if (master !== undefined) { result.set(dimensionName, master); }
	}
	check();
	return result;
}

function path(value: string | undefined): value is string {
	return typeof value === 'string' && value.split('.').every(part => metadataIdentifier.test(part));
}
function fieldList(row: XmlElement, key: string, format: Format, namespace: string, check: () => void): string[] | undefined {
	const containers = named(row, key);
	if (format === 'designer' && containers.length > 1) { return undefined; }
	const values: string[] = [];
	for (const entry of containers) {
		check();
		if (!isElement(entry, key, namespace) || !container(entry, namespace) || !attrsOnly(entry)) {
			return undefined;
		}
		if (format === 'edt') {
			const value = scalar(one(entry, 'path', namespace));
			if (entry.children.length !== 1 || !path(value)) { return undefined; }
			values.push(value);
		} else {
			for (const child of entry.children) {
				check();
				const value = scalar(child);
				if (!isElement(child, 'Field', namespace) || !path(value)) { return undefined; }
				values.push(value);
			}
		}
	}
	return values;
}

interface IndexRow {
	readonly ids: readonly string[];
	readonly names: readonly string[];
	readonly declaration?: MetadataIndexDeclaration;
}
function indexRow(row: XmlElement, format: Format, namespace: string, check: () => void): IndexRow {
	const edt = format === 'edt', nameTag = edt ? 'name' : 'Name', tableTag = edt ? 'table' : 'Table';
	const indexedTag = edt ? 'indexedFields' : 'IndexedFields', additionalTag = edt ? 'additionalFields' : 'AdditionalFields';
	const nameNodes = named(row, nameTag);
	const names = nameNodes.map(scalar).filter((value): value is string => !!value);
	const ids = edt ? named(row, 'id').map(scalar).filter((value): value is string => !!value) :
		row.attributes.filter(attr => attr.namespace === '' && attr.name === 'id').map(attr => attr.value);
	const identity = { ids, names };
	const allowed = [nameTag, tableTag, indexedTag, additionalTag, ...(edt ? ['id'] : [])];
	if (!isElement(row, edt ? 'indexes' : 'AdditionalIndex', namespace) || !container(row, namespace) ||
		!attrsOnly(row, edt ? [] : ['id']) || row.children.some(child => !allowed.includes(child.name)) ||
		ids.length !== 1 || !indexId.test(ids[0]) || (edt && scalar(one(row, 'id', namespace)) === undefined)) {
		return identity;
	}
	const name = objectName(row, nameTag, namespace), table = scalar(one(row, tableTag, namespace));
	const indexedFields = fieldList(row, indexedTag, format, namespace, check);
	const additionalFields = fieldList(row, additionalTag, format, namespace, check);
	if (!name || !path(table) || !indexedFields?.length || !additionalFields ||
		!uniqueLower([...indexedFields, ...additionalFields])) { return identity; }
	return { ...identity, declaration: Object.freeze({
		name, table, indexedFields: Object.freeze(indexedFields), additionalFields: Object.freeze(additionalFields),
	}) };
}

/** Retain only independently verified declarations; an incomplete sidecar never proves absence. */
export function readIndexSnapshot(text: string, format: Format, check: () => void): {
	readonly declarations: readonly MetadataIndexDeclaration[]; readonly complete: boolean;
} {
	const edt = format === 'edt', ns = edt ? '' : designerIndex;
	const root = parseXml(text, check);
	if (!isElement(root, 'AdditionalIndexes', edt ? edtIndex : designerIndex) ||
		!!root.text || !attrsOnly(root, edt ? [] : ['version']) || (!edt && !supportedDesignerIndexVersion(root))) {
		return { declarations: [], complete: false };
	}
	const rows = root.children.map(row => indexRow(row, format, ns, check));
	const idCounts = new Map<string, number>(), nameCounts = new Map<string, number>();
	for (const row of rows) {
		check();
		for (const [map, values] of [[idCounts, row.ids], [nameCounts, row.names]] as const) {
			for (const value of values) {
				const key = value.toLowerCase();
				map.set(key, (map.get(key) ?? 0) + 1);
			}
		}
	}
	let complete = true;
	const declarations: MetadataIndexDeclaration[] = [];
	for (const row of rows) {
		check();
		if (!row.declaration || row.ids.some(id => idCounts.get(id.toLowerCase()) !== 1) ||
			row.names.some(name => nameCounts.get(name.toLowerCase()) !== 1)) {
			complete = false;
			continue;
		}
		// No inference from qualified/complex paths to simple dimension names.
		if (!metadataIdentifier.test(row.declaration.indexedFields[0])) { complete = false; }
		declarations.push(row.declaration);
	}
	check();
	return { declarations: Object.freeze(declarations), complete };
}
