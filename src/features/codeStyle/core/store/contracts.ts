import type { CompactIssue } from '../requests/targetData';
import type { InputProof } from '../../sources/freshness/inputs';
import type * as vscode from 'vscode';
import type { Dependency, ListProjection } from '../../contracts/inputs';
import type { CodeStyleError, SourceKind, ProjectRef, TargetDescriptor } from '../../contracts/targets';
import type { Issue, RuleArea, RuleCategory, Severity, PropertyCoverage } from '../../contracts/diagnostics';
import type { PairResult, PairStatus } from '../types';

export type RetryInput = Pick<Dependency, 'uri' | 'generation' | 'inventory' | 'usages'>;

export interface CommitTicket {
	readonly inputProof?: InputProof;
	/** Configuration observation at assignment; advanced only on actual external input changes. */
	readonly environmentStamp?: number;
	readonly metadataRead?: boolean;
	readonly runId: string;
	readonly sequence: number;
	readonly projectKey: string;
	readonly project: ProjectRef;
	readonly ruleId: string;
	readonly ruleDefinitionRevision: number;
	readonly area: RuleArea;
	readonly category: RuleCategory;
	readonly severity: Severity;
	readonly target: TargetDescriptor;
	readonly settingsRevision: string;
	readonly settingsGeneration: number;
	readonly sourceVersion: string;
	readonly sourceGeneration: number;
	readonly sourceScopeGeneration: number;
	readonly projectGeneration: number;
	readonly inventoryGeneration?: number;
	readonly dependencies: readonly Dependency[];
	readonly projections?: readonly ListProjection[];
	readonly cancellation: vscode.CancellationToken;
}
export interface AffectedPair {
	readonly projectKey: string;
	readonly sourceKey: string;
	readonly ruleId: string;
	readonly targetKey: string;
	readonly targetUri: string;
	readonly sourceKind: SourceKind;
}
export interface PackedIssues {
	readonly rows: readonly CompactIssue[];
	readonly common: Omit<Issue, keyof CompactIssue>;
}
export interface CommitEntry extends PropertyCoverage {
	readonly packedIssues?:PackedIssues;
	readonly retryInputs?: readonly RetryInput[];
	readonly ticket: CommitTicket;
	readonly status: PairStatus;
	readonly issues: readonly Issue[];
	readonly error?: CodeStyleError;
}
export interface CommitResult extends PairResult {
	readonly applied: boolean;
}

export interface CoverageRoute {
	readonly projectKey: string;
	readonly projectGeneration: number;
	readonly inventoryGeneration: number;
	readonly sourceGeneration: number;
	readonly sourceKey: string;
	readonly kind: SourceKind;
	readonly ruleId: string;
	readonly ruleEpoch: number;
	readonly ruleDefinitionRevision: number;
	readonly ruleRevision: string;
	readonly sequence: number;
	readonly observedAt: number;
}

export const pairKey = (projectKey: string, ruleId: string, targetKey: string): string =>
	JSON.stringify([projectKey, ruleId, targetKey]);

export type BasisTicket = Omit<CommitTicket, 'inputProof' | 'projections' | 'cancellation' | 'runId' | 'sequence' | 'project'> & { readonly project: ProjectRef };

export interface PairUris {
	readonly target: string;
	readonly keys: ReadonlyMap<string, string>;
	readonly indexed: ReadonlySet<string>;
	readonly locations: ReadonlyMap<string, boolean>;
	readonly presentation: ReadonlySet<string>;
}

export interface Basis {
	readonly ticket: BasisTicket;
	readonly projections?: readonly ListProjection[];
	readonly uris: PairUris;
	stale: boolean;
	/** OFF hides the public result but is not a change in the checked inputs. */
	hidden?: boolean;
	observed: boolean;
	superseded?: ReadonlySet<string>;
	confirmed: boolean;
	lastSequence: number;
	order: number;
}

export type RuleRevisionReader = (ruleId: string) => string | undefined;
