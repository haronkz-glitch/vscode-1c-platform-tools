import { memberResolution, objectType, referenceTable, resolveValueType, unionTypes, unknownType, valueType } from '../../metadata/resolveTypes';
import type { MetadataMember, MetadataMemberAlternative, MetadataMemberResolution, MetadataTypeAlternative,
	MetadataTypeDescription, MetadataValueType } from '../../metadata/valueTypes';
import type { QueryMetadata } from '../queryMetadata';
import type { QueryColumnOrigin } from './queryValueFacts';
import type { QueryTableField, QueryTableSchema } from '../queryTableSchema';
import type { QueryColumnDetail } from '../resolution/sourceResolutionTypes';
import type { QueryExpression } from '../syntax/types';

type ColumnType = MetadataTypeDescription | null;

export interface QueryPathProof {
	readonly state: 'confirmed' | 'possible' | 'impossible';
	readonly type?: ColumnType;
	readonly valueType?: MetadataValueType;
	readonly field?: QueryTableField;
	readonly column?: QueryColumnDetail;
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
const schemaFields = new WeakMap<QueryTableSchema, ReadonlyMap<string, QueryPathProof>>();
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
	if (proof.column) {
		const value = (await metadata.columns.read(proof.column))?.valueType;
		if (value) { return value; }
	}
	if (proof.field) { return metadata.fieldType(proof.schema, proof.field); }
	if (proof.nested?.owner) {
		return valueType(undefined, [objectType('table', proof.nested.owner, proof.nested.name.split('.').at(-1))]);
	}
	return proof.type ? resolveValueType(proof.type) : unknownQueryType;
}

type Transition = { readonly value: MetadataMemberAlternative; readonly proof?: QueryPathProof };
type TransitionProof = { readonly state: 'present' | 'absent' | 'unknown'; readonly proof: QueryPathProof; readonly schema: QueryTableSchema };
const transitions = new WeakMap<QueryMetadata, Map<string, Promise<Transition>>>();
type TransitionProofs = Map<string | QueryTableSchema, Map<string, Promise<TransitionProof>>>;
const transitionProofs = new WeakMap<QueryMetadata['directBindings'], TransitionProofs>();
interface CoverageCache {
	readonly types: WeakMap<MetadataValueType, number>;
	readonly byDomain: WeakMap<MetadataValueType, Map<string, MetadataMemberResolution>>;
	nextType: number;
}
const coverageByTarget = new WeakMap<QueryMetadata['directBindings'], CoverageCache>();

async function transition(schema: QueryTableSchema, name: string): Promise<TransitionProof> {
	const proof = schemaField(schema, name);
	const state = proof.state === 'confirmed' ? 'present' : proof.state === 'impossible' ? 'absent' : 'unknown';
	return { proof, state, schema };
}

async function readTransition(alternative: MetadataTypeAlternative, name: string, metadata: QueryMetadata, types: boolean): Promise<Transition> {
	const reference = referenceTable(alternative);
	const table = alternative.kind === 'row' || alternative.kind === 'table'
		? alternative.object && [alternative.object.kind, alternative.object.name, alternative.section!] : reference;
	if (!table) {
		return { value: { alternative, state: alternative.kind === 'reference' ? 'unknown' : 'not-applicable' } };
	}
	const schema = await metadata.loadSchema(table);
	if (!schema || alternative.object && schema.owner?.targetKey !== alternative.object.targetKey) {
		return { value: { alternative, state: 'unknown' } };
	}
	// The scope of the shared binding cache is one target snapshot.
	let target = transitionProofs.get(metadata.directBindings);
	if (!target) { target = new Map(); transitionProofs.set(metadata.directBindings, target); }
	const key = schema.owner ? JSON.stringify([schema.owner.targetKey, schema.name.toLowerCase()]) : schema;
	let known = target.get(key);
	if (!known) { known = new Map(); target.set(key, known); }
	let pending = known.get(name);
	if (!pending) { pending = transition(schema, name); known.set(name, pending); }
	const fact = await pending;
	const { state } = fact;
	const proof = fact.schema === schema ? fact.proof : schemaField(schema, name);
	return { value: { alternative, state, ...(state === 'present' && { member: await queryMember(proof, name, metadata, types) }) }, proof };
}

async function queryMember(proof: QueryPathProof, name: string, metadata: QueryMetadata, types: boolean): Promise<MetadataMember> {
	return { name: proof.name ?? name, aliases: proof.nameEn ? [proof.nameEn] : [], kind: proof.nested ? 'table' : 'queryField',
		owner: proof.schema?.owner, origin: proof.field?.source ?? proof.schema?.name ?? name,
		type: types ? await queryPathType(proof, metadata) : unknownQueryType };
}

