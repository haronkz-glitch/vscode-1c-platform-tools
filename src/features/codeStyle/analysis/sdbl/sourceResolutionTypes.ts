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
}

export type QueryFieldBinding = { readonly field: QueryName } & (
	| { readonly kind: 'unknown' }
	| { readonly kind: 'direct' | 'dereference'; readonly sourceId: number; readonly name: QueryIdentifier }
);

export interface QueryResolvedExpression {
	readonly expression: QueryExpression;
	readonly fields: readonly QueryFieldBinding[];
}

export interface QueryProjectedColumn extends QueryResolvedExpression {
	readonly name?: QueryIdentifier;
	/** Исходная колонка, полученная при раскрытии звёздочки. */
	readonly expandedField?: { readonly sourceId: number; readonly name: QueryIdentifier };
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
}

export interface QueryScope {
	readonly branch: QueryBranch;
	readonly sources: readonly QuerySourceAccess[];
	readonly fields: readonly QueryFieldBinding[];
	readonly where?: QueryCondition;
	readonly joins: readonly (QueryCondition & { readonly join: Extract<QuerySource, { kind: 'join' }> })[];
	readonly memberships: readonly QueryMembership[];
	readonly projection: QueryProjection;
}
