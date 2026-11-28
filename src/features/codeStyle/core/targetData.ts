import type { CodeStyleError, ConfigurationProperties, DependencySnapshot, EffectiveRuleSettings, Issue,
	PairStatus, ProjectRef, PropertyCoverage, RuleInput, TargetDescriptor, TargetSnapshot } from './types';

export interface ModuleBinding {
	readonly kind: 'module';
	readonly path: string;
	readonly fingerprint: string;
}
type Revision = { readonly id: string; readonly definitionRevision: number };
export type RuleRef = Revision & ({ readonly kind: 'builtin' } | ModuleBinding);
export type RuleBinding = RuleRef | (Revision & { readonly kind: 'host' });

export type SourceRequest = { kind: 'readTarget' } | { kind: 'readConfiguration' } |
	{ kind: 'readRelated'; uri: string } | { kind: 'resolveLocations'; uris: readonly string[] };
export type SourceValue = TargetSnapshot | ConfigurationProperties | DependencySnapshot | readonly [string, string][];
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
	readonly rules: readonly (RuleRef & { settings: EffectiveRuleSettings })[];
}
export interface WorkerPair extends PropertyCoverage {
	readonly ruleId: string;
	readonly definitionRevision: number;
	readonly settingsRevision: string;
	readonly status: PairStatus;
	readonly issues: readonly Issue[];
	readonly sourceVersion: string;
	readonly usedInputs: readonly RuleInput[];
	readonly usedRelatedUris: readonly string[];
	readonly error?: CodeStyleError;
	readonly errorStack?: string;
}
