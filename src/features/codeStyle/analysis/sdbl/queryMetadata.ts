import { resolveValueType, typeDescription } from '../metadata/resolveTypes';
import type { MetadataValueType } from '../metadata/valueTypes';
import { queryTableNameKey, type QueryTableField, type QueryTableSchema, type ReadQuerySchema } from './queryTableSchema';

export type ReadQueryFieldType = (schema: QueryTableSchema, field: QueryTableField) => Promise<MetadataValueType | undefined>;

export interface QueryMetadata {
	readonly schemas: ReadonlyMap<string, QueryTableSchema | undefined>;
	readonly loadSchema: ReadQuerySchema;
	readonly fieldType: (schema: QueryTableSchema | undefined, field: QueryTableField) => Promise<MetadataValueType>;
}

export function createQueryMetadata(readSchema: ReadQuerySchema, checkCancellation: () => void, readType?: ReadQueryFieldType): QueryMetadata {
	const schemas = new Map<string, QueryTableSchema | undefined>();
	const types = new WeakMap<QueryTableField, Promise<MetadataValueType>>();
	const loadSchema: ReadQuerySchema = async parts => {
		checkCancellation();
		const key = queryTableNameKey(parts);
		if (!schemas.has(key)) {
			const schema = await readSchema(parts);
			checkCancellation();
			schemas.set(key, schema);
			if (schema) {
				schemas.set(schema.name.toLowerCase(), schema);
				if (schema.nameEn) { schemas.set(schema.nameEn.toLowerCase(), schema); }
				for (const nested of schema.nestedTables ?? []) {
					schemas.set(nested.name.toLowerCase(), nested);
					if (nested.nameEn) { schemas.set(nested.nameEn.toLowerCase(), nested); }
				}
			}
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
	return { schemas, loadSchema, fieldType };
}
