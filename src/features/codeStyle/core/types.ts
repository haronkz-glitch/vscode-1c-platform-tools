import type { MetadataIncomplete, MetadataMember, MetadataMemberResolution, MetadataResult, MetadataSelectedMember, MetadataTypedAlternative,
	MetadataTypeDescription, MetadataValueType } from '../analysis/metadata/valueTypes';
import type { RoleRightsReadResult, RoleRightsSnapshot } from './roleRights';
import type * as vscode from 'vscode';
import type { BslAnalysisResult, BslModuleInfo, BslToken, CommonModuleFlags } from '../analysis/bsl/types';
import type { QueryFactsAnalysisResult, QueryMetadataAnalysisResult, QuerySemanticAnalysisResult, QuerySemanticFact } from '../analysis/sdbl/semanticTypes';
import type { QueryTableField, QueryTableSchema } from '../analysis/sdbl/queryTableSchema';
import type { QueryAnalysisResult, QueryExpression } from '../analysis/sdbl/types';
import type { SourceFormat, ProjectLayout, ProjectLayoutFailure } from '../../../shared/projectLayout';

export const RULE_AREAS = ['bsl', 'metadata', 'forms', 'queries', 'rights'] as const;
export type RuleArea = typeof RULE_AREAS[number];
export const RULE_CATEGORIES = ['style', 'metadata', 'performance', 'security', 'reliability', 'compatibility'] as const;
export type RuleCategory = typeof RULE_CATEGORIES[number];
export const SOURCE_KINDS = ['bsl', 'metadata', 'form', 'query', 'rights'] as const;
export type SourceKind = typeof SOURCE_KINDS[number];
export const SEVERITIES = ['error', 'warning', 'information', 'hint'] as const;
export type Severity = typeof SEVERITIES[number];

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
	readonly layoutFailures?: readonly ProjectLayoutFailure[];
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
export interface MetadataPropertiesSelection { readonly select: readonly import('./metadataPropertySelection').MetadataPropertyPath[] }
export type MetadataDirection = 'incoming' | 'outgoing';
type MetadataSkipped = { readonly status: 'skipped'; readonly reason: string };
export type MetadataObjectListResult = MetadataSkipped |
	{ readonly status: 'ready'; readonly objects: readonly MetadataObjectIdentity[]; readonly complete: true } |
	{ readonly status: 'ready'; readonly objects: readonly MetadataObjectIdentity[]; readonly complete: false;
		readonly incomplete: { readonly key: string; readonly reason: string } };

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
	resolveMember(type: MetadataValueType, name: string): Promise<MetadataResult<{ readonly member: MetadataMemberResolution }>>;
	properties(object: MetadataObjectRef, selection?: MetadataPropertiesSelection): Promise<MetadataPropertiesReadResult>;
	relations(object: MetadataObjectRef, relationKind: 'documentPostingRegisters',
		direction: MetadataDirection): Promise<MetadataRelationsReadResult>;
	roleRights(): Promise<RoleRightsReadResult>;
	roleRights(selection: import('./roleRights').RoleRightsSelection): Promise<RoleRightsReadResult>;
	roleRights(role: MetadataObjectRef): Promise<RoleRightsReadResult>;
	roleRights(role: MetadataObjectRef, selection: import('./roleRights').RoleRightsSelection): Promise<RoleRightsReadResult>;
}

type MetadataReady = {
	readonly provenance?: MetadataProvenance;
	readonly status: 'ready';
	readonly object: MetadataObjectIdentity;
	readonly complete: boolean;
	readonly incomplete?: { readonly key: string; readonly reason: string };
};
export type MetadataRelationsReadResult = MetadataSkipped | (MetadataReady & { readonly objects: readonly MetadataObjectIdentity[] });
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
export interface DependencySnapshot {
	readonly uri: string;
	readonly version: string;
	readonly text: string;
}
export interface ConfigurationProperties {
	readonly usePurposes: readonly string[];
	readonly scriptVariant?: string;
}
export interface SourceInventory {
	readonly targets: readonly TargetDescriptor[];
	/** Confirmed unsupported roots, as distinct from temporary enumeration failures. */
	readonly unsupportedSourceKeys?: readonly string[];
	readonly complete: boolean;
	readonly revision: string;
	readonly errors: readonly CodeStyleError[];
}
export interface SourceSelection {
	readonly files?: readonly string[];
	readonly targetKeys?: readonly string[];
	readonly sourceKeys?: readonly string[];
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
	documentVersions?(snapshot: object): (uri: string) => Promise<string>;
}

