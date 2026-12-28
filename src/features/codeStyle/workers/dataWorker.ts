import { persistedVersion } from '../core/sourceVersion';
import { FormSourceProvider } from '../sources/forms/formSource';
import { packInventorySlice } from './inventorySlice';
import { StoreLink } from './storeProtocol';
import { BslMetadata } from '../sources/bsl/bslMetadata';
import { parentPort, workerData, type MessagePort } from 'node:worker_threads';
import type { CancellationToken } from 'vscode';
import { LocalCancellation } from '../cache/hostCache';
import { sourcePlatform } from '../core/sourcePlatform';
import { ChangedTargets, gitAdmission } from '../core/checkScope';
import { SourceDataError } from '../core/sourceError';
import { createConfigurationCache } from '../execution/targetSources';
import { FormReadAhead } from '../execution/formModelInput';
import { sourceInputs, stale } from '../sources/freshness/inputs';
import { DataReads } from '../sources/metadata/dataReads';
import { MetadataSourceProvider } from '../sources/metadata/metadataProvider';
import type { ProjectRef } from '../contracts/targets';
import { WorkerRules } from './workerRules';
import { DataSession, failure } from './dataSession';
import type { Command, Control, Direct, DispatcherData, Operation, ProjectContext, Reply, Response } from './dataProtocol';
import type { HostMessage, WorkerIdentity } from './workerProtocol';

