import { AsyncResource } from 'node:async_hooks';
import { Worker } from 'node:worker_threads';
import type { CancellationToken, Disposable } from 'vscode';
import type { Assignment, ExecuteTarget, HostMessage, ReadSource, WorkerIdentity, WorkerMessage,
	WorkerResult, WorkerTiming } from './workerProtocol';
import { validBslInput, validBslRead, validRequest } from './workerProtocol';

export const WORKER_COUNT = 4;
const CANCEL_GRACE_MS = 100;
const WORKER_START_TIMEOUT_MS = 10_000;
let nextGeneration = 0;

export class WorkerPoolError extends Error {
	constructor(readonly code: 'workerFailed' | 'workerUnavailable' | 'cancelled', message: string) { super(message); }
}
const cancelled = () => new WorkerPoolError('cancelled', 'Операция отменена.');
const failed = (reason: unknown) => new WorkerPoolError('workerFailed', reason instanceof Error ? reason.message : String(reason));
export interface WorkerMeasurement extends WorkerTiming {
	readonly runId: string;
	readonly targetKey: string;
	readonly roundTripMs: number;
}
interface ActiveTask {
	readonly id: number;
	readonly message: (msg: Exclude<WorkerMessage, { type: 'ready' }>) => void;
	readonly stop: (error: WorkerPoolError) => void;
}
interface Instance {
	readonly worker: Worker;
	readonly identity: WorkerIdentity;
	readonly closed: Promise<void>;
	readonly stop: (error: WorkerPoolError) => void;
	ready: boolean;
	lastTaskId: number;
	active?: ActiveTask;
}

/** The dispatcher's ready queues own all waiting targets. This pool only takes immediate assignments. */
export class WorkerPool {
	private readonly generation = ++nextGeneration;
	private nextInstance = 0;
	private nextTask = 0;
	private readonly slots: { instance?: Instance; retried: boolean }[];
	private readonly listeners = new Set<() => void>();
	private readonly operations = new Set<Promise<WorkerResult>>();
	private starting?: Promise<void>;
	private unavailable?: WorkerPoolError;
	private closing?: Promise<void>;

	constructor(private readonly entryPath: string, count = WORKER_COUNT,
		private readonly observe?: (sample: WorkerMeasurement) => void) {
		if (!Number.isSafeInteger(count) || count < 1) { throw new RangeError('Некорректный размер пула Worker.'); }
		this.slots = Array.from({ length: count }, () => ({ retried: false }));
	}

	onDidChangeCapacity(listener: () => void): Disposable {
		this.listeners.add(listener);
		return { dispose: () => { this.listeners.delete(listener); } };
	}
	private changed(): void { for (const listener of this.listeners) { listener(); } }

	start(): Promise<void> {
		if (this.unavailable) { return Promise.reject(this.unavailable); }
		this.starting ??= Promise.all(this.slots.map((_, index) => this.spawn(index))).then(() => {
			if (this.unavailable) { throw this.unavailable; }
		}).catch((error: unknown) => { throw this.disable(error); });
		return this.starting;
	}

	get available(): number {
		if (this.unavailable) { throw this.unavailable; }
		if (!this.starting) { return 0; }
		for (const [index, slot] of this.slots.entries()) {
			// A cancelled thread is replaced on demand, after its exit is confirmed.
			if (!slot.instance) { void this.spawn(index).catch(error => this.disable(error)); }
		}
		return this.slots.filter(({ instance }) => instance?.ready && !instance.active).length;
	}

