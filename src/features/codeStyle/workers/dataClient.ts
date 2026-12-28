import { advanceFileGeneration } from '../core/store/fileFacts';
import { MessageChannel, Worker, type MessagePort } from 'node:worker_threads';
import * as vscode from 'vscode';
import { registerMdSparrowReaderStop } from '../../metadata/mdSparrowRunner';
import { clearMdSparrowJarCache } from '../../metadata/mdSparrowBootstrap';
import { MetadataEnvironment, watchSupport } from '../sources/metadata/metadataReads';
import { sourceInputs } from '../sources/freshness/inputs';
import { excludedDirectories, filePath } from '../sources/project/projectSource';
import { canonicalFileUri } from '../core/identity';
import { checkCancellation, SourceDataError, sourceError } from '../core/sourceError';
import type { ProjectRef, SourceRef } from '../contracts/targets';
import { unpackInventorySlice } from './inventorySlice';
import type { InventorySlice } from '../contracts/inputs';
import type { SourceInventory, SourceProvider, SourceSelection } from '../contracts/sourceProvider';
import type { IssueStore } from '../core/issueStore';
import type { DispatchClient } from './dispatchClient';
import type { WorkerIdentity } from './workerProtocol';
import type { Command, Control, ProjectScope, Reply, Response, Slice, SliceLookup } from './dataProtocol';
import type { DataOperation } from './dataOperation';

type Token = vscode.CancellationToken;

export class DataClient implements SourceProvider {
	readonly kind = 'metadata';
	private readonly staged = new Map<string, ProjectScope>();
	private readonly projects = new Map<string, ProjectRef>();
	private readonly environments = new Map<string, Promise<void>>();
	private readonly watches = new Map<string, vscode.Disposable>();
	private readonly retained = new Map<string, Map<string, () => void>>();
	private readonly operations = new Map<number, DataOperation>();
	private readonly calls = new Map<number, { resolve(value?: Response): void; reject(reason: Error): void }>();
	private readonly environment: MetadataEnvironment;
	private readonly stopHook;
	private readonly generations = new Map<string, number>();
	private readonly watching = new Map<string, boolean>();
	private worker?: Worker;
	private failure?: Error;
	private disposed = false;
	private serial = 0;
	private published = false;
	private stopping?: Promise<void>;
	private repair?: Promise<void>;

	constructor(private readonly context: vscode.ExtensionContext, private readonly path: string,
		private readonly dispatcher: DispatchClient, private readonly store: Pick<IssueStore, 'inventoryRevision' | 'retainInput' | 'fileGeneration' | 'isDirtyFile'>,
		environmentChanged?: () => void) {
		this.environment = new MetadataEnvironment(context, () => { environmentChanged?.(); void this.stop('drain').catch(error => this.fail(error)); });
		this.stopHook = registerMdSparrowReaderStop(mode => this.stop(mode));
	}

	start() {
		if (this.failure) { throw this.failure; }
		if (this.worker) { return; }
		const dirty = vscode.workspace.textDocuments.filter(item => item.isDirty && item.uri.scheme === 'file')
			.map(item => canonicalFileUri(item.uri.toString()));
		const worker = this.worker = new Worker(this.path, { execArgv: [], workerData: { role: 'data', dirty, generations: this.generations } });
		worker.on('message', (msg: Reply) => this.receive(msg));
		worker.on('error', error => this.fail(error instanceof Error ? error : new Error(String(error))));
		worker.on('messageerror', error => this.fail(error));
		worker.once('exit', () => this.fail(new Error('Воркер метаданных завершён.')));
		const { port1, port2 } = new MessageChannel();
		this.dispatcher.send({ type: 'data', port: port1 });
		this.send({ type: 'dispatcher', port: port2 });
		for (const [key, watching] of this.watching) { this.send({ type: 'watching', key, watching }); }
	}

	private fail(reason: Error) {
		this.failure ??= reason;
		for (const call of this.calls.values()) { call.reject(reason); }
		this.calls.clear();
		for (const op of this.operations.values()) { op.fail(reason); }
	}

	send(message: Control) {
		if (!this.failure) { this.worker?.postMessage(message, 'port' in message ? [message.port] : []); }
	}

	connect(identity: WorkerIdentity): MessagePort {
		this.start();
		const { port1, port2 } = new MessageChannel();
		this.send({ type: 'compute', identity, port: port1 });
		return port2;
	}

