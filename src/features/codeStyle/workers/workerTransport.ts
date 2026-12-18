import { parentPort, threadId, workerData } from 'node:worker_threads';
import type { CancellationToken, Disposable } from 'vscode';
import { SourceDataError } from '../core/sourceError';
import type { RequestSource, SourceValue } from '../core/requests/targetData';
import { claimAssignment, RESULT_POSTED } from './assignmentLifecycle';
import type { FinishedAssignment } from './dispatcherProtocol';
import { isDecodedBslTarget, validBslInput, type Assignment, type Execute, type HostMessage,
	type WorkerBslTiming, type WorkerIdentity, type WorkerMessage } from './workerProtocol';

class FlagToken implements CancellationToken {
	private readonly listeners = new Set<() => void>();
	constructor(private readonly flags: Int32Array, private readonly index = 0) {}

	get isCancellationRequested(): boolean {
		return !!(Atomics.load(this.flags, 0) || (this.index && Atomics.load(this.flags, this.index)));
	}
	readonly onCancellationRequested: CancellationToken['onCancellationRequested'] = (fn, thisArg, disposables) => {
		const notify = () => fn.call(thisArg, undefined);
		const sub: Disposable = { dispose: () => { this.listeners.delete(notify); } };
		this.listeners.add(notify);
		disposables?.push(sub);
		if (this.isCancellationRequested) { queueMicrotask(() => this.refresh()); }
		return sub;
	};
	refresh(): void {
		if (this.isCancellationRequested) {
			for (const fn of [...this.listeners]) { if (this.listeners.delete(fn)) { fn(); } }
		}
	}
	clear(): void { this.listeners.clear(); }
}

export function serveWorker(execute: Execute, invalidate: (id: string, revision: number) => void): void {
	const port = parentPort!;
	const { dispatchPort, generation, workerInstanceId } = workerData;
	const identity: WorkerIdentity = { generation, workerInstanceId };
	const post = (message: WorkerMessage) => port.postMessage(message);
	let current: { id: number; cancel(): void; respond(message: Extract<HostMessage, { type: 'sourceResponse' }>): void } | undefined;
	const invalidations: { id: string; revision: number }[] = [];

	const run = async (msg: Extract<HostMessage, { type: 'execute' }>) => {
		if (current) { throw new Error('Worker уже исполняет цель.'); }
		const { task, taskId } = msg;
		if (!validBslInput(task)) { throw new Error('Некорректный план чтения BSL.'); }
		const assignment: Assignment = { ...identity, taskId };
		if (dispatchPort) {
			post({ ...assignment, type: 'started', operationId: msg.operationId!,
				rules: task.rules.map(({ id, definitionRevision, settings }) => ({ id, definitionRevision, settingsRevision: settings.revision })) });
		}
		const flags = new Int32Array(msg.flags);
		const targetToken = new FlagToken(flags);
		const tokens = new Map(task.rules.map((rule, index) => [rule.id, new FlagToken(flags, msg.indices?.[index] ?? index + 1)]));
		const pending = new Map<number, { decode: boolean; resolve(value: SourceValue): void; reject(error: Error): void }>();
		const reads = new Set<Promise<SourceValue>>();
		let seq = 0;
		let sourceMs = 0;
		const started = msg.measure ? performance.now() : 0;
		const bslTiming: WorkerBslTiming | undefined = msg.measure && task.bslInput ? {} : undefined;
		const clearPending = () => {
			for (const read of pending.values()) { read.reject(new SourceDataError('cancelled', 'Операция отменена.')); }
			pending.clear();
		};
		const cancel = () => {
			targetToken.refresh();
			for (const token of tokens.values()) { token.refresh(); }
			if (targetToken.isCancellationRequested) { clearPending(); }
		};
		current = { id: taskId, cancel, respond: response => {
			const read = pending.get(response.requestId);
			if (!read) {
				if (!targetToken.isCancellationRequested) { throw new Error('Неизвестный ответ источника.'); }
				return;
			}
			if (read.decode && (response.ok === true ? !isDecodedBslTarget(response.value) :
				response.ok !== false || typeof response.error?.code !== 'string' || !response.error.code ||
				typeof response.error.message !== 'string')) { throw new Error('Некорректный ответ декодирования BSL.'); }
			pending.delete(response.requestId);
			if (response.ok) { read.resolve(response.value); }
			else { read.reject(new SourceDataError(response.error.code, response.error.message)); }
		} };
		const source: RequestSource = (ruleId, request) => {
			const at = msg.measure ? performance.now() : 0;
			const read = new Promise<SourceValue>((resolve, reject) => {
				if (current?.id !== taskId || targetToken.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
				const requestId = ++seq;
				pending.set(requestId, { decode: request.kind === 'decodeBslTarget', resolve, reject });
				try { post({ ...assignment, type: 'sourceRequest', requestId, ruleId, request }); }
				catch (error) { pending.delete(requestId); throw error; }
			});
			reads.add(read);
			const complete = () => {
				reads.delete(read);
				if (msg.measure) { sourceMs += performance.now() - at; }
			};
			void read.then(complete, complete);
			return read;
		};
		try {
			const result = await execute(task, targetToken, id => tokens.get(id)!, source, bslTiming);
			await Promise.allSettled(reads);
			const timing = msg.measure ? { ...bslTiming, workerMs: performance.now() - started, sourceMs,
				heapUsed: process.memoryUsage().heapUsed, threadId } : undefined;
			current = undefined;
			for (const { id, revision } of invalidations.splice(0)) { invalidate(id, revision); }
			post({ ...assignment, type: 'result', projectKey: task.project.key, sourceKey: task.target.sourceKey,
				targetKey: task.target.targetKey, ...result, timing });
		} finally {
			current = undefined;
			clearPending();
			targetToken.clear();
			for (const token of tokens.values()) { token.clear(); }
		}
		if (dispatchPort && claimAssignment(flags, RESULT_POSTED)) {
			dispatchPort.postMessage({ ...assignment, type: 'finishedAssignment', operationId: msg.operationId! } satisfies FinishedAssignment);
		}
	};
	const receive = (msg: HostMessage) => {
		if (!msg || msg.generation !== identity.generation || msg.workerInstanceId !== identity.workerInstanceId) {
			throw new Error('Неверный идентификатор Worker.');
		}
		switch (msg.type) {
			case 'execute':
				// An uncloneable result must produce an observable thread failure.
				void run(msg).catch(error => queueMicrotask(() => { throw error; }));
				break;
			case 'sourceResponse': if (current?.id === msg.taskId) { current.respond(msg); } break;
			case 'cancel': if (current?.id === msg.taskId) { current.cancel(); } break;
			case 'invalidateRules':
				if (current) { invalidations.push({ id: msg.id, revision: msg.revision }); }
				else { invalidate(msg.id, msg.revision); }
				break;
			default: throw new Error('Неизвестное сообщение Extension Host.');
		}
	};
	port.on('message', receive);
	dispatchPort?.on('message', receive);
	dispatchPort?.on('messageerror', (error: Error) => { throw error; });
	dispatchPort?.on('close', () => { throw new Error('Канал диспетчера закрыт.'); });
	port.on('messageerror', error => { throw error; });
	post({ ...identity, type: 'ready' });
}
