import type { MetadataObjectIdentity } from '../../contracts/targets';

export interface MetadataIncomplete {
	readonly key: string;
	readonly reason: string;
}

export interface MetadataTypeQualifiers {
	readonly stringQualifiers?: { readonly length?: number; readonly allowedLength?: string };
	readonly numberQualifiers?: { readonly digits?: number; readonly fractionDigits?: number; readonly allowedSign?: string };
	readonly dateQualifiers?: { readonly dateFractions?: string };
}

export interface MetadataTypeDescription extends MetadataTypeQualifiers {
	readonly types?: readonly string[];
	readonly typeSets?: readonly string[];
	readonly typeIds?: readonly string[];
}

export interface MetadataTypeComposition extends MetadataTypeDescription {
	readonly source: string;
}

export type MetadataDeclarationKind =
	'broadReference' | 'reference' | 'nonReference' | 'other' | 'opaque' | 'unrecognized';

export interface MetadataDeclaredType {
	readonly name: string;
	readonly canonicalName: string;
	readonly kind: MetadataDeclarationKind;
	readonly part: 'types' | 'typeSets' | 'typeIds';
	readonly definition?: { readonly kind: 'definedType' | 'characteristic'; readonly name: string };
}

export interface MetadataTypeDeclaration extends MetadataTypeDescription {
	readonly entries: readonly MetadataDeclaredType[];
}

export type MetadataAlternativeKind = 'reference' | 'object' | 'table' | 'row' | 'primitive' | 'null' | 'undefined' | 'other';

export interface MetadataTypeAlternative {
	readonly key: string;
	readonly kind: MetadataAlternativeKind;
	readonly name: string;
	readonly queryName?: string;
	readonly qualifiers?: readonly MetadataTypeQualifiers[];
	readonly object?: MetadataObjectIdentity;
	readonly metadataKind?: string;
	readonly section?: string;
}

export interface MetadataValueType {
	readonly declaration: MetadataTypeDeclaration;
	readonly alternatives: readonly MetadataTypeAlternative[];
	readonly complete: boolean;
	readonly incomplete: readonly MetadataIncomplete[];
	readonly single: boolean;
	readonly composite: boolean;
	readonly mixed: boolean;
	readonly origins?: readonly { readonly kind: 'declaration' | 'definition' | 'relation' | 'expression'; readonly name: string }[];
}

export type MetadataMemberKind =
	'attribute' | 'commonAttribute' | 'standardAttribute' | 'dimension' | 'resource' | 'addressingAttribute' |
	'accountingFlag' | 'table' | 'tableField' | 'queryField';

export interface MetadataMember {
	readonly name: string;
	readonly aliases: readonly string[];
	readonly kind: MetadataMemberKind;
	readonly owner?: MetadataObjectIdentity;
	readonly origin: string;
	readonly originObject?: MetadataObjectIdentity;
	readonly type: MetadataValueType;
	readonly rowType?: MetadataValueType;
}

export type MetadataMemberState = 'present' | 'absent' | 'unknown' | 'not-applicable';
export interface MetadataMemberAlternative {
	readonly alternative: MetadataTypeAlternative;
	readonly state: MetadataMemberState;
	readonly member?: MetadataMember;
	readonly incomplete?: MetadataIncomplete;
}

export interface MetadataMemberResolution {
	readonly name: string;
	readonly alternatives: readonly MetadataMemberAlternative[];
	readonly present: readonly MetadataMemberAlternative[];
	readonly absent: readonly MetadataMemberAlternative[];
	readonly unknown: readonly MetadataMemberAlternative[];
	readonly notApplicable: readonly MetadataMemberAlternative[];
	readonly presenceComplete: boolean;
	readonly typeComplete: boolean;
	readonly type: MetadataValueType;
}

export interface MetadataPresenceAlternative {
	readonly alternative?: MetadataTypeAlternative;
	readonly state: MetadataMemberState;
	readonly incomplete?: MetadataIncomplete;
}

export interface MetadataSelectedMember<T extends MetadataPresenceAlternative = MetadataPresenceAlternative> {
	readonly name: string;
	readonly alternatives: readonly T[];
	readonly complete: boolean;
}

export type MetadataTypedAlternative = MetadataPresenceAlternative & { readonly member?: MetadataMember };

export type MetadataResult<T> =
	| { readonly status: 'skipped'; readonly reason: string }
	| (T & { readonly status: 'ready'; readonly complete: boolean; readonly incomplete?: MetadataIncomplete });