	project(project: ProjectRef, lazy = false) {
		const { key } = project;
		let scope = this.staged.get(key);
		if (this.projects.get(key) !== project) {
			this.projects.set(key, project);
			scope = { stamp: ++this.serial, directories: excludedDirectories(project), revision: this.store.inventoryRevision(key) };
			this.dispatcher.send({ type: 'scope', key, scope });
			if (lazy) { this.staged.set(key, scope); return; }
		}
		if (lazy || !scope) { return; }
		this.start();
		this.staged.delete(key);
		this.send({ type: 'project', project, ...scope });
	}

	register(op: DataOperation) {
		this.project(op.project, op.context.target.sourceKind === 'bsl');
		this.operations.set(op.context.operationId, op);
	}

	refresh(operationId: number) {
		this.send({ type: 'refresh', operationId });
		this.dispatcher.send({ type: 'wake', operationId });
	}

	close(id: number, participated: boolean) {
		this.operations.delete(id);
		if (participated) { this.send({ type: 'close', operationId: id }); }
	}

	private receive(msg: Reply) {
		if (msg.type === 'control') {
			void this.control(msg).then(() => this.send({ type: 'ack', id: msg.id }), reason => {
				const { code, message } = sourceError(reason);
				this.send({ type: 'ack', id: msg.id, error: { code, message } });
			});
		} else if (msg.type === 'reply') {
			const entry = this.calls.get(msg.id);
			this.calls.delete(msg.id);
			if (msg.error) { entry?.reject(new SourceDataError(msg.error.code, msg.error.message)); }
			else { entry?.resolve(msg.value); }
		} else if (msg.type === 'failed') {
			this.operations.get(msg.operationId)?.fail(new SourceDataError(msg.error.code, msg.error.message));
		} else {
			this.operations.get(msg.receipt.operationId)?.receive(msg.receipt);
		}
	}

	async call<T extends Response>(command: Command, token?: Token): Promise<T> {
		if (token) { checkCancellation(token); }
		this.start();
		const id = ++this.serial;
		const sub = token?.onCancellationRequested(() => this.send({ type: 'cancelCall', id }));
		try {
			return await new Promise<T>((resolve, reject) => {
				this.calls.set(id, { resolve: value => resolve(value as T), reject });
				this.send({ type: 'call', id, command });
			});
		} finally { this.calls.delete(id); sub?.dispose(); }
	}

	private async control({ kind, key, operationId }: Extract<Reply, { type: 'control' }>) {
		if (this.disposed) { throw new SourceDataError('cancelled', 'Сервис метаданных закрыт.'); }
		if (kind === 'unwatch') {
			this.watches.get(key)?.dispose();
			this.watches.delete(key);
			return;
		}
		if (kind === 'watch') {
			if (!this.watches.has(key)) { this.watches.set(key, watchSupport(key, file => this.fileChanged(file, false))); }
			return;
		}
		if (kind === 'retain') {
			const operation = this.operations.get(operationId!);
			if (!operation) { throw new SourceDataError('cancelled', 'Операция закрыта.'); }
			const projectKey = operation.project.key;
			let inputs = this.retained.get(projectKey);
			if (!inputs) { this.retained.set(projectKey, inputs = new Map()); }
			if (!inputs.has(key)) { inputs.set(key, this.store.retainInput(projectKey, key)); }
			return;
		}
		if (kind === 'repair') {
			this.repair ??= clearMdSparrowJarCache(this.context).finally(() => { this.repair = undefined; });
			await this.repair;
			this.environments.delete(key);
		}
		await this.initialize(key);
	}

	private async initialize(key: string) {
		while (this.stopping) { await this.stopping; }
		let pending = this.environments.get(key);
		if (!pending) {
			const project = this.projects.get(key);
			if (!project) { throw new SourceDataError('staleSource', 'Проект закрыт.'); }
			const source = new vscode.CancellationTokenSource();
			pending = this.environment.environment(project, source.token).then(({ runtime, support, stamp, current }) => {
				current();
				if (this.environments.get(key) !== pending) { throw new SourceDataError('staleSource', 'Среда изменена.'); }
				const storage = (this.context.storageUri ?? this.context.globalStorageUri).fsPath;
				this.published = true;
				this.send({ type: 'environment', key, value: { runtime, support, stamp, storage } });
			}).catch(error => {
				if (this.environments.get(key) === pending) { this.environments.delete(key); }
				throw error;
			}).finally(() => source.dispose());
			this.environments.set(key, pending);
		}
		await pending;
	}

