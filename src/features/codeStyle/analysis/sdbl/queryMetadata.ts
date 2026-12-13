import { resolveValueType, typeDescription } from '../metadata/resolveTypes';
import type { MetadataValueType } from '../metadata/valueTypes';
import { QueryColumnValues } from './values/queryColumnValues';
import type { QueryDirectBindings } from './resolution/resolveQueryFields';
import { queryTableNameKey, type QueryTableField, type QueryTableSchema, type ReadQuerySchema } from './queryTableSchema';

export type ReadQueryFieldType = (schema: QueryTableSchema, field: QueryTableField) => Promise<MetadataValueType | undefined>;

export interface QueryMetadata {
	readonly schemas: ReadonlyMap<string, QueryTableSchema | undefined>;
	readonly loadSchema: ReadQuerySchema;
	readonly columns: QueryColumnValues;
	readonly directBindings: QueryDirectBindings;
	readonly fieldType: (schema: QueryTableSchema | undefined, field: QueryTableField) => Promise<MetadataValueType>;
}

export function createQueryMetadata(readSchema: ReadQuerySchema, checkCancellation: () => void, readType?: ReadQueryFieldType,
	directBindings: QueryDirectBindings = new WeakMap()): QueryMetadata {
	const schemas = new Map<string, QueryTableSchema | undefined>();
	const loading = new Map<string, Promise<QueryTableSchema | undefined>>();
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
	const loadSchema: ReadQuerySchema = async parts => {
		checkCancellation();
		const key = queryTableNameKey(parts);
		if (!schemas.has(key)) {
			let pending = loading.get(key);
			if (!pending) { pending = readSchema(parts); loading.set(key, pending); }
			const schema = await pending;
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
	const fieldType = (schema: QueryTableSchema | undefined, field: QueryTableField): Promise<MetadataValueType> => {
		if (field.valueType) { return Promise.resolve(field.valueType); }
		let pending = types.get(field);
		if (!pending) {
			pending = (async () => (schema && await readType?.(schema, field)) ??
				resolveValueType(typeDescription(field.type), { checkCancellation }, schema?.typeCompositions))();
			types.set(field, pending);
		}
		return pending;
	};
	return { schemas, loadSchema, fieldType, columns, directBindings };
}