export async function queryPathStep(input: MetadataValueType, name: string, metadata: QueryMetadata,
	nested?: QueryTableSchema, types = true): Promise<{ readonly resolution: MetadataMemberResolution; readonly proofs: readonly QueryPathProof[] }> {
	const matches: Transition[] = [];
	let cache = transitions.get(metadata);
	if (!cache) { transitions.set(metadata, cache = new Map()); }
	for (const alternative of input.alternatives) {
		const key = JSON.stringify([alternative.key, name, types]);
		let pending = cache.get(key);
		if (!pending) { pending = readTransition(alternative, name, metadata, types); cache.set(key, pending); }
		matches.push(await pending);
	}
	if (nested && !input.alternatives.length) {
		const field = schemaField(nested, name);
		const alternative: MetadataTypeAlternative = { key: nested.name, kind: 'table', name: nested.name };
		const state = field.state === 'confirmed' ? 'present' : field.state === 'impossible' ? 'absent' : 'unknown';
		matches.push({ value: { alternative, state, ...(state === 'present' && { member: await queryMember(field, name, metadata, types) }) }, proof: field });
		input = valueType(undefined, [alternative]);
	}
	const resolution = coverage(name, input, matches.map(match => match.value), metadata);
	return { resolution, proofs: matches.flatMap(match => match.proof?.state === 'confirmed' ? [match.proof] : []) };
}

function coverage(name: string, input: MetadataValueType, members: readonly MetadataMemberAlternative[], metadata: QueryMetadata): MetadataMemberResolution {
	let cache = coverageByTarget.get(metadata.directBindings);
	if (!cache) { cache = { types: new WeakMap(), byDomain: new WeakMap(), nextType: 0 }; coverageByTarget.set(metadata.directBindings, cache); }
	let fields = cache.byDomain.get(input);
	if (!fields) { fields = new Map(); cache.byDomain.set(input, fields); }
	const key = JSON.stringify([name, members.map(({ alternative, state, member }) => {
		if (!member) { return [alternative.key, state]; }
		let type = cache.types.get(member.type);
		if (type === undefined) { type = cache.nextType++; cache.types.set(member.type, type); }
		return [alternative.key, state, member.name, member.aliases, member.kind, member.owner?.targetKey, member.origin, type];
	})]);
	let result = fields.get(key);
	if (!result) {
		result = memberResolution(name, input, members);
		if (input.alternatives.some(value => value.kind === 'null')) {
			result = { ...result, type: unionTypes([result.type, queryNullType]) };
		}
		fields.set(key, result);
	}
	return result;
}

export async function followQueryPath(start: QueryPathProof, path: readonly string[], metadata: QueryMetadata, terminalType = true): Promise<QueryPath> {
	const steps: QueryPathStep[] = [];
	if (start.state !== 'confirmed' || !path.length) { return { ...start, steps }; }
	let proof = start;
	let input = await queryPathType(start, metadata);
	for (const [index, name] of path.entries()) {
		const { resolution, proofs } = await queryPathStep(input, name, metadata, proof.nested, terminalType || index < path.length - 1);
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
	let indexed = schemaFields.get(schema);
	if (!indexed) {
		const names = new Map<string, QueryPathProof>();
		const include = (name: string, alias: string | undefined, proof: QueryPathProof) => {
			for (const key of new Set([name.toLowerCase(), (alias || name).toLowerCase()])) {
				names.set(key, names.has(key) ? possible : proof);
			}
		};
		for (const field of schema.fields) {
			include(field.name, field.nameEn, { state: 'confirmed', field, type: field.type, schema, name: field.name, nameEn: field.nameEn });
		}
		for (const nested of schema.nestedTables ?? []) {
			const name = nested.name.split('.').at(-1)!;
			include(name, nested.nameEn?.split('.').at(-1), { state: 'confirmed', nested, schema, name });
		}
		indexed = names;
		schemaFields.set(schema, names);
	}
	return indexed.get(name) ?? (schema.complete && (schema.kind !== 'main' || schema.nestedTablesComplete === true) ? impossible : possible);
}

export function commonColumnType(types: readonly (ColumnType | undefined)[]): ColumnType | undefined {
	const first = types[0];
	return types.every(type => JSON.stringify(type) === JSON.stringify(first)) ? first : undefined;
}
