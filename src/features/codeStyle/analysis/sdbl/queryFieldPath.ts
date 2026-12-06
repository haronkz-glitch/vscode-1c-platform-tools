import { referenceQueryTable, type QueryTableSchema, type ReadQuerySchema } from './queryTableSchema';
import type { QueryExpression } from './types';

type ColumnType = Readonly<Record<string, unknown>> | null;

export interface QueryPathProof {
	readonly state: 'confirmed' | 'possible' | 'impossible';
	readonly type?: ColumnType;
	readonly nested?: QueryTableSchema;
	readonly name?: string;
	readonly nameEn?: string;
}

const possible: QueryPathProof = { state: 'possible' };
const impossible: QueryPathProof = { state: 'impossible' };
const scalarTypes = new Set(['xs:string', 'xs:decimal', 'xs:boolean', 'xs:dateTime', 'v8:Null', 'v8:Undefined']);
const literalTypes = {
	string: 'xs:string',
	number: 'xs:decimal',
	boolean: 'xs:boolean',
	date: 'xs:dateTime',
	datetime: 'xs:dateTime',
	null: 'v8:Null',
	undefined: 'v8:Undefined',
	type: undefined,
	'predefined-value': undefined,
};

export function queryLiteralColumnType(expression: QueryExpression): ColumnType | undefined {
	const type = expression.kind === 'literal' ? literalTypes[expression.literalKind] : undefined;
	return type === undefined ? undefined : { types: [type], typeSets: [] };
}

export async function followQueryPath(start: QueryPathProof, path: readonly string[], readSchema: ReadQuerySchema): Promise<QueryPathProof> {
	if (!path.length || start.state !== 'confirmed') { return start; }
	if (start.nested) {
		const next = schemaField(start.nested, path[0]);
		return { ...await followQueryPath(next, path.slice(1), readSchema), nested: start.nested, name: start.name };
	}
	const parts = start.type?.types;
	if (!Array.isArray(parts) || !parts.length) { return possible; }
	let hasUnknown = Object.entries(start.type ?? {}).some(([key, values]) =>
		key !== 'types' && /^type/u.test(key) && Array.isArray(values) && values.length > 0);
	const matches: QueryPathProof[] = [];
	for (const type of new Set(parts)) {
		if (typeof type !== 'string') { hasUnknown = true; continue; }
		const reference = referenceQueryTable(type);
		if (reference) {
			const schema = await readSchema(reference);
			const field = await followQueryPath(schemaField(schema, path[0]), path.slice(1), readSchema);
			if (field.state === 'confirmed') { matches.push(field); }
			if (field.state === 'possible') { hasUnknown = true; }
		} else if (!scalarTypes.has(type)) {
			hasUnknown = true;
		}
	}
	if (matches.length) {
		const tail = matches[0].name;
		const named = start.name && tail && !hasUnknown && matches.every(match => match.name === tail);
		const tailEn = matches[0].nameEn ?? tail;
		const bilingual = named && tailEn !== tail && matches.every(match => (match.nameEn ?? match.name) === tailEn);
		return { state: 'confirmed', ...(named && { name: start.name + tail }),
			...(bilingual && { nameEn: start.name + tailEn }),
			...(!hasUnknown && { type: commonColumnType(matches.map(match => match.type)) }) };
	}
	return hasUnknown ? possible : impossible;
}

export function schemaField(schema: QueryTableSchema | undefined, name: string): QueryPathProof {
	if (!schema) { return possible; }
	const fields = schema.fields.filter(field => field.name.toLowerCase() === name || field.nameEn?.toLowerCase() === name);
	const nested = schema.nestedTables?.filter(table => table.name.split('.').at(-1)?.toLowerCase() === name ||
		table.nameEn?.split('.').at(-1)?.toLowerCase() === name) ?? [];
	if (fields.length + nested.length > 1) { return possible; }
	if (fields[0]) { return { state: 'confirmed', type: fields[0].type, name: fields[0].name, nameEn: fields[0].nameEn }; }
	if (nested[0]) { return { state: 'confirmed', nested: nested[0], name: nested[0].name.split('.').at(-1) }; }
	return schema.complete && (schema.kind !== 'main' || schema.nestedTablesComplete === true) ? impossible : possible;
}

export function commonColumnType(types: readonly (ColumnType | undefined)[]): ColumnType | undefined {
	const first = types[0];
	return types.every(type => JSON.stringify(type) === JSON.stringify(first)) ? first : undefined;
}
