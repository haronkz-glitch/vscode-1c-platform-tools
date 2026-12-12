import { queryTableNameKey, type QueryTableSchema, type ReadQuerySchema } from './queryTableSchema';

export interface QueryMetadata {
	readonly schemas: ReadonlyMap<string, QueryTableSchema | undefined>;
	readonly loadSchema: ReadQuerySchema;
}

export function createQueryMetadata(readSchema: ReadQuerySchema, checkCancellation: () => void): QueryMetadata {
	const schemas = new Map<string, QueryTableSchema | undefined>();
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
	return { schemas, loadSchema };
}
