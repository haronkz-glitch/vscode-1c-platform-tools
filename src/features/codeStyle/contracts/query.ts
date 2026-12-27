import type { BslAnalysisResult } from '../analysis/bsl/types';
import type { QueryPackageFacts, QuerySemanticFact } from '../analysis/sdbl/semanticTypes';
import type { QueryIdentifier, QueryPackageSkipReason } from '../analysis/sdbl/syntax/types';
import type { RangeDto } from './diagnostics';

export type { QuerySemanticFact, QuerySemanticOptions } from '../analysis/sdbl/semanticTypes';
export type { QueryExpression, QueryIdentifier, QueryPackageSkipReason } from '../analysis/sdbl/syntax/types';

export type BslSkipReason = Extract<BslAnalysisResult, { status: 'skipped' }>['reason'];
type QuerySkipped = { readonly status: 'skipped'; readonly reason: BslSkipReason };

export interface QueryPackageSkip {
	readonly range: RangeDto;
	readonly reason: QueryPackageSkipReason;
}

interface QueryReady<P> {
	readonly status: 'ready';
	readonly uri: string;
	readonly sourceVersion: string;
	readonly skippedPackages: readonly QueryPackageSkip[];
	readonly packages: readonly P[];
}

export interface QuerySyntaxPackage {
	readonly range: RangeDto;
	readonly sourceCount: number;
	readonly tempTableNames: readonly QueryIdentifier[];
	readonly subqueryAliases: readonly QueryIdentifier[];
	readonly joinConditionSubqueries: readonly RangeDto[];
}

export type QuerySyntaxResult = QuerySkipped | QueryReady<QuerySyntaxPackage>;

export interface QuerySemanticPackage extends QueryPackageFacts {
	readonly range: RangeDto;
}

type PackageWithFacts<F extends QuerySemanticFact> = QuerySemanticPackage &
	Required<Pick<QuerySemanticPackage, Exclude<F, 'conditions'>>>;

export type QueryFactsAnalysisResult<F extends QuerySemanticFact> = QuerySkipped |
	(QueryReady<PackageWithFacts<F>> & { readonly metadataMode?: 'query-tables'; readonly nameResolutionVersion?: 1 });

export type QuerySemanticAnalysisResult = QueryFactsAnalysisResult<never>;
export type QueryMetadataAnalysisResult = QuerySkipped |
	(QueryReady<PackageWithFacts<QuerySemanticFact>> & { readonly metadataMode: 'query-tables'; readonly nameResolutionVersion: 1 });
