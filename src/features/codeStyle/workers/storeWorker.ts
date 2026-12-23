import { layoutOwnership } from '../core/store/layoutOwnership';
import { finishScan } from '../core/store/scanLedger';
import { inspect } from '../core/issueReadState';
import { createIssueCursor } from '../actions/issueCursor';
import { readyPage } from '../actions/issuesOperations';
import { parentPort, workerData, type MessagePort } from 'node:worker_threads';
import { IssueStore } from '../core/issueStore';
import { originalBslUris } from '../core/identity';
import { ChangedTargets } from '../core/checkScope';
import { sourcePlatform } from '../core/sourcePlatform';
import type { AffectedPair, CommitResult } from '../core/store/contracts';
import type { TargetDescriptor } from '../contracts/targets';
import { accept, type Pending } from './storeAcceptance';
import type { Assigned, HostFact, Packet, ReceiptMessage, FailedReceipt, Register, StorePeer, StoreRead, StoreUpdate } from './storeProtocol';

export function serveStore() {
	const host = parentPort!;
	const cursor = createIssueCursor(workerData.cursorKey);
	const { storeGeneration } = workerData;
	const post = (message: object) => host.postMessage({ storeGeneration, ...message });
	let revisions = new Map<string, number>(), registry = 0;
	let metadata = new Set<string>();
	const store = new IssueStore(id => metadata.has(id), id => revisions.get(id), () => registry);
	sourcePlatform.dirty = uri => store.isDirtyFile(uri);
	const directories = new Map<string, ReadonlySet<string>>();
	sourcePlatform.directories = project => directories.get(project.key) ?? new Set();
	const pending = new Map<number, Pending>();
	const completed = new Set<number>();
	const closed = new Set<number>();
	const drains = new Map<string, Map<string, { target: TargetDescriptor; results: CommitResult[]; sequence: number }>>();
	let dispatcher: MessagePort | undefined;
	const barriers = new Map<string, { clock: Int32Array; applied: number }>();
	const current = (key: string) => {
		const scope = barriers.get(key);
		return !scope || scope.applied === Atomics.load(scope.clock, 0) && (scope.clock.length < 2 || !Atomics.load(scope.clock, 1));
	};
	const affected = (pairs: readonly AffectedPair[]) => {
		if (pairs.length) { post({ type: 'affected', pairs: pairs.map(pair => ({ ...pair, original: originalBslUris.get(pair) })) }); }
	};
	const observations = new Set<string>();
	store.observeVersions(uri => observations.add(uri));
	function publishObservations() {
		if (!observations.size) { return; }
		const changes = [...observations].map(uri => [uri, store.tracksUri(uri)
			? { projects: store.trackedProjects(uri), version: store.knownSourceVersion(uri) } : undefined]);
		observations.clear();
		post({ type: 'observed', changes });
	}
	store.onDidChangeBeforeCommit(affected);
	store.onDidChange(change => post({ type: 'change', change }));
	store.onDidChangeProblems(uris => post({ type: 'problems', uris }));
	store.onDidChangeEditor(uris => post({ type: 'editor', uris }));
	store.onDidChangeCoverage(key => post({ type: 'coverage', key }));

	function terminal(operationId: number, error?: unknown) {
		const work = pending.get(operationId);
		if (!work) { return; }
		if (!work.plan) { pending.delete(operationId); return; }
		clearTimeout(work.timer);
		pending.delete(operationId);
		completed.add(operationId);
		if (completed.size > 4096) { completed.delete(completed.values().next().value!); }
		dispatcher?.postMessage({ type: 'terminal', operationId, storeGeneration });
		post({ type: 'settled', operationId, workerInstanceId: work.packet?.workerInstanceId, error: error && String(error) });
	}
	function tryCommit(operationId: number, work: Pending) {
		const { plan, assigned, packet, receipt, reads } = work;
		if (work.committing || !plan || !current(plan.task.project.key) || !current('')) { return; }
		if (plan.task.rules.length) {
			if (!packet && assigned && closed.has(assigned.workerInstanceId)) { terminal(operationId, 'Worker завершился.'); return; }
			if (!assigned || !packet || packet.dataReads && !receipt && !work.failed || packet.hostReads > reads.size) { return; }
		}
		try {
			const { runId, target } = plan.task;
			work.committing = true;
			void accept(store, work).then(results => {
				let ledger = drains.get(runId);
				if (!ledger) { drains.set(runId, ledger = new Map()); }
				ledger.set(target.targetKey, { target, results, sequence: plan.tickets[0].sequence });
				publishObservations();
				terminal(operationId);
			}, error => terminal(operationId, error));
		} catch (error) { terminal(operationId, error); }
	}
	function receive(message: Register | Assigned | Packet | ReceiptMessage | FailedReceipt | HostFact, peer?: StorePeer) {
		if (message.storeGeneration !== storeGeneration) { return; }
		const id = message.type === 'receipt' ? message.receipt.operationId : message.operationId;
		if (completed.has(id)) { return; }
		let work = pending.get(id);
		if (!work) {
			if (pending.size >= 12) {
				if (message.type !== 'register') { return; }
				const unknown = [...pending].find(([, item]) => !item.plan && !item.assigned);
				if (unknown) { clearTimeout(unknown[1].timer); pending.delete(unknown[0]); }
				else { throw new Error('Переполнение очереди приёмки Store.'); }
			}
			pending.set(id, work = { reads: new Map() });
		}
		switch (message.type) {
			case 'register':
				work.plan ??= message;
				if (!work.packet) { clearTimeout(work.timer); work.timer = undefined; }
				break;
			case 'assigned': if (peer === 'dispatcher') { work.assigned ??= message; } break;
			case 'result': if (message.workerInstanceId === peer) { work.packet ??= message; } break;
			case 'failedReceipt': if (peer === 'data') { work.failed ??= message; } break;
			case 'receipt': if (peer === 'data') { work.receipt ??= message.receipt; } break;
			case 'hostFact': work.reads.set(message.requestId, message); break;
		}
		if (!work.timer && (work.packet || !work.plan)) {
			work.timer = setTimeout(() => terminal(id, 'Не подтверждены входы Store.'), 10000);
		}
		tryCommit(id, work);
	}
	function connect(peer: StorePeer, port: MessagePort) {
		if (peer === 'dispatcher') { dispatcher = port; }
		port.on('message', message => {
			if (message.type === 'connected') { post({ type: 'connected', peer }); }
			else { receive(message, peer); }
		});
		port.on('messageerror', error => { throw error; });
		port.on('close', () => {
			if (typeof peer !== 'number') { post({ type: 'failed' }); return; }
			closed.add(peer);
			for (const [id, work] of pending) {
				if (work.assigned?.workerInstanceId === peer && !work.packet) { terminal(id, 'Worker завершился.'); }
			}
		});
	}
	const releases = new Map<number, () => void>();
	const delayed = new Set<() => void>();
	host.on('message', async msg => {
		if (msg.storeGeneration !== storeGeneration) { return; }
		const { id, type, key } = msg;
		try {
			let value: unknown;
			const synchronized = () => current('') && (key ? current(key) : [...barriers.keys()].every(current));
			const deadline = msg.deadline ?? performance.now() + 60000;
			while ((type === 'fence' || type === 'inspect' || type === 'read' && msg.wait) && !synchronized()) {
				if (performance.now() >= deadline) { break; }
				await new Promise<void>(resolve => {
					const resume = () => { clearTimeout(timer); delayed.delete(wake); resolve(); };
					const wake = () => { if (synchronized()) { resume(); } };
					const timer = setTimeout(resume, deadline - performance.now());
					delayed.add(wake);
				});
			}
			if (performance.now() >= deadline) {
				if (type === 'fence') { drains.delete(msg.input.scan.runId); }
				throw new Error('Истекло время ожидания Store.');
			}
			switch (type) {
				case 'connect': connect(msg.peer, msg.port); return;
				case 'releaseReuse': store.releaseReuse(msg.runId); return;
				case 'initial':
					for (const [key, dirs] of msg.directories) { directories.set(key, dirs); }
					for (const [key, clock] of msg.clocks ?? []) { barriers.set(key, { clock, applied: msg.applied?.get(key) ?? 0 }); }
					store.importFacts(msg.facts);
					for (const [id, root] of msg.activeRoots ?? []) { releases.set(id, store.beginSourceRead(root)); }
					post({ type: 'ready' });
					return;
				case 'register':
				case 'hostFact': receive(msg); return;
				case 'reject': terminal(msg.operationId, msg.error); return;
				case 'needsInventory': value = store.needsInventory(msg.change); break;
				case 'confirmation': value = store.rootConfirmation(msg.root, key)?.kinds; break;
				case 'fence': {
					const { runId } = msg.input.scan;
					const scan = finishScan(store, drains.get(runId) ?? new Map(), msg.input);
					value = { scan, revision: store.resultRevision(key), reuse: store.hasReuse(runId) };
					drains.delete(runId);
					break;
				}
				case 'inspect': {
					if (!current(key) || !current('')) { throw new Error('Store ожидает актуальные версии.'); }
					const state = inspect(key, store, !!msg.revision, msg.facts);
					if (state.status !== 'ready' || msg.revision && msg.revision !== state.revision) {
						value = state.status === 'ready' ? { status: 'error', revision: state.revision, checkMode: state.checkMode,
							code: 'staleCursor', message: 'Результаты изменились.' } : state;
						break;
					}
					const page = msg.page;
					const snapshot = page && state.snapshot();
					value = page ? { status: 'ready', revision: state.revision, snapshot: { revision: state.revision, checkMode: state.checkMode }, answer: readyPage(snapshot,
						page.request, page.marker?.position ?? 0, position =>
							cursor.encode(page.project, page.fingerprint, state.revision, position)) } :
						{ status: 'ready', revision: state.revision, snapshot: { revision: state.revision, checkMode: state.checkMode } };
					break;
				}
				case 'read': {
					const method: StoreRead = msg.method;
					const scope = key ?? msg.args[0]?.projectKey;
					if (!current('') || (scope ? !current(scope) : [...barriers.keys()].some(key => !current(key)))) {
						throw new Error('Store ожидает актуальные версии.');
					}
					value = method === 'changedVersionUris' ? await store.changedVersionUris(key, () => current(key)) :
						Reflect.apply(store[method], store, msg.args);
					break;
				}
				case 'fact': {
					const { method, args } = msg;
					switch (method) {
						case 'barrier': break;
						case 'confirm': {
							const confirm = store.rootConfirmation(args[0], key);
							affected(confirm ? confirm(args[1]) : store.invalidateUri(args[0]));
							break;
						}
						case 'registry': [registry, revisions, metadata = new Set()] = args; break;
						case 'directories': directories.set(key, args[0]); break;
						case 'scope': store.applyCheckScope(key, { ...args[0], changed: args[1] && ChangedTargets.fromFacts(args[1]) }); break;
						case 'layout': store.invalidateLayout(key, layoutOwnership(args[2]), args[1], args[0]); break;
						case 'begin': releases.set(args[0], store.beginSourceRead(args[1])); break;
						case 'end': releases.get(args[0])?.(); releases.delete(args[0]); break;
						default: {
							const result = Reflect.apply(store[method as StoreUpdate], store, args);
							if (Array.isArray(result) && result[0]?.targetKey) { affected(result); }
						}
					}
					publishObservations();
					if (msg.clock) { barriers.set(key, { clock: msg.clock, applied: msg.revision }); }
					for (const [op, work] of pending) { tryCommit(op, work); }
					for (const wake of delayed) { wake(); }
					return;
				}
			}
			publishObservations();
			post({ type: 'response', id, value });
		} catch (error) {
			if (id === undefined) { throw error; }
			post({ type: 'response', id, error: String(error) });
		}
	});
}
