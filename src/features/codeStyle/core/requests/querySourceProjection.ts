import { queryTableNameKey, type QueryTableField, type QueryTableSchema } from '../../analysis/sdbl/queryTableSchema';
import type { SourceRequest } from './targetData';

export type QuerySourceRequest = Extract<SourceRequest, { kind: 'readQueryTable' | 'readQueryType' }>;

export function queryReadKey(request: QuerySourceRequest): string {
	return request.kind === 'readQueryTable' ? `${request.full ? 'full' : 'table'}:${queryTableNameKey(request.name)}` :
		`type:${request.table.toLowerCase()}:${request.field.toLowerCase()}`;
}

export function queryNamesSchema(schema: QueryTableSchema): QueryTableSchema {
	const { name, nameEn, object, objectKind, owner, kind, complete, parameters, fields, nestedTables, nestedTablesComplete } = schema;
	return {
		name, object, objectKind, kind, complete, parameters,
		...(nameEn !== undefined && { nameEn }), ...(owner && { owner }),
		fields: fields.map(({ name, nameEn, kind, source, balance }) =>
			({ name, ...(nameEn !== undefined && { nameEn }), kind, ...(source !== undefined && { source }),
				...(balance !== undefined && { balance }) })),
		...(nestedTables && { nestedTables: nestedTables.map(queryNamesSchema) }),
		...(nestedTablesComplete !== undefined && { nestedTablesComplete }),
	};
}

type FieldTypeData = Pick<QueryTableField, 'type' | 'valueType'>;
export interface QueryTableTypes {
	readonly compositions?: QueryTableSchema['typeCompositions'];
	readonly fields: readonly (FieldTypeData | null)[];
	readonly nested?: readonly QueryTableTypes[];
}

export function querySchemaTypes(schema: QueryTableSchema): QueryTableTypes {
	return {
		...(schema.typeCompositions !== undefined && { compositions: schema.typeCompositions }),
		fields: schema.fields.map(({ type, valueType }) => type === undefined && valueType === undefined ? null :
			({ ...(type !== undefined && { type }), ...(valueType !== undefined && { valueType }) })),
		...(schema.nestedTables && { nested: schema.nestedTables.map(querySchemaTypes) }),
	};
}

export function restoreQuerySchemaTypes(schema: QueryTableSchema, types: QueryTableTypes): QueryTableSchema {
	return {
		...schema,
		...(types.compositions !== undefined && { typeCompositions: types.compositions }),
		fields: schema.fields.map((field, index) => types.fields[index] ? { ...field, ...types.fields[index] } : field),
		...(schema.nestedTables && types.nested && { nestedTables: schema.nestedTables.map((child, index) =>
			restoreQuerySchemaTypes(child, types.nested![index])) }),
	};
}