export function serveData() {
	const host = parentPort!;
	const store = new StoreLink();
	const post = (msg: Reply) => host.postMessage(msg);
	const controls = new Map<number, { resolve(): void; reject(error: Error): void }>();
	let sequence = 0;
	const control = (kind: Extract<Reply, { type: 'control' }>['kind'], key: string, operationId?: number) =>
		new Promise<void>((resolve, reject) => {
			const id = ++sequence;
			controls.set(id, { resolve, reject });
			post({ type: 'control', id, kind, key, operationId });
		});
	const dirty = new Set<string>(workerData.dirty);
	const generations = new Map<string, number>(workerData.generations);
	const revisions = new Map<string, number>();
	const projects = new Map<string, ProjectRef>();
	const directories = new WeakMap<ProjectRef, ReadonlySet<string>>();
	sourcePlatform.directories = project => directories.get(project) ?? stale();
	sourcePlatform.dirty = uri => dirty.has(uri);
	const reads = new DataReads(control);
	const formAhead = new FormReadAhead();
	const provider = new MetadataSourceProvider(reads, reads.tree, key => revisions.get(key) ?? 0);
	const forms = new FormSourceProvider(provider, reads);
	const bsl = Object.assign(new BslMetadata(provider, provider.queryMetadata), {readBslFormContext:forms.readBslFormContext.bind(forms)});
	const rules = new WorkerRules();
	const calls = new Map<number, LocalCancellation>();
	const sessions = new Map<number, DataSession>();
	const authorizations = new Map<number, (op?: Operation) => void>();
	type Observed = { retained: Promise<void>; proof?: { generation: number; version: Promise<string | null> } };
	const observed = new Map<string, Map<string, Observed>>();
	const projectStamps = new Map<string, number>();
	function install({ project, directories: excluded, revision, stamp }: ProjectContext) {
		const { key } = project;
		if ((projectStamps.get(key) ?? -1) >= stamp) { return; }
		projectStamps.set(key, stamp);
		projects.set(key, project);
		directories.set(project, excluded);
		revisions.set(key, Math.max(revisions.get(key) ?? 0, revision));
	}

	let dispatcher: MessagePort;
	let run = '', configurations = createConfigurationCache();

	function open(op: Operation) {
		const project = projects.get(op.projectKey) ?? stale();
		if (run !== op.runId) { run = op.runId; configurations = createConfigurationCache(); }
		const metadata = op.target.sourceKind === 'metadata';
		if (op.target.sourceKind === 'form') {
			// Structured clone loses the WeakMap key. Reattach the path confirmed during enumeration.
			const inputs = sourceInputs(project);
			const candidate = inputs.admitted.get(op.target.uri);
			if (candidate) {
				candidate.admit(op.target.sourceKey);
				inputs.accept(op.target, candidate);
			}
		} else if (!metadata) {
			const paths = sourceInputs(project).paths;
			const candidate = paths.resolve(sourcePlatform.filePath(op.target.uri, true) ?? stale());
			candidate.admit(op.target.sourceKey);
			sourceInputs(project).accept(op.target, candidate);
		}
		const session = new DataSession(op, project, op.target.sourceKind === 'form' ? forms : metadata ? provider : bsl, configurations, uri => generations.get(uri) ?? 0, async (uri, expected) => {
			let inputs = observed.get(project.key);
			if (!inputs) { observed.set(project.key, inputs = new Map()); }
			let entry = inputs.get(uri);
			const generation = generations.get(uri) ?? 0;
			if (!entry) {
				entry = { retained: control('retain', uri, op.operationId) };
				inputs.set(uri, entry);
			}
			try { await entry.retained; }
			catch (error) { if (inputs.get(uri) === entry) { inputs.delete(uri); } throw error; }
			if ((generations.get(uri) ?? 0) !== generation) { stale(); }
			if (expected !== undefined) {
				if (entry.proof?.generation !== generation) {
					entry.proof = { generation, version: persistedVersion(uri, false, true) };
				}
				const proof = entry.proof;
				let current;
				try { current = await proof.version; }
				catch (error) { if (entry.proof === proof) { delete entry.proof; } throw error; }
				if ((generations.get(uri) ?? 0) !== generation) { stale(); }
				if (current !== expected) {
					const source = sourceInputs(project), candidate = source.resolve(uri);
					source.modules.delete(candidate.key);
					source.correctVersion(candidate, expected, current);
					// Force new preparation to use the actual fingerprint, not the failed cached DTO.
					reads.fileChanged(candidate.file, false);
					stale();
				}
			}
		}, formAhead);
		sessions.set(op.operationId, session);
		return session;
	}

	function close(id: number) {
		authorizations.get(id)?.();
		authorizations.delete(id);
		sessions.get(id)?.dispose();
		sessions.delete(id);
	}

	function connect(port: MessagePort, identity: WorkerIdentity) {
		type Reader = { session: Promise<DataSession | undefined>; last: number; task: number; ended?: boolean };
		const readers = new Map<number, Reader>();
		let endedTask = 0;
		port.on('message', async (msg: Direct) => {
			const { operationId, taskId } = msg;
			try {
				if (identity.generation !== msg.generation || identity.workerInstanceId !== msg.workerInstanceId ||
					!Number.isSafeInteger(taskId) || taskId < 1) { throw new Error('Неизвестное назначение Data.'); }
				if (taskId <= endedTask) { return; }
				let reader = readers.get(operationId);
				if (msg.type === 'refresh') {
					if (reader?.task === taskId && !reader.ended) {
						// The request and endReads handle a failed or revoked authorization.
						const session = await reader.session.catch(() => undefined);
						session?.refresh();
					}
					return;
				}
				if (!reader && msg.type === 'sourceRequest') {
					const known = sessions.get(operationId);
					const session = known ? Promise.resolve(known) : new Promise<DataSession | undefined>((resolve, reject) => {
						authorizations.set(operationId, op => {
							if (!op || Atomics.load(new Int32Array(op.flags), 0)) { resolve(undefined); return; }
							try { resolve(open(op)); } catch (error) { reject(error); }
						});
						dispatcher.postMessage({ type: 'authorize', operationId, taskId, ...identity });
					});
					readers.set(operationId, reader = { session, last: 0, task: taskId });
				}
				if (!reader || reader.ended || reader.task !== taskId) { throw new Error('Закрытое назначение Data.'); }
				if (msg.type === 'endReads') {
					reader.ended = true;
					endedTask = taskId;
					try {
						const session = await reader.session;
						if (!session) { throw new SourceDataError('cancelled', 'Назначение отозвано.'); }
						const receipt = await session.finish(msg.pairs);
						const message = { type: 'receipt' as const, receipt: { ...receipt, assignment: { ...identity, taskId } } };
						if (msg.storeGeneration !== undefined) { store.send({ ...message, storeGeneration: msg.storeGeneration }); }
						else { post(message); }
					} catch (error) {
						const cause = failure(error, 'workerFailed');
						if (msg.storeGeneration !== undefined) {
							store.send({ type: 'failedReceipt', runId: msg.runId, ...identity, taskId, operationId, storeGeneration: msg.storeGeneration, error: cause });
						} else { post({ type: 'failed', operationId, error: cause }); }
					} finally {
						readers.delete(operationId);
						close(operationId);
					}
					return;
				}
				if (!Number.isSafeInteger(msg.requestId) || msg.requestId <= reader.last) { throw new Error('Неверный номер запроса.'); }
				reader.last = msg.requestId;
				const reply = { ...identity, taskId, type: 'sourceResponse', requestId: msg.requestId } as const;
				try {
					const session = await reader.session;
					if (!session) { throw new SourceDataError('cancelled', 'Назначение отозвано.'); }
					const value = await session.request(msg.ruleId, msg.request);
					port.postMessage({ ...reply, ok: true, value } satisfies HostMessage);
				} catch (error) {
					port.postMessage({ ...reply, ok: false, error: failure(error) } satisfies HostMessage);
				}
			} catch (error) {
				post({ type: 'failed', operationId, error: failure(error, 'workerFailed') });
				close(operationId);
				port.close();
			}
		});
		port.on('messageerror', () => port.close());
		port.on('close', () => {
			for (const operationId of readers.keys()) {
				post({ type: 'failed', operationId, error: failure('Канал вычислителя закрыт.', 'workerFailed') });
				close(operationId);
			}
		});
	}

	async function execute(msg: Command, token: CancellationToken): Promise<Response> {
		switch (msg.type) {
			case 'stop': await reads.stop(msg.mode); return;
			case 'enumerate': {
				const project = projects.get(msg.key) ?? stale();
				const changes = msg.changes && new ChangedTargets(project, msg.changes.paths,
					msg.changes.admission && gitAdmission(msg.changes.admission));
				const source = msg.sourceKind === 'form' ? forms : provider;
				const inventory = await source.enumerate(project, { ...msg.selection, changes: msg.changes,
					allowsTarget: changes && (target => changes.allows(target)) }, token);
				const { targets, revision, complete, errors, unsupportedSourceKeys } = inventory;
				return { targets, revision, complete, errors, unsupportedSourceKeys };
			}
			case 'slice': {
				const project = projects.get(msg.key) ?? stale();
				const source = sourceInputs(project).paths.roots.find(s => s.key === msg.sourceKey) ?? stale();
				const slice = await provider.inventory.slice(project, source, msg.revision, token, msg.version);
				return packInventorySlice(slice, msg.kinds, msg.lookup);
			}
			case 'prepare': return open(msg.operation).prepare(msg, rules, payload => dispatcher.postMessage(payload));
		}
	}

	host.on('message', (msg: Control) => {
		switch (msg.type) {
			case 'dispatcher':
				dispatcher = msg.port;
				dispatcher.on('message', (message: DispatcherData) => {
					if (message.type === 'formReaders') {
						sessions.get(message.operationId)?.retainFormReaders(message.ids);
						return;
					}
					const { operationId, context, initial } = message;
					if (initial) { install(initial); }
					authorizations.get(operationId)?.(context);
					authorizations.delete(operationId);
				});
				dispatcher.on('close', () => {
					for (const id of authorizations.keys()) { close(id); }
				});
				break;
			case 'installStore': store.install(msg); break;
			case 'compute': connect(msg.port, msg.identity); break;
			case 'project': install(msg); break;
			case 'remove': {
				const { key, sources } = msg;
				const project = projects.get(key);
				for (const [id, session] of sessions) {
					const { projectKey, target } = session.operation;
					if (projectKey === key && (!sources || sources.includes(target.sourceKey))) { close(id); }
				}
				if (project) { provider.invalidateSources(project, sources); }
				const inputs = observed.get(key);
				if (sources && project && inputs) {
					const paths = sourceInputs(project).paths;
					for (const uri of inputs.keys()) {
						const file = sourcePlatform.filePath(uri);
						const source = file && paths.sourceForFile(file);
						if (!source || sources.includes(source.key)) { inputs.delete(uri); }
					}
				} else { observed.delete(key); }
				if (msg.project) {
					projects.delete(key);
					projectStamps.set(key, msg.through ?? projectStamps.get(key) ?? 0);
					revisions.delete(key);
					reads.forgetProject(key);
				}
				break;
			}
			case 'environment': reads.set(msg.key, msg.value); break;
			case 'watching': reads.sourceWatchChanged(msg.key, msg.watching); break;
			case 'file': reads.fileChanged(msg.file, msg.structural); break;
			case 'dirty': if (msg.dirty) { dirty.add(msg.uri); } else { dirty.delete(msg.uri); } break;
			case 'generations':
				for (const fact of msg.files) {
					generations.set(fact.uri, fact.fileGeneration);
					// A sidecar changes an owner's logical DTO even when the descriptor's bytes did not change.
					if (fact.effect === 'owner') {
						const path = sourcePlatform.filePath(fact.uri);
						if (path) { reads.fileChanged(path, false); }
					}
				}
				break;
			case 'revision': revisions.set(msg.key, msg.revision); break;
			case 'interrupt': reads.interrupt(); break;
			case 'invalidate': rules.invalidate(msg.id, msg.revision); break;
			case 'refresh': sessions.get(msg.operationId)?.refresh(); break;
			case 'close': close(msg.operationId); break;
			case 'ack': {
				const request = controls.get(msg.id);
				controls.delete(msg.id);
				if (msg.error) { request?.reject(new SourceDataError(msg.error.code, msg.error.message)); }
				else { request?.resolve(); }
				break;
			}
			case 'cancelCall': calls.get(msg.id)?.cancel(); break;
			case 'call': {
				const source = new LocalCancellation();
				calls.set(msg.id, source);
				void execute(msg.command, source.token).then(value => post({ type: 'reply', id: msg.id, value }))
					.catch(reason => post({ type: 'reply', id: msg.id, error: failure(reason) }))
					.finally(() => { source.dispose(); calls.delete(msg.id); });
			}
		}
	});
	host.on('messageerror', error => { throw error; });
}
