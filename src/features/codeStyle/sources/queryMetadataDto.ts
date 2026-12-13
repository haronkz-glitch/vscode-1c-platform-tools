import { openPromise } from 'yauzl';
import { typeCompositions, typeDescription } from '../analysis/metadata/resolveTypes';
import type { QueryTableField, QueryTableParameter, QueryTableSchema } from '../analysis/sdbl/queryTableSchema';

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

export function queryTables(value: unknown, names: QueryMetadataNames, expectedObject: string,
	complete: boolean): QueryTableSchema[] | undefined {
	if (!record(value) || typeof value.object !== 'string' || value.object.toLowerCase() !== expectedObject.toLowerCase() ||
		typeof value.kind !== 'string' || !Array.isArray(value.tables)) { return undefined; }
	const [prefix, objectName] = value.object.split('.');
	const englishObject = names.objects.get(prefix.toLowerCase())?.en;
	const hasNotes = value.notes !== undefined && (!Array.isArray(value.notes) || value.notes.length > 0);
	const result: QueryTableSchema[] = [];
	const compositions = typeCompositions(value.typeCompositions);
	for (const table of value.tables) {
		if (!record(table) || typeof table.name !== 'string' || !Array.isArray(table.fields) || !Array.isArray(table.params) ||
			(table.kind !== 'main' && table.kind !== 'virtual' && table.kind !== 'tabularSection' && table.kind !== 'standardTabularSection')) {
			continue;
		}
		const fields: QueryTableField[] = [];
		const parameters: QueryTableParameter[] = [];
		for (const field of table.fields) {
			if (record(field) && typeof field.name === 'string' && typeof field.kind === 'string') {
				fields.push({ name: field.name, kind: field.kind, nameEn: typeof field.nameEn === 'string' ? field.nameEn : undefined,
					type: record(field.type) ? typeDescription(field.type) : field.type === null ? null : undefined,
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
			fields, parameters, complete: complete && !hasNotes && fields.length === table.fields.length,
			...(compositions.length && { typeCompositions: compositions }) });
	}
	if (!result.length) { return undefined; }
	const nestedTables = result.filter(table => table.kind === 'tabularSection' || table.kind === 'standardTabularSection');
	const nestedTablesComplete = complete && !hasNotes && result.length === value.tables.length;
	return result.map(table => table.kind === 'main' ? { ...table, nestedTables, nestedTablesComplete } : table);
}

export function queryTableMatches(schema: QueryTableSchema, name: readonly string[]): boolean {
	const russian = schema.name.toLowerCase().split('.');
	const english = schema.nameEn?.toLowerCase().split('.');
	return russian.length === name.length && name.every((part, i) => {
		const key = part.toLowerCase();
		return key === russian[i] || key === english?.[i];
	});
}
