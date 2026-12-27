import type {
	MetadataIncomplete, MetadataMember, MetadataMemberResolution, MetadataResult, MetadataSelectedMember,
	MetadataTypeDescription, MetadataTypedAlternative, MetadataValueType,
} from '../analysis/metadata/valueTypes';
export type {
	MetadataAlternativeKind, MetadataDeclarationKind, MetadataDeclaredType, MetadataIncomplete, MetadataMember,
	MetadataMemberAlternative, MetadataMemberKind, MetadataMemberResolution, MetadataMemberState,
	MetadataTypeAlternative, MetadataTypeDeclaration, MetadataTypeDescription, MetadataTypeQualifiers, MetadataValueType,
} from '../analysis/metadata/valueTypes';
import type { RoleRightsReadResult } from '../core/metadata/roleRights';
import type { MetadataObjectIdentity, MetadataObjectRef, MetadataProperties, MetadataProvenance } from './targets';

export type MetadataRepresentation = 'reference' | 'object';
export interface MetadataTypeAddress {
	readonly object: MetadataObjectRef | { readonly kind: string; readonly name: string };
	readonly representation: MetadataRepresentation;
}
export interface MetadataAlternativeSelection {
	readonly alternative: string;
	readonly representation?: MetadataRepresentation;
}
export type MetadataMembersSelection = { readonly select: 'names' } |
	{ readonly select: 'presence' | 'types'; readonly names: readonly string[] };
export interface MetadataPropertiesSelection { readonly select: readonly import('../core/metadata/metadataPropertySelection').MetadataPropertyPath[] }
export type MetadataStorageSelection = {
	readonly dimensions?: {
		readonly names: readonly string[];
		readonly fields: readonly ('position' | 'indexing' | 'master')[];
	};
	readonly register?: readonly ('writeMode' | 'informationRegisterPeriodicity' | 'registerType')[];
	readonly additionalIndexes?: { readonly leadingFields?: readonly string[] };
};
export interface MetadataDimensionStorage {
	readonly name: string;
	readonly position?: number;
	readonly indexing?: 'DONT_INDEX' | 'INDEX' | 'INDEX_WITH_ADDITIONAL_ORDER';
	readonly master?: boolean;
}
export interface MetadataIndexDeclaration {
	readonly name: string;
	readonly table: string;
	readonly indexedFields: readonly string[];
	readonly additionalFields: readonly string[];
}
export interface MetadataStorageProperties {
	readonly kind: 'AccumulationRegister' | 'InformationRegister';
	readonly internalName: string;
	readonly dimensions?: readonly MetadataDimensionStorage[];
	readonly register?: {
		readonly writeMode?: 'INDEPENDENT' | 'RECORDER_SUBORDINATE';
		readonly informationRegisterPeriodicity?: 'NONPERIODICAL' | 'RECORDER_POSITION' | 'SECOND' | 'DAY' | 'MONTH' | 'QUARTER' | 'YEAR';
		readonly registerType?: string;
	};
	readonly additionalIndexes?: {
		readonly declarations: readonly MetadataIndexDeclaration[];
		readonly complete: boolean;
	};
}
export type MetadataPropertiesRequestSelection = MetadataPropertiesSelection | { readonly storageStructure: MetadataStorageSelection };
export type MetadataDirection = 'incoming' | 'outgoing';
type MetadataSkipped = { readonly status: 'skipped'; readonly reason: string };
export type MetadataObjectListResult = MetadataSkipped |
	{ readonly status: 'ready'; readonly objects: readonly MetadataObjectIdentity[]; readonly complete: true } |
	{ readonly status: 'ready'; readonly objects: readonly MetadataObjectIdentity[]; readonly complete: false;
		readonly incomplete: { readonly key: string; readonly reason: string } };

export type MetadataResolvedMemberResult = MetadataResult<{ readonly member: MetadataMemberResolution }>;

