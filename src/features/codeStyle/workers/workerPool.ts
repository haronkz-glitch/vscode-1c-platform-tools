import type { DataOperation } from './dataOperation';
import type { DataClient } from './dataClient';
import { AsyncResource } from 'node:async_hooks';
import type { StoreClient } from './storeClient';
import { CANCEL_GRACE_MS, assignmentFlags, claimAssignment, STOPPING } from './assignmentLifecycle';
import { DispatchClient } from './dispatchClient';
import { Worker, MessageChannel } from 'node:worker_threads';
import type { CancellationToken, Disposable } from 'vscode';
import type { ExecuteTarget, RequestSource, WorkerResult } from '../core/requests/targetData';
import type { ExpectedTarget, Assignment, HostMessage, WorkerIdentity, WorkerMessage, WorkerTiming } from './workerProtocol';
import { restoreResult, validBslRead, validRequest, validResultPairs } from './workerProtocol';

export const WORKER_COUNT = 4;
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
	readonly message: (msg: Exclude<WorkerMessage, { type: 'ready' | 'started' }>) => void;
	readonly stop: (error: WorkerPoolError) => void;
}
interface Instance {
	readonly worker: Worker;
	readonly identity: WorkerIdentity;
	readonly closed: Promise<void>;
	readonly stop: (error: WorkerPoolError) => void;
	readonly channelClosed: () => void;
	ready: boolean;
	lastTaskId: number;
	active?: ActiveTask;
}

/** The dispatcher's ready queues own all waiting targets. This pool only takes immediate assignments. */
export class WorkerPool {
	private readonly generation = ++nextGeneration;
	private nextInstance = 0;
	private nextTask = 0;
	readonly dispatcher?: DispatchClient;
	private dispatcherClosed?: Promise<number>;
	private readonly pending = new Map<number, {
		bind(instance: Instance, msg: Extract<WorkerMessage, { type: 'started' }>): void;
		reject(error?: string): void;
	}>();
	private readonly slots: { instance?: Instance; retried: boolean }[];
	private readonly listeners = new Set<() => void>();
	private readonly operations = new Set<Promise<WorkerResult>>();
	private starting?: Promise<void>;
	private unavailable?: WorkerPoolError;
	private closing?: Promise<void>;

	data?: DataClient;
	private client?: StoreClient;
	get storeClient() { return this.client; }
	set storeClient(client: StoreClient | undefined) {
		this.client = client;
		if (client) {
			client.recovered = id => {
				const slot = this.slots.find(item => item.instance?.identity.workerInstanceId === id);
				if (slot) { slot.retried = false; }
			};
		}
	}
	private readonly sources = new Map<number, (worker: Worker, msg: Extract<WorkerMessage, { type: 'sourceRequest' }>) => void>();

