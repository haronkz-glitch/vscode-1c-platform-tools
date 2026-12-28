import type { StoreQuery } from '../core/store/readView';
import type { ProjectRef } from '../contracts/targets';
import { isDeepStrictEqual } from 'node:util';
import type { MessagePort } from 'node:worker_threads';
import type { CommitTicket, CommitEntry } from '../core/store/contracts';
import type { VerifiedInputs } from '../sources/freshness/inputs';
import type { DescriptorDto } from './inventorySlice';
import type { Allowed, Receipt, ErrorInfo, Slice } from './dataProtocol';
import type { DispatchedAssignment } from './dispatcherProtocol';
import type { ExpectedTarget, WorkerMessage } from './workerProtocol';

export type InstallStore = { type: 'installStore'; storeGeneration: number; port: MessagePort };
export type Terminal = { type: 'terminal'; storeGeneration: number; operationId: number; outcome: 'settled' | 'aborted' };
export type StorePeer = 'dispatcher' | 'data' | number;
export interface RunKey { runId: string; projectKey: string; projectGeneration: number; sequence: number; }
export interface OpenRun extends RunKey { project: ProjectRef; checkScopeRevision: number; sourceScopeRevision: number; }
/** The ordered host-port open request id fences late duplicate opens, independently of scan order. */
export type Register = {
	type: 'register';
	registration: number;
	operationId: number;
	storeGeneration: number;
	task: Omit<ExpectedTarget, 'project'>;
	tickets: (Omit<CommitTicket, 'inputProof' | 'cancellation' | 'project' | 'target'> & { index: number })[];
	local: (Omit<CommitEntry, 'ticket'> & { ruleId: string; sourceVersion: string; dependencies: CommitTicket['dependencies']; projections?: CommitTicket['projections'] })[];
	flags: SharedArrayBuffer;
	inputs: VerifiedInputs;
	prefetched: readonly string[];
};
/** Validate before discarding the repeated objects; checks in Store still bind the scalar coordinates. */
export function packTickets(tickets: Iterable<CommitTicket>, project: ProjectRef, target: ExpectedTarget['target'],
	indexFor: (id: string) => number): Register['tickets'] {
	return Array.from(tickets, ({ inputProof, cancellation, project: owner, target: descriptor, ...ticket }) => {
		if (owner !== project || ticket.projectKey !== project.key || target.projectKey !== project.key ||
			(descriptor !== target && !isDeepStrictEqual(descriptor, target))) { throw new Error('Чужой билет Store.'); }
		return { ...ticket, index: indexFor(ticket.ruleId) };
	});
}

export type Assigned = DispatchedAssignment & {
	type: 'assigned'; storeGeneration: number; runId: string; projectKey: string; targetKey: string; rules: Allowed[];
};
export type Packet = Extract<WorkerMessage, { type: 'result' }> & {
	operationId: number; storeGeneration: number; hostReads: number; runId: string; dataRules?: string[];
};
export type ReceiptMessage = { type: 'receipt'; storeGeneration: number; receipt: Receipt };
export type FailedReceipt = DispatchedAssignment & { type: 'failedReceipt'; runId: string; storeGeneration: number; error: ErrorInfo };
export type HostFact = {
	type: 'hostFact'; runId: string; operationId: number; storeGeneration: number; taskId: number; workerInstanceId: number; generation: number;
	ruleId: string; requestId: number; kind: string; ok: boolean; inputs?: VerifiedInputs;
	related?: ReturnType<import('../execution/targetSources').TargetSources['hostReads']>;
};

export type DescriptorMode = 'file' | 'remove' | 'dependencies';
export type InventoryFact =
	| { method: 'invalidateDescriptor'; args: [uri: string, change: DescriptorDto, mode?: DescriptorMode] }
	| { method: 'confirm'; args: [root: string, current: Slice] };
export type InventoryFallback = Extract<InventoryFact, { method: 'invalidateDescriptor' }> | { method: 'invalidateUri'; args: [root: string] };

export type FileMutation = InventoryFact
	| { method: 'invalidateUri'; args: [uri: string, dependenciesOnly?: boolean] }
	| { method: 'removeUri' | 'removeDirectory'; args: [uri: string] };
export type ScopedStamp = { key: string; clock: Int32Array; revision: number };

export class StoreLink {
	private connection?: InstallStore;
	install(message: InstallStore) {
		if (this.connection && this.connection.storeGeneration >= message.storeGeneration) { message.port.close(); return; }
		this.connection?.port.close();
		this.connection = message;
		message.port.postMessage({ type: 'connected', storeGeneration: message.storeGeneration });
	}
	send(message: Assigned | Packet | ReceiptMessage | FailedReceipt) {
		if (this.connection?.storeGeneration === message.storeGeneration) { this.connection.port.postMessage(message); }
		else if (message.type === 'assigned') { throw new Error('Store не подтвердил канал назначения.'); }
	}
}

const readMethods = [
	'shouldKeepWatch', 'metadataSlice',
	'getIssueTreeSummary', 'getIssueTreeFiles', 'getIssueTreeFile', 'getIssueTreeIssues',
	'getIssues', 'getPairStates', 'getTarget', 'query',
	'changedVersionUris', 'resultRevision',
] as const;
export type StoreRead = typeof readMethods[number];
export function viewScope(query: StoreQuery) {
	const fixed = query.at ?? ('page' in query ? query.page?.after?.stamp : undefined);
	return (fixed ? fixed.projectKey : query.filter?.projectKey) ?? '';
}
/** Scope comes from the actual projection, never an unrelated transport hint. */
export function readScope(method: StoreRead, args: readonly unknown[], key: string) {
	switch (method) {
		case 'changedVersionUris': return key; // This method receives the envelope key as its only argument.
		case 'shouldKeepWatch': case 'resultRevision': return args[0];
		case 'getIssueTreeSummary': case 'getIssueTreeFiles': return '';
		default: return (args[0] as { projectKey?: string } | undefined)?.projectKey ?? '';
	}
}
export const isStoreRead = (method: string): method is StoreRead => (readMethods as readonly string[]).includes(method);
const updateMethods = [
	'invalidateReuseInputs', 'forgetReusedTarget', 'applySourceScope', 'setRuleRevisions',
	'removeRule', 'removeProject', 'bumpInventory', 'setDirtyKind',
	'setDirtyFile', 'invalidateDescriptor', 'invalidateUri', 'invalidateInventory',
	'removeUri', 'removeDirectory', 'invalidateFileCoverage', 'invalidateSourceCoverage',
	'applyCoverageInventory', 'confirmCoverageResolution', 'reconcileFull',
	'invalidateBslRetryInput', 'recordScan',
] as const;
export type StoreUpdate = typeof updateMethods[number];
export const isStoreUpdate = (method: string): method is StoreUpdate => (updateMethods as readonly string[]).includes(method);
