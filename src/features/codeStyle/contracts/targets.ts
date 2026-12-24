import type { ProjectLayout, SourceFormat } from '../../../shared/projectLayout';

export const SOURCE_KINDS = ['bsl', 'metadata', 'form', 'query', 'rights'] as const;
export type SourceKind = typeof SOURCE_KINDS[number];

export interface CodeStyleError {
	readonly code: string;
	readonly message: string;
	readonly projectKey?: string;
	readonly sourceKey?: string;
	readonly targetKey?: string;
	readonly ruleId?: string;
	readonly sourceKind?: SourceKind;
	readonly repositoryKey?: string;
	readonly repositoryRoot?: string;
	readonly path?: string;
}

export interface ProjectRef {
	readonly key: string;
	readonly root: string;
	readonly layout: ProjectLayout;
	readonly candidate: boolean;
	/** Deeper registered projects/candidates belong to their own lifecycle. */
	readonly excludedRoots: readonly string[];
}

export interface SourceRef {
	readonly projectKey: string;
	readonly key: string;
	readonly root: string;
	readonly kind: 'configuration' | 'extension' | 'processor' | 'report';
	readonly format: SourceFormat;
	readonly entry: string;
}

/** Only inexpensive facts belong here; detailed properties remain lazy. */
export interface TargetDescriptor {
	readonly projectKey: string;
	readonly sourceKey: string;
	readonly targetKey: string;
	readonly sourceKind: SourceKind;
	readonly uri: string;
	readonly sourceRoot: string;
	readonly sourceVersion?: string;
	readonly format: SourceFormat;
	readonly objectType?: string;
	readonly objectBelonging?: string;
	readonly name?: string;
	readonly isSourceRoot?: boolean;
	readonly form?: {
		readonly descriptorUri: string;
		readonly moduleUri: string;
		readonly ownerUri?: string;
		readonly ownerFullName?: string;
		readonly own: boolean;
	};
	readonly metadata?: {
		readonly configurationFile: string;
		readonly objectFile: string;
		readonly schemaVersion?: string;
		readonly schemaSupported?: boolean;
		/** Persisted revisions observed by the tree reader, before any rule sees this descriptor. */
		readonly targetVersion?: string;
		readonly configurationVersion?: string;
	};
}

export interface TargetSnapshot {
	readonly kind: SourceKind;
	readonly uri: string;
	readonly version: string;
	readonly text?: string;
	readonly dto?: MetadataProperties;
}
export type MetadataProperties = Readonly<Record<string, unknown>> & {
	readonly catalog?: Readonly<Record<string, unknown>> & {
		readonly codeLength?: string | number;
		readonly codeType?: 'STRING' | 'NUMBER';
		readonly descriptionLength?: string | number;
		readonly hierarchical?: boolean;
		readonly hierarchyType?: 'HIERARCHY_FOLDERS_AND_ITEMS' | 'HIERARCHY_OF_ITEMS';
		readonly limitLevelCount?: boolean;
		readonly levelCount?: string | number;
		readonly foldersOnTop?: boolean;
	};
	readonly document?: Readonly<Record<string, unknown>> & {
		readonly numberLength?: string | number;
		readonly numberType?: 'STRING' | 'NUMBER';
		readonly posting?: 'ALLOW' | 'DENY';
		readonly postInPrivilegedMode?: boolean;
		readonly unpostInPrivilegedMode?: boolean;
		readonly registerRecords?: readonly string[];
	};
	readonly register?: Readonly<Record<string, unknown>> & {
		readonly writeMode?: 'INDEPENDENT' | 'RECORDER_SUBORDINATE';
		readonly informationRegisterPeriodicity?: 'NONPERIODICAL' | 'RECORDER_POSITION' | 'SECOND' | 'DAY' | 'MONTH' | 'QUARTER' | 'YEAR';
	};
	readonly commonModule?: Readonly<Record<string, unknown>> & {
		readonly clientManagedApplication?: boolean;
		readonly clientOrdinaryApplication?: boolean;
		readonly server?: boolean;
		readonly serverCall?: boolean;
		readonly externalConnection?: boolean;
		readonly global?: boolean;
		readonly privileged?: boolean;
		readonly returnValuesReuse?: 'DONT_USE' | 'DURING_REQUEST' | 'DURING_SESSION';
	};
	readonly scalars?: Readonly<Record<string, string | boolean | number>>;
} & (
	{ readonly name: string; readonly version: string } |
	{ readonly kind: string; readonly internalName: string }
);

export interface MetadataProvenance {
	readonly matchedByName?: readonly string[];
	readonly scope: 'sources' | 'local';
	readonly sources: readonly MetadataObjectIdentity[];
	readonly issues: readonly string[];
}
export interface MetadataObjectIdentity {
	readonly view?: 'local';
	readonly provenance?: MetadataProvenance;
	readonly sourceKey: string;
	readonly targetKey: string;
	readonly kind: string;
	readonly name: string;
	readonly fullName: string;
	readonly displayName: string;
	readonly uri: string;
}
export type MetadataObjectRef = string | Pick<MetadataObjectIdentity, 'sourceKey' | 'targetKey' | 'view'>;

export interface DependencySnapshot {
	readonly uri: string;
	readonly version: string;
	readonly text: string;
}
export interface ConfigurationProperties {
	readonly usePurposes: readonly string[];
	readonly compatibilityMode?: string;
	readonly scriptVariant?: string;
}
