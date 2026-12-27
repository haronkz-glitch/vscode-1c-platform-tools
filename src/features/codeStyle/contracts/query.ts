import type { BslAnalysisResult } from '../analysis/bsl/types';
import type { QueryPackageFacts, QuerySemanticFact, QuerySemanticOptions } from '../analysis/sdbl/semanticTypes';
import type { QueryExpression, QueryIdentifier, QueryInstruction, QueryPackageSkipReason } from '../analysis/sdbl/syntax/types';
import type { CommentRun } from './bslLayout';
import type { RangeDto } from './diagnostics';

export type {
	QueryPackageFacts, QuerySemanticFact, QuerySemanticOptions, QueryTableField, QueryTableParameter,
	QueryTableSchema, QueryTempTableState,
} from '../analysis/sdbl/semanticTypes';
export type {
	QueryAdditionalClause, QueryAggregate, QueryBinaryOperator, QueryBranch, QueryExpression, QueryField,
	QueryGrouping, QueryIdentifier, QueryIndexSet, QueryInstruction, QueryLexeme, QueryLiteralExpression,
	QueryName, QueryOrderingItem, QueryPackageSkipReason, QueryParameter, QuerySelect, QuerySource,
	QuerySubquery, QueryTotalsData, QueryTotalsGroup, QueryType,
} from '../analysis/sdbl/syntax/types';
export type {
	QueryColumnDetail, QueryColumns, QueryCondition, QueryConditionFact, QueryConditionOperand, QueryFieldBinding,
	QueryJoinStep, QueryMembership, QueryMembershipPair, QueryNameCandidate, QueryNameProblem, QueryNameSection,
	QueryParameterAccess, QueryProjectedColumn, QueryProjection, QueryResolvedExpression, QueryScope, QuerySourceAccess,
} from '../analysis/sdbl/resolution/sourceResolutionTypes';
export type {
	QueryColumnFact, QueryColumnOrigin, QueryExplicitCast, QueryExpressionBinding, QueryMemberAccess,
	QueryNarrowing, QuerySelectFact, QueryValueBasis,
} from '../analysis/sdbl/values/queryValueFacts';

export type BslSkipReason = Extract<BslAnalysisResult, { status: 'skipped' }>['reason'];
type QuerySkipped = { readonly status: 'skipped'; readonly reason: BslSkipReason | 'worker-required' };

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
	readonly metadataMode?: 'query-tables';
	readonly nameResolutionVersion?: 1;
}

export interface QueryLayout {
	readonly statementRange: RangeDto;
	readonly statementAnchor: RangeDto;
	readonly comments: readonly CommentRun[];
}

export interface QuerySummary {
	readonly sourceCount: number;
	readonly tempTableNames: readonly QueryIdentifier[];
	readonly subqueryAliases: readonly QueryIdentifier[];
	readonly joinConditionSubqueries: readonly RangeDto[];
}

export interface QueryPackagesSelection {
	readonly filter?: {
		readonly instructionKinds?: readonly QueryInstruction['kind'][];
		readonly hasLayout?: boolean;
	};
	readonly include?: {
		readonly layout?: true;
		readonly summary?: true;
		readonly semantics?: QuerySemanticOptions;
	};
}

export interface QueryPackageRecord {
	readonly packageIndex: number;
	readonly range: RangeDto;
	readonly instructions: readonly QueryInstruction[];
	readonly layout?: QueryLayout;
	readonly summary?: QuerySummary;
	readonly semantics?: QueryPackageFacts;
}

type PackageWithFacts<F extends QuerySemanticFact> = QueryPackageFacts &
	Required<Pick<QueryPackageFacts, Exclude<F, 'conditions'>>>;

type SelectedPackage<S> = QueryPackageRecord
	& (S extends { include: { summary: true } } ? { readonly summary: QuerySummary } : unknown)
	& (S extends { include: { layout: true }; filter: { hasLayout: true } } ? { readonly layout: QueryLayout } : unknown);

type WithSemantics<S, F extends QuerySemanticFact> =
	QueryReady<SelectedPackage<S> & { readonly semantics: PackageWithFacts<F> }>
	& ('nameProblems' extends F ? { readonly nameResolutionVersion: 1 } : unknown)
	& ([F] extends [never] ? unknown : { readonly metadataMode: 'query-tables' });

// A union in one tuple position guarantees neither fact. Distribute only over whole tuples.
type GuaranteedFacts<T extends readonly QuerySemanticFact[]> = number extends T['length'] ? never : {
	[K in QuerySemanticFact]: { [I in keyof T]: [T[I]] extends [K] ? K : never }[number]
}[QuerySemanticFact];

type WithFacts<S, T> = T extends readonly QuerySemanticFact[] ? WithSemantics<S, GuaranteedFacts<T>> : never;

export type QueryPackagesResult<S extends QueryPackagesSelection = QueryPackagesSelection> = QuerySkipped |
	(S extends { include: { semantics: { metadata: true; facts?: never } } } ? WithSemantics<S, QuerySemanticFact>
		: S extends { include: { semantics: { facts: infer T; metadata?: never } } } ? WithFacts<S, T>
		: S extends { include: { semantics: QuerySemanticOptions } } ? WithSemantics<S, never>
		: QueryReady<SelectedPackage<S>>);

export interface SdblApi {
	packages<const S extends QueryPackagesSelection>(options: S): Promise<QueryPackagesResult<S>>;
	packages(options?: QueryPackagesSelection): Promise<QueryPackagesResult>;
	unwrapGroups<T extends QueryExpression | null | undefined>(expression: T): T extends null | undefined ? T : QueryExpression;
}
