import type { FormContentModel } from '../analysis/forms/formModel';
import type { FileVersion } from './inputs';
import type * as vscode from 'vscode';
import type { MetadataDeclaredType, MetadataTypeDescription } from '../analysis/metadata/valueTypes';
import type { RoleRightsSnapshot } from '../core/metadata/roleRights';
import type { CommonModuleFlags } from '../analysis/bsl/types';
import type { QueryTableField, QueryTableSchema } from '../analysis/sdbl/queryTableSchema';
import type {
	CodeStyleError, ConfigurationProperties, MetadataObjectRef, ProjectRef, SourceKind, TargetDescriptor,
	TargetSnapshot,
} from './targets';
import type {
	MetadataApi, MetadataDirection, MetadataMembersReadResult, MetadataMembersSelection, MetadataObjectListResult,
	MetadataPropertiesReadResult, MetadataStorageReadResult, MetadataPropertiesRequestSelection, MetadataRelationsReadResult, MetadataResolvedTypeResult,
	MetadataTypeAddress,
} from './metadata';

export interface SourceInventory {
	readonly targets: readonly TargetDescriptor[];
	/** Confirmed unsupported roots, as distinct from temporary enumeration failures. */
	readonly unsupportedSourceKeys?: readonly string[];
	readonly complete: boolean;
	readonly revision: string;
	readonly errors: readonly CodeStyleError[];
}
export type SourceInventoryBatches = AsyncGenerator<readonly TargetDescriptor[], SourceInventory, void>;
export interface SourceSelection {
	readonly resolved?: ReadonlyMap<string, import('../sources/project/projectSource').ResolvedSourcePath>;
	readonly files?: readonly string[];
	readonly targetKeys?: readonly string[];
	readonly sourceKeys?: readonly string[];
	readonly changes?: ReturnType<import('../core/checkScope').ChangedTargets['metadataChanges']>;
	readonly allowsTarget?: (target: TargetDescriptor) => boolean;
}
export interface WorkerBslReadPlan {
	readonly kind: 'bsl-file';
	readonly fsPath: string;
}

export interface MetadataMemberConsumer {
	readonly metadataTarget: object;
}

export interface MetadataRelationsConsumer {
	documentVersions?(snapshot: object): FileVersion;
}

export interface QueryGroup {
	readonly typed: boolean;
	readonly assertCurrent: (token: vscode.CancellationToken) => void;
	readonly tables: readonly QueryTableSchema[];
	readonly withTypes: (types: FileVersion, token: vscode.CancellationToken,
		definitions?: readonly NonNullable<MetadataDeclaredType['definition']>[]) => Promise<{
		readonly tables?: readonly QueryTableSchema[];
		readonly reusable: boolean;
	}>;
}

export interface QueryGroups {
	withTypes?: QueryGroup['withTypes'];
	readonly types?: FileVersion;
	peek(key: string): Promise<QueryGroup | undefined>;
	seedIfAbsent(key: string, group: QueryGroup): void;
}

export type EarlyFormRead = {
	readonly descriptorVersion: string | null;
	readonly holdPhysicalRead: (read: Promise<unknown>) => void;
	readonly bindVersionCheck: (check: () => Promise<(() => void) | undefined>) => void;
};

export interface SourceProvider {
	readonly kind: SourceKind;
	readCommonModuleFlags?(project: ProjectRef, target: TargetDescriptor, name: string, uri: string,
		fileVersion: FileVersion, token: vscode.CancellationToken): Promise<CommonModuleFlags | undefined>;
	enumerate(project: ProjectRef, selection: SourceSelection, token: vscode.CancellationToken): Promise<SourceInventory>;
	enumerateBatches?(project: ProjectRef, selection: SourceSelection, token: vscode.CancellationToken): SourceInventoryBatches;
	read(project: ProjectRef, target: TargetDescriptor, token: vscode.CancellationToken): Promise<TargetSnapshot>;
	readFormIdentities?(project:ProjectRef,target:TargetDescriptor,names:readonly string[],version:FileVersion,token:vscode.CancellationToken,consumer?:object):Promise<ReadonlyMap<string,'present'|'absent'|'unknown'>>;
	readBslFormContext?(project: ProjectRef, target: TargetDescriptor, fileVersion: FileVersion, token: vscode.CancellationToken):
		Promise<((selection: import('./form').FormSelection, dynamic: boolean) => Promise<import('./form').FormPartsReply>) | undefined>;
	hasCachedFormModel?(project: ProjectRef, target: TargetDescriptor): boolean;
	readFormModel?(project: ProjectRef, target: TargetDescriptor, token: vscode.CancellationToken,
		early?: EarlyFormRead): Promise<FormContentModel>;
	prepareWorkerBslRead?(project: ProjectRef, target: TargetDescriptor): WorkerBslReadPlan | undefined;
	readConfiguration?(project: ProjectRef, target: TargetDescriptor, token: vscode.CancellationToken): Promise<ConfigurationProperties>;
	readMetadataOwner?(project: ProjectRef, target: TargetDescriptor, fileVersion: FileVersion,
		token: vscode.CancellationToken, consumer?: object): ReturnType<MetadataApi['owner']>;
	readMetadataMembers?(project: ProjectRef, target: TargetDescriptor, object: MetadataObjectRef, section: string | undefined,
		fileVersion: FileVersion, token: vscode.CancellationToken, consumer?: MetadataMemberConsumer,
		selection?: MetadataMembersSelection): Promise<MetadataMembersReadResult>;
	resolveMetadataType?(project: ProjectRef, target: TargetDescriptor, description: MetadataTypeDescription | MetadataTypeAddress, fileVersion: FileVersion,
		token: vscode.CancellationToken, consumer?: object): Promise<MetadataResolvedTypeResult>;
	listMetadata?(project: ProjectRef, target: TargetDescriptor, kind: string,
		fileVersion: FileVersion, token: vscode.CancellationToken, view?: 'composed'): Promise<MetadataObjectListResult>;
	resolveRole?(project: ProjectRef, target: TargetDescriptor, ref: MetadataObjectRef,
		fileVersion: FileVersion, token: vscode.CancellationToken): Promise<TargetDescriptor | undefined>;
	readRoleRights?(project: ProjectRef, target: TargetDescriptor,
		fileVersion: FileVersion, token: vscode.CancellationToken, rights?: { uri: string; version: string }): Promise<RoleRightsSnapshot>;
	readMetadataProperties?(project: ProjectRef, target: TargetDescriptor, object: MetadataObjectRef,
		fileVersion: FileVersion, token: vscode.CancellationToken, consumer?: object,
		selection?: MetadataPropertiesRequestSelection): Promise<MetadataPropertiesReadResult | MetadataStorageReadResult>;
	readMetadataRelations?(project: ProjectRef, target: TargetDescriptor, object: MetadataObjectRef, relationKind: 'documentPostingRegisters',
		direction: MetadataDirection, fileVersion: FileVersion, token: vscode.CancellationToken,
		consumer?: MetadataRelationsConsumer): Promise<MetadataRelationsReadResult>;
	readQueryTable?(project: ProjectRef, target: TargetDescriptor, name: readonly string[],
		fileVersion: FileVersion, token: vscode.CancellationToken, consumer?: object & { queryGroups?: QueryGroups }): Promise<QueryTableSchema | undefined>;
	readQueryFieldType?(project: ProjectRef, target: TargetDescriptor, table: QueryTableSchema, field: QueryTableField,
		fileVersion: FileVersion, token: vscode.CancellationToken, consumer?: object, withTypes?: QueryGroup['withTypes']): Promise<MetadataResolvedTypeResult>;
}