	private async stop(mode: 'drain' | 'now') {
		if (this.stopping) {
			if (mode === 'now') { this.send({ type: 'interrupt' }); }
			return this.stopping;
		}
		// The initial JAR install calls the same stop hook before Data has a runtime.
		if (!this.published) { return; }
		this.environment.clearRuntime();
		this.environments.clear();
		// Only a successful reply releases the runtime, including for subsequent cleanup attempts.
		let timer: NodeJS.Timeout;
		const timeout = new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(new Error('Data не подтвердил остановку Java. Замена компонентов заблокирована.')), 90_000);
		});
		this.stopping = Promise.race([this.call<undefined>({ type: 'stop', mode }), timeout])
			.finally(() => clearTimeout(timer))
			.then(() => {
				this.published = false;
				this.stopping = undefined;
			});
		return this.stopping;
	}

	fileChanged(file: string, structural: boolean) { this.send({ type: 'file', file, structural }); }
	sourceWatchChanged(key: string, watching: boolean) {
		this.watching.set(key, watching);
		this.send({ type: 'watching', key, watching });
	}
	dirty(uri: string, dirty: boolean) {
		this.send({ type: 'dirty', uri, dirty });
		if (dirty) { this.revoke(uri); }
	}
	current(file: { uri: string; generation: number }) {
		return this.store.fileGeneration(file.uri) === file.generation && !this.store.isDirtyFile(file.uri);
	}

	private revoke(uri: string) {
		for (const op of this.operations.values()) { op.revoke(uri); }
	}
	changed(message: Extract<Control, { type: 'generations' | 'revision' | 'remove' }>) {
		if (message.type === 'remove') {
			const { key, sources } = message;
			const project = this.projects.get(key);
			const inputs = this.retained.get(key);
			for (const [uri, release] of inputs ?? []) {
				const file = filePath(uri);
				const owner = project && file && sourceInputs(project).paths.sourceForFile(file);
				if (sources && owner && !sources.includes(owner.key)) { continue; }
				release();
				inputs!.delete(uri);
			}
			if (!inputs?.size) { this.retained.delete(key); }
			for (const [id, op] of this.operations) {
				if (op.project.key !== key || sources && !sources.includes(op.context.target.sourceKey)) { continue; }
				op.revokeTarget();
				Atomics.store(op.flags, 0, 1);
				op.fail(new SourceDataError('staleSource', 'Область проверки изменилась.'));
				this.operations.delete(id);
			}
			if (message.project) {
				this.projects.delete(key);
				this.staged.delete(key);
				if (project) { this.dispatcher.send({ type: 'scope', key }); }
				message.through = this.serial;
				this.watching.delete(key);
				this.environments.delete(key);
				this.environment.forget(key);
			}
		}
		if (message.type === 'generations') {
			const files = message.files.filter(file => advanceFileGeneration(this.generations, file));
			if (!files.length) { return; }
			for (const { uri } of files) { this.revoke(uri); }
			message = { ...message, files };
		}
		this.send(message);
	}

	readonly formProvider: SourceProvider = {
		kind: 'form',
		enumerate: (project, selection, token) => this.enumerate(project, selection, token, 'form'),
		read: () => this.read(),
	};

	async enumerate(project: ProjectRef, selection: SourceSelection, token: Token, sourceKind: 'metadata' | 'form' = 'metadata') {
		this.project(project);
		const { files, targetKeys, sourceKeys, changes } = selection;
		const result = await this.call<SourceInventory>({ type: 'enumerate', key: project.key, sourceKind,
			selection: { files, targetKeys, sourceKeys }, changes }, token);
		const inputs = sourceInputs(project);
		for (const target of result.targets) {
			if (target.metadata) { inputs.accept(target, inputs.paths.resolve(target.metadata.objectFile)); }
		}
		return result;
	}

	async slice(project: ProjectRef, source: SourceRef, revision: number, token: Token, version: string | undefined, kinds: readonly string[], lookup?: SliceLookup): Promise<InventorySlice> {
		this.project(project);
		const data = await this.call<Slice>({ type: 'slice', key: project.key, sourceKey: source.key, revision, version, kinds, lookup }, token);
		return unpackInventorySlice(data);
	}

	async read(): Promise<never> { throw new Error('Чтение метаданных требует контекста задания.'); }

	async dispose() {
		this.disposed = true;
		this.environment.dispose();
		for (const sub of this.watches.values()) { sub.dispose(); }
		for (const inputs of this.retained.values()) { for (const release of inputs.values()) { release(); } }
		try { await this.stop('now'); this.stopHook.dispose(); }
		finally {
			this.fail(new Error('Сервис метаданных закрыт.'));
			await this.worker?.terminate();
		}
	}
}
