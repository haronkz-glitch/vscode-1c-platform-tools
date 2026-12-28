import type { InstallStore } from './storeProtocol';
import type { MessagePort } from 'node:worker_threads';
import type { SourceInventory, SourceSelection } from '../contracts/sourceProvider';
import type { ProjectRef, TargetDescriptor } from '../contracts/targets';
import type { ExecuteTarget, SourceRequest, WorkerPair } from '../core/requests/targetData';
import type { Dependency, InventoryChange, ListProjection } from '../contracts/inputs';
import type { RetryInput } from '../core/store/contracts';
import type { RuntimeDescription } from '../sources/metadata/dataReads';
import type { Assignment, WorkerIdentity } from './workerProtocol';
import type { DispatchedAssignment } from './dispatcherProtocol';

export const OPEN = 0, UPDATING = 1, ISSUED = 2, REVOKED = 3;
export type Ref = ExecuteTarget['rules'][number];
export type Allowed = Pick<Ref, 'id' | 'definitionRevision'> & { settingsRevision: string };
export const allowed = ({ id, definitionRevision, settings }: Ref): Allowed => ({ id, definitionRevision, settingsRevision: settings.revision });
export type ErrorInfo = { code: string; message: string };
export type Operation = { operationId: number; runId: string; projectKey: string; target: TargetDescriptor;
	rules: Allowed[]; flags: SharedArrayBuffer; indices: number[] };
export type Prepared = { operationId: number; targetKey: string; rules: Allowed[];
	excluded: { id: string; error?: ErrorInfo }[]; sourceVersion: string;
	files: (Dependency & { ruleIds: string[] })[]; prefetched: string[] };
export type Usage = Pick<WorkerPair, 'ruleId' | 'definitionRevision' | 'settingsRevision' | 'status' |
	'usedInputs' | 'usedRoleUris' | 'usedQueryReads' | 'usedMetadataReads' | 'usedCommonModuleFlags'>;
export function usage(pair: Usage): Usage {
	const { ruleId, definitionRevision, settingsRevision, status, usedInputs, usedRoleUris,
		usedQueryReads, usedMetadataReads, usedCommonModuleFlags } = pair;
	return { ruleId, definitionRevision, settingsRevision, status, usedInputs, usedRoleUris, usedQueryReads, usedMetadataReads, usedCommonModuleFlags };
}
export type Proof = { usage: Usage; dependencies: Dependency[]; projections: ListProjection[]; retryInputs: RetryInput[]; error?: ErrorInfo };
export type Receipt = { operationId: number; targetKey: string; runId: string; proofs: Proof[]; assignment?: Assignment };
export type Payload = { type: 'payload'; operationId: number; task: ExecuteTarget; indices: number[] };
export type Direct = (DispatchedAssignment & { type: 'refresh' }) |
	(DispatchedAssignment & { type: 'sourceRequest'; requestId: number; ruleId: string; request: SourceRequest }) |
	(DispatchedAssignment & { type: 'endReads'; runId: string; storeGeneration?: number; pairs: Usage[] });
export type SliceLookup = Pick<InventoryChange, 'name' | 'key'>;
export type Slice = { version: string; complete: boolean; lists: Map<string, ListProjection | undefined>;
	names: Map<string, readonly string[]>; keys: Map<string, readonly string[]> };
export type Command =
	| { type: 'enumerate'; key: string; sourceKind?: 'metadata' | 'form'; selection: Omit<SourceSelection, 'resolved' | 'allowsTarget'>; changes?: SourceSelection['changes'] }
	| { type: 'slice'; key: string; sourceKey: string; revision: number; version?: string; kinds: readonly string[]; lookup?: SliceLookup }
	| { type: 'prepare'; operation: Operation; refs: Ref[] }
	| { type: 'stop'; mode: 'drain' | 'now' };
export type Response = SourceInventory | Slice | Prepared | undefined;
export type ProjectScope = { stamp: number; directories: ReadonlySet<string>; revision: number };
export type ProjectContext = ProjectScope & { project: ProjectRef };
export type DispatcherData =
	| { type: 'authorization'; operationId: number; context?: Operation; initial?: ProjectContext }
	| { type: 'formReaders'; operationId: number; ids: string[] };

export type Control =
	| InstallStore
	| { type: 'call'; id: number; command: Command }
	| { type: 'interrupt' }
	| { type: 'cancelCall'; id: number }
	| { type: 'close' | 'refresh'; operationId: number }
	| { type: 'dispatcher'; port: MessagePort }
	| { type: 'compute'; identity: WorkerIdentity; port: MessagePort }
	| ({ type: 'project' } & ProjectContext)
	| { type: 'environment'; key: string; value: RuntimeDescription }
	| { type: 'ack'; id: number; error?: ErrorInfo }
	| { type: 'watching'; key: string; watching: boolean }
	| { type: 'invalidate'; id: string; revision: number }
	| { type: 'remove'; key: string; sources?: readonly string[]; project: boolean; through?: number }
	| { type: 'revision'; key: string; revision: number }
	| { type: 'generations'; files: readonly import('../core/store/fileFacts').FileVersionFact[] }
	| { type: 'dirty'; uri: string; dirty: boolean }
	| { type: 'file'; file: string; structural: boolean };
export type Reply =
	| { type: 'reply'; id: number; value?: Response; error?: ErrorInfo }
	| { type: 'control'; id: number; kind: 'initialize' | 'repair' | 'watch' | 'unwatch' | 'retain'; key: string; operationId?: number }
	| { type: 'receipt'; receipt: Receipt }
	| { type: 'failed'; operationId: number; error: ErrorInfo };
export function dataRequest(kind: string, request: SourceRequest) {
	return request.kind !== 'decodeBslTarget' && request.kind !== 'resolveLocations' && request.kind !== 'readRelated' &&
		(request.kind !== 'readFormParts' || kind === 'form' || kind === 'bsl' && request.selection.select.length === 1 &&
			request.selection.select[0].section === 'callArguments' && request.selection.select[0].filter !== undefined &&
			Object.keys(request.selection.select[0].filter).join() === 'names') &&
		(request.kind !== 'readTarget' || kind === 'metadata' || kind === 'form');
}
