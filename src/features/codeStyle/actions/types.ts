import type {
	CheckMode, CheckModeState, ProjectSettingsState, RuleDescriptor, RuleSettingsChange, SourceSettingsChange,
	SourceSettingsState,
} from '../core/types';
import type { CodeStyleError } from '../contracts/targets';
import type { IssueReadResult } from '../core/resultsReadiness';

export type JsonValue = null | string | number | boolean | readonly JsonValue[] | JsonObject;
export interface JsonObject { readonly [key: string]: JsonValue }
export type ActionEffect = 'read' | 'settingsWrite' | 'sourceWrite';
export type ActionTool = 'codeStyle_manage' | 'codeStyle_getIssues';
export interface ActionResult {
	readonly success: boolean;
	readonly incomplete: boolean;
	readonly data?: JsonValue;
	readonly error?: CodeStyleError;
}
/** Only restricted functions, never a mutable service or a VS Code object. */
export interface ActionContext {
	readonly projectRoot: string;
	readonly projectKey: string;
	readIssuePage?(query: import('./issuesOperations').PageQuery): Promise<ActionResult>;
	readIssueSnapshot(expectedRevision?: string): Promise<IssueReadResult>;
	listRules(): readonly RuleDescriptor[];
	getSettingsState(ruleIds?: readonly string[]): ProjectSettingsState;
	getCheckModeState(): Promise<CheckModeState>;
	updateCheckMode(mode: CheckMode): Promise<void>;
	getSourceSettingsState(): Promise<SourceSettingsState>;
	updateSourceSettings(changes: readonly SourceSettingsChange[]): Promise<void>;
	updateRuleSettings(changes: readonly RuleSettingsChange[]): Promise<void>;
}
export interface ActionDefinition {
	readonly id: string;
	readonly title: string;
	readonly description: string;
	readonly tool: ActionTool;
	readonly effect: ActionEffect;
	readonly inputSchema: JsonObject;
	readonly examples: readonly JsonObject[];
	/** Validate a JSON-compatible request and return the normalized payload, or throw. */
	readonly validate: (input: JsonValue) => JsonValue;
	readonly handle: (context: ActionContext, input: JsonValue) => ActionResult | Promise<ActionResult>;
}
