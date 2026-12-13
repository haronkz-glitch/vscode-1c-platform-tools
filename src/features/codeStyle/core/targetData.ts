import type { RoleRightsSnapshot } from './roleRights';
import { metadataIdentifier, validPropertyPath } from './metadataPropertySelection';
import { type MetadataDirection, type MetadataObjectListResult, type MetadataObjectRef, type MetadataPropertiesReadResult,
	type MetadataPropertiesSelection, type MetadataRelationsReadResult, type MetadataTypeAddress, type MetadataMembersSelection } from './types';
import type { MetadataApi, MetadataMembersReadResult, MetadataResolvedTypeResult, CodeStyleError, ConfigurationProperties, DependencySnapshot, EffectiveRuleSettings, Issue,
	PairStatus, ProjectRef, PropertyCoverage, RuleInput, RuleIssue, TargetDescriptor, TargetSnapshot, WorkerBslReadPlan } from './types';
import type { MetadataTypeDescription } from '../analysis/metadata/valueTypes';
import { stableHash } from './stableIdentity';
import type { CommonModuleFlags } from '../analysis/bsl/types';
import type { QueryTableTypes } from './querySourceProjection';

export type { WorkerBslReadPlan } from './types';

export function validMetadataRef(value: unknown): value is MetadataObjectRef {
	return typeof value === 'string' ? /^[A-Za-z]+\.[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(value) : !!value && typeof value === 'object' && !Array.isArray(value) &&
		'sourceKey' in value && typeof value.sourceKey === 'string' && !!value.sourceKey &&
		'targetKey' in value && typeof value.targetKey === 'string' && !!value.targetKey &&
		(!('view' in value) || value.view === 'local');
}

export { metadataIdentifier };
export function validMembersSelection(value: unknown): value is MetadataMembersSelection {
	if (!value || typeof value !== 'object' || !('select' in value) || Array.isArray(value)) { return false; }
	return value.select === 'names' ? Object.keys(value).length === 1 :
		(value.select === 'presence' || value.select === 'types') && Object.keys(value).length === 2 && 'names' in value &&
		Array.isArray(value.names) && [...value.names].every(name => typeof name === 'string' && metadataIdentifier.test(name));
}

export function propertiesSelection(value: unknown): MetadataPropertiesSelection | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value) || !('select' in value) ||
		!Object.hasOwn(value, 'select') || Object.keys(value).length !== 1) { return undefined; }
	const { select } = value;
	if (!Array.isArray(select)) { return undefined; }
	const paths: unknown[] = [...select];
	return paths.every(validPropertyPath) ? { select: paths } : undefined;
}

export function validPropertiesSelection(value: unknown): value is MetadataPropertiesSelection {
	return propertiesSelection(value) !== undefined;
}

export function isMetadataRepresentation(value: unknown): value is MetadataTypeAddress['representation'] {
	return value === 'reference' || value === 'object';
}

export function validMetadataTypeAddress(value: unknown): value is MetadataTypeAddress {
	if (!value || typeof value !== 'object' || Object.keys(value).length !== 2 || !('object' in value) ||
		!('representation' in value) || !isMetadataRepresentation(value.representation)) { return false; }
	const { object } = value;
	return validMetadataRef(object) || !!object && typeof object === 'object' && Object.keys(object).length === 2 &&
		'kind' in object && typeof object.kind === 'string' && /^[A-Za-z]+$/u.test(object.kind) &&
		'name' in object && typeof object.name === 'string' && metadataIdentifier.test(object.name);
}

