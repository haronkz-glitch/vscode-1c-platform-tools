import { normalizeFormSelection, selectionNeedsRead } from '../analysis/forms/selection';
import { isAbsolute } from 'node:path';
import { completeIssue, validIssueLocation } from '../execution/completeIssue';
import { validKeys, validUnchecked } from '../execution/normalizeIssues';
import { validRoleRightsSelection } from '../core/metadata/roleRights';
import { metadataIdentifier } from '../core/metadata/metadataPropertySelection';
import {
	validMembersSelection, validMetadataRef, validMetadataTypeAddress, validPropertiesRequestSelection, validTypeDescription,
} from '../core/requests/metadataRequest';
import type { CompactIssue, DecodedBslTarget, ExecuteTarget, RequestSource, SourceRequest, SourceValue,
	WorkerBslReadReceipt, WorkerPair, WorkerResult } from '../core/requests/targetData';
import type { CancellationToken } from 'vscode';

export interface WorkerIdentity {
	readonly generation: number;
	readonly workerInstanceId: number;
}
export interface Assignment extends WorkerIdentity {
	readonly taskId: number;
}
export type ExpectedTarget = Pick<ExecuteTarget, 'project' | 'runId' | 'target' | 'targetUri' | 'sourceVersion' | 'rules'> &
	{ bslInput?: Pick<NonNullable<ExecuteTarget['bslInput']>, 'fsPath'> };
type RuleMap = ReadonlyMap<string, ExecuteTarget['rules'][number]>;
interface CompactResult {
	readonly pairs: readonly WorkerPair<CompactIssue>[];
	readonly bslRead?: WorkerBslReadReceipt;
}
export type Execute = (task: ExecuteTarget, token: CancellationToken,
	ruleToken: (id: string) => CancellationToken, source: RequestSource, bslTiming?: WorkerBslTiming) => Promise<CompactResult>;

export type HostMessage =
	| (Assignment & { type: 'execute'; storeGeneration?: number; operationId?: number; indices?: number[]; task: ExecuteTarget; flags: SharedArrayBuffer; measure: boolean })
	| (Assignment & { type: 'cancel' })
	| (Assignment & { type: 'sourceResponse'; operationId?: number; requestId: number } & (
		{ ok: true; value: SourceValue } | { ok: false; error: { code: string; message: string } }))
	| (WorkerIdentity & { type: 'invalidateRules'; id: string; revision: number });

export interface WorkerBslTiming {
	localReadMs?: number;
	nativeDecodeMs?: number;
	fallbackWaitMs?: number;
	computeAfterTextMs?: number;
	bslRoute?: 'fast' | 'fallback';
	bslBytes?: number;
	bslDecoded?: boolean;
	strictDecodeFailures?: number;
}
export interface WorkerTiming extends Readonly<WorkerBslTiming> {
	readonly threadId: number;
	readonly workerMs: number;
	readonly sourceMs: number;
	readonly heapUsed: number;
}
export type WorkerMessage =
	| (Assignment & { type: 'started'; operationId: number; rules: { id: string; definitionRevision: number; settingsRevision: string }[] })
	| (WorkerIdentity & { type: 'ready' })
	| (Assignment & { type: 'sourceRequest'; operationId?: number; ruleId: string; requestId: number; request: SourceRequest })
	| (Assignment & CompactResult & { type: 'result'; dataReads?: true; targetKey: string; projectKey: string; sourceKey: string;
		timing?: WorkerTiming });

export function validBslInput(task: ExecuteTarget): boolean {
	const input = task.bslInput;
	return input === undefined || (input !== null && input.kind === 'bsl-file' &&
		Object.keys(input).length === 3 && typeof input.prefetchTarget === 'boolean' &&
		typeof input.fsPath === 'string' && isAbsolute(input.fsPath) && !input.fsPath.includes('\0') &&
		task.target?.sourceKind === 'bsl' && typeof task.target.uri === 'string' && task.target.uri.startsWith('file:') &&
		typeof task.sourceVersion === 'string' && task.sourceVersion.length > 0 &&
		task.target.sourceVersion === task.sourceVersion && !!task.prefetched && task.prefetched.target === undefined &&
		Array.isArray(task.rules) && task.rules.every(ref => !!ref && (ref.prefetchBslTarget === undefined || ref.prefetchBslTarget === true)) &&
		input.prefetchTarget === task.rules.some(ref => ref.prefetchBslTarget === true));
}

export function validBslRead(task: ExpectedTarget, result: Pick<WorkerResult, 'bslRead'>): boolean {
	if (!task.bslInput) { return !('bslRead' in result); }
	const receipt: WorkerBslReadReceipt | undefined = result.bslRead;
	if (!receipt || typeof receipt !== 'object') { return false; }
	const size = Object.keys(receipt).length;
	if (receipt.state === 'unused') { return size === 1; }
	if (receipt.uri !== task.target.uri || receipt.version !== task.sourceVersion) { return false; }
	return (receipt.state === 'read' && size === 3) ||
		(receipt.state === 'failed' && size === 4 && typeof receipt.code === 'string' && receipt.code.length > 0);
}