export interface SourceProvider {
	readonly kind: SourceKind;
	readCommonModuleFlags?(project: ProjectRef, target: TargetDescriptor, name: string, uri: string,
		fileVersion: (uri: string) => Promise<string>, token: vscode.CancellationToken): Promise<CommonModuleFlags | undefined>;
	enumerate(project: ProjectRef, selection: SourceSelection, token: vscode.CancellationToken): Promise<SourceInventory>;
	read(project: ProjectRef, target: TargetDescriptor, token: vscode.CancellationToken): Promise<TargetSnapshot>;
	prepareWorkerBslRead?(project: ProjectRef, target: TargetDescriptor): WorkerBslReadPlan | undefined;
	readConfiguration?(project: ProjectRef, target: TargetDescriptor, token: vscode.CancellationToken): Promise<ConfigurationProperties>;
	readMetadataOwner?(project: ProjectRef, target: TargetDescriptor, fileVersion: (uri: string) => Promise<string>,
		token: vscode.CancellationToken, consumer?: object): ReturnType<MetadataApi['owner']>;
	readMetadataMembers?(project: ProjectRef, target: TargetDescriptor, object: MetadataObjectRef, section: string | undefined,
		fileVersion: (uri: string) => Promise<string>, token: vscode.CancellationToken, consumer?: MetadataMemberConsumer,
		selection?: MetadataMembersSelection): Promise<MetadataMembersReadResult>;
	resolveMetadataType?(project: ProjectRef, target: TargetDescriptor, description: MetadataTypeDescription | MetadataTypeAddress, fileVersion: (uri: string) => Promise<string>,
		token: vscode.CancellationToken, consumer?: object): Promise<MetadataResolvedTypeResult>;
	listMetadata?(project: ProjectRef, target: TargetDescriptor, kind: string,
		fileVersion: (uri: string) => Promise<string>, token: vscode.CancellationToken, view?: 'composed'): Promise<MetadataObjectListResult>;
	resolveRole?(project: ProjectRef, target: TargetDescriptor, ref: MetadataObjectRef,
		fileVersion: (uri: string) => Promise<string>, token: vscode.CancellationToken): Promise<TargetDescriptor | undefined>;
	readRoleRights?(project: ProjectRef, target: TargetDescriptor,
		fileVersion: (uri: string) => Promise<string>, token: vscode.CancellationToken): Promise<RoleRightsSnapshot>;
	readMetadataProperties?(project: ProjectRef, target: TargetDescriptor, object: MetadataObjectRef,
		fileVersion: (uri: string) => Promise<string>, token: vscode.CancellationToken, consumer?: object,
		selection?: MetadataPropertiesSelection): Promise<MetadataPropertiesReadResult>;
	readMetadataRelations?(project: ProjectRef, target: TargetDescriptor, object: MetadataObjectRef, relationKind: 'documentPostingRegisters',
		direction: MetadataDirection, fileVersion: (uri: string) => Promise<string>, token: vscode.CancellationToken,
		consumer?: MetadataRelationsConsumer): Promise<MetadataRelationsReadResult>;
	readQueryTable?(project: ProjectRef, target: TargetDescriptor, name: readonly string[],
		fileVersion: (uri: string) => Promise<string>, token: vscode.CancellationToken, consumer?: object): Promise<QueryTableSchema | undefined>;
	readQueryFieldType?(project: ProjectRef, target: TargetDescriptor, table: QueryTableSchema, field: QueryTableField,
		fileVersion: (uri: string) => Promise<string>, token: vscode.CancellationToken, consumer?: object): Promise<MetadataResolvedTypeResult>;
}

export interface PositionDto { readonly line: number; readonly character: number }
export interface RangeDto { readonly start: PositionDto; readonly end: PositionDto }
export interface IssueLocation { readonly uri: string; readonly range: RangeDto }
export interface FixAvailability {
	readonly kind: string;
	readonly description?: string;
}
export interface RuleIssue {
	readonly message: string;
	readonly location: IssueLocation;
	readonly anchor?: string;
	readonly relatedLocations?: readonly IssueLocation[];
	readonly fix?: FixAvailability;
	readonly profileId?: string;
	readonly profileLabel?: string;
	readonly propertyDifferences?: readonly PropertyDifference[];
	readonly propertyFindings?: readonly PropertyFinding[];
}
export interface PropertyFinding {
	readonly propertyKey: string;
	readonly message: string;
}
export interface PropertyDifference extends PropertyFinding {
	readonly actual: boolean | string;
	readonly expected: boolean | string;
}
export interface UncheckedReason {
	readonly code: string;
	readonly reason: string;
	readonly propertyKeys?: readonly string[];
}
export interface PropertyCoverage {
	readonly checkedPropertyKeys?: readonly string[];
	readonly unverifiedPropertyKeys?: readonly string[];
	readonly unchecked?: readonly UncheckedReason[];
}
export type RuleCheckResult = readonly RuleIssue[] | (PropertyCoverage & { readonly issues: readonly RuleIssue[] })
	| { readonly status: 'skipped' };