export interface MetadataApi {
	list(kind: string, options?: { readonly view: 'composed' }): Promise<MetadataObjectListResult>;
	owner(): Promise<MetadataResult<{ readonly object: MetadataObjectIdentity; readonly moduleKind?: string }>>;
	members(objectOrType: MetadataObjectRef | MetadataValueType): Promise<MetadataMembersResult>;
	members(objectOrType: MetadataObjectRef | MetadataValueType, selection: { readonly select: 'names' }): Promise<MetadataNamesResult>;
	members(objectOrType: MetadataObjectRef | MetadataValueType,
		selection: { readonly select: 'presence'; readonly names: readonly string[] }): Promise<MetadataPresenceResult>;
	members(objectOrType: MetadataObjectRef | MetadataValueType,
		selection: { readonly select: 'types'; readonly names: readonly string[] }): Promise<MetadataSelectedTypesResult>;
	resolveType(description: MetadataTypeDescription | MetadataTypeAddress | MetadataValueType): Promise<MetadataResolvedTypeResult>;
	resolveType(type: MetadataValueType, selection: MetadataAlternativeSelection): Promise<MetadataResolvedTypeResult>;
	resolveMember(type: MetadataValueType, name: string): Promise<MetadataResolvedMemberResult>;
	/** При undefined пакет не начат. Вызывающий код сам решает, запрашивать ли поля отдельно. */
	resolveMembers?(items: readonly { readonly type: MetadataValueType; readonly name: string }[]):
		readonly Promise<MetadataResolvedMemberResult>[] | undefined;
	properties(object: MetadataObjectRef, selection?: MetadataPropertiesSelection): Promise<MetadataPropertiesReadResult>;
	storageStructure(object: MetadataObjectRef, selection: MetadataStorageSelection): Promise<MetadataStorageReadResult>;
	relations(object: MetadataObjectRef, relationKind: 'documentPostingRegisters',
		direction: MetadataDirection): Promise<MetadataRelationsReadResult>;
	readonly supportsRoleRightsObjectKinds?: true;
	roleRights(): Promise<RoleRightsReadResult>;
	roleRights(selection: import('../core/metadata/roleRights').RoleRightsSelection): Promise<RoleRightsReadResult>;
	roleRights(role: MetadataObjectRef): Promise<RoleRightsReadResult>;
	roleRights(role: MetadataObjectRef, selection: import('../core/metadata/roleRights').RoleRightsSelection): Promise<RoleRightsReadResult>;
}

type MetadataReady = {
	readonly provenance?: MetadataProvenance;
	readonly status: 'ready';
	readonly object: MetadataObjectIdentity;
	readonly complete: boolean;
	readonly incomplete?: { readonly key: string; readonly reason: string };
};
export type MetadataRelationsReadResult = MetadataSkipped | (MetadataReady & { readonly objects: readonly MetadataObjectIdentity[] });
export type MetadataStorageReadResult = MetadataSkipped | (MetadataReady & { readonly properties?: MetadataStorageProperties });
export type MetadataPropertiesReadResult = MetadataSkipped | (MetadataReady & { readonly properties?: MetadataProperties;
	readonly propertyOrigins?: Readonly<Record<string, MetadataObjectIdentity>> });
export type MetadataMembersResult = MetadataResult<{ readonly members: readonly MetadataMember[];
	readonly coverage?: readonly MetadataMemberResolution[];
	readonly unresolvedNames?: readonly { readonly name: string; readonly incomplete: MetadataIncomplete }[];
	readonly absenceComplete?: true }>;
export type MetadataNamesResult = MetadataResult<{ readonly select: 'names'; readonly names: readonly string[] }>;
export type MetadataPresenceResult = MetadataResult<{ readonly select: 'presence'; readonly fields: readonly MetadataSelectedMember[] }>;
export type MetadataSelectedTypesResult = MetadataResult<{ readonly select: 'types'; readonly fields: readonly MetadataSelectedMember<MetadataTypedAlternative>[] }>;
export type MetadataMembersReadResult = MetadataMembersResult | MetadataNamesResult | MetadataPresenceResult | MetadataSelectedTypesResult;
export type MetadataResolvedTypeResult = MetadataResult<{ readonly type: MetadataValueType }>;
