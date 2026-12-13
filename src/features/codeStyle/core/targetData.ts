import type { RoleRightsSnapshot } from './roleRights';
import type { MetadataDirection, MetadataObjectListResult, MetadataObjectRef, MetadataPropertiesReadResult, MetadataRelationsReadResult } from './types';
import type { MetadataApi, MetadataMembersResult, MetadataResolvedTypeResult, CodeStyleError, ConfigurationProperties, DependencySnapshot, EffectiveRuleSettings, Issue,
	PairStatus, ProjectRef, PropertyCoverage, RuleInput, RuleIssue, TargetDescriptor, TargetSnapshot, WorkerBslReadPlan } from './types';
import type { MetadataTypeDescription } from '../analysis/metadata/valueTypes';

export type { WorkerBslReadPlan } from './types';

export function validMetadataRef(value: MetadataObjectRef): boolean {
	return typeof value === 'string' ? /^[A-Za-z]+\.[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(value) : !!value && typeof value === 'object' && !Array.isArray(value) &&
		typeof value.sourceKey === 'string' && !!value.sourceKey && typeof value.targetKey === 'string' && !!value.targetKey;
}

export const metadataIdentifier = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;
const typeNamePattern = /^[\p{L}\p{N}_-]+(?::[\p{L}\p{N}_-]+)?(?:\.[\p{L}\p{M}\p{N}_-]+)*$/u;
export function validTypeDescription(description: unknown): description is MetadataTypeDescription {
	if (!description || typeof description !== 'object' || Array.isArray(description)) { return false; }
	return Object.entries(description).every(([key, value]) => {
		if (value === undefined) { return true; }
		switch (key) {
			case 'types': case 'typeSets': case 'typeIds':
				return Array.isArray(value) && value.every(name => typeof name === 'string' && typeNamePattern.test(name));
			case 'stringQualifiers': case 'numberQualifiers': case 'dateQualifiers':
				return value !== null && typeof value === 'object' && !Array.isArray(value) &&
					Object.values(value).every(entry => entry === undefined || typeof entry === 'string' ||
						typeof entry === 'number' && Number.isFinite(entry));
			default: return false;
		}
	});
}

export interface ModuleBinding {
	readonly kind: 'module';
	readonly path: string;
	readonly fingerprint: string;
}
type Revision = { readonly id: string; readonly definitionRevision: number };
export type RuleRef = Revision & ({ readonly kind: 'builtin' } | ModuleBinding);
export type RuleBinding = RuleRef | (Revision & { readonly kind: 'host' });

export type SourceRequest = { kind: 'readTarget' } | { kind: 'readConfiguration' } |
	{ kind: 'listMetadata'; objectType: string } |
	{ kind: 'readRoleRights'; object?: MetadataObjectRef } |
	{ kind: 'readMetadataProperties'; object: MetadataObjectRef } |
	{ kind: 'readMetadataRelations'; object: MetadataObjectRef; relationKind: 'documentPostingRegisters'; direction: MetadataDirection } |
	{ kind: 'readMetadataOwner' } |
	{ kind: 'readMetadataMembers'; object: MetadataObjectRef; section?: string } |
	{ kind: 'resolveMetadataType'; description: MetadataTypeDescription } |
	{ kind: 'readQueryTable'; name: readonly string[] } |
	{ kind: 'readQueryType'; table: string; field: string } |
	{ kind: 'readRelated'; uri: string } | { kind: 'resolveLocations'; uris: readonly string[]; optional?: true } |
	{ kind: 'decodeBslTarget'; bytes: Uint8Array };
export type DecodedBslTarget = { readonly kind: 'decodedBslTarget'; readonly text: string };
export type QueryTableRead = { readonly schema?: QueryTableSchema };
export type RoleRightsRead = { readonly snapshot: RoleRightsSnapshot; readonly uris: readonly string[] };
export type SourceValue = TargetSnapshot | ConfigurationProperties | DependencySnapshot | readonly [string, string][] |
	DecodedBslTarget | RoleRightsRead | QueryTableRead | MetadataObjectListResult | MetadataPropertiesReadResult | MetadataRelationsReadResult |
	MetadataMembersResult | MetadataResolvedTypeResult | Awaited<ReturnType<MetadataApi['owner']>>;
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
	readonly usedQueryMetadata?: true;
	readonly missingCommonModule?: true;
	readonly error?: CodeStyleError;
	readonly errorStack?: string;
}
import type { QueryTableSchema } from '../analysis/sdbl/queryTableSchema';
