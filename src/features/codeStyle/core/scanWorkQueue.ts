import { AsyncResource } from 'node:async_hooks';
import type * as vscode from 'vscode';
import type { WorkerPool } from '../workers/workerPool';
import { SOURCE_KINDS, type SourceKind } from '../contracts/targets';

export const workCancelled = Symbol('scan work cancelled');

interface Work {
	readonly limit?: number;
	readonly token: vscode.CancellationToken;
	start(): void;
	cancel(reason: unknown): void;
}

/** FIFO within a kind; an empty kind never holds up another. */
class KindQueues {
	private readonly queues = SOURCE_KINDS.map(() => [] as Work[]);
	private cursor = 0;

	forKind(kind: SourceKind): Work[] { return this.queues[SOURCE_KINDS.indexOf(kind)]; }
	hasWork(): boolean { return this.queues.some(queue => queue.length > 0); }

	drain(canStart: (work: Work) => boolean): void {
		for (;;) {
			const offset = this.queues.findIndex((_, i) => this.queues[(this.cursor + i) % this.queues.length].length);
			if (offset < 0) { return; }
			const kind = (this.cursor + offset) % this.queues.length;
			const queue = this.queues[kind], work = queue[0];
			if (work.token.isCancellationRequested) {
				queue.shift();
				work.cancel(workCancelled);
				continue;
			}
			if (!canStart(work)) { return; }
			queue.shift();
			this.cursor = (kind + 1) % this.queues.length;
			work.start();
		}
	}

	cancel(reason: unknown): void {
		for (const queue of this.queues) {
			for (const work of queue.splice(0)) { work.cancel(reason); }
		}
	}
}

type PoolCapacity = Pick<WorkerPool, 'start' | 'restoreAndCountAvailable' | 'onDidChangeCapacity'>;

/** One logical slot covers preparation, waiting for a worker, execution and commit. */
export class ScanWorkQueue implements vscode.Disposable {
	private readonly waiting = new KindQueues();
	private readonly prepared = new KindQueues();
	private readonly active = new Map<Work, number>();
	private readonly capacitySubscription?: vscode.Disposable;
	private startedPool = false;
	private pending?: NodeJS.Immediate;
	private disposed = false;

	constructor(private readonly pool?: PoolCapacity) {
		this.capacitySubscription = pool?.onDidChangeCapacity(() => this.schedule());
	}

	run<T>(_runId: string, kind: SourceKind, limit: number, token: vscode.CancellationToken,
		callback: () => Promise<T>): Promise<T> {
		return this.enqueue(this.waiting, kind, token, callback, limit);
	}

	ready<T>(kind: SourceKind, token: vscode.CancellationToken, execute: () => Promise<T>): Promise<T> {
		if (!this.startedPool && !this.disposed && !token.isCancellationRequested) {
			this.startedPool = true;
			// Initialization belongs to the pool. Each target keeps its own cancellable wait.
			void this.pool!.start().then(() => this.schedule(), error => this.prepared.cancel(error));
		}
		return this.enqueue(this.prepared, kind, token, execute);
	}

	private enqueue<T>(queues: KindQueues, kind: SourceKind, token: vscode.CancellationToken,
		callback: () => Promise<T>, limit?: number): Promise<T> {
		if (this.disposed || token.isCancellationRequested) { return Promise.reject(workCancelled); }
		const queue = queues.forKind(kind);
		// A shared pump may have been scheduled from another run's asynchronous context.
		const execute = AsyncResource.bind(callback);
		return new Promise<T>((resolve, reject) => {
			const work: Work = {
				limit, token,
				start: () => {
					subscription.dispose();
					if (limit !== undefined) { this.active.set(work, limit); }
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
				const index = queue.indexOf(work);
				if (index < 0) { return; }
				queue.splice(index, 1);
				work.cancel(workCancelled);
				this.schedule();
			});
			queue.push(work);
			this.schedule();
		});
	}

	private schedule(): void {
		if (this.disposed || this.pending || !(this.waiting.hasWork() || this.prepared.hasWork())) { return; }
		this.pending = setImmediate(() => {
			this.pending = undefined;
			try { this.prepared.drain(() => this.pool!.restoreAndCountAvailable() > 0); }
			catch (error) { this.prepared.cancel(error); }
			this.waiting.drain(work => this.active.size < Math.min(work.limit!, ...this.active.values()));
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
