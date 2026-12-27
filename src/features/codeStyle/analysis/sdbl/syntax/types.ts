import type { RangeDto } from '../../../contracts/diagnostics';
import type { BslAnalysisResult } from '../../bsl/types';

export type QueryAnalysisResult =
	| { readonly status: 'ready'; readonly model: QueryModel }
	| Extract<BslAnalysisResult, { status: 'skipped' }>;

export type QueryPackageSkipReason = 'parse-error' | 'unsupported-syntax';

export interface QueryModel {
	readonly uri: string;
	readonly sourceVersion: string;
	readonly packages: readonly QueryPackage[];
	readonly skippedPackages: readonly (Located & { readonly reason: QueryPackageSkipReason })[];
}

interface Located {
	readonly range: RangeDto;
}

export interface QueryPackage extends Located {
	readonly instructions: readonly QueryInstruction[];
}

export type QueryInstruction = { readonly instructionIndex: number } & (QuerySelect | (Located & {
	readonly kind: 'destroy';
	readonly name: QueryIdentifier;
}));

export interface QuerySelect extends Located {
	readonly kind: 'select';
	readonly first: QueryBranch;
	readonly unions: readonly (Located & { readonly kind: 'union' | 'union-all'; readonly branch: QueryBranch })[];
	readonly target?: Located & {
		readonly kind: 'into' | 'add';
		readonly name: QueryIdentifier;
		/** Zero denotes the first branch. */
		readonly branchIndex: number;
	};
	readonly index?: Located & {
		readonly branchIndex: number;
		readonly sets: readonly QueryIndexSet[];
	};
	readonly additionalClauses: readonly QueryAdditionalClause[];
}

export interface QueryBranch extends Located {
	readonly allowed: boolean;
	readonly distinct: boolean;
	readonly top?: QueryLexeme & { readonly clauseRange: RangeDto };
	readonly fields: readonly QueryField[];
	readonly sources: readonly QuerySource[];
	readonly where?: QueryExpression;
	readonly groupBy?: QueryGrouping;
	readonly having?: QueryExpression;
	readonly additionalClauses: readonly QueryAdditionalClause[];
}

export interface QueryField extends Located {
	readonly expression: QueryExpression;
	readonly alias?: QueryIdentifier;
}

export interface QueryIndexSet extends Located {
	readonly unique: boolean;
	readonly fields: readonly QueryExpression[];
}

export type QueryGrouping =
	| (Located & { readonly kind: 'fields'; readonly fields: readonly QueryExpression[] })
	| (Located & {
		readonly kind: 'sets';
		readonly sets: readonly (Located & { readonly fields: readonly QueryExpression[] })[];
	});

export interface QueryAdditionalClause extends Located {
	readonly kind: 'order-by' | 'auto-order' | 'totals' | 'for-update';
	readonly subqueries: readonly QuerySubquery[];
	readonly ordering?: readonly QueryOrderingItem[];
	readonly totals?: QueryTotalsData;
}

export interface QueryOrderingItem extends Located {
	readonly expression: QueryExpression;
	readonly direction?: QueryIdentifier;
}

export interface QueryTotalsData {
	readonly general: boolean;
	readonly fields: readonly QueryField[];
	readonly groups: readonly QueryTotalsGroup[];
}

export interface QueryTotalsGroup extends QueryField {
	readonly hierarchy?: 'hierarchy' | 'only-hierarchy';
	readonly periods?: Located & {
		readonly unit: QueryIdentifier;
		readonly start?: QueryExpression;
		readonly end?: QueryExpression;
	};
}

interface QueryAliasedSource extends Located {
	readonly alias?: QueryIdentifier;
}

export type QuerySource =
	| (QueryAliasedSource & { readonly kind: 'table'; readonly name: QueryName })
	| (QueryAliasedSource & {
		readonly kind: 'virtual-table';
		readonly name: QueryName;
		readonly arguments: readonly (QueryExpression | null)[];
	})
	| (QueryAliasedSource & { readonly kind: 'parameter'; readonly parameter: QueryParameter })
	| (QueryAliasedSource & QuerySubquery)
	| (Located & {
		readonly kind: 'join';
		readonly joinKind: 'inner' | 'left' | 'right' | 'full';
		readonly left: QuerySource;
		readonly right: QuerySource;
		readonly condition: QueryExpression;
	});

export interface QueryIdentifier extends Located {
	readonly text: string;
}

