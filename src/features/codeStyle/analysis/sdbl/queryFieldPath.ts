import { memberResolution, objectType, referenceTable, resolveValueType, unionTypes, unknownType, valueType } from '../metadata/resolveTypes';
import type { MetadataMember, MetadataMemberAlternative, MetadataMemberResolution, MetadataTypeAlternative,
	MetadataTypeDescription, MetadataValueType } from '../metadata/valueTypes';
import type { QueryMetadata } from './queryMetadata';
import type { QueryColumnOrigin } from './queryValueFacts';
import type { QueryTableField, QueryTableSchema } from './queryTableSchema';
import type { QueryExpression } from './types';

type ColumnType = MetadataTypeDescription | null;

export interface QueryPathProof {
	readonly state: 'confirmed' | 'possible' | 'impossible';
	readonly type?: ColumnType;
	readonly valueType?: MetadataValueType;
	readonly field?: QueryTableField;
	readonly schema?: QueryTableSchema;
	readonly nested?: QueryTableSchema;
	readonly name?: string;
	readonly nameEn?: string;
	readonly origins?: readonly QueryColumnOrigin[];
}

export interface QueryPathStep {
	readonly input: MetadataValueType;
	readonly resolution: MetadataMemberResolution;
	readonly name: string;
}

export interface QueryPath extends QueryPathProof {
	readonly steps: readonly QueryPathStep[];
}

const possible: QueryPathProof = { state: 'possible' };
const impossible: QueryPathProof = { state: 'impossible' };
const literalTypes = {
	string: 'xs:string',
	number: 'xs:decimal',
	boolean: 'xs:boolean',
	date: 'xs:dateTime',
	datetime: 'xs:dateTime',
	null: 'v8:Null',
	undefined: 'v8:Undefined',
	type: 'v8:Type',
	'predefined-value': undefined,
};
export const unknownQueryType = valueType(undefined, [], [unknownType]);
export const queryNullType = valueType(undefined, [{ name: 'v8:Null', kind: 'null', key: 'v8:null' }]);

export function queryLiteralColumnType(expression: QueryExpression): ColumnType | undefined {
	const type = expression.kind === 'literal' ? literalTypes[expression.literalKind] : undefined;
	return type === undefined ? undefined : { types: [type], typeSets: [] };
}

export async function queryPathType(proof: QueryPathProof, metadata: QueryMetadata): Promise<MetadataValueType> {
	if (proof.valueType) { return proof.valueType; }
	if (proof.field) { return metadata.fieldType(proof.schema, proof.field); }
	if (proof.nested?.owner) {
		return valueType(undefined, [objectType('table', proof.nested.owner, proof.nested.name.split('.').at(-1))]);
	}
	return proof.type ? resolveValueType(proof.type) : unknownQueryType;
}

type Transition = { readonly value: MetadataMemberAlternative; readonly proof?: QueryPathProof };
const transitions = new WeakMap<QueryMetadata, Map<string, Promise<Transition>>>();

async function transition(alternative: MetadataTypeAlternative, name: string, metadata: QueryMetadata): Promise<Transition> {
	const reference = referenceTable(alternative);
	const table = alternative.kind === 'row' || alternative.kind === 'table'
		? alternative.object && [alternative.object.kind, alternative.object.name, alternative.section!] : reference;
	if (!table) {
		return { value: { alternative, state: alternative.kind === 'reference' ? 'unknown' : 'not-applicable' } };
	}
	const schema = await metadata.loadSchema(table);
	const field = schemaField(schema, name);
	if (field.state !== 'confirmed') {
		return { value: { alternative, state: field.state === 'impossible' ? 'absent' : 'unknown' }, proof: field };
	}
	return { value: { alternative, state: 'present', member: await queryMember(field, name, metadata) }, proof: field };
}

async function queryMember(proof: QueryPathProof, name: string, metadata: QueryMetadata): Promise<MetadataMember> {
	return { name: proof.name ?? name, aliases: proof.nameEn ? [proof.nameEn] : [], kind: proof.nested ? 'table' : 'queryField',
		owner: proof.schema?.owner, origin: proof.field?.source ?? proof.schema?.name ?? name, type: await queryPathType(proof, metadata) };
}

