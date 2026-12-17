import { validTypeDescription } from '../../../core/requests/metadataRequest';
import { openPromise } from 'yauzl';
import { declareType, typeCompositions, typeDescription, typeName } from '../../../analysis/metadata/resolveTypes';
import type { MetadataDeclaredType } from '../../../analysis/metadata/valueTypes';
import type { QueryTableField, QueryTableParameter, QueryTableSchema } from '../../../analysis/sdbl/queryTableSchema';
import type { MetadataObjectIdentity } from '../../../contracts/targets';

export const queryIdentifier = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;
const dictionaryEntry = 'io/github/yellowhammer/designerxml/cf/query-names.json';
type Names = ReadonlyMap<string, { readonly ru: string; readonly en: string }>;

export interface QueryMetadataNames {
	readonly objects: Names;
	readonly tables: Names;
	readonly standardTabularSections: Names;
	readonly params: Names;
}

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function namesOf(value: unknown): Names {
	const names = new Map();
	if (record(value)) {
		for (const [en, ru] of Object.entries(value)) {
			if (typeof ru === 'string') {
				const name = { ru, en };
				names.set(ru.toLowerCase(), name);
				names.set(en.toLowerCase(), name);
			}
		}
	}
	return names;
}

export async function readQueryMetadataNames(jarPath: string): Promise<QueryMetadataNames | undefined> {
	const jar = await openPromise(jarPath, { lazyEntries: true });
	try {
		for await (const entry of jar.eachEntry()) {
			if (entry.fileName !== dictionaryEntry) { continue; }
			if (entry.uncompressedSize > 1_000_000) { return undefined; }
			const stream = await jar.openReadStreamPromise(entry);
			stream.setEncoding('utf8');
			const chunks: string[] = [];
			for await (const chunk of stream) { chunks.push(chunk as string); }
			const dto: unknown = JSON.parse(chunks.join(''));
			if (!record(dto)) { return undefined; }
			return { objects: namesOf(dto.objects), tables: namesOf(dto.tables),
				standardTabularSections: namesOf(dto.standardTabularSections), params: namesOf(dto.params) };
		}
		return undefined;
	} finally { jar.close(); }
}

type Definition = NonNullable<MetadataDeclaredType['definition']>;

export interface QueryLayer {
	readonly definitions: readonly Definition[];
	readonly tables?: QueryTableSchema[];
	readonly complete: boolean;
	readonly hidden: boolean;
	readonly retain: boolean;
}

function hiddenType(type: unknown, definitions?: Map<string, Definition>): boolean {
	if (!validTypeDescription(type)) { return true; }
	if (!definitions && !type.types?.length && !type.typeSets?.length) { return true; }
	let hidden = !!type.typeIds?.length;
	for (const names of [type.types, type.typeSets]) {
		for (const name of names ?? []) {
			const { kind, definition, canonicalName } = typeName(name);
			if (definition && queryIdentifier.test(definition.name)) {
				if (names === type.typeSets && /^cfg:(DefinedType|Characteristic)\./iu.test(name)) {
					definitions?.set(canonicalName.toLowerCase(), definition);
				}
			} else if (kind === 'unrecognized' || kind === 'opaque') { hidden = true; }
		}
	}
	return hidden;
}

export function fieldDefinitions(field: QueryTableField) {
	const definitions = new Map<string, Definition>();
	hiddenType(field.type, definitions);
	return [...definitions.values()];
}

function confirmedCompositions(raw: unknown, definitions: ReadonlyMap<string, Definition>): boolean {
	if (raw === undefined) { return !definitions.size; }
	if (!Array.isArray(raw) || raw.length !== definitions.size) { return false; }
	const expected = new Set(definitions.keys());
	for (const item of raw) {
		if (!record(item)) { return false; }
		const { source, ...description } = item;
		if (typeof source !== 'string' || !expected.delete(typeName(source).canonicalName.toLowerCase()) ||
			hiddenType(description)) { return false; }
	}
	return true;
}