export interface QueryName extends Located {
	readonly kind: 'name';
	readonly segments: readonly QueryIdentifier[];
}

export interface QueryParameter extends Located {
	readonly kind: 'parameter';
	readonly name: QueryIdentifier;
}

export interface QueryLexeme extends Located {
	readonly lexeme: string;
}

export type QueryLiteralExpression = QueryLexeme & { readonly kind: 'literal' } & (
	| { readonly literalKind: 'number' | 'date' | 'null' | 'undefined' }
	| { readonly literalKind: 'string'; readonly value: string }
	| { readonly literalKind: 'boolean'; readonly value: boolean }
	| { readonly literalKind: 'datetime'; readonly parts: readonly QueryLexeme[] }
	| { readonly literalKind: 'type'; readonly type: QueryType }
	| { readonly literalKind: 'predefined-value'; readonly name: QueryName }
);

export interface QueryType extends Located {
	readonly name: QueryName;
	readonly typeKind: 'boolean' | 'date' | 'number' | 'string' | 'reference';
	readonly length?: QueryLexeme;
	readonly precision?: QueryLexeme;
}

export interface QuerySubquery extends Located {
	readonly kind: 'subquery';
	readonly query: QuerySelect;
}

interface QueryExpressionItems extends Located {
	readonly items: readonly QueryExpression[];
}

interface QueryOperation extends Located {
	readonly operatorRange: RangeDto;
}

export type QueryBinaryOperator = 'or' | 'and' | '=' | '<>' | '<=' | '>=' | '<' | '>' | '+' | '-' | '*' | '/';
export type QueryAggregate = 'sum' | 'average' | 'min' | 'max' | 'count';

export type QueryExpression =
	| QueryName
	| QueryParameter
	| QueryLiteralExpression
	| (Located & { readonly kind: 'wildcard'; readonly qualifier?: QueryName })
	| (Located & { readonly kind: 'group'; readonly expression: QueryExpression })
	| (QueryOperation & { readonly kind: 'unary'; readonly operator: 'not' | '+' | '-'; readonly argument: QueryExpression })
	| (QueryOperation & {
		readonly kind: 'binary';
		readonly operator: QueryBinaryOperator;
		readonly left: QueryExpression;
		readonly right: QueryExpression;
	})
	| (QueryOperation & {
		readonly kind: 'membership';
		readonly left: QueryExpression | (QueryExpressionItems & { readonly kind: 'tuple' });
		readonly right: QueryExpression | QuerySubquery | (QueryExpressionItems & { readonly kind: 'list' });
		readonly negated: boolean;
		readonly hierarchy: boolean;
	})
	| (QueryOperation & {
		readonly kind: 'between';
		readonly left: QueryExpression;
		readonly lower: QueryExpression;
		readonly upper: QueryExpression;
		readonly negated: boolean;
	})
	| (QueryOperation & {
		readonly kind: 'like';
		readonly left: QueryExpression;
		readonly pattern: QueryExpression;
		readonly escape?: QueryExpression;
		readonly negated: boolean;
	})
	| (QueryOperation & { readonly kind: 'null-check'; readonly left: QueryExpression; readonly negated: boolean })
	| (QueryOperation & { readonly kind: 'reference-check'; readonly left: QueryExpression; readonly table: QueryName })
	| (Located & { readonly kind: 'call'; readonly name: QueryIdentifier; readonly arguments: readonly QueryExpression[] })
	| (Located & {
		readonly kind: 'aggregate';
		readonly aggregate: QueryAggregate;
		readonly name: QueryIdentifier;
		readonly argument: QueryExpression;
		readonly distinct: boolean;
		readonly wildcard: boolean;
	})
	| (Located & {
		readonly kind: 'case';
		readonly value?: QueryExpression;
		readonly branches: readonly (Located & { readonly condition: QueryExpression; readonly result: QueryExpression })[];
		readonly otherwise?: QueryExpression;
	})
	| (Located & { readonly kind: 'cast'; readonly value: QueryExpression; readonly targetType: QueryType })
	| (Located & { readonly kind: 'dereference'; readonly value: QueryExpression; readonly fields: readonly QueryIdentifier[] })
	| (Located & { readonly kind: 'nested-fields'; readonly table: QueryName; readonly fields: readonly QueryField[] })
	| (Located & { readonly kind: 'empty-table'; readonly fields: readonly QueryIdentifier[] });
