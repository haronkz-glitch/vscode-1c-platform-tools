import type { ExecuteTarget, SourceRequest, SourceValue, WorkerPair } from '../core/targetData';
import type { CancellationToken } from 'vscode';

export type { ExecuteTarget, SourceRequest, SourceValue, WorkerPair } from '../core/targetData';

export interface WorkerIdentity {
	readonly generation: number;
	readonly workerInstanceId: number;
}
export interface Assignment extends WorkerIdentity {
	readonly taskId: number;
}
export type ReadSource = (ruleId: string, request: SourceRequest) => Promise<SourceValue>;
export type Execute = (task: ExecuteTarget, token: CancellationToken,
	ruleToken: (id: string) => CancellationToken, source: ReadSource) => Promise<readonly WorkerPair[]>;

export type HostMessage =
	| (Assignment & { type: 'execute'; task: ExecuteTarget; flags: SharedArrayBuffer; measure: boolean })
	| (Assignment & { type: 'cancel' })
	| (Assignment & { type: 'sourceResponse'; requestId: number } & (
		{ ok: true; value: SourceValue } | { ok: false; error: { code: string; message: string } }))
	| (WorkerIdentity & { type: 'invalidateRules'; id: string; revision: number });

export interface WorkerTiming {
	readonly threadId: number;
	readonly workerMs: number;
	readonly sourceMs: number;
	readonly heapUsed: number;
}
export type WorkerMessage =
	| (WorkerIdentity & { type: 'ready' })
	| (Assignment & { type: 'sourceRequest'; ruleId: string; requestId: number; request: SourceRequest })
	| (Assignment & { type: 'result'; targetKey: string; projectKey: string; sourceKey: string;
		pairs: readonly WorkerPair[]; timing?: WorkerTiming });

export function validRequest(request: SourceRequest): boolean {
	switch (request?.kind) {
		case 'readTarget':
		case 'readConfiguration': return true;
		case 'readRelated': return typeof request.uri === 'string';
		case 'resolveLocations': return Array.isArray(request.uris) && request.uris.every(uri => typeof uri === 'string');
		default: return false;
	}
}