export function withoutMissingDefinitions(layer: QueryLayer, missing: ReadonlySet<string>): QueryLayer {
	// Отсутствие типа не меняет полноту списка колонок, по которому разрешаются пути полей.
	const available = layer.tables?.[0]?.typeCompositions?.filter(item =>
		!missing.has(typeName(item.source).canonicalName.toLowerCase()));
	const filter = (table: QueryTableSchema): QueryTableSchema => ({
		...table, typeCompositions: available?.length ? available : undefined,
		...(table.nestedTables && { nestedTables: table.nestedTables.map(filter) }),
	});
	return { ...layer, tables: layer.tables?.map(filter), complete: false, retain: false };
}

export function completeTables(tables: readonly QueryTableSchema[]): boolean {
	const seen = new Set<string>();
	for (const table of tables) {
		if (!table.complete || table.nestedTablesComplete === false ||
			!table.name.split('.').every(part => queryIdentifier.test(part)) ||
			table.nameEn && !table.nameEn.split('.').every(part => queryIdentifier.test(part))) { return false; }
		const aliases = new Set([table.name, table.nameEn ?? table.name].map(name => name.toLowerCase().split('.')[2] ?? ''));
		for (const alias of aliases) {
			if (seen.has(alias)) { return false; }
			seen.add(alias);
		}
	}
	return tables.length > 0;
}

export function queryLayer(value: unknown, names: QueryMetadataNames, expectedObject: string, owner: MetadataObjectIdentity): QueryLayer {
	const tables = queryTables(value, names, expectedObject, true, owner);
	if (!record(value) || !Array.isArray(value.tables)) { return { definitions: [], complete: false, hidden: false, retain: false }; }
	const typed: Record<string, unknown>[] = [];
	let complete = !!tables && tables.length === value.tables.length && completeTables(tables);
	for (const table of value.tables) {
		if (!record(table)) { continue; }
		for (const entries of [table.fields, table.params]) {
			if (!Array.isArray(entries)) { continue; }
			for (const entry of entries) {
				if (!record(entry)) { continue; }
				if (!entry.name || !entry.kind || typeof entry.name === 'string' && !entry.name.trim() ||
					entry.nameEn !== null && entry.nameEn !== undefined && (typeof entry.nameEn !== 'string' || !entry.nameEn.trim())) { complete = false; }
				typed.push(entry);
			}
		}
	}
	const raw = value.typeCompositions;
	let facts: { definitions: Definition[]; hidden: boolean } | undefined;
	const types = () => {
		if (facts) { return facts; }
		const definitions = new Map<string, Definition>();
		let hidden = false;
		for (const { type } of typed) {
			if (type !== null && type !== undefined && hiddenType(type, definitions)) { hidden = true; }
		}
		return facts = { definitions: [...definitions.values()], hidden: hidden || !confirmedCompositions(raw, definitions) };
	};
	return { tables, complete, get definitions() { return types().definitions; },
		get hidden() { return types().hidden; }, get retain() { return complete && !types().hidden; } };
}

