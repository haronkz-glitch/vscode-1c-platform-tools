import type { BslExportsResult, BslExportsSelection } from './bslExports';
import type { BslFlowResult, BslFlowSelection, BslMemberAccessesResult } from './bslFlow';
import type { BslCallsResult, BslCallsSelection, BslCallSyntaxResult, BslCallSyntaxSelection, BslModuleInfo, CommonModuleFlags } from './bslCalls';
import type { BslLayoutResult, BslLayoutSelection } from './bslLayout';
import type { BslNamesSelection, BslNamesResult, WordsAnalysisResult } from './bslNames';
import type { FormSelection, FormAnalysisResult } from './form';
import type * as vscode from 'vscode';
import type {
	QueryExpression, QueryFactsAnalysisResult, QueryMetadataAnalysisResult, QuerySemanticAnalysisResult, QuerySemanticFact, QuerySyntaxResult,
} from './query';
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
	analyzeBslExports(selection: BslExportsSelection): Promise<BslExportsResult>;
	analyzeBslFlow(selection: { readonly section: 'memberAccesses' }): Promise<BslMemberAccessesResult>;
	analyzeBslFlow(selection: BslFlowSelection): Promise<BslFlowResult>;
	analyzeBslCalls(selection: BslCallSyntaxSelection): Promise<BslCallSyntaxResult>;
	analyzeBslCalls(selection: BslCallsSelection): Promise<BslCallsResult>;
	analyzeBslLayout<S extends BslLayoutSelection['section']>(selection: { readonly section: S }): Promise<BslLayoutResult<S>>;
	analyzeBslLayout(selection: BslLayoutSelection): Promise<BslLayoutResult>;
	analyzeBslNames(selection: BslNamesSelection): Promise<BslNamesResult>;
	analyzeWords(words: readonly string[]): Promise<WordsAnalysisResult>;
	moduleInfo(): BslModuleInfo;
	readCommonModuleFlags(): Promise<CommonModuleFlags | undefined>;
	analyzeQuerySyntax(): Promise<QuerySyntaxResult>;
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
	'read', 'readConfiguration', 'readRelated', 'analyzeForm', 'analyzeBslCalls', 'analyzeBslExports', 'analyzeBslNames', 'analyzeBslLayout', 'analyzeBslFlow', 'analyzeWords', 'analyzeQuerySyntax', 'analyzeQuerySemantics',
	'metadata.list', 'metadata.properties', 'metadata.storageStructure', 'metadata.relations', 'metadata.owner', 'metadata.members', 'metadata.resolveType', 'metadata.resolveMember', 'metadata.resolveMembers',
	'metadata.roleRights', 'checkCancellation', 'moduleInfo', 'readCommonModuleFlags', 'unwrapQueryGroups',
] as const satisfies readonly (Exclude<keyof RuleContext, 'metadata'> | `metadata.${keyof MetadataApi}`)[];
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