export async function queryPathStep(input: MetadataValueType, name: string, metadata: QueryMetadata,
	nested?: QueryTableSchema): Promise<{ readonly resolution: MetadataMemberResolution; readonly proofs: readonly QueryPathProof[] }> {
	const matches: Transition[] = [];
	let cache = transitions.get(metadata);
	if (!cache) { transitions.set(metadata, cache = new Map()); }
	for (const alternative of input.alternatives) {
		const key = JSON.stringify([alternative.key, name]);
		let pending = cache.get(key);
		if (!pending) { pending = transition(alternative, name, metadata); cache.set(key, pending); }
		matches.push(await pending);
	}
	if (nested && !input.alternatives.length) {
		const field = schemaField(nested, name);
		const alternative: MetadataTypeAlternative = { key: nested.name, kind: 'table', name: nested.name };
		const state = field.state === 'confirmed' ? 'present' : field.state === 'impossible' ? 'absent' : 'unknown';
		matches.push({ value: { alternative, state, ...(state === 'present' && { member: await queryMember(field, name, metadata) }) }, proof: field });
		input = valueType(undefined, [alternative]);
	}
	let resolution = memberResolution(name, input, matches.map(match => match.value));
	if (input.alternatives.some(value => value.kind === 'null')) {
		resolution = { ...resolution, type: unionTypes([resolution.type, queryNullType]) };
	}
	return { resolution, proofs: matches.flatMap(match => match.proof?.state === 'confirmed' ? [match.proof] : []) };
}

export async function followQueryPath(start: QueryPathProof, path: readonly string[], metadata: QueryMetadata): Promise<QueryPath> {
	const steps: QueryPathStep[] = [];
	if (start.state !== 'confirmed' || !path.length) { return { ...start, steps }; }
	let proof = start;
	let input = await queryPathType(start, metadata);
	for (const name of path) {
		const { resolution, proofs } = await queryPathStep(input, name, metadata, proof.nested);
		const canonical = proofs[0]?.name;
		const sharedName = canonical && proofs.every(field => field.name === canonical);
		const translated = proofs[0]?.nameEn ?? canonical;
		const sharedAlias = translated && proofs.every(field => (field.nameEn ?? field.name) === translated);
		steps.push({ input, resolution, name: sharedName ? canonical : name });
		input = resolution.type;
		const state = resolution.present.length ? 'confirmed' : resolution.presenceComplete ? 'impossible' : 'possible';
		if (state === 'impossible') { return { state, valueType: input, steps }; }
		const namePrefix = proof.name;
		const nestedName = proof.nested && start.nested ? start.name : undefined;
		proof = { state, valueType: input, type: commonColumnType(proofs.map(field => field.type)),
			name: nestedName ?? (namePrefix && sharedName && resolution.presenceComplete ? namePrefix + canonical : undefined),
			nameEn: !nestedName && namePrefix && sharedAlias && sharedName && translated !== canonical && resolution.presenceComplete
				? (proof.nameEn ?? namePrefix) + translated : undefined,
			nested: proofs.length === 1 ? proofs[0].nested : undefined,
		};
	}
	return { ...proof, nested: start.nested ?? proof.nested, steps };
}

export function schemaField(schema: QueryTableSchema | undefined, name: string): QueryPathProof {
	if (!schema) { return possible; }
	const fields = schema.fields.filter(field => field.name.toLowerCase() === name || field.nameEn?.toLowerCase() === name);
	const nested = schema.nestedTables?.filter(table => table.name.split('.').at(-1)?.toLowerCase() === name ||
		table.nameEn?.split('.').at(-1)?.toLowerCase() === name) ?? [];
	if (fields.length + nested.length > 1) { return possible; }
	if (fields[0]) { return { state: 'confirmed', field: fields[0], type: fields[0].type, schema, name: fields[0].name, nameEn: fields[0].nameEn }; }
	if (nested[0]) { return { state: 'confirmed', nested: nested[0], schema, name: nested[0].name.split('.').at(-1) }; }
	return schema.complete && (schema.kind !== 'main' || schema.nestedTablesComplete === true) ? impossible : possible;
}

export function commonColumnType(types: readonly (ColumnType | undefined)[]): ColumnType | undefined {
	const first = types[0];
	return types.every(type => JSON.stringify(type) === JSON.stringify(first)) ? first : undefined;
}
