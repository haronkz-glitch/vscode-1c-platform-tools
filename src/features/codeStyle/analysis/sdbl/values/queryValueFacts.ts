import type { RangeDto } from '../../../contracts/diagnostics';
import type { MetadataIncomplete, MetadataMemberResolution, MetadataTypeAlternative, MetadataValueType } from '../../metadata/valueTypes';
import type { QueryColumns, QueryNameSection } from '../resolution/sourceResolutionTypes';
import type { QueryBranch, QueryExpression, QueryIdentifier, QuerySelect } from '../syntax/types';

export interface QueryColumnOrigin {
	readonly expression?: QueryExpression;
	readonly name?: string;
	readonly branch?: QueryBranch;
	readonly sourceId?: number;
	readonly path?: readonly string[];
	readonly tempTableStateId?: number;
	readonly position?: number;
	readonly type: MetadataValueType;
	readonly projection?: QueryColumnFact;
}

export interface QueryColumnFact {
	readonly name: string;
	readonly position?: number;
	readonly valueType?: MetadataValueType;
	readonly origins?: readonly QueryColumnOrigin[];
}

export interface QueryValueBasis {
	readonly expression: QueryExpression;
	readonly range: RangeDto;
	readonly path: readonly string[];
	readonly displayName: string;
	readonly sourceId?: number;
	readonly key?: string;
	readonly origins: readonly QueryColumnOrigin[];
}

export interface QueryNarrowing {
	readonly evidence: readonly QueryExpression[];
	readonly excluded: readonly MetadataTypeAlternative[];
	readonly contradictory: boolean;
}

export interface QueryExplicitCast {
	readonly expression: Extract<QueryExpression, { kind: 'cast' }>;
	readonly type: MetadataValueType;
}

export interface QueryExpressionBinding extends QueryValueBasis {
	readonly scope?: QueryBranch;
	readonly section: QueryNameSection;
	readonly type: MetadataValueType;
	readonly allowedType: MetadataValueType;
	readonly narrowing: QueryNarrowing;
	readonly incomplete?: MetadataIncomplete;
	readonly explicitCast?: QueryExplicitCast;
}

export interface QueryMemberAccess {
	readonly expression: QueryExpression;
	readonly range: RangeDto;
	readonly name: QueryIdentifier;
	readonly scope?: QueryBranch;
	readonly section: QueryNameSection;
	readonly basis: QueryValueBasis;
	readonly potentialType: MetadataValueType;
	readonly allowedType: MetadataValueType;
	readonly potentialCoverage: MetadataMemberResolution;
	readonly coverage: MetadataMemberResolution;
	readonly type: MetadataValueType;
	readonly narrowing: QueryNarrowing;
	readonly explicitCast?: QueryExplicitCast;
}

export interface QuerySelectFact {
	readonly select: QuerySelect;
	readonly columns: QueryColumns;
}
