import type { MessagePort } from 'node:worker_threads';
import type { CommitTicket, CommitEntry } from '../core/store/contracts';
import type { VerifiedInputs } from '../sources/freshness/inputs';
import type { Allowed, Receipt, ErrorInfo } from './dataProtocol';
import type { DispatchedAssignment } from './dispatcherProtocol';
import type { ExpectedTarget, WorkerMessage } from './workerProtocol';

export type InstallStore = { type: 'installStore'; storeGeneration: number; port: MessagePort };
export type StorePeer = 'dispatcher' | 'data' | number;
export type Register = {
	type: 'register';
	operationId: number;
	storeGeneration: number;
	task: ExpectedTarget;
	tickets: (Omit<CommitTicket, 'inputProof' | 'cancellation'> & { index: number })[];
	local: (Omit<CommitEntry, 'ticket'> & { ruleId: string; sourceVersion: string; dependencies: CommitTicket['dependencies']; projections?: CommitTicket['projections'] })[];
	flags: SharedArrayBuffer;
	inputs: VerifiedInputs;
	prefetched: readonly string[];
};
export type Assigned = DispatchedAssignment & {
	type: 'assigned'; storeGeneration: number; runId: string; projectKey: string; targetKey: string; rules: Allowed[];
};
export type Packet = Extract<WorkerMessage, { type: 'result' }> & {
	operationId: number; storeGeneration: number; hostReads: number; runId: string; dataRules?: string[];
};
export type ReceiptMessage = { type: 'receipt'; storeGeneration: number; receipt: Receipt };
export type FailedReceipt = DispatchedAssignment & { type: 'failedReceipt'; storeGeneration: number; error: ErrorInfo };
export type HostFact = {
	type: 'hostFact'; operationId: number; storeGeneration: number; taskId: number; workerInstanceId: number; generation: number;
	ruleId: string; requestId: number; kind: string; ok: boolean; inputs?: VerifiedInputs;
	related?: ReturnType<import('../execution/targetSources').TargetSources['hostReads']>;
};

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
	}
}

export type StoreRead = 'planSettingsRoutes' | 'selectMissingBatch' | 'shouldKeepWatch' | 'scanPairsCurrent' | 'metadataSlice' | 'getIssueTreeSummary' | 'getIssueTreeFiles' | 'getIssueTreeFile' | 'getIssueTreeIssues' |
	'getIssues' | 'getPairStates' | 'getTarget' | 'query' | 'changedVersionUris' | 'resultRevision' | 'coverageErrors';
export type StoreUpdate = 'invalidateReuseInputs' | 'forgetReusedTarget' | 'applySourceScope' | 'setRuleRevisions' | 'removeRule' | 'removeProject' | 'bumpInventory' |
	'setDirtyKind' | 'setDirtyFile' | 'invalidateDescriptor' | 'invalidateUri' | 'invalidateInventory' | 'removeUri' |
	'removeDirectory' | 'invalidateFileCoverage' | 'invalidateSourceCoverage' | 'invalidateMetadataFile' |
	'applyCoverageInventory' | 'confirmCoverageResolution' | 'reconcileFull' | 'invalidateBslRetryInput' | 'recordScan';