	private async spawn(index: number): Promise<void> {
		const slot = this.slots[index];
		const identity = { generation: this.generation, workerInstanceId: ++this.nextInstance };
		const worker = new Worker(this.entryPath, { execArgv: [], workerData: identity });
		let close!: () => void;
		const closed = new Promise<void>(resolve => { close = resolve; });
		await new Promise<void>((resolve, reject) => {
			let stopping: WorkerPoolError | undefined;
			let didStart = false;
			const timer = setTimeout(() => stop(failed('Worker не подтвердил готовность.')), WORKER_START_TIMEOUT_MS);
			const stop = (error: WorkerPoolError) => {
				if (stopping) { return; }
				stopping = error;
				clearTimeout(timer);
				instance.ready = false;
				instance.active?.stop(error);
				if (!didStart) { reject(error); }
				void worker.terminate().catch((reason: unknown) => this.disable(reason));
			};
			const instance: Instance = { worker, identity, closed, stop, ready: false, lastTaskId: 0 };
			slot.instance = instance;
			worker.on('message', (msg: WorkerMessage) => {
				if (stopping || this.unavailable) { return; }
				try {
					if (!msg || msg.generation !== identity.generation || msg.workerInstanceId !== identity.workerInstanceId) {
						throw new Error('Неверный идентификатор Worker.');
					}
					if (msg.type === 'ready' && !didStart) {
						clearTimeout(timer);
						didStart = instance.ready = true;
						resolve();
						this.changed();
					} else if (msg.type === 'sourceRequest' || msg.type === 'result') {
						if (!Number.isSafeInteger(msg.taskId) || msg.taskId < 1 || msg.taskId > instance.lastTaskId) {
							throw new Error('Неизвестное назначение Worker.');
						}
						if (instance.active?.id === msg.taskId) { instance.active.message(msg); }
					} else { throw new Error('Неизвестное сообщение Worker.'); }
				} catch (error) { stop(failed(error)); }
			});
			worker.on('messageerror', reason => stop(failed(reason)));
			worker.on('error', reason => stop(failed(reason)));
			worker.once('exit', code => {
				clearTimeout(timer);
				const reason = stopping ?? failed('Worker завершился до результата (' + code + ').');
				instance.ready = false;
				instance.active?.stop(reason);
				if (!didStart) { reject(reason); }
				slot.instance = undefined;
				close();
				if (this.unavailable) { return; }
				if (!didStart) { this.disable(reason); return; }
				if (reason.code !== 'cancelled') {
					if (slot.retried) { this.disable(reason); return; }
					slot.retried = true;
					void this.spawn(index).catch(error => this.disable(error));
				}
				this.changed();
			});
		});
	}