	constructor(readonly entryPath: string, count = WORKER_COUNT,
		private readonly observe?: (sample: WorkerMeasurement) => void, dispatcherPath?: string) {
		if (dispatcherPath) {
			this.dispatcher = new DispatchClient(dispatcherPath, error => this.disable(error),
				(id, error) => { if (!this.storeClient?.reject(id, error)) { this.pending.get(id)?.reject(error); } }, id => {
					const slot = this.slots.find(slot => slot.instance?.identity.workerInstanceId === id);
					slot?.instance?.channelClosed();
				});
			this.dispatcher.terminate = id => {
				this.slots.find(slot => slot.instance?.identity.workerInstanceId === id)?.instance?.stop(cancelled());
			};
		}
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

	restoreAndCountAvailable(): number {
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
		const channel = this.dispatcher && new MessageChannel();
		const dataPort = this.data?.connect(identity);
		const worker = new Worker(this.entryPath, { execArgv: [], workerData: channel ? { ...identity, dispatchPort: channel.port1, dataPort } : identity,
			transferList: [...(channel ? [channel.port1] : []), ...(dataPort ? [dataPort] : [])] });
		let close!: () => void;
		const closed = new Promise<void>(resolve => { close = resolve; });
		await new Promise<void>((resolve, reject) => {
			let stopping: WorkerPoolError | undefined;
			let draining: WorkerPoolError | undefined;
			let didStart = false;
			const timer = setTimeout(() => stop(failed('Worker не подтвердил готовность.')), WORKER_START_TIMEOUT_MS);
			const terminate = () => { void worker.terminate().catch((reason: unknown) => this.disable(reason)); };
			const stop = (error: WorkerPoolError) => {
				if (stopping) { return; }
				stopping = error;
				clearTimeout(timer);
				instance.ready = false;
				instance.active?.stop(error);
				if (!didStart) { reject(error); }
				terminate();
			};
			// The host FIFO can contain completed assignments until the worker emits exit.
			const drain = (error: WorkerPoolError) => {
				if (stopping) { return; }
				if (!channel || !didStart) { stop(error); return; }
				draining ??= error;
				instance.ready = false;
			};
			const channelClosed = () => {
				drain(failed('Канал диспетчера Worker закрыт.'));
				if (!stopping) { terminate(); }
			};
			const instance: Instance = { worker, identity, closed, stop, channelClosed, ready: false, lastTaskId: 0 };
			slot.instance = instance;
			this.storeClient?.connect(identity.workerInstanceId, msg => worker.postMessage(msg, [msg.port]));
			worker.on('message', (msg: WorkerMessage) => {
				if (stopping || this.unavailable) { return; }
				try {
					if (!msg || msg.generation !== identity.generation || msg.workerInstanceId !== identity.workerInstanceId) {
						throw new Error('Неверный идентификатор Worker.');
					}
					if (msg.type === 'ready' && !didStart) {
						clearTimeout(timer);
						didStart = true;
						resolve();
						const ready = () => {
							if (stopping || draining || slot.instance !== instance) { return; }
							instance.ready = true;
							if (channel) { this.dispatcher!.send({ type: 'worker', identity, port: channel.port2 }); }
							this.changed();
						};
						if (this.storeClient) { this.storeClient.whenConnected(identity.workerInstanceId, ready); }
						else { ready(); }
					} else if (this.storeClient && msg.type === 'sourceRequest' && msg.operationId !== undefined) {
						this.sources.get(msg.operationId)?.(worker, msg);
					} else if (msg.type === 'started') {
						const bind = this.pending.get(msg.operationId)?.bind;
						if (!bind || !didStart || instance.active || !Number.isSafeInteger(msg.taskId) || msg.taskId <= instance.lastTaskId) {
							throw new Error('Неизвестное назначение Worker.');
						}
						bind(instance, msg);
					} else if (msg.type === 'sourceRequest' || msg.type === 'result') {
						if (!Number.isSafeInteger(msg.taskId) || msg.taskId < 1 || msg.taskId > instance.lastTaskId) {
							throw new Error('Неизвестное назначение Worker.');
						}
						if (instance.active?.id === msg.taskId) { instance.active.message(msg); }
					} else { throw new Error('Неизвестное сообщение Worker.'); }
				} catch (error) { stop(failed(error)); }
			});
			worker.on('messageerror', reason => stop(failed(reason)));
			worker.on('error', reason => drain(failed(reason)));
			worker.once('exit', code => {
				clearTimeout(timer);
				const reason = stopping ?? draining ?? failed('Worker завершился до результата (' + code + ').');
				instance.ready = false;
				instance.active?.stop(reason);
				this.dispatcher?.send({ type: 'exit', workerInstanceId: identity.workerInstanceId });
				if (!didStart) { reject(reason); }
				this.storeClient?.disconnect(identity.workerInstanceId);
				slot.instance = undefined;
				close();
				if (this.unavailable) { return; }
				if (!didStart) { this.disable(reason); return; }
				if (reason.code === 'cancelled' && this.dispatcher) {
					void this.spawn(index).catch(error => this.disable(error));
				} else if (reason.code !== 'cancelled') {
					if (slot.retried) { this.disable(reason); return; }
					slot.retried = true;
					void this.spawn(index).catch(error => this.disable(error));
				}
				this.changed();
			});
		});
	}

	execute(task: ExecuteTarget, token: CancellationToken, ruleToken: (id: string) => CancellationToken,
		source: RequestSource, admittedOperation?: number, data?: DataOperation): Promise<WorkerResult> {
		// Validation retains the original descriptor and rules, never the prefetched payload.
		const { target, runId, project, rules, sourceVersion, targetUri, bslInput } = task;
		return this.submit({ target, runId, project, rules, sourceVersion, targetUri, bslInput },
			token, ruleToken, source, admittedOperation, task, data);
	}

	private async dispatchTarget(task: ExpectedTarget, token: CancellationToken, source: RequestSource,
		data: DataOperation, prepared?: ExecuteTarget): Promise<WorkerResult> {
		const store = this.storeClient!, dispatcher = this.dispatcher!;
		const { operationId } = data.context;
		const { flags, plan } = data;
		const { storeGeneration } = plan!;
		const seen = new Set<number>();
		let decoded = false;
		const sendCancel = () => dispatcher.send({ type: 'cancel', operationId });
		const cancel = token.onCancellationRequested(sendCancel);
		this.sources.set(operationId, (worker, msg) => {
			const { taskId, generation, workerInstanceId, ruleId, requestId, request } = msg;
			const assignment = { generation, workerInstanceId, taskId, operationId, requestId };
			const decode = request.kind === 'decodeBslTarget';
			if (seen.has(requestId) || !Number.isSafeInteger(requestId) || requestId < 1 || !validRequest(request) ||
				decode && (!task.bslInput || decoded) || task.bslInput && request.kind === 'readTarget') {
				store.reject(operationId, 'Некорректный запрос Worker.');
				return;
			}
			seen.add(requestId);
			if (decode) { decoded = true; }
			void dispatcher.authorize({ ...assignment, type: 'authorizeHost', ruleId }).then(async ok => {
				if (!ok || !this.sources.has(operationId) || Atomics.load(flags, 0)) { return; }
				let response: Extract<HostMessage, { type: 'sourceResponse' }>;
				try {
					const value = await source(ruleId, request);
					response = { ...assignment, type: 'sourceResponse', ok: true, value };
				} catch (e) {
					const code = e instanceof Error && 'code' in e && typeof e.code === 'string' ? e.code : 'sourceReadFailed';
					response = { ...assignment, type: 'sourceResponse', ok: false, error: { code, message: e instanceof Error ? e.message : String(e) } };
				}
				if (!this.sources.has(operationId) || Atomics.load(flags, 0)) { return; }
				store.hostFact({ ...assignment, type: 'hostFact', runId: task.runId, storeGeneration, ruleId, kind: request.kind, ok: response.ok,
					related: decode ? undefined : data.hostReads?.(ruleId), inputs: decode ? undefined : data.inputFacts() });
				worker.postMessage(response);
			}).catch(error => store.reject(operationId, String(error)));
		});
		try {
			void this.start().catch(error => this.disable(error));
			data.assertCurrent();
			const { project, ...wire } = task;
			if (project.key !== task.target.projectKey || data.project.key !== project.key ||
				data.context.target.targetKey !== wire.target.targetKey || data.context.target.sourceKey !== wire.target.sourceKey ||
				data.context.target.uri !== wire.target.uri || data.context.target.sourceKind !== wire.target.sourceKind ||
				data.context.target.sourceVersion !== wire.target.sourceVersion) { throw failed('Чужая цель Store.'); }
			const done = store.register({ ...plan!, type: 'register', operationId, task: wire, flags: flags.buffer,
				inputs: data.inputFacts(), prefetched: [...data.prefetchKeys(), ...Object.keys(prepared?.prefetched ?? {})] });
			const common = { operationId, storeGeneration, flags: flags.buffer, measure: !!this.observe };
			if (task.target.sourceKind === 'metadata' || task.target.sourceKind === 'form') {
				dispatcher.send({ ...common, type: 'permit', rules: data.permittedRules(), gate: data.gate!.buffer,
					runId: task.runId, targetKey: task.target.targetKey });
			} else {
				const indices = task.rules.map(rule => data.index(rule.id));
				dispatcher.send(prepared ? { ...common, type: 'ready', task: prepared, indices } :
					{ ...common, type: 'bind', ids: task.rules.map(rule => rule.id), indices });
			}
			await done;
			return { pairs: [] };
		} finally {
			cancel.dispose();
			this.sources.delete(operationId);
			dispatcher.clearRequests(operationId);
		}
	}

	submit(task: ExpectedTarget, token: CancellationToken, ruleToken: (id: string) => CancellationToken,
		source: RequestSource, admittedOperation?: number, prepared?: ExecuteTarget, data?: DataOperation): Promise<WorkerResult> {
		if (this.unavailable) { return Promise.reject(this.unavailable); }
		if (this.storeClient) {
			if (!data?.plan) { return Promise.reject(failed('Не зарегистрирована операция Store.')); }
			return this.dispatchTarget(task, token, source, data, prepared);
		}
		const dispatcher = this.dispatcher;
		const operationId = admittedOperation ?? dispatcher?.nextId();
		let instance!: Instance, assignment!: Assignment;
		if (!dispatcher) {
			const slot = this.slots.find(({ instance }) => instance?.ready && !instance.active);
			if (!slot?.instance) { return Promise.reject(failed('Нет свободного Worker.')); }
			instance = slot.instance;
			assignment = { ...instance.identity, taskId: ++this.nextTask };
			instance.lastTaskId = assignment.taskId;
		} else { void this.start().catch(error => this.disable(error)); }
		const metadata = data && (task.target.sourceKind === 'metadata' || task.target.sourceKind === 'form') ? data : undefined;
		const flags = data?.flags ?? assignmentFlags(task.rules.length, !!dispatcher);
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
		let finished = false;
		const active = () => !finished && (!instance || instance.active?.id === assignment.taskId);
		const post = (msg: HostMessage) => {
			try { instance.worker.postMessage(msg); } catch (error) { instance.stop(failed(error)); }
		};
		const handleSourceRequest = (msg: Extract<WorkerMessage, { type: 'sourceRequest' }>): void => {
			if (!ids.has(msg.ruleId) || !Number.isSafeInteger(msg.requestId) ||
				msg.requestId <= lastRequestId || !validRequest(msg.request)) {
				throw new Error('Некорректный запрос данных от Worker.');
			}
			const decode = msg.request.kind === 'decodeBslTarget';
			if ((decode && (!task.bslInput || decodeState)) || (task.bslInput && msg.request.kind === 'readTarget')) {
				throw new Error('Некорректный запрос BSL-входа от Worker.');
			}
			lastRequestId = msg.requestId;
			if (!instance.ready) { return; }
			if (Atomics.load(flags, 0)) { return; }
			if (decode) { decodeState = 'pending'; }
			const respond = (response: Extract<HostMessage, { type: 'sourceResponse' }>) => {
				if (!active() || Atomics.load(flags, 0)) { return; }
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
		};
		const refreshCancellation = () => {
			if (!active()) { return; }
			tokens.forEach((t, i) => { if (t.isCancellationRequested && !data) { Atomics.store(flags, i + 1, 1); } });
			if (token.isCancellationRequested || tokens.every(t => t.isCancellationRequested)) { Atomics.store(flags, 0, 1); }
			if (!sent) {
				if (dispatcher && Atomics.load(flags, 0)) { dispatcher.send({ type: 'cancel', operationId: operationId! }); }
				return;
			}
			post({ ...assignment, type: 'cancel' });
			if (Atomics.load(flags, 0) && !timer && active()) {
				timer = setTimeout(() => {
					if (active() && (!dispatcher || claimAssignment(flags, STOPPING))) { instance.stop(cancelled()); }
				}, CANCEL_GRACE_MS);
			}
		};
		const started = this.observe ? performance.now() : 0;
		let receipt: Promise<void> | undefined;
		const operation = new Promise<WorkerResult>((resolve, reject) => {
			const finish = (error?: WorkerPoolError, result?: WorkerResult) => {
				if (!active()) { return; }
				clearTimeout(timer);
				for (const sub of subscriptions) { sub.dispose(); }
				finished = true;
				if (dispatcher) { this.pending.delete(operationId!); }
				if (instance) { instance.active = undefined; }
				const outcome = Atomics.load(flags, 0) ? cancelled() : error;
				if (outcome) { reject(outcome); } else { resolve(result!); }
				this.changed();
			};
			const context: ActiveTask = { get id() { return assignment.taskId; }, stop: error => {
				stoppedWorker = instance.closed;
				finish(error);
			}, message: msg => {
				if (msg.type === 'sourceRequest') { handleSourceRequest(msg); return; }
				if (!validBslRead(task, msg) || (!Atomics.load(flags, 0) && decodeState && msg.bslRead?.state !== decodeState)) {
					throw new Error('Некорректное подтверждение чтения BSL от Worker.');
				}
				if (!validResultPairs(task, msg, ids)) { throw new Error('Некорректный пакет результатов Worker.'); }
				const result = restoreResult(task, msg, ids);
				if (this.observe && msg.timing) {
					resource.runInAsyncScope(this.observe, undefined, { ...msg.timing, runId: task.runId,
						targetKey: task.target.targetKey, roundTripMs: performance.now() - started });
				}
				this.slots.find(slot => slot.instance === instance)!.retried = false;
				if (msg.dataReads && !data) { throw new Error('Неожиданное чтение Data.'); }
				finish(undefined, result);
				if (msg.dataReads && !Atomics.load(flags, 0)) { receipt = data!.join(assignment); }
			} };
			if (dispatcher) {
				const bind = (worker: Instance, msg: Extract<WorkerMessage, { type: 'started' }>) => {
					const assigned = new Set<string>();
					for (const ref of msg.rules) {
						const expected = ids.get(ref.id);
						if (!expected || assigned.has(ref.id) || expected.definitionRevision !== ref.definitionRevision ||
							expected.settings.revision !== ref.settingsRevision) { throw new Error('Неверное правило Worker.'); }
						assigned.add(ref.id);
					}
					if (!assigned.size) { throw new Error('Нет правил Worker.'); }
					task.rules.forEach((rule, i) => {
						if (!assigned.has(rule.id)) {
							if (!Atomics.load(flags, data?.index(rule.id) ?? i + 1)) { throw new Error('Пропущено правило Worker.'); }
							ids.delete(rule.id);
						}
					});
					this.pending.delete(operationId!);
					instance = worker;
					assignment = { ...instance.identity, taskId: msg.taskId };
					instance.lastTaskId = msg.taskId;
					instance.active = context;
					sent = true;
					if (flags.subarray(0, -1).some(Boolean)) { refreshCancellation(); }
				};
				this.pending.set(operationId!, { bind, reject: error => finish(error ? failed(error) : cancelled()) });
			} else { instance.active = context; }
			for (const t of new Set([token, ...tokens])) { subscriptions.push(t.onCancellationRequested(refreshCancellation)); }
			refreshCancellation();
			if (Atomics.load(flags, 0)) { finish(cancelled()); return; }
			if (dispatcher) {
				const common = { operationId: operationId!, flags: flags.buffer as SharedArrayBuffer, measure: !!this.observe };
				if (metadata) {
					try { metadata.assertCurrent(); } catch (reason) { finish(failed(reason)); return; }
					dispatcher.send({ ...common, type: 'permit', rules: metadata.permittedRules(), gate: metadata.gate!.buffer,
						runId: task.runId, targetKey: task.target.targetKey });
					return;
				}
				const submission = data ? { ...common, indices: task.rules.map(rule => data.index(rule.id)) } : common;
				dispatcher.send(prepared
					? { ...submission, type: 'ready', task: prepared }
					: { ...submission, type: 'bind', ids: [...ids.keys()] });
				prepared = undefined;
				return;
			}
			sent = true;
			post({ ...assignment, type: 'execute', task: prepared!, flags: flags.buffer, measure: !!this.observe });
		}).then(async result => { if (receipt) { await receipt; } return result; }).finally(async () => {
			await Promise.allSettled([...reads, stoppedWorker]);
			if (dispatcher && admittedOperation === undefined) { dispatcher.send({ type: 'release', operationId: operationId! }); }
			resource.emitDestroy();
			this.operations.delete(operation);
		});
		this.operations.add(operation);
		return operation;
	}

	invalidateRules(id: string, revision: number): void {
		this.data?.send({ type: 'invalidate', id, revision });
		for (const { instance } of this.slots) {
			if (!instance?.ready) { continue; }
			try { instance.worker.postMessage({ ...instance.identity, type: 'invalidateRules', id, revision } satisfies HostMessage); }
			catch (error) { instance.stop(failed(error)); }
		}
	}
	private disable(reason: unknown): WorkerPoolError {
		if (!this.unavailable) {
			this.unavailable = new WorkerPoolError('workerUnavailable', reason instanceof Error ? reason.message : String(reason));
			this.dispatcherClosed = this.dispatcher?.stop(this.unavailable);
			for (const entry of this.pending.values()) { entry.reject(this.unavailable.message); }
			for (const { instance } of this.slots) { instance?.stop(this.unavailable); }
			this.changed();
		}
		return this.unavailable;
	}
	dispose(): Promise<void> {
		if (!this.closing) {
			this.disable('Пул Worker закрыт.');
			this.listeners.clear();
			this.closing = Promise.allSettled([this.dispatcherClosed, ...this.slots.map(slot => slot.instance?.closed), ...this.operations]).then(() => {});
		}
		return this.closing;
	}
}