export interface Issue extends RuleIssue {
	readonly id: string;
	readonly ruleId: string;
	readonly area: RuleArea;
	readonly category: RuleCategory;
	readonly severity: Severity;
	readonly projectKey: string;
	readonly sourceKey: string;
	readonly targetKey: string;
	readonly sourceKind: SourceKind;
	readonly sourceVersion: string;
}
export interface RuleOptionDefinition {
	readonly type: 'boolean' | 'string' | 'number' | 'enum';
	readonly default: string | boolean | number;
	readonly title?: string;
	readonly description?: string;
	readonly choices?: readonly string[];
	readonly min?: number;
	readonly max?: number;
	readonly integer?: boolean;
}
export interface EffectiveRuleSettings {
	readonly configuredEnabled: boolean;
	readonly enabled: boolean;
	readonly area: RuleArea;
	readonly category: RuleCategory;
	readonly severity: Severity;
	readonly options: Readonly<Record<string, string | number | boolean>>;
	readonly revision: string;
}
export interface ProjectSettings {
	readonly projectKey: string;
	readonly enabled: boolean;
	readonly scanOnSave: boolean;
	readonly maxConcurrency: number;
	readonly categories: Readonly<Record<RuleCategory, boolean>>;
	readonly rules: Readonly<Record<string, EffectiveRuleSettings>>;
}

export interface ProjectSettingsState {
	readonly checkMode?: CheckMode;
	readonly checkModeError?: string;
	readonly settings?: ProjectSettings;
	readonly error?: string;
	readonly ruleErrors?: Readonly<Record<string, string>>;
	readonly disabledSources?: readonly string[];
	readonly sourceError?: string;
}
export interface RepositoryGitState {
	readonly repositoryKey: string;
	readonly repositoryRoot: string;
	readonly sourceKeys: readonly string[];
	readonly state: 'checking' | 'available' | 'error';
	readonly branch?: string;
	readonly head?: string;
	readonly reason?: string;
}
export interface SourceGitState {
	readonly sourceKey: string;
	readonly state: 'checking' | 'available' | 'none' | 'error';
	readonly repositoryKeys: readonly string[];
	readonly errors: readonly CodeStyleError[];
}
export interface ProjectGitSnapshot {
	readonly repositories: readonly RepositoryGitState[];
	readonly sources: readonly SourceGitState[];
	readonly errors: readonly CodeStyleError[];
}
export interface CheckModeState extends ProjectGitSnapshot {
	readonly projectKey: string;
	readonly mode?: CheckMode;
	readonly modeError?: string;
	readonly gitState: 'checking' | 'available' | 'unavailable' | 'error' | 'partial';
	readonly reason?: string;
	readonly clean?: boolean;
	readonly changedTargetsState?: 'empty' | 'nonempty';
}
export interface SourceSettingsEntry extends Omit<SourceRef, 'key'> {
	readonly sourceKey: string;
	readonly name: string;
	readonly primary: boolean;
	readonly enabled: boolean;
	readonly git?: SourceGitState;
}
export interface SourceSettingsState {
	readonly projectKey: string;
	readonly sources: readonly SourceSettingsEntry[];
	readonly repositories?: readonly RepositoryGitState[];
}
export interface SourceSettingsChange {
	readonly sourceKey: string;
	readonly enabled: boolean;
}
export interface RuleSettingsPatch {
	readonly options?: Readonly<Record<string, string | number | boolean>>;
	readonly enabled?: boolean;
	readonly severity?: Severity;
	readonly area?: RuleArea;
	readonly category?: RuleCategory;
}
export interface RuleSettingsChange {
	readonly ruleId: string;
	readonly patch: RuleSettingsPatch;
}

