import type { QueryName } from './types';

export interface QueryTableField {
	readonly name: string;
	readonly nameEn?: string;
	readonly kind: string;
	readonly type?: Readonly<Record<string, unknown>> | null;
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
	readonly kind: 'main' | 'tabularSection' | 'standardTabularSection' | 'virtual';
	readonly complete: boolean;
	readonly fields: readonly QueryTableField[];
	readonly parameters: readonly QueryTableParameter[];
}

export type ReadQuerySchema = (name: QueryName) => Promise<QueryTableSchema | undefined>;

export function queryNameKey(name: QueryName): string {
	return name.segments.map(part => part.text.toLowerCase()).join('.');
}
