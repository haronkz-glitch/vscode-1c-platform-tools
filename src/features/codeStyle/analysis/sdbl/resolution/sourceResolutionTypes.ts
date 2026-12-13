import type { RangeDto } from '../../../contracts/diagnostics';
import type { MetadataTypeDescription } from '../../metadata/valueTypes';
import type { QueryColumnFact, QueryExpressionBinding } from '../values/queryValueFacts';
import type { QueryTableField, QueryTableParameter, QueryTableSchema } from '../queryTableSchema';
import type {
	QueryBranch, QueryExpression, QueryIdentifier, QueryName, QuerySource, QuerySubquery,
} from '../syntax/types';

export interface QueryColumns {
	readonly names: readonly QueryIdentifier[];
	readonly complete: boolean;
	readonly details?: readonly QueryColumnDetail[];
}

export interface QueryColumnDetail extends QueryColumnFact {
	readonly nameEn?: string;
	readonly declarationRange?: RangeDto;
	readonly type?: MetadataTypeDescription | null;
}

export interface QueryNameCandidate {
	readonly interpretation: 'qualified' | 'unqualified' | 'result-column' | 'nested-field';
	readonly sourceId?: number;
	readonly sourceLabel: string;
	readonly qualifier?: readonly string[];
	readonly qualifierKind?: 'explicit-alias' | 'source-name';
	readonly fieldPath: readonly string[];
	readonly declarationRange?: RangeDto;
}

export type QueryNameSection =
	'select' | 'join' | 'where' | 'group-by' | 'having' | 'order-by' | 'totals' | 'index-by' | 'virtual-argument';

export type QueryNameProblem = {
	readonly range: RangeDto;
	readonly displayName: string;
	readonly section: QueryNameSection;
} & (
	| {
		readonly kind: 'ambiguous';
		readonly reason: 'multiple-field-sources' | 'qualifier-field-conflict' | 'multiple-name-interpretations';
		readonly candidates: readonly QueryNameCandidate[];
	}
	| {
		readonly kind: 'not-found' | 'indeterminate';
		readonly candidates?: readonly QueryNameCandidate[];
	}
);

export interface QuerySourceAccess {
	readonly id: number;
	readonly source: Exclude<QuerySource, { kind: 'join' }>;
	readonly implicit?: true;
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
	readonly binding?: QueryExpressionBinding;
	readonly field?: QueryFieldBinding;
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
	readonly alternatives: readonly (readonly QueryExpression[])[];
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