export interface RuleContext {
	readonly project: ProjectRef;
	readonly target: TargetDescriptor;
	readonly settings: EffectiveRuleSettings;
	readonly cancellation: vscode.CancellationToken;
	/** Version of the persisted target snapshot, available even without detailed read(). */
	readonly sourceVersion: string;
	checkCancellation(): void;
	read(): Promise<TargetSnapshot>;
	analyzeBsl(): Promise<BslAnalysisResult>;
	moduleInfo(): BslModuleInfo;
	readCommonModuleFlags(): Promise<CommonModuleFlags | undefined>;
	createBranchTracker(all: number, resolveFlag: (lowerName: string) => readonly [number, number] | undefined): (directive: BslToken) => number;
	analyzeQueries(): Promise<QueryAnalysisResult>;
	analyzeQuerySemantics(): Promise<QuerySemanticAnalysisResult>;
	analyzeQuerySemantics(options: { readonly metadata: true }): Promise<QueryMetadataAnalysisResult>;
	analyzeQuerySemantics<F extends QuerySemanticFact>(options: { readonly facts: readonly F[] }): Promise<QueryFactsAnalysisResult<F>>;
	unwrapQueryGroups<T extends QueryExpression | null | undefined>(expression: T): T extends null | undefined ? T : QueryExpression;
	readonly metadata: Readonly<MetadataApi>;
	readConfiguration(): Promise<ConfigurationProperties>;
	/** Only existing files belonging to the same project may be requested. */
	readRelated(uri: string): Promise<DependencySnapshot>;
	/** Returns undefined when the file is absent at the start of reading. */
	readRelated(uri: string, options: { readonly optional: true }): Promise<DependencySnapshot | undefined>;
}
export interface RuleReference {
	readonly title: string;
	readonly url: string;
	readonly points?: readonly string[];
}
export type RuleInput = 'target' | 'configuration';
export const RULE_CONTEXT_METHODS = [
	'read', 'readConfiguration', 'readRelated', 'analyzeBsl', 'analyzeQueries', 'analyzeQuerySemantics',
	'metadata.list', 'metadata.properties', 'metadata.relations', 'metadata.owner', 'metadata.members', 'metadata.resolveType', 'metadata.resolveMember',
	'metadata.roleRights', 'checkCancellation', 'moduleInfo', 'readCommonModuleFlags', 'createBranchTracker', 'unwrapQueryGroups',
] as const satisfies readonly (Exclude<keyof RuleContext, 'metadata'> | `metadata.${keyof MetadataApi}`)[];
export type RuleContextMethod = typeof RULE_CONTEXT_METHODS[number];
export interface RuleDefinition {
	readonly apiVersion: 2;
	readonly version: string;
	readonly minPlatformToolsVersion: string;
	readonly requires: readonly RuleContextMethod[];
	readonly platformVersion?: string;
	readonly execution?: 'worker' | 'host';
	readonly prefetch?: readonly RuleInput[];
	readonly id: string;
	readonly title: string;
	readonly description: string;
	readonly documentation: string;
	readonly changes: string;
	readonly references?: readonly RuleReference[];
	readonly area: RuleArea;
	readonly category: RuleCategory;
	readonly defaultEnabled: boolean;
	readonly defaultSeverity: Severity;
	readonly sourceKinds: readonly SourceKind[];
	readonly options?: Readonly<Record<string, RuleOptionDefinition>>;
	/** Optional coarse filter for views that know the object kind before inventory is available. */
	readonly supportsMetadataObjectType?: (type: string) => boolean;
	readonly showSuccessBadge?: boolean;
	readonly supportsTarget?: (target: TargetDescriptor) => boolean;
	readonly check: (context: RuleContext) => RuleCheckResult | Promise<RuleCheckResult>;
	/** Declaration only: no fix execution exists in Task 1. */
	readonly fix?: (issue: Issue) => unknown;
}
export interface ScanPair { readonly ruleId: string; readonly targetKey: string }
export type CheckMode = 'all' | 'changes';
export interface ScanScope {
	readonly projectRoot: string;
	readonly mode: 'full' | 'partial';
	readonly files?: readonly string[];
	readonly targetKeys?: readonly string[];
	/** Exact (rule,target) pairs for dependency-triggered partial checks. */
	readonly pairs?: readonly ScanPair[];
	/** Restrict an inventory to recognized configuration/extension/external roots. */
	readonly sourceKeys?: readonly string[];
	readonly sourceKinds?: readonly SourceKind[];
	readonly ruleIds?: readonly string[];
}
export type RuleSummary = Pick<RuleDefinition, 'id' | 'area' | 'category' | 'sourceKinds'> & { readonly severity: Severity };
export type RuleOrigin = 'builtin' | 'user';
export type RuleDescriptor = Pick<RuleDefinition, 'id' | 'title' | 'description' | 'references' | 'area' |
	'category' | 'defaultSeverity' | 'defaultEnabled' | 'sourceKinds' | 'options'> & { readonly origin: RuleOrigin };
