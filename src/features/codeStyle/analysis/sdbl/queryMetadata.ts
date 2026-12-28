import { createCache } from '../../cache/cache';
import { getOrCreate } from '../../cache/internal';
import { resolveValueType, typeDescription } from '../metadata/resolveTypes';
import type { MetadataValueType } from '../metadata/valueTypes';
import { QueryColumnValues } from './values/queryColumnValues';
import type { QueryDirectBindings } from './resolution/resolveQueryFields';
import { isQueryTableObjectKind, queryTableNameKey, type QueryTableField, type QueryTableSchema, type ReadQuerySchema } from './queryTableSchema';

export interface QueryTypeInput { readonly schema: QueryTableSchema; readonly field: QueryTableField }
export interface ReadQueryFieldType {
	(schema: QueryTableSchema, field: QueryTableField): Promise<MetadataValueType | undefined>;
	known?(first: QueryTypeInput, inputs: () => readonly QueryTypeInput[]): void;
}

export interface QueryMetadata {
	readonly schemas: ReadonlyMap<string, QueryTableSchema | undefined>;
	readonly loadSchema: ReadQuerySchema;
	loadKnownSchemas(tables: readonly (readonly string[])[], accept?: (schema: QueryTableSchema | undefined, index: number) => void): Promise<void>;
	readonly columns: QueryColumnValues;
	readonly directBindings: QueryDirectBindings;
	prepareTypes?(first: QueryTypeInput, inputs: () => readonly QueryTypeInput[]): void;
	readonly fieldType: (schema: QueryTableSchema | undefined, field: QueryTableField) => Promise<MetadataValueType>;
}

export function createQueryMetadata(readSchema: ReadQuerySchema, checkCancellation: () => void, readType?: ReadQueryFieldType,
	directBindings: QueryDirectBindings = new WeakMap()): QueryMetadata {
	const schemas = new Map<string, QueryTableSchema | undefined>();
	const loading = createCache<string, Promise<QueryTableSchema | undefined>>();
	const columns = new QueryColumnValues();
	const types = new WeakMap<QueryTableField, Promise<MetadataValueType>>();
	const remember = (schema: QueryTableSchema) => {
		const canonical = schema.name.toLowerCase().split('.');
		const translated = schema.nameEn?.toLowerCase().split('.');
		let keys = [''];
		for (const [i, name] of canonical.entries()) {
			const nameEn = translated?.[i];
			keys = keys.flatMap(prefix => {
				const stem = prefix && prefix + '.';
				return nameEn && nameEn !== name ? [stem + name, stem + nameEn] : [stem + name];
			});
		}
		for (const key of keys) { schemas.set(key, schema); }
	};
	const loadSchema = async (parts: readonly string[], fetch = () => readSchema(parts)) => {
		checkCancellation();
		const key = queryTableNameKey(parts);
		if (!schemas.has(key)) {
			const schema = await loading.getOrCompute(key, fetch);
			checkCancellation();
			schemas.set(key, schema);
			if (schema) {
				remember(schema);
				for (const nested of schema.nestedTables ?? []) { remember(nested); }
			}
			loading.delete(key);
		}
		return schemas.get(key);
	};
	const loadKnownSchemas: QueryMetadata['loadKnownSchemas'] = async (tables, accept = () => undefined) => {
		for (let i = 0; i < tables.length;) {
			checkCancellation();
			if (!readSchema.known || schemas.has(queryTableNameKey(tables[i]))) {
				accept(await loadSchema(tables[i]), i++);
				continue;
			}
			// A preceding owner can register both language variants and its nested tables.
			const owners = new Map<string, string>();
			const misses: number[] = [];
			let end = i;
			for (; end < tables.length; end++) {
				checkCancellation();
				const parts = tables[end];
				if (parts.length !== 2 || !isQueryTableObjectKind(parts[0])) {
					if (end === i) { misses.push(end++); }
					break;
				}
				const owner = parts[1].toLowerCase();
				const key = queryTableNameKey(parts);
				if (owners.has(owner) && owners.get(owner) !== key) { break; }
				if (schemas.has(key) || owners.has(owner)) { continue; }
				owners.set(owner, key);
				misses.push(end);
			}
			const pending = readSchema.known(misses.map(index => tables[index]));
			for (let next = 0; i < end; i++) {
				const fetch = misses[next] === i ? pending[next++] : undefined;
				accept(await loadSchema(tables[i], fetch), i);
			}
		}
	};
	const fieldType = (schema: QueryTableSchema | undefined, field: QueryTableField): Promise<MetadataValueType> => {
		if (field.valueType) { return Promise.resolve(field.valueType); }
		return getOrCreate(types, field, async () => (schema && await readType?.(schema, field)) ??
			resolveValueType(typeDescription(field.type), { checkCancellation }, schema?.typeCompositions));
	};
	const known = readType?.known;
	const missing = ({ field }: QueryTypeInput) => !field.valueType && !types.has(field);
	const prepareTypes = known && ((first: QueryTypeInput, inputs: () => readonly QueryTypeInput[]) => {
		checkCancellation();
		if (missing(first)) { known(first, () => inputs().filter(missing)); }
	});
	return { schemas, loadSchema, loadKnownSchemas, fieldType, prepareTypes, columns, directBindings };
}
