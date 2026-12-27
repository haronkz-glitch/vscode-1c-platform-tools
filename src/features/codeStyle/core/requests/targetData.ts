import type { FormSelection, FormPartsReply } from '../../contracts/form';
import type { RoleRightsSnapshot } from '../metadata/roleRights';
import type {
	MetadataDirection, MetadataObjectListResult, MetadataPropertiesReadResult, MetadataStorageReadResult, MetadataPropertiesRequestSelection,
	MetadataRelationsReadResult, MetadataTypeAddress, MetadataMembersSelection, MetadataApi, MetadataMembersReadResult,
	MetadataResolvedTypeResult,
} from '../../contracts/metadata';
import type {
	MetadataObjectRef, CodeStyleError, ConfigurationProperties, DependencySnapshot, ProjectRef, TargetDescriptor,
	TargetSnapshot,
} from '../../contracts/targets';
import type { EffectiveRuleSettings, RuleInput } from '../../contracts/rule';
import type { Issue, PropertyCoverage, RuleIssue } from '../../contracts/diagnostics';
import type { PairStatus } from '../types';
import type { WorkerBslReadPlan } from '../../contracts/sourceProvider';
import type { MetadataTypeDescription } from '../../analysis/metadata/valueTypes';
import type { CommonModuleFlags } from '../../analysis/bsl/types';
import type { QueryTableTypes } from './querySourceProjection';

export interface ModuleBinding {
	readonly kind: 'module';
	readonly path: string;
	readonly fingerprint: string;
}
type Revision = { readonly id: string; readonly definitionRevision: number };
export type RuleRef = Revision & ({ readonly kind: 'builtin' } | ModuleBinding);
export type RuleBinding = RuleRef | (Revision & { readonly kind: 'unbound' });

type MembersRead = { kind: 'readMetadataMembers'; object: MetadataObjectRef; section?: string; selection?: MetadataMembersSelection;
	knownNames?: true | readonly string[]; knownMembers?: readonly string[] };
type QueryTypeRead = { kind: 'readQueryType'; table: string; field: string };
export type KnownReadItem = { kind: 'readQueryTable'; name: readonly string[] } | QueryTypeRead | MembersRead;
export type KnownReadValue = QueryTableRead | MetadataMembersReadResult | MetadataResolvedTypeResult;
export type KnownBatchResult = {
	readonly kind: 'knownBatchResult';
	readonly items: readonly Resource<KnownReadValue>[];
	readonly settledOrder: readonly number[];
};

export type SourceRequest = { kind: 'readFormParts'; selection: FormSelection; dynamicContext?: true } | { kind: 'readKnownBatch'; items: readonly KnownReadItem[] } | { kind: 'readTarget' } | { kind: 'readConfiguration' } |
	{ kind: 'readCommonModuleFlags' } |
	{ kind: 'listMetadata'; objectType: string; view?: 'composed' } |
	{ kind: 'readRoleRights'; object?: MetadataObjectRef; selection?: import('../metadata/roleRights').RoleRightsSelection;
		reuseCurrentRoleComposition?: true } |
	{ kind: 'readMetadataProperties'; object: MetadataObjectRef; selection?: MetadataPropertiesRequestSelection } |
	{ kind: 'readMetadataRelations'; object: MetadataObjectRef; relationKind: 'documentPostingRegisters'; direction: MetadataDirection } |
	{ kind: 'readMetadataOwner' } |
	MembersRead |
	{ kind: 'resolveMetadataType'; description: MetadataTypeDescription | MetadataTypeAddress } |
	{ kind: 'readQueryTable'; name: readonly string[]; full?: true; typesOnly?: true } |
	QueryTypeRead |
	{ kind: 'readRelated'; uri: string } | { kind: 'resolveLocations'; uris: readonly string[]; optional?: true } |
	{ kind: 'decodeBslTarget'; bytes: Uint8Array };

export type DecodedBslTarget = { readonly kind: 'decodedBslTarget'; readonly text: string };
export type QueryTableRead = { readonly schema?: QueryTableSchema; readonly types?: QueryTableTypes };
export type RoleRightsRead = { readonly snapshot: RoleRightsSnapshot; readonly uris: readonly string[] };
export type RoleRightsResponse = RoleRightsRead | {
	readonly sameAsCurrent: true;
	readonly snapshot: Omit<Extract<RoleRightsSnapshot, { status: 'ready' }>, 'objects' | 'rightsByKind'>;
	readonly uris: readonly string[];
};
export type CommonModuleFlagsRead = { readonly flags?: CommonModuleFlags; readonly uris: readonly string[] };
export type SourceValue = FormPartsReply | KnownBatchResult | TargetSnapshot | ConfigurationProperties | DependencySnapshot | readonly [string, string][] |
	DecodedBslTarget | RoleRightsResponse | CommonModuleFlagsRead | QueryTableRead | MetadataObjectListResult | MetadataPropertiesReadResult | MetadataStorageReadResult | MetadataRelationsReadResult |
	MetadataMembersReadResult | MetadataResolvedTypeResult | Awaited<ReturnType<MetadataApi['owner']>>;
export type RequestSource = (ruleId: string, request: SourceRequest) => Promise<SourceValue>;
export type Resource<T> = { ok: true; value: T } | { ok: false; code: string; message: string };

export interface TargetData {
	readonly project: ProjectRef;
	readonly target: TargetDescriptor;
	readonly targetUri: string;
	readonly sourceVersion: string;
	readonly prefetched: {
		target?: Resource<TargetSnapshot>;
		configuration?: Resource<ConfigurationProperties>;
	};
}
export interface ExecuteTarget extends TargetData {
	readonly runId: string;
	readonly rules: readonly (RuleRef & { settings: EffectiveRuleSettings; readonly prefetchBslTarget?: true })[];
	readonly bslInput?: WorkerBslReadPlan & { readonly prefetchTarget: boolean };
}
export type WorkerBslReadReceipt =
	| { readonly state: 'unused' }
	| { readonly state: 'read'; readonly uri: string; readonly version: string }
	| { readonly state: 'failed'; readonly uri: string; readonly version: string; readonly code: string };

export interface WorkerResult {
	readonly pairs: readonly WorkerPair[];
	readonly bslRead?: WorkerBslReadReceipt;
}
export type CompactIssue = RuleIssue & Pick<Issue, 'id' | 'ruleId'>;
export interface WorkerPair<T extends CompactIssue = Issue> extends PropertyCoverage {
	readonly ruleId: string;
	readonly definitionRevision: number;
	readonly settingsRevision: string;
	readonly status: PairStatus;
	readonly issues: readonly T[];
	readonly sourceVersion: string;
	readonly usedInputs: readonly RuleInput[];
	readonly usedRoleUris?: readonly string[];
	readonly usedRelatedUris: readonly string[];
	readonly usedQueryReads?: readonly string[];
	readonly usedMetadataReads?: readonly string[];
	readonly usedCommonModuleFlags?: true;
	readonly error?: CodeStyleError;
	readonly errorStack?: string;
}
import type { QueryTableSchema } from '../../analysis/sdbl/queryTableSchema';