export type ScanStatus = 'queued' | 'running' | 'completed' | 'partial' | 'noApplicableRules' | 'cancelled' | 'stale' | 'error' | 'unsupported';
export type PairStatus = 'completed' | 'error' | 'cancelled' | 'stale' | 'unsupported' | 'skipped';
export interface PairResult {
	readonly ruleId: string;
	readonly targetKey: string;
	readonly sourceKey?: string;
	readonly status: PairStatus;
	readonly issues: number;
	readonly unchecked?: readonly UncheckedReason[];
	readonly error?: CodeStyleError;
}
export interface ScanResult {
	readonly runId: string;
	readonly projectKey: string;
	readonly requested: ScanScope;
	readonly checkMode?: CheckMode;
	readonly checkScopeRevision?: number;
	readonly inventoryTargetCount?: number;
	readonly selectedRules?: readonly RuleSummary[];
	readonly ruleRevisions?: Readonly<Record<string, string>>;
	readonly registryRevision?: number;
	readonly ruleDefinitionRevisions?: Readonly<Record<string, number>>;
	readonly ruleEpochs?: Readonly<Record<string, number>>;
	/** Per-kind inventory completeness for filtered result summaries. */
	readonly sourceCompleteness?: Partial<Record<SourceKind, boolean>>;
	/** The requested partial selectors included every relevant source kind. */
	readonly allTargetKinds?: boolean;
	readonly inventoryCurrent?: boolean;
	/** Store inventory generation captured for this run. */
	readonly inventoryEpoch?: number;
	/** Source roots confirmed for this inventory. */
	readonly inventorySources?: readonly string[];
	readonly sourceScopeRevision?: number;
	readonly sourceGenerations?: Readonly<Record<string, number>>;
	readonly actualTargets: readonly string[];
	readonly pairs: readonly PairResult[];
	readonly inventoryRevision?: string;
	readonly complete: boolean;
	readonly status: ScanStatus;
	readonly issues: number;
	readonly errors: readonly CodeStyleError[];
}
export interface IssueFilter {
	readonly projectKey?: string;
	readonly sourceKey?: string;
	readonly targetKey?: string;
	readonly uri?: string;
	readonly ruleId?: string;
	readonly area?: RuleArea;
	readonly category?: RuleCategory;
	readonly severity?: Severity;
	readonly status?: 'current' | 'stale' | 'all';
}
export interface IssueQueryResult {
	readonly issues: readonly Issue[];
	readonly scans: readonly ScanResult[];
	readonly pairStates: readonly PairState[];
	readonly errors: readonly CodeStyleError[];
	readonly complete: boolean;
}
export interface PairState extends PropertyCoverage {
	readonly projectKey: string;
	readonly ruleId: string;
	readonly targetKey: string;
	readonly sourceKey: string;
	readonly uri: string;
	readonly sourceVersion: string;
	readonly area: RuleArea;
	readonly category: RuleCategory;
	readonly severity: Severity;
	readonly status: PairStatus;
	readonly stale: boolean;
	readonly error?: CodeStyleError;
}
export type IssueGrouping = 'severity' | 'area' | 'category';
export type IssueGroupKey = Severity | RuleArea | RuleCategory;
export interface IssueTreeBranch {
	readonly grouping: IssueGrouping;
	readonly groupKey: IssueGroupKey;
	readonly ruleId: string;
}
export interface IssueTreeFileKey extends IssueTreeBranch {
	readonly projectKey: string;
	readonly uri: string;
}
export interface IssueTreeFileContext {
	readonly project: ProjectRef;
	/** Primary location spelling when it differs from the canonical file key. */
	readonly uri?: string;
	/** For a checked target on this file, with the original URI spelling. */
	readonly target?: Pick<TargetDescriptor, 'uri' | 'sourceKey' | 'sourceRoot' | 'format' | 'objectType' | 'name'>;
}
export interface IssueTreeFileSummary extends IssueTreeFileKey {
	readonly count: number;
	readonly context?: IssueTreeFileContext;
}
export interface IssueTreeSummary {
	readonly total: number;
	readonly groups: readonly {
		readonly key: IssueGroupKey;
		readonly count: number;
		readonly rules: readonly { readonly ruleId: string; readonly count: number }[];
	}[];
}
export type IssueBucketKey = Pick<Issue, 'projectKey' | 'ruleId' | 'area' | 'category' | 'severity'> & { readonly uri: string };
export interface StoreChange {
	readonly reason: 'commit' | 'invalidate' | 'remove' | 'settings';
	/** Canonical file URIs of affected targets and primary issue locations. */
	readonly uris: readonly string[];
	readonly projectKeys: readonly string[];
	readonly ruleIds: readonly string[];
	readonly issueBuckets: readonly IssueBucketKey[];
}
