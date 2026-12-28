import type { BslExportsResult, BslExportsSelection } from './bslExports';
import type { BslFlowResult, BslFlowSelection, BslMemberAccessesResult, BslMemberAccessesSelection } from './bslFlow';
import type {
	BslCallsResult, BslCallsSelection, BslCallSitesResult, BslCallSitesSelection, BslLocalCallsSelection,
	BslDirectCallsSelection, BslFlowCallsResult, BslFlowCallsSelection, BslModuleInfo, CommonModuleFlags,
} from './bslCalls';
import type {
	BslAlignmentResult, BslBlocksResult, BslBodiesResult, BslBodiesSelection, BslStatementsResult,
	BslToken, BslTokensResult, BslTokensSelection,
} from './bslLayout';
import type { BslVariablesSelection, BslVariablesResult, WordsAnalysisResult } from './bslNames';
import type { FormSelection, FormAnalysisResult } from './form';
import type * as vscode from 'vscode';
import type { SdblApi } from './query';
export type { SdblApi } from './query';
import type { ConfigurationProperties, DependencySnapshot, ProjectRef, SourceKind, TargetDescriptor, TargetSnapshot } from './targets';
import type { MetadataApi } from './metadata';
import type { Issue, RuleArea, RuleCategory, RuleCheckResult, Severity } from './diagnostics';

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

export interface BslApi {
	tokens(options?: BslTokensSelection): Promise<BslTokensResult>;
	bodies(options?: BslBodiesSelection): Promise<BslBodiesResult>;
	variables(options?: BslVariablesSelection): Promise<BslVariablesResult>;
	statements(): Promise<BslStatementsResult>;
	blocks(): Promise<BslBlocksResult>;
	alignment(): Promise<BslAlignmentResult>;
	callSites(options?: BslCallSitesSelection): Promise<BslCallSitesResult>;
	calls(selection: BslLocalCallsSelection | BslDirectCallsSelection): Promise<BslCallsResult>;
	calls(selection: BslFlowCallsSelection): Promise<BslFlowCallsResult>;
	calls(selection: BslCallsSelection): Promise<BslCallsResult | BslFlowCallsResult>;
	memberAccesses(options?: BslMemberAccessesSelection): Promise<BslMemberAccessesResult>;
	exports(selection: BslExportsSelection): Promise<BslExportsResult>;
	flow<S extends BslFlowSelection['section']>(selection: Extract<BslFlowSelection, { section: S }> & { readonly section: S }): Promise<BslFlowResult<S>>;
	flow(selection: BslFlowSelection): Promise<BslFlowResult>;
	moduleInfo(): BslModuleInfo;
	readCommonModuleFlags(): Promise<CommonModuleFlags | undefined>;
	createBranchTracker(all: number, resolveFlag: (lowerName: string) => readonly [yes: number, no: number] | undefined):
		(directive: BslToken) => number;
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
	analyzeForm(selection?: FormSelection): Promise<FormAnalysisResult>;
	analyzeWords(words: readonly string[]): Promise<WordsAnalysisResult>;
	readonly bsl: Readonly<BslApi>;
	readonly sdbl: Readonly<SdblApi>;
	readonly metadata: Readonly<Required<MetadataApi>>;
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
	'read', 'readConfiguration', 'readRelated', 'analyzeForm', 'analyzeWords', 'sdbl.packages', 'sdbl.unwrapGroups',
	'metadata.list', 'metadata.properties', 'metadata.storageStructure', 'metadata.relations', 'metadata.owner', 'metadata.members', 'metadata.resolveType', 'metadata.resolveMember', 'metadata.resolveMembers',
	'metadata.roleRights', 'checkCancellation',
	'bsl.tokens', 'bsl.bodies', 'bsl.variables', 'bsl.statements', 'bsl.blocks', 'bsl.alignment',
	'bsl.callSites', 'bsl.calls', 'bsl.exports', 'bsl.flow', 'bsl.memberAccesses', 'bsl.moduleInfo', 'bsl.readCommonModuleFlags', 'bsl.createBranchTracker',
] as const satisfies readonly (Exclude<keyof RuleContext, 'metadata' | 'bsl' | 'sdbl'>
	| `bsl.${keyof BslApi}` | `sdbl.${keyof SdblApi}` | `metadata.${keyof MetadataApi}`)[];
export type RuleContextMethod = typeof RULE_CONTEXT_METHODS[number];
export interface RuleDefinition {
	readonly apiVersion: 3;
	readonly version: string;
	readonly minPlatformToolsVersion: string;
	readonly requires: readonly RuleContextMethod[];
	readonly platformVersion?: string;
	readonly execution?: 'worker';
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