export function validResultPairs(task: ExpectedTarget, msg: Extract<WorkerMessage, { type: 'result' }>,
	ids: RuleMap): boolean {
	return msg.projectKey === task.project.key && msg.targetKey === task.target.targetKey &&
		msg.sourceKey === task.target.sourceKey && Array.isArray(msg.pairs) && msg.pairs.length === ids.size &&
		new Set(msg.pairs.map(pair => pair?.ruleId)).size === ids.size && msg.pairs.every((pair: WorkerPair<CompactIssue>) => {
			if (!pair || typeof pair !== 'object') { return false; }
			const rule = ids.get(pair.ruleId);
			return rule && rule.definitionRevision === pair.definitionRevision && rule.settings.revision === pair.settingsRevision &&
				pair.sourceVersion === task.sourceVersion && Array.isArray(pair.issues) && validUnchecked(pair.unchecked) &&
				(pair.unchecked === undefined || pair.status === 'completed') &&
				validKeys(pair.checkedPropertyKeys) && validKeys(pair.unverifiedPropertyKeys) &&
				!pair.unverifiedPropertyKeys?.some(k => pair.checkedPropertyKeys?.includes(k)) &&
				Array.isArray(pair.usedInputs) && pair.usedInputs.every((k: unknown) => k === 'target' || k === 'configuration') &&
				Array.isArray(pair.usedRelatedUris) && pair.usedRelatedUris.every((k: unknown) => typeof k === 'string') &&
				(pair.usedRoleUris === undefined || Array.isArray(pair.usedRoleUris) && pair.usedRoleUris.every((uri: unknown) => typeof uri === 'string')) &&
				(pair.usedCommonModuleFlags === undefined || pair.usedCommonModuleFlags === true) &&
				[pair.usedQueryReads, pair.usedMetadataReads].every(keys => keys === undefined || Array.isArray(keys) &&
					keys.every(key => typeof key === 'string' && !!key)) &&
				['completed', 'error', 'stale', 'unsupported', 'skipped', 'cancelled'].includes(pair.status);
		});
}

const compactKeys = new Set(['id','ruleId','message','location','anchor','profileId','profileLabel','relatedLocations','fix','propertyFindings','propertyDifferences']);
export function validCompactIssue(issue: CompactIssue): boolean {
	if (!issue || typeof issue!=='object') {return false;}
	if(Object.keys(issue).some(key=>!compactKeys.has(key)) ||
		[issue.anchor,issue.profileId,issue.profileLabel].some(v=>v!==undefined && typeof v!=='string')){return false;}
	const {fix,propertyFindings,propertyDifferences}=issue;
	if (fix!==undefined && (!fix || typeof fix.kind!=='string' || (fix.description!==undefined && typeof fix.description!=='string'))){return false;}
	const finding=(x:NonNullable<CompactIssue['propertyFindings']>[number])=>!!x && typeof x.propertyKey==='string' && typeof x.message==='string';
	const scalar=(v:unknown)=>typeof v==='string'||typeof v==='boolean';
	if(propertyFindings!==undefined && (!Array.isArray(propertyFindings)||!propertyFindings.every(finding)) ||
		propertyDifferences!==undefined && (!Array.isArray(propertyDifferences)||!propertyDifferences.every(d=>finding(d)&&scalar(d.actual)&&scalar(d.expected)))){return false;}

	const related = issue?.relatedLocations;
	if (related !== undefined) {
		if (!Array.isArray(related)) { return false; }
		for (const location of related) { if (!validIssueLocation(location)) { return false; } }
	}
	return typeof issue?.id === 'string' && typeof issue.ruleId === 'string' &&
		typeof issue.message === 'string' && validIssueLocation(issue.location) &&
		!('area' in issue || 'category' in issue || 'severity' in issue || 'projectKey' in issue ||
			'sourceKey' in issue || 'targetKey' in issue || 'sourceKind' in issue || 'sourceVersion' in issue);
}

export function restoreResult(task: ExpectedTarget, { pairs, bslRead }: CompactResult, ids: RuleMap): WorkerResult {
	for (const pair of pairs) {
		if (!pair.issues.length) { continue; }
		const { settings } = ids.get(pair.ruleId)!;
		for (const issue of pair.issues) {
			if (!validCompactIssue(issue)) { throw new Error('Некорректное замечание Worker.'); }
			completeIssue(issue, task.target, settings, task.sourceVersion);
		}
	}
	return (bslRead ? { pairs, bslRead } : { pairs }) as WorkerResult;
}

export function isDecodedBslTarget(value: unknown): value is DecodedBslTarget {
	return !!value && typeof value === 'object' && 'kind' in value && value.kind === 'decodedBslTarget' &&
		'text' in value && typeof value.text === 'string' && Object.keys(value).length === 2;
}