	execute(task: ExecuteTarget, token: CancellationToken, ruleToken: (id: string) => CancellationToken,
		source: ReadSource): Promise<WorkerResult> {
		if (this.unavailable) { return Promise.reject(this.unavailable); }
		if (!validBslInput(task)) { return Promise.reject(failed('Некорректный план чтения BSL.')); }
		const slot = this.slots.find(({ instance }) => instance?.ready && !instance.active);
		const instance = slot?.instance;
		if (!slot || !instance) { return Promise.reject(failed('Нет свободного Worker.')); }
		const assignment: Assignment = { ...instance.identity, taskId: ++this.nextTask };
		instance.lastTaskId = assignment.taskId;
		const flags = new Int32Array(new SharedArrayBuffer((1 + task.rules.length) * Int32Array.BYTES_PER_ELEMENT));
		const tokens = task.rules.map(rule => ruleToken(rule.id));
		const ids = new Map(task.rules.map(rule => [rule.id, rule]));
		const resource = new AsyncResource('CodeStyleWorkerTarget');
		const subscriptions: Disposable[] = [];
		const reads = new Set<Promise<void>>();
		let timer: NodeJS.Timeout | undefined;
		let stoppedWorker: Promise<void> | undefined;
		let sent = false;
		let lastRequestId = 0;
		let decodeState: 'pending' | 'read' | 'failed' | undefined;
		const active = () => instance.active?.id === assignment.taskId;
		const post = (msg: HostMessage) => {
			try { instance.worker.postMessage(msg); } catch (error) { instance.stop(failed(error)); }
		};
		const refreshCancellation = () => {
			if (!active()) { return; }
			tokens.forEach((t, i) => { if (t.isCancellationRequested) { Atomics.store(flags, i + 1, 1); } });
			if (token.isCancellationRequested || tokens.every(t => t.isCancellationRequested)) { Atomics.store(flags, 0, 1); }
			if (!sent) { return; }
			post({ ...assignment, type: 'cancel' });
			if (Atomics.load(flags, 0) && !timer && active()) {
				timer = setTimeout(() => { if (active()) { instance.stop(cancelled()); } }, CANCEL_GRACE_MS);
			}
		};
		const started = this.observe ? performance.now() : 0;
		const operation = new Promise<WorkerResult>((resolve, reject) => {
			const finish = (error?: WorkerPoolError, result?: WorkerResult) => {
				if (!active()) { return; }
				clearTimeout(timer);
				for (const sub of subscriptions) { sub.dispose(); }
				instance.active = undefined;
				const outcome = Atomics.load(flags, 0) ? cancelled() : error;
				if (outcome) { reject(outcome); } else { resolve(result!); }
				this.changed();
			};
			instance.active = { id: assignment.taskId, stop: error => {
				stoppedWorker = instance.closed;
				finish(error);
			}, message: msg => {
				if (msg.type === 'sourceRequest') {
					if (!ids.has(msg.ruleId) || !Number.isSafeInteger(msg.requestId) ||
						msg.requestId <= lastRequestId || !validRequest(msg.request)) {
						throw new Error('Некорректный запрос данных от Worker.');
					}
					const decode = msg.request.kind === 'decodeBslTarget';
					if ((decode && (!task.bslInput || decodeState)) || (task.bslInput && msg.request.kind === 'readTarget')) {
						throw new Error('Некорректный запрос BSL-входа от Worker.');
					}
					lastRequestId = msg.requestId;
					if (Atomics.load(flags, 0)) { return; }
					if (decode) { decodeState = 'pending'; }
					const respond = (response: Extract<HostMessage, { type: 'sourceResponse' }>) => {
						if (!active() || (decode && Atomics.load(flags, 0))) { return; }
						if (decode) { decodeState = response.ok ? 'read' : 'failed'; }
						post(response);
					};
					const reply = { ...assignment, type: 'sourceResponse', requestId: msg.requestId } as const;
					const read = Promise.resolve().then(() => resource.runInAsyncScope(source, undefined, msg.ruleId, msg.request))
						.then(value => respond({ ...reply, ok: true, value }), (error: unknown) => {
							const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'sourceReadFailed';
							respond({ ...reply, ok: false, error: { code, message: error instanceof Error ? error.message : String(error) } });
						});
					// A VS Code decode may still be running after the cancelled assignment has settled.
					if (!decode) {
						reads.add(read);
						void read.finally(() => reads.delete(read));
					}
					return;
				}
				if (!validBslRead(task, msg) || (!Atomics.load(flags, 0) && decodeState && msg.bslRead?.state !== decodeState)) {
					throw new Error('Некорректное подтверждение чтения BSL от Worker.');
				}
				if (msg.projectKey !== task.project.key || msg.targetKey !== task.target.targetKey ||
					msg.sourceKey !== task.target.sourceKey || !Array.isArray(msg.pairs) || msg.pairs.length !== ids.size ||
					new Set(msg.pairs.map(pair => pair.ruleId)).size !== ids.size || !msg.pairs.every(pair => {
						const rule = ids.get(pair.ruleId);
						return rule && rule.definitionRevision === pair.definitionRevision && rule.settings.revision === pair.settingsRevision &&
							pair.sourceVersion === task.sourceVersion && Array.isArray(pair.issues) &&
							Array.isArray(pair.usedInputs) && Array.isArray(pair.usedRelatedUris) &&
							['completed', 'error', 'stale', 'unsupported', 'skipped', 'cancelled'].includes(pair.status);
					})) { throw new Error('Некорректный пакет результатов Worker.'); }
				if (this.observe && msg.timing) {
					resource.runInAsyncScope(this.observe, undefined, { ...msg.timing, runId: task.runId,
						targetKey: task.target.targetKey, roundTripMs: performance.now() - started });
				}
				slot.retried = false;
				finish(undefined, msg.bslRead ? { pairs: msg.pairs, bslRead: msg.bslRead } : { pairs: msg.pairs });
			} };
			for (const t of new Set([token, ...tokens])) { subscriptions.push(t.onCancellationRequested(refreshCancellation)); }
			refreshCancellation();
			if (Atomics.load(flags, 0)) { finish(cancelled()); return; }
			sent = true;
			post({ ...assignment, type: 'execute', task, flags: flags.buffer, measure: !!this.observe });
		}).finally(async () => {
			await Promise.allSettled([...reads, stoppedWorker]);
			resource.emitDestroy();
			this.operations.delete(operation);
		});
		this.operations.add(operation);
		return operation;
	}

	invalidateRules(id: string, revision: number): void {
		for (const { instance } of this.slots) {
			if (!instance?.ready) { continue; }
			try { instance.worker.postMessage({ ...instance.identity, type: 'invalidateRules', id, revision } satisfies HostMessage); }
			catch (error) { instance.stop(failed(error)); }
		}
	}
	private disable(reason: unknown): WorkerPoolError {
		if (!this.unavailable) {
			this.unavailable = new WorkerPoolError('workerUnavailable', reason instanceof Error ? reason.message : String(reason));
			for (const { instance } of this.slots) { instance?.stop(this.unavailable); }
			this.changed();
		}
		return this.unavailable;
	}
	dispose(): Promise<void> {
		if (!this.closing) {
			this.disable('Пул Worker закрыт.');
			this.listeners.clear();
			this.closing = Promise.allSettled([...this.slots.map(slot => slot.instance?.closed), ...this.operations]).then(() => {});
		}
		return this.closing;
	}
}
