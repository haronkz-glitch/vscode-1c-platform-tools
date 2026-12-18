import { queryTableObjectKind } from '../../sources/metadata/queries/queryObjectKinds';
import type { MetadataObjectIdentity } from '../../contracts/targets';
import type { MetadataTypeComposition, MetadataTypeDescription, MetadataValueType } from '../metadata/valueTypes';
import type { QueryName } from './syntax/types';

export interface QueryTableField {
	readonly name: string;
	readonly nameEn?: string;
	readonly kind: string;
	readonly type?: MetadataTypeDescription | null;
	readonly valueType?: MetadataValueType;
	readonly source?: string;
	readonly balance?: boolean;
}

export interface QueryTableParameter {
	readonly name: string;
	readonly nameEn?: string;
	readonly kind: string;
}

export interface QueryTableSchema {
	readonly name: string;
	readonly nameEn?: string;
	readonly object: string;
	readonly objectKind: string;
	readonly owner?: MetadataObjectIdentity;
	readonly typeCompositions?: readonly MetadataTypeComposition[];
	readonly kind: 'main' | 'tabularSection' | 'standardTabularSection' | 'virtual';
	readonly complete: boolean;
	readonly fields: readonly QueryTableField[];
	readonly parameters: readonly QueryTableParameter[];
	/** Табличные части из схем подтверждённых источников владельца. */
	readonly nestedTables?: readonly QueryTableSchema[];
	/** Полнота списка частей учитывается независимо от обычных полей. */
	readonly nestedTablesComplete?: boolean;
}

export type ReadQuerySchema = {
	(name: readonly string[]): Promise<QueryTableSchema | undefined>;
	known?(tables: readonly (readonly string[])[]): readonly (() => Promise<QueryTableSchema | undefined>)[];
};

export function queryNameKey(name: QueryName): string {
	return name.segments.map(part => part.text.toLowerCase()).join('.');
}

export function queryTableNameKey(name: readonly string[]): string {
	return name.map(part => part.toLowerCase()).join('.');
}

export function isQueryTableObjectKind(name: string): boolean {
	return queryTableObjectKind(name) !== undefined;
}

export function queryTableMatches(schema: QueryTableSchema, name: readonly string[]): boolean {
	const russian = schema.name.toLowerCase().split('.');
	const english = schema.nameEn?.toLowerCase().split('.');
	return russian.length === name.length && name.every((part, i) => {
		const key = part.toLowerCase();
		return key === russian[i] || key === english?.[i];
	});
}
