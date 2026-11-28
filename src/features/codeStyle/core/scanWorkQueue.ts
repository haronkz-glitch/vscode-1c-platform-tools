import { AsyncResource } from 'node:async_hooks';
import type * as vscode from 'vscode';
import { SOURCE_KINDS, type SourceKind } from './types';

export const workCancelled = Symbol('scan work cancelled');

interface Work {
	readonly runId: string;
	readonly limit: number;
	readonly token: vscode.CancellationToken;
	start(): void;
	cancel(): void;
}

/** Shares operation slots across all runs, admitting ready source kinds in turn. */
export class ScanWorkQueue implements vscode.Disposable {
	private readonly waiting = SOURCE_KINDS.map(() => [] as Work[]);
	private readonly active = new Set<Work>();
	private nextKind = 0;
	private pending?: NodeJS.Immediate;
	private disposed = false;

	run<T>(runId: string, kind: SourceKind, limit: number, token: vscode.CancellationToken,
		callback: () => Promise<T>): Promise<T> {
		if (this.disposed || token.isCancellationRequested) { return Promise.reject(workCancelled); }
		const queue = this.waiting[SOURCE_KINDS.indexOf(kind)];
		// A shared pump may have been scheduled from another run's asynchronous context.
		const execute = AsyncResource.bind(callback);
		return new Promise<T>((resolve, reject) => {
			const work: Work = {
				runId, limit, token,
				start: () => {
					subscription.dispose();
					void (async () => {
						try { resolve(await execute()); }
						catch (error) { reject(error); }
						finally {
							this.active.delete(work);
							this.schedule();
						}
					})();
				},
				cancel: () => {
					subscription.dispose();
					reject(workCancelled);
				},
			};
			const subscription = token.onCancellationRequested(() => {
				const index = queue.indexOf(work);
				if (index < 0) { return; }
				queue.splice(index, 1);
				work.cancel();
				this.schedule();
			});
			queue.push(work);
			this.schedule();
		});
	}

	private schedule(): void {
		if (this.disposed || this.pending || !this.waiting.some(queue => queue.length)) { return; }
		this.pending = setImmediate(() => {
			this.pending = undefined;
			this.pump();
		});
	}

	private pump(): void {
		for (let admitted = this.active.size; !this.disposed;) {
			const offset = this.waiting.findIndex((_, index) => this.waiting[(this.nextKind + index) % this.waiting.length].length > 0);
			if (offset < 0) { return; }
			const kind = (this.nextKind + offset) % this.waiting.length;
			const queue = this.waiting[kind], work = queue[0];
			if (work.token.isCancellationRequested) {
				queue.shift();
				work.cancel();
				continue;
			}
			const limit = Math.min(work.limit, ...Array.from(this.active, item => item.limit));
			if (admitted >= limit) { return; }
			queue.shift();
			this.nextKind = (kind + 1) % this.waiting.length;
			this.active.add(work);
			admitted++;
			work.start();
		}
	}

	dispose(): void {
		this.disposed = true;
		if (this.pending) { clearImmediate(this.pending); this.pending = undefined; }
		for (const queue of this.waiting) {
			for (const work of queue.splice(0)) { work.cancel(); }
		}
	}
}
