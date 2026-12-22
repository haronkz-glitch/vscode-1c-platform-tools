import { AsyncResource } from 'node:async_hooks';
import { Worker } from 'node:worker_threads';
import type { CancellationToken } from 'vscode';
import type { SourceKind } from '../contracts/targets';
import type { DispatchMessage, DispatchReply } from './dispatcherProtocol';

type Activation = Extract<DispatchReply, { type: 'activate' }>;
type Listener = { receive(message: DispatchReply): void; fail(reason: unknown): void };

/** The host keeps callbacks and scan ledgers, never a cursor over undispatched files. */
export class DispatchClient {
	private thread?: Worker;
	private failure?: Error;
	private sequence = 0;
	private readonly transferred = new Set<number>();
	private readonly authorizations = new Map<string, (ok: boolean) => void>();
	terminate?: (workerInstanceId: number) => void;
	transfer(operationId: number) { this.transferred.add(operationId); }
	private release(operationId: number) {
		if (!this.transferred.delete(operationId)) { this.send({ type: 'release', operationId }); }
	}
	authorize(message: Extract<DispatchMessage, { type: 'authorizeHost' }>) {
		return new Promise<boolean>(resolve => {
			this.authorizations.set(message.operationId + ':' + message.requestId, resolve);
			this.send(message);
		});
	}
	clearRequests(operationId: number) {
		for (const [key, resolve] of this.authorizations) {
			if (key.startsWith(operationId + ':')) { this.authorizations.delete(key); resolve(false); }
		}
	}
	private readonly scans = new Map<number, Listener>();
	private readonly requests = new Map<number, Listener>();

	constructor(private readonly path: string, private readonly disable: (reason: unknown) => void,
		private readonly reject: (operationId: number, error?: string) => void,
		private readonly channelClosed: (workerInstanceId: number) => void) {}

	nextId() { return ++this.sequence; }

	private start() {
		const thread = new Worker(this.path, { execArgv: [] });
		thread.on('error', this.disable);
		thread.on('messageerror', this.disable);
		thread.once('exit', code => this.disable(new Error('Диспетчер завершился (' + code + ').')));
		thread.on('message', (message: DispatchReply) => {
			if (message.type === 'authorized') {
				const key = message.operationId + ':' + message.requestId;
				this.authorizations.get(key)?.(message.ok);
				this.authorizations.delete(key);
			} else if (message.type === 'terminate') { this.terminate?.(message.workerInstanceId); }
			else if (message.type === 'channelClosed') { this.channelClosed(message.workerInstanceId); }
			else if (message.type === 'reject') {
				const request = this.requests.get(message.operationId);
				if (request) { request.fail(new Error(message.error)); }
				else { this.reject(message.operationId, message.error); }
			}
			else if (message.type === 'attemptFailed') {
				this.scans.get(message.attempt)?.fail(new Error('Хранилище Code Style недоступно.'));
			}
			else if (message.type === 'admit') { this.requests.get(message.operationId)?.receive(message); }
			else { this.scans.get(message.attempt)?.receive(message); }
		});
		return thread;
	}

	send(message: DispatchMessage) {
		if (this.failure) { return; }
		try {
			this.thread ??= this.start();
			this.thread.postMessage(message, 'port' in message ? [message.port] : []);
		} catch (error) {
			if (message.type === 'permit' || message.type === 'ready' || message.type === 'bind') {
				this.reject(message.operationId, String(error));
			} else { this.disable(error); }
		}
	}

	run<T>(kind: SourceKind, limit: number, token: CancellationToken, cancelled: symbol,
		callback: (operationId?: number) => Promise<T>, storeGeneration?: number): Promise<T> {
		if (this.failure) { return Promise.reject(this.failure); }
		const operationId = this.nextId();
		const execute = AsyncResource.bind(callback);
		return new Promise<T>((resolve, reject) => {
			const clear = () => {
				sub.dispose();
				this.requests.delete(operationId);
			};
			const release = () => this.release(operationId);
			const sub = token.onCancellationRequested(() => { clear(); release(); reject(cancelled); });
			this.requests.set(operationId, {
				receive: () => {
					clear();
					void Promise.resolve().then(() => execute(operationId)).then(resolve, reject).finally(release);
				},
				fail: error => { clear(); reject(error); },
			});
			this.send({ type: 'request', operationId, kind, limit, storeGeneration });
		});
	}

	open(id: number, activate: (message: Activation) => Promise<void>, close: () => void) {
		const attempt = this.nextId();
		const execute = AsyncResource.bind(activate);
		let revision = 0, active = 0, receivedDrain = false;
		let failure: unknown;
		let finish!: () => void;
		const drained = new Promise<void>(resolve => { finish = resolve; });
		const end = () => {
			this.scans.delete(attempt);
			close();
			this.send({ type: 'close', attempt });
			finish();
		};
		this.scans.set(attempt, {
			receive: message => {
				if (message.type === 'drain' && revision === message.revision) {
					receivedDrain = true;
					if (!active) { end(); }
				}
				if (message.type !== 'activate' || failure) { return; }
				active++;
				void execute(message).finally(() => {
					active--;
					this.release(message.operationId);
					if ((receivedDrain || failure) && !active) { end(); }
				});
			},
			fail: error => {
				failure = error;
				if (!active) { end(); }
			},
		});
		if (this.failure) { failure = this.failure; end(); }
		else { this.send({ type: 'open', attempt, id }); }
		return {
			get failure() { return failure; },
			drained,
			send: (message: { type: 'end' | 'abort' } | Pick<Extract<DispatchMessage, { type: 'batch' }>, 'type' | 'entries'> |
				Pick<Extract<DispatchMessage, { type: 'revoke' }>, 'type' | 'change'> |
				Pick<Extract<DispatchMessage, { type: 'update' }>, 'type' | 'update'>) => {
				if (failure || !this.scans.has(attempt)) { return; }
				if (message.type === 'update') { receivedDrain = false; revision = Math.max(revision, message.update.sequence); }
				this.send({ ...message, attempt });
			},
		};
	}

	stop(error: Error) {
		this.failure = error;
		for (const listener of this.requests.values()) { listener.fail(error); }
		for (const listener of this.scans.values()) { listener.fail(error); }
		return this.thread?.terminate();
	}
}