export function queryTables(value: unknown, names: QueryMetadataNames, expectedObject: string,
	complete: boolean, owner?: MetadataObjectIdentity): QueryTableSchema[] | undefined {
	if (!record(value) || typeof value.object !== 'string' || value.object.toLowerCase() !== expectedObject.toLowerCase() ||
		typeof value.kind !== 'string' || !Array.isArray(value.tables)) { return undefined; }
	const [prefix, objectName] = value.object.split('.');
	const englishObject = names.objects.get(prefix.toLowerCase())?.en;
	if (!englishObject || value.kind.toLowerCase() !== englishObject.toLowerCase()) { return undefined; }
	const hasNotes = value.notes !== undefined && (!Array.isArray(value.notes) || value.notes.length > 0);
	const result: QueryTableSchema[] = [];
	const rawCompositions = value.typeCompositions;
	let compositions: ReturnType<typeof typeCompositions> | undefined;
	for (const table of value.tables) {
		if (!record(table) || typeof table.name !== 'string' || !Array.isArray(table.fields) || !Array.isArray(table.params) ||
			(table.kind !== 'main' && table.kind !== 'virtual' && table.kind !== 'tabularSection' && table.kind !== 'standardTabularSection')) {
			continue;
		}
		const fields: QueryTableField[] = [];
		const parameters: QueryTableParameter[] = [];
		for (const field of table.fields) {
			if (record(field) && typeof field.name === 'string' && typeof field.kind === 'string') {
				let description: ReturnType<typeof typeDescription> | undefined;
				fields.push({ name: field.name, kind: field.kind, nameEn: typeof field.nameEn === 'string' ? field.nameEn : undefined,
					get type() {
						const raw = field.type;
						return record(raw) ? description ??= typeDescription(raw) : raw === null ? null : undefined;
					},
					source: typeof field.source === 'string' ? field.source : undefined,
					balance: typeof field.balance === 'boolean' ? field.balance : undefined });
			}
		}
		for (const parameter of table.params) {
			if (record(parameter) && typeof parameter.name === 'string' && typeof parameter.kind === 'string') {
				parameters.push({ name: parameter.name, kind: parameter.kind, nameEn: names.params.get(parameter.name.toLowerCase())?.en });
			}
		}
		if (parameters.length !== table.params.length) { continue; }
		const canonical = `${prefix}.${objectName}`;
		if (table.kind === 'main' ? table.name !== canonical : !table.name.startsWith(`${canonical}.`)) { continue; }
		const suffix = table.name.slice(canonical.length + 1);
		if (table.kind !== 'main' && (!suffix || suffix.includes('.'))) { continue; }
		const translatedSuffix = table.kind === 'virtual' ? names.tables.get(suffix.toLowerCase())?.en :
			table.kind === 'standardTabularSection' ? names.standardTabularSections.get(suffix.toLowerCase())?.en : suffix;
		const nameEn = englishObject && (!suffix || translatedSuffix)
			? [englishObject, objectName, translatedSuffix].filter(Boolean).join('.') : undefined;
		result.push({ name: table.name, nameEn, kind: table.kind, object: value.object, objectKind: value.kind,
			...(owner && { owner }), fields, parameters, complete: complete && !hasNotes && fields.length === table.fields.length });
	}
	if (!result.length) { return undefined; }
	const sections = result.filter(table => table.kind === 'tabularSection' || table.kind === 'standardTabularSection');
	const suffixes = sections.map(table => new Set([table.name, table.nameEn ?? table.name]
		.map(name => name.split('.').at(-1)!.toLowerCase())));
	const counts = new Map<string, number>();
	for (const names of suffixes) {
		for (const name of names) { counts.set(name, (counts.get(name) ?? 0) + 1); }
	}
	const withCompositions = (table: QueryTableSchema): QueryTableSchema => ({ ...table, get typeCompositions() {
		compositions ??= typeCompositions(rawCompositions);
		return compositions.length ? compositions : undefined;
	} });
	const nestedTables = sections.filter((_, index) => [...suffixes[index]].every(name => counts.get(name) === 1)).map(withCompositions);
	const nestedTablesComplete = complete && !hasNotes && result.length === value.tables.length && nestedTables.length === sections.length;
	return result.map(table => withCompositions(table.kind === 'main' ? { ...table, nestedTables, nestedTablesComplete } : table));
}

export function fieldDefinition(table: QueryTableSchema | undefined, owner: MetadataObjectIdentity, field: string, name: string) {
	if (!table?.complete || table.owner?.targetKey !== owner.targetKey || table.owner.sourceKey !== owner.sourceKey) { return; }
	const fields = table.fields.filter(item => item.name.toLowerCase() === field.toLowerCase());
	const key = name.toLowerCase();
	if (fields.length !== 1 || !fields[0].type ||
		!declareType(fields[0].type).entries.some(entry => entry.definition?.kind === 'definedType' && entry.canonicalName.toLowerCase() === key)) {
		return;
	}
	const matches = table.typeCompositions?.filter(item => item.source.toLowerCase() === key);
	if (matches?.length !== 1 || !declareType(matches[0]).entries.length) { return; }
	return { ...matches[0], compositions: table.typeCompositions };
}

export function queryTableMatches(schema: QueryTableSchema, name: readonly string[]): boolean {
	const russian = schema.name.toLowerCase().split('.');
	const english = schema.nameEn?.toLowerCase().split('.');
	return russian.length === name.length && name.every((part, i) => {
		const key = part.toLowerCase();
		return key === russian[i] || key === english?.[i];
	});
}
