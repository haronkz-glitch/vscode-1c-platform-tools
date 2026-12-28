import type { QueryColumns, QueryNameProblem, QueryScope } from './resolution/sourceResolutionTypes';
import type { QueryExpressionBinding, QueryMemberAccess, QuerySelectFact } from './values/queryValueFacts';
import type { QueryAnalysisResult, QueryIdentifier, QueryIndexSet, QueryModel, QueryPackage } from './syntax/types';

export type { QueryColumnDetail, QueryColumns, QueryNameCandidate, QueryNameProblem, QueryNameSection } from './resolution/sourceResolutionTypes';
export type { QueryTableField, QueryTableParameter, QueryTableSchema } from './queryTableSchema';

export const QUERY_SEMANTIC_FACTS = ['nameProblems', 'conditions', 'memberAccesses', 'expressionBindings', 'selects'] as const;
export type QuerySemanticFact = typeof QUERY_SEMANTIC_FACTS[number];
export type QuerySemanticOptions =
	| { readonly facts: readonly QuerySemanticFact[]; readonly metadata?: never }
	| { readonly metadata: true; readonly facts?: never };

export type QueryFactsAnalysisResult<F extends QuerySemanticFact> =
	| { readonly status: 'ready'; readonly model: QueryModel; readonly metadataMode?: 'query-tables';
		readonly nameResolutionVersion?: 1; readonly packages: readonly (QuerySemanticPackage &
			Required<Pick<QuerySemanticPackage, Exclude<F, 'conditions'>>>)[] }
	| Extract<QueryAnalysisResult, { status: 'skipped' }>;

export type QuerySemanticAnalysisResult =
	| { readonly status: 'ready'; readonly model: QueryModel; readonly packages: readonly QuerySemanticPackage[];
		readonly metadataMode?: 'query-tables'; readonly nameResolutionVersion?: 1 }
	| Extract<QueryAnalysisResult, { status: 'skipped' }>;

export type QueryMetadataAnalysisResult =
	| { readonly status: 'ready'; readonly model: QueryModel; readonly metadataMode: 'query-tables';
		readonly nameResolutionVersion: 1;
		readonly packages: readonly (QuerySemanticPackage & { readonly nameProblems: readonly QueryNameProblem[];
			readonly memberAccesses: readonly QueryMemberAccess[]; readonly expressionBindings: readonly QueryExpressionBinding[];
			readonly selects: readonly QuerySelectFact[] })[] }
	| Extract<QueryAnalysisResult, { status: 'skipped' }>;

export interface QuerySemanticPackage extends QueryPackageFacts {
	readonly package: QueryPackage;
}

export interface QueryPackageFacts {
	readonly scopes: readonly QueryScope[];
	readonly tempTables: readonly QueryTempTableState[];
	readonly nameProblems?: readonly QueryNameProblem[];
	readonly memberAccesses?: readonly QueryMemberAccess[];
	readonly memberAccessesIncomplete?: true;
	readonly expressionBindings?: readonly QueryExpressionBinding[];
	readonly selects?: readonly QuerySelectFact[];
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
