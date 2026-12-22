import { AsyncResource } from 'node:async_hooks';
import type * as vscode from 'vscode';
import type { WorkerPool } from '../workers/workerPool';
import { KindQueues, canAdmit } from './kindQueues';
import type { SourceKind } from '../contracts/targets';

export const workCancelled = Symbol('scan work cancelled');

interface Work {
	readonly limit?: number;
	readonly token: vscode.CancellationToken;
	start(): void;
	cancel(reason: unknown): void;
}

class HostQueue extends KindQueues<Work, Work> {
	drain(canStart: (work: Work) => boolean) {
		const skip = (work: Work) => {
			if (!work.token.isCancellationRequested) { return false; }
			work.cancel(workCancelled);
			return true;
		};
		for (;;) {
			const work = this.take(canStart, skip);
			if (!work) { return; }
			work.start();
		}
	}
	cancel(reason: unknown) {
		for (;;) {
			const work = this.take(() => true);
			if (!work) { return; }
			work.cancel(reason);
		}
	}
}

type PoolCapacity = Partial<Pick<WorkerPool, 'dispatcher'>> & Pick<WorkerPool, 'start' | 'restoreAndCountAvailable' | 'onDidChangeCapacity'>;

/** One logical slot covers preparation, waiting for a worker, execution and commit. */
export class ScanWorkQueue implements vscode.Disposable {
	private readonly waiting = new HostQueue();
	private readonly prepared = new HostQueue();
	private readonly active = new Map<Work, { limit: number }>();
	private readonly capacitySubscription?: vscode.Disposable;
	private startedPool = false;
	private pending?: NodeJS.Immediate;
	private disposed = false;

	constructor(private readonly pool?: PoolCapacity) {
		this.capacitySubscription = pool?.onDidChangeCapacity(() => this.schedule());
	}

	run<T>(_runId: string, kind: SourceKind, limit: number, token: vscode.CancellationToken,
		callback: (operationId?: number) => Promise<T>, storeGeneration?: number): Promise<T> {
		if (this.pool?.dispatcher) {
			if (this.disposed || token.isCancellationRequested) { return Promise.reject(workCancelled); }
			return this.pool.dispatcher.run(kind, limit, token, workCancelled, callback, storeGeneration);
		}
		return this.enqueue(this.waiting, kind, token, callback, limit);
	}

	ready<T>(kind: SourceKind, token: vscode.CancellationToken, execute: () => Promise<T>): Promise<T> {
		if (this.pool?.dispatcher) {
			if (this.disposed || token.isCancellationRequested) { return Promise.reject(workCancelled); }
			return execute();
		}
		if (!this.startedPool && !this.disposed && !token.isCancellationRequested) {
			this.startedPool = true;
			// Initialization belongs to the pool. Each target keeps its own cancellable wait.
			void this.pool!.start().then(() => this.schedule(), error => this.prepared.cancel(error));
		}
		return this.enqueue(this.prepared, kind, token, execute);
	}

	private enqueue<T>(queues: HostQueue, kind: SourceKind, token: vscode.CancellationToken,
		callback: () => Promise<T>, limit?: number): Promise<T> {
		if (this.disposed || token.isCancellationRequested) { return Promise.reject(workCancelled); }
		// A shared pump may have been scheduled from another run's asynchronous context.
		const execute = AsyncResource.bind(callback);
		return new Promise<T>((resolve, reject) => {
			const work: Work = {
				limit, token,
				start: () => {
					subscription.dispose();
					if (limit !== undefined) { this.active.set(work, { limit }); }
					void (async () => {
						try { resolve(await execute()); }
						catch (error) { reject(error); }
						finally {
							if (limit !== undefined) { this.active.delete(work); }
							this.schedule();
						}
					})();
				},
				cancel: reason => {
					subscription.dispose();
					reject(reason);
				},
			};
			const subscription = token.onCancellationRequested(() => {
				if (!queues.remove(work)) { return; }
				work.cancel(workCancelled);
				this.schedule();
			});
			queues.add(kind, work, work);
			this.schedule();
		});
	}

	private schedule(): void {
		if (this.disposed || this.pending || !(this.waiting.hasWork() || this.prepared.hasWork())) { return; }
		this.pending = setImmediate(() => {
			this.pending = undefined;
			try { this.prepared.drain(() => this.pool!.restoreAndCountAvailable() > 0); }
			catch (error) { this.prepared.cancel(error); }
			this.waiting.drain(work => canAdmit(work.limit!, this.active));
		});
	}

	dispose(): void {
		this.disposed = true;
		this.capacitySubscription?.dispose();
		if (this.pending) { clearImmediate(this.pending); this.pending = undefined; }
		this.waiting.cancel(workCancelled);
		this.prepared.cancel(workCancelled);
	}
}