function compactRef(value: unknown): boolean {
	return validMetadataRef(value) && (typeof value === 'string' ||
		Object.keys(value).every(key => key === 'sourceKey' || key === 'targetKey' || key === 'view'));
}

export function validRequest(request: SourceRequest): boolean {
	switch (request?.kind) {
		case 'readFormParts':
			try {
				if (!request.selection) { return false; }
				const selection = normalizeFormSelection(request.selection,true);
				return selectionNeedsRead(selection) && (Object.keys(request).length === 2 ||
					Object.keys(request).length === 3 && request.dynamicContext === true &&
					selection.select.some(p => (p.section==='contextAssignments'||p.section==='callArguments') && (p.filter as {names?:readonly string[]}|undefined)?.names?.length));
			}
			catch { return false; }
		case 'readKnownBatch': {
			const { items } = request;
			if (Object.keys(request).length !== 2 || !Array.isArray(items) || !items.length) { return false; }
			for (const item of items) {
				if (!item || item.kind !== items[0].kind ||
					!(item.kind === 'readMetadataMembers' || item.kind === 'readQueryType' && Object.keys(item).length === 3 ||
						item.kind === 'readQueryTable' && Object.keys(item).length === 2) ||
					!validRequest(item)) { return false; }
			}
			return true;
		}
		case 'readCommonModuleFlags': return Object.keys(request).length === 1;
		case 'listMetadata': return typeof request.objectType === 'string' && metadataIdentifier.test(request.objectType) &&
			(!('view' in request) || request.view === 'composed') &&
			Object.keys(request).every(key => key === 'kind' || key === 'objectType' || key === 'view');
		case 'readRoleRights': return (!('object' in request) || compactRef(request.object)) &&
			(!('selection' in request) || validRoleRightsSelection(request.selection)) &&
			(!('reuseCurrentRoleComposition' in request) || request.reuseCurrentRoleComposition === true &&
				'object' in request && !('selection' in request)) &&
			Object.keys(request).every(key => key === 'kind' || key === 'object' || key === 'selection' || key === 'reuseCurrentRoleComposition');
		case 'readMetadataProperties':
			return compactRef(request.object) && (request.selection === undefined || validPropertiesRequestSelection(request.selection)) &&
				(!request.selection || !('storageStructure' in request.selection) || typeof request.object !== 'string' && request.object.view === 'local') &&
				Object.keys(request).every(key => key === 'kind' || key === 'object' || key === 'selection');
		case 'readMetadataRelations': {
			const { object } = request;
			return compactRef(object) && request.relationKind === 'documentPostingRegisters' &&
				(request.direction === 'incoming' || request.direction === 'outgoing');
		}
		case 'readTarget':
		case 'readConfiguration': return true;
		case 'readMetadataOwner': return Object.keys(request).length === 1;
		case 'readMetadataMembers': return compactRef(request.object) &&
			(request.section === undefined || typeof request.section === 'string' && metadataIdentifier.test(request.section)) &&
			(request.selection === undefined || validMembersSelection(request.selection)) &&
			(request.knownNames === undefined || (request.selection?.select === 'names' ? request.knownNames === true :
				!!request.selection && Array.isArray(request.knownNames) && [...request.knownNames].every(name =>
					typeof name === 'string' && metadataIdentifier.test(name) && request.selection && 'names' in request.selection && request.selection.names.includes(name)))) &&
			(request.knownMembers === undefined || request.selection === undefined && Array.isArray(request.knownMembers) &&
				[...request.knownMembers].every(key => typeof key === 'string' && /^[a-f0-9]{24}$/u.test(key))) &&
			Object.keys(request).every(key => ['kind', 'object', 'section', 'selection', 'knownNames', 'knownMembers'].includes(key));
		case 'resolveMetadataType': return Object.keys(request).length === 2 &&
			(validTypeDescription(request.description) || validMetadataTypeAddress(request.description) &&
				(!validMetadataRef(request.description.object) || compactRef(request.description.object)));
		case 'readQueryTable': return Array.isArray(request.name) && request.name.length >= 2 &&
			[...request.name].every(part => typeof part === 'string' && metadataIdentifier.test(part)) &&
			(request.full === undefined || request.full === true) && (request.typesOnly === undefined || request.typesOnly === true && request.full === true) &&
			Object.keys(request).every(key => key === 'kind' || key === 'name' || key === 'full' || key === 'typesOnly');
		case 'readQueryType': return typeof request.table === 'string' && typeof request.field === 'string' &&
			request.table.split('.').every(part => metadataIdentifier.test(part)) && metadataIdentifier.test(request.field);
		case 'readRelated': return typeof request.uri === 'string';
		case 'resolveLocations': return (request.optional === undefined || request.optional === true) &&
			Array.isArray(request.uris) && request.uris.every(uri => typeof uri === 'string');
		case 'decodeBslTarget': return request.bytes instanceof Uint8Array && Object.keys(request).length === 2;
		default: return false;
	}
}
