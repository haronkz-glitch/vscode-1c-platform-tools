import type { QueryTableField, QueryTableParameter, QueryTableSchema } from './queryTableSchema';
import type {
	QueryBranch, QueryExpression, QueryIdentifier, QueryName, QuerySource, QuerySubquery,
} from './types';

export interface QueryColumns {
	readonly names: readonly QueryIdentifier[];
	readonly complete: boolean;
}

export interface QuerySourceAccess {
	readonly id: number;
	readonly source: Exclude<QuerySource, { kind: 'join' }>;
	readonly tempTableStateId?: number;
	readonly schema?: QueryTableSchema;
	readonly parameters?: readonly QueryParameterAccess[];
	readonly joinPath?: readonly QueryJoinStep[];
}

type QueryJoin = Extract<QuerySource, { kind: 'join' }>;

export interface QueryJoinStep {
	readonly join: QueryJoin;
	readonly side: 'left' | 'right';
	readonly nullable: boolean;
}

export interface QueryParameterAccess extends QueryTableParameter {
	readonly position: number;
	readonly argument: QueryExpression | null;
	readonly condition?: QueryCondition;
}

export type QueryFieldBinding = { readonly field: QueryName } & (
	| { readonly kind: 'unknown' }
	| { readonly kind: 'direct' | 'dereference'; readonly sourceId: number; readonly name: QueryIdentifier;
		readonly column?: QueryTableField }
);

export interface QueryResolvedExpression {
	readonly expression: QueryExpression;
	readonly fields: readonly QueryFieldBinding[];
}

export interface QueryProjectedColumn extends QueryResolvedExpression {
	readonly name?: QueryIdentifier;
	/** Исходная колонка, полученная при раскрытии звёздочки. */
	readonly expandedField?: { readonly sourceId: number; readonly name: QueryIdentifier; readonly column?: QueryTableField };
}

export interface QueryProjection {
	readonly items: readonly QueryProjectedColumn[];
	/** Известны позиция каждой колонки и их общее число. */
	readonly ordered: boolean;
	readonly columns: QueryColumns;
}

export interface QueryMembershipPair {
	readonly left: QueryResolvedExpression;
	readonly right: QueryProjectedColumn;
}

export interface QueryMembership {
	readonly expression: Extract<QueryExpression, { kind: 'membership' }> & { readonly right: QuerySubquery };
	readonly branches: readonly {
		readonly branch: QueryBranch;
		readonly pairs: readonly QueryMembershipPair[] | null;
	}[];
}

type MembershipExpression = Extract<QueryExpression, { kind: 'membership' }>;

export interface QueryConditionOperand {
	readonly expression: QueryExpression | MembershipExpression['left'] | MembershipExpression['right'];
	readonly possibleSourceIds: readonly number[] | null;
}

export interface QueryCondition extends QueryResolvedExpression {
	readonly required: readonly QueryExpression[];
	readonly memberships: readonly QueryMembership[];
	readonly operands: readonly QueryConditionOperand[];
	readonly predicate?: boolean;
	readonly key?: string;
	readonly facts?: readonly QueryConditionFact[];
	readonly mandatoryKeys?: readonly string[];
	readonly subqueryCount?: number;
}

export interface QueryConditionFact {
	readonly expression: QueryExpression;
	readonly fields: readonly QueryFieldBinding[];
	readonly key?: string;
	readonly nullRejectingSourceIds: readonly number[];
	readonly fixedFields: readonly QueryFieldBinding[];
}

export interface QueryScope {
	readonly branch: QueryBranch;
	readonly sources: readonly QuerySourceAccess[];
	readonly fields: readonly QueryFieldBinding[];
	readonly where?: QueryCondition;
	readonly joins: readonly (QueryCondition & { readonly join: QueryJoin;
		readonly leftSourceIds?: readonly number[]; readonly rightSourceIds?: readonly number[] })[];
	readonly memberships: readonly QueryMembership[];
	readonly projection: QueryProjection;
	readonly otherFieldUses?: readonly QueryFieldBinding[];
}
