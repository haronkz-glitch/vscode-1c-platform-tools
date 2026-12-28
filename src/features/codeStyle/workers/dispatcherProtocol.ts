import type { InstallStore } from './storeProtocol';
import type { Allowed, ProjectScope } from './dataProtocol';
import type { MessagePort } from 'node:worker_threads';
import type { SourceKind, TargetDescriptor } from '../contracts/targets';
import type { ExecuteTarget } from '../core/requests/targetData';
import type { Assignment, WorkerIdentity } from './workerProtocol';

export type ScanPlan = Pick<ExecuteTarget, 'runId' | 'project' | 'rules'> & { limit: number; storeGeneration?: number };
export type Entry = {
	target: TargetDescriptor;
	generation: number;
	sequence: number;
	input?: { fsPath: string; targetUri?: string };
	retained?: boolean;
};
export type Update = Pick<Entry, 'generation' | 'sequence'> & {
	projectKey: string; targetKey: string; sourceKey: string; version: string;
};
export type Revocation =
	| { kind: 'target'; targetKey: string; reason: 'dirtySource' | 'staleSource' }
	| { kind: 'sources'; sourceKeys: string[] }
	| { kind: 'rules'; runId: string; ids: string[] };
type Submission = { storeGeneration?: number; indices?: number[]; operationId: number; flags: SharedArrayBuffer; measure: boolean };
export type DispatchMessage =
	| InstallStore
	| { type: 'storeLost'; storeGeneration: number }
	| { type: 'abortOffer'; storeGeneration: number; operationId: number }
	| (DispatchedAssignment & { type: 'authorizeHost'; requestId: number; ruleId: string })
	| { type: 'plan'; id: number; plan: ScanPlan }
	| { type: 'forget'; id: number }
	| { type: 'open'; attempt: number; id: number }
	| { type: 'batch'; attempt: number; entries: Entry[] }
	| { type: 'update'; attempt: number; update: Update }
	| { type: 'revoke'; attempt: number; change: Revocation }
	| { type: 'end' | 'abort' | 'close'; attempt: number }
	| { type: 'request'; storeGeneration?: number; operationId: number; kind: SourceKind; limit: number }
	| { type: 'release' | 'cancel'; operationId: number }
	| (Submission & { type: 'ready'; task: ExecuteTarget })
	| (Submission & { type: 'bind'; ids: string[] })
	| { type: 'scope'; key: string; scope?: ProjectScope }
	| { type: 'data'; port: MessagePort }
	| { type: 'wake'; operationId: number }
	| (Submission & { type: 'permit'; rules: Allowed[]; gate: SharedArrayBuffer; targetKey: string; runId: string })
	| { type: 'worker'; identity: WorkerIdentity; port: MessagePort }
	| { type: 'exit'; workerInstanceId: number };

export type DispatchedAssignment = Assignment & { operationId: number };
export type FinishedAssignment = DispatchedAssignment & { type: 'finishedAssignment' };

export type DispatchReply =
	| { type: 'attemptFailed'; attempt: number }
	| { type: 'authorized'; operationId: number; requestId: number; ok: boolean }
	| { type: 'terminate'; workerInstanceId: number }
	| { type: 'channelClosed'; workerInstanceId: number }
	| { type: 'admit'; operationId: number }
	| { type: 'activate'; attempt: number; operationId: number; targetKey: string; sequence: number }
	| { type: 'drain'; attempt: number; revision: number }
	| { type: 'reject'; operationId: number; error?: string };