const typeNamePattern = /^[\p{L}\p{N}_-]+(?::[\p{L}\p{N}_-]+)?(?:\.[\p{L}\p{M}\p{N}_-]+)*$/u;
export function validTypeDescription(description: unknown): description is MetadataTypeDescription {
	if (!description || typeof description !== 'object' || Array.isArray(description)) { return false; }
	return Object.entries(description).every(([key, value]) => {
		switch (key) {
			case 'types': case 'typeSets': case 'typeIds':
				return value === undefined || Array.isArray(value) && [...value].every(name => typeof name === 'string' && typeNamePattern.test(name));
			case 'stringQualifiers': case 'numberQualifiers': case 'dateQualifiers':
				return value === undefined || value !== null && typeof value === 'object' && !Array.isArray(value) &&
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
	{ kind: 'readCommonModuleFlags' } |
	{ kind: 'listMetadata'; objectType: string; view?: 'composed' } |
	{ kind: 'readRoleRights'; object?: MetadataObjectRef; selection?: import('./roleRights').RoleRightsSelection } |
	{ kind: 'readMetadataProperties'; object: MetadataObjectRef; selection?: MetadataPropertiesSelection } |
	{ kind: 'readMetadataRelations'; object: MetadataObjectRef; relationKind: 'documentPostingRegisters'; direction: MetadataDirection } |
	{ kind: 'readMetadataOwner' } |
	{ kind: 'readMetadataMembers'; object: MetadataObjectRef; section?: string; selection?: MetadataMembersSelection;
		knownNames?: true | readonly string[]; knownMembers?: readonly string[] } |
	{ kind: 'resolveMetadataType'; description: MetadataTypeDescription | MetadataTypeAddress } |
	{ kind: 'readQueryTable'; name: readonly string[]; full?: true; typesOnly?: true } |
	{ kind: 'readQueryType'; table: string; field: string } |
	{ kind: 'readRelated'; uri: string } | { kind: 'resolveLocations'; uris: readonly string[]; optional?: true } |
	{ kind: 'decodeBslTarget'; bytes: Uint8Array };

export type MetadataRequest = Extract<SourceRequest, { kind: 'listMetadata' | 'readMetadataProperties' | 'readMetadataRelations' |
	'readMetadataOwner' | 'readMetadataMembers' | 'resolveMetadataType' }>;

export function metadataRequestKey(request: SourceRequest): string | undefined {
	const ref = (value: MetadataObjectRef) => typeof value === 'string' ? value.toLowerCase() : [value.sourceKey, value.targetKey, value.view];
	const unique = (values: readonly string[]) => [...new Set(values)].sort();
	const { kind } = request;
	switch (kind) {
		case 'listMetadata': return stableHash(kind, request.objectType, request.view ?? 'local');
		case 'readMetadataOwner': return stableHash(kind);
		case 'readMetadataProperties': return stableHash(kind, JSON.stringify([ref(request.object), request.selection && unique(request.selection.select)]));
		case 'readMetadataRelations': return stableHash(kind, JSON.stringify(ref(request.object)), request.relationKind, request.direction);
		case 'readMetadataMembers': return stableHash(kind, JSON.stringify([ref(request.object), request.section?.toLowerCase(), request.selection?.select,
			request.selection && 'names' in request.selection ? unique(request.selection.names.map(name => name.toLowerCase())) : undefined]));
		case 'resolveMetadataType': {
			const { description } = request;
			if (!('representation' in description)) { return stableHash(kind, JSON.stringify(description)); }
			const { object } = description;
			const address = validMetadataRef(object) ? ref(object) : [object.kind.toLowerCase(), object.name.toLowerCase()];
			return stableHash(kind, description.representation, JSON.stringify(address));
		}
		default: return undefined;
	}
}
export type DecodedBslTarget = { readonly kind: 'decodedBslTarget'; readonly text: string };
export type QueryTableRead = { readonly schema?: QueryTableSchema; readonly types?: QueryTableTypes };
export type RoleRightsRead = { readonly snapshot: RoleRightsSnapshot; readonly uris: readonly string[] };
export type CommonModuleFlagsRead = { readonly flags?: CommonModuleFlags; readonly uris: readonly string[] };
export type SourceValue = TargetSnapshot | ConfigurationProperties | DependencySnapshot | readonly [string, string][] |
	DecodedBslTarget | RoleRightsRead | CommonModuleFlagsRead | QueryTableRead | MetadataObjectListResult | MetadataPropertiesReadResult | MetadataRelationsReadResult |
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
import type { QueryTableSchema } from '../analysis/sdbl/queryTableSchema';
