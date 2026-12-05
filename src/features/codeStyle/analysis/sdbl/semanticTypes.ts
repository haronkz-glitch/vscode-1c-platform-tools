import type { QueryColumns, QueryScope } from './sourceResolutionTypes';
import type { QueryAnalysisResult, QueryIdentifier, QueryIndexSet, QueryModel, QueryPackage } from './types';

export type { QueryColumns } from './sourceResolutionTypes';
export type { QueryTableField, QueryTableParameter, QueryTableSchema } from './queryTableSchema';

export type QuerySemanticAnalysisResult =
	| { readonly status: 'ready'; readonly model: QueryModel; readonly packages: readonly QuerySemanticPackage[];
		readonly metadataMode?: 'query-tables' }
	| Extract<QueryAnalysisResult, { status: 'skipped' }>;

export interface QuerySemanticPackage {
	readonly package: QueryPackage;
	readonly scopes: readonly QueryScope[];
	readonly tempTables: readonly QueryTempTableState[];
}

export interface QueryTempTableState {
	readonly id: number;
	/** Индекс инструкции создания с нуля, общий для версий одного жизненного цикла. */
	readonly createInstructionIndex: number;
	readonly name: QueryIdentifier;
	readonly columns: QueryColumns;
	readonly indexes: readonly QueryIndexSet[];
	readonly rowUpperBound: number | null;
}
