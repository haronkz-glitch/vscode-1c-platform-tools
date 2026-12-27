import type { CodeStyleError, ProjectRef, SourceKind, SourceRef, TargetDescriptor } from '../contracts/targets';
import type { Issue, PropertyCoverage, RuleArea, RuleCategory, Severity, UncheckedReason } from '../contracts/diagnostics';
import type { EffectiveRuleSettings, RuleDefinition } from '../contracts/rule';

export type RuleSettingsDefinition = Pick<RuleDefinition, 'id' | 'area' | 'category' | 'defaultEnabled' | 'defaultSeverity' | 'options'>;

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
