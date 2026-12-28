import type { FileVersionFact } from '../core/store/fileFacts';
import { layoutOwnership } from '../core/store/layoutOwnership';
import { PackedScan } from '../core/store/scanHistory';
import { finishScan } from '../core/store/scanLedger';
import { inspect } from '../core/issueReadState';
import { createIssueCursor } from '../actions/issueCursor';
import { StoreRun, type ScanPatch } from './storeRuns';
import { readReadyPage } from '../actions/issuesOperations';
import { parentPort, workerData, type MessagePort } from 'node:worker_threads';
import { IssueStore } from '../core/issueStore';
import { originalBslUris } from '../core/identity';
import { ChangedTargets } from '../core/checkScope';
import { sourcePlatform } from '../core/sourcePlatform';
import type { AffectedPair } from '../core/store/contracts';
import { prepareAcceptance, type Pending } from './storeAcceptance';
import { unpackDescriptor, unpackInventorySlice } from './inventorySlice';
import { isStoreRead, isStoreUpdate, readScope, viewScope } from './storeProtocol';
import type { ScopedStamp, Terminal, Assigned, HostFact, Packet, ReceiptMessage, FailedReceipt, Register, StorePeer, StoreRead } from './storeProtocol';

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
	const runs = new Map<string, StoreRun>();
	let lastRegistration = 0, lastOpen = 0;
	const opening = new Map<string, number>();
	const closed = new Set<number>();
	let dispatcher: MessagePort | undefined;
	const barriers = new Map<string, { clock: Int32Array; applied: number }>();
	const current = (key: string) => {
		const scope = barriers.get(key);
		return !scope ? !key : scope.applied === Atomics.load(scope.clock, 0) && (scope.clock.length < 2 || !Atomics.load(scope.clock, 1));
	};
	// Word 2 is Store-owned. A same-value commit can retire a held basis without a Host fact or public change.
	const proofClock = (key: string, changed = false) => {
		const clock = barriers.get(key)?.clock;
		return clock && clock.length > 2 ? changed ? Atomics.add(clock, 2, 1) + 1 : Atomics.load(clock, 2) : 0;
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

	function notifyTerminal(operationId: number, outcome: Terminal['outcome'], error?: unknown, workerInstanceId?: number) {
		dispatcher?.postMessage({ type: 'terminal', operationId, storeGeneration, outcome } satisfies Terminal);
		post({ type: 'settled', operationId, workerInstanceId, error: outcome === 'aborted' ? String(error ?? 'Назначение Store прекращено.') : undefined });
	}
	function terminal(operationId: number, outcome: Terminal['outcome'], error?: unknown) {
		const work = pending.get(operationId);
		if (!work) { return; }
		clearTimeout(work.timer);
		pending.delete(operationId);
		if (!work.plan) { return; }
		runs.get(work.runId)?.completed.add(operationId);
		notifyTerminal(operationId, outcome, error, work.packet?.workerInstanceId);
	}
	function closeRun(runId: string) {
		opening.delete(runId);
		for (const [id, work] of pending) { if (work.runId === runId) { terminal(id, 'aborted', 'Контекст Store закрыт.'); } }
		runs.delete(runId);
		store.releaseReuse(runId);
		for (const wake of delayed) { wake(); }
	}
	const retryAcceptance = Symbol('Store admission changed');
	function tryCommit(operationId: number, work: Pending) {
		const { plan, assigned, packet, receipt, reads } = work;
		const run = runs.get(work.runId);
		if (work.committing || !plan || !run || !current(run.identity.projectKey) || !current('')) { return; }
		if (plan.task.rules.length) {
			if (!packet && assigned && closed.has(assigned.workerInstanceId)) { terminal(operationId, 'aborted', 'Worker завершился.'); return; }
			if (!assigned || !packet || packet.dataReads && !receipt && !work.failed || packet.hostReads > reads.size) { return; }
		}
		try {
			const { target } = plan.task;
			work.committing = true;
			const entries = work.entries ??= prepareAcceptance(work, run.identity.project);
			const cancelled = entries.map(entry => entry.ticket.cancellation.isCancellationRequested);
			const beforeApply = () => {
				if (pending.get(operationId) !== work || runs.get(work.runId) !== run) { throw new Error('Назначение Store закрыто.'); }
				if (!current(run.identity.projectKey) || !current('') || entries.some((e, i) =>
					e.ticket.cancellation.isCancellationRequested !== cancelled[i])) { throw retryAcceptance; }
				proofClock(run.identity.projectKey, true);
			};
			const committed = target.sourceKind === 'bsl' ? store.commitTarget(entries, beforeApply) : store.commitMetadata(entries, beforeApply);
			void committed.then(results => {
				if (pending.get(operationId) !== work) { return; }
				const { targetKey, projectKey, sourceKey, sourceKind, uri } = target;
				run.ledger.set(targetKey, { target: { targetKey, projectKey, sourceKey, sourceKind, uri }, results, sequence: run.identity.sequence });
				publishObservations();
				terminal(operationId, 'settled');
			}, error => {
				if (pending.get(operationId) !== work) { return; }
				if (error !== retryAcceptance) { terminal(operationId, 'aborted', error); return; }
				work.committing = false;
				tryCommit(operationId, work);
			});
		} catch (error) { terminal(operationId, 'aborted', error); }
	}
	function receive(message: Register | Assigned | Packet | ReceiptMessage | FailedReceipt | HostFact, peer?: StorePeer) {
		if (message.storeGeneration !== storeGeneration) { return; }
		const id = message.type === 'receipt' ? message.receipt.operationId : message.operationId;
		if (!Number.isSafeInteger(id) || !id) { return; }
		if (message.type === 'register' || message.type === 'hostFact' ? peer !== undefined :
			message.type === 'assigned' ? peer !== 'dispatcher' : message.type === 'result' ? message.workerInstanceId !== peer : peer !== 'data') { return; }
		const runId = message.type === 'receipt' ? message.receipt.runId : message.type === 'register' ? message.task.runId : message.runId;
		let work = pending.get(id);
		const run = runs.get(runId);
		if (message.type === 'register') {
			if (!Number.isSafeInteger(message.registration) || message.registration <= lastRegistration) { return; }
			lastRegistration = message.registration;
			if (!run) {
				// Never claim a closed run's operation. A genuine sender can release its own matching offer;
				// a replay (even in a new envelope) cannot emit a second Dispatcher terminal or settled.
				post({ type: 'registrationRefused', operationId: id, registration: message.registration }); return;
			}
		}
		if (work && work.runId !== runId) {
			if (work.plan) { terminal(id, 'aborted', 'Не подтверждены входы назначения Store.'); return; }
			if (message.type !== 'register') { return; }
			// The authoritative registration may arrive after a foreign packet. Do not strand its Dispatcher slot.
			clearTimeout(work.timer); pending.delete(id); work = undefined;
		}
		if (!run || run.completed.has(id)) { return; }
		if (!work) {
			if (pending.size >= 12) {
				if (message.type !== 'register') { return; }
				const unknown = [...pending].find(([, item]) => !item.plan);
				if (unknown) { clearTimeout(unknown[1].timer); pending.delete(unknown[0]); }
				else {
					run.completed.add(id);
					notifyTerminal(id, 'aborted', 'Переполнение очереди приёмки Store.'); return;
				}
			}
			pending.set(id, work = { reads: new Map(), runId });
		}
		switch (message.type) {
			case 'register':
				if (work.plan) { return; }
				work.plan = message;
				try { run.validate(message); } catch (error) { terminal(id, 'aborted', error); return; }
				if (!work.packet) { clearTimeout(work.timer); work.timer = undefined; }
				break;
			case 'assigned': if (peer === 'dispatcher') { work.assigned ??= message; } break;
			case 'result': if (message.workerInstanceId === peer) { work.packet ??= message; } break;
			case 'failedReceipt': if (peer === 'data') { work.failed ??= message; } break;
			case 'receipt': if (peer === 'data') { work.receipt ??= message.receipt; } break;
			case 'hostFact': if (!work.reads.has(message.requestId)) { work.reads.set(message.requestId, message); } break;
		}
		if (!work.timer && (work.packet || !work.plan)) {
			work.timer = setTimeout(() => terminal(id, 'aborted', 'Не подтверждены входы Store.'), 10000);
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
				if (work.assigned?.workerInstanceId === peer && !work.packet) { terminal(id, 'aborted', 'Worker завершился.'); }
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
			if (type === 'view' && viewScope(msg.query) !== key ||
				type === 'read' && (!isStoreRead(msg.method) || readScope(msg.method, msg.args, key) !== key) ||
				type === 'openRun' && msg.open.projectKey !== key) { throw new Error('Неверная область запроса Store.'); }
			// Admission order belongs to the port, not to the order independent project barriers resume.
			if (type === 'openRun') {
				if (!Number.isSafeInteger(id) || id <= lastOpen || opening.has(msg.open.runId)) { throw new Error('Повтор открытия Store.'); }
				lastOpen = id; opening.set(msg.open.runId, id);
			}
			const synchronized = () => current('') && (key ? current(key) : [...barriers.keys()].every(current));
			const deadline = msg.deadline ?? performance.now() + 60000;
			const live = () => type === 'openRun' ? opening.get(msg.open.runId) === id :
				!['fence', 'verifyFence', 'verifyPlan', 'planCommand'].includes(type) || runs.has(msg.runId);
			while ((['fence', 'verifyFence', 'inspect', 'view', 'planCommand', 'verifyPlan', 'openRun'].includes(type) || type === 'read' && msg.wait) && live() && !synchronized()) {
				if (performance.now() >= deadline) { break; }
				await new Promise<void>(resolve => {
					const resume = () => { clearTimeout(timer); delayed.delete(wake); resolve(); };
					const wake = () => { if (!live() || synchronized()) { resume(); } };
					const timer = setTimeout(resume, deadline - performance.now());
					delayed.add(wake);
				});
			}
			if (!live()) { throw new Error('Контекст Store закрыт.'); }
			if (performance.now() >= deadline) {
				if (type === 'fence' || type === 'planCommand') { closeRun(msg.runId); }
				throw new Error('Истекло время ожидания Store.');
			}
			switch (type) {
				case 'connect': connect(msg.peer, msg.port); return;
				case 'selectFiles': value = store.selectFiles(msg.query); break;
				case 'clock': {
					const existing = barriers.get(key);
					barriers.set(key, { clock: msg.clock, applied: existing?.applied ?? 0 });
					for (const [op, work] of pending) { tryCommit(op, work); }
					for (const wake of delayed) { wake(); }
					return;
				}
				case 'openRun': {
					const run = runs.get(msg.open.runId);
					if (opening.get(msg.open.runId) !== id || run && !run.same(msg.open)) { throw new Error('Повтор чужого контекста Store.'); }
					opening.delete(msg.open.runId);
					if (!run) { runs.set(msg.open.runId, new StoreRun(msg.open, store)); }
					break;
				}
				case 'closeRun': closeRun(msg.runId); return;
				case 'transformFinal': {
					const run = runs.get(msg.runId), final = run?.final;
					if (run?.identity.projectKey === key && final && final.id === msg.finalId) {
						const before = final.scan.with(msg.patch), view = before.view(), next = store.currentScan(view);
						final.scan = next === view ? before : PackedScan.from(next, before);
					}
					return;
				}
				case 'view': value = store.read(msg.query); break;
				case 'planCommand': {
					const run = runs.get(msg.runId);
					if (!run || run.final || run.identity.projectKey !== key) { throw new Error('Закрытый план Store.'); }
					if (msg.method !== 'planSettingsRoutes' && msg.method !== 'selectMissingBatch') { throw new Error('Неизвестная команда плана.'); }
					proofClock(key, true);
					const result = msg.method === 'planSettingsRoutes' ? store.planSettingsRoutes(key, msg.runId, msg.payload) :
						store.selectMissingBatch(key, msg.runId, msg.payload);
					value = { result, proof: proofClock(key) };
					break;
				}
				case 'verifyPlan': {
					const run = runs.get(msg.runId);
					value = { valid: !!run && run.identity.projectKey === key && !run.final && store.reusePlanCurrent(key, msg.runId),
						proof: proofClock(key) };
					break;
				}
				case 'releaseReuse': store.releaseReuse(msg.runId); return;
				case 'initial':
					for (const [key, dirs] of msg.directories) { directories.set(key, dirs); }
					for (const [key, clock] of msg.clocks ?? []) { barriers.set(key, { clock, applied: msg.applied?.get(key) ?? 0 }); }
					store.importFacts(msg.facts);
					store.observeControl('');
					for (const [id, root] of msg.activeRoots ?? []) { releases.set(id, store.beginSourceRead(root)); }
					post({ type: 'ready' });
					return;
				case 'register':
				case 'hostFact': receive(msg); return;
				case 'reject': terminal(msg.operationId, 'aborted', msg.error); return;
				case 'needsInventory': value = store.needsInventory(msg.change); break;
				case 'confirmation': value = store.rootConfirmation(msg.root, key)?.kinds; break;
				case 'fence': {
					const { runId } = msg.input.scan;
					const run = runs.get(runId);
					if (!run || run.identity.projectKey !== key || run.identity.sequence !== msg.sequence || run.final ||
						[...pending.values()].some(p => p.runId === runId && p.plan)) { throw new Error('Незавершённый или закрытый запуск Store.'); }
					proofClock(key, true);
					const scan = finishScan(store, run.ledger, msg.input);
					run.ledger.clear();
					run.final = { id, scan: PackedScan.from(scan), revision: store.resultRevision(key) };
					value = { scan, finalId: id, proof: proofClock(key) };
					break;
				}
				case 'verifyFence': {
					const run = runs.get(msg.runId), final = run?.final;
					if (!run || !final || final.id !== msg.finalId || run.identity.projectKey !== key) { throw new Error('Чужой итог Store.'); }
					const valid = !store.hasReuse(msg.runId) && store.resultRevision(key) === final.revision ||
						store.scanPairsCurrent(key, run.identity.sequence, [...final.scan.view().pairs], msg.runId);
					value = { valid, proof: proofClock(key) };
					break;
				}
				case 'inspect': {
					const state = inspect(key, store, !!msg.revision, msg.facts);
					if (state.status !== 'ready' || msg.revision && msg.revision !== state.revision) {
						value = state.status === 'ready' ? { status: 'error', revision: state.revision, checkMode: state.checkMode,
							code: 'staleCursor', message: 'Результаты изменились.' } : state;
						break;
					}
					const page = msg.page;
					value = page ? { status: 'ready', revision: state.revision, snapshot: { revision: state.revision, checkMode: state.checkMode }, answer: readReadyPage(state, page, cursor) } :
						{ status: 'ready', revision: state.revision, snapshot: { revision: state.revision, checkMode: state.checkMode } };
					break;
				}
				case 'read': {
					const method: StoreRead = msg.method;
					// Waiting reads already passed the barrier. A concurrent Host change is retried before delivery.
					if (!msg.wait && !synchronized()) {
						throw new Error('Store ожидает актуальные версии.');
					}
					value = method === 'changedVersionUris' ? await store.changedVersionUris(key, () => current(key)) :
						Reflect.apply(store[method], store, msg.args);
					break;
				}
				case 'fact': {
					const { method, args } = msg;
					const files: FileVersionFact[] = msg.files;
					const stamps: ScopedStamp[] = msg.stamps ?? (msg.clock ? [msg] : []);
					if (stamps.length) {
						const prior = stamps.map(s => barriers.get(s.key)?.applied ?? 0);
						if (prior.every((n, i) => n >= stamps[i].revision)) { return; }
						if (new Set(stamps.map(s => s.key)).size !== stamps.length ||
							prior.some((n, i) => n + 1 !== stamps[i].revision)) { throw new Error('Нарушен порядок фактов Store.'); }
					}
					if (['invalidateDescriptor', 'confirm', 'invalidateUri', 'removeUri', 'removeDirectory'].includes(method)) {
						if (!Array.isArray(files) || !files.length || !stamps.length) { throw new Error('Нет назначенных версий файлов.'); }
						const mode = method === 'removeUri' || method === 'removeDirectory' ? 'remove' : method === 'invalidateDescriptor' ?
							args[2] ?? 'file' : method === 'invalidateUri' && args[1] ? 'dependencies' : 'file';
						if (method === 'removeDirectory' ? files.some(file => file.effect !== 'remove') :
							!files.some(file => file.uri === args[0]) || files.some(file => file.uri !== args[0] ? file.effect !== 'owner' :
								file.effect !== mode && !(mode === 'dependencies' && file.effect === 'file'))) {
							throw new Error('Версии файлов не соответствуют событию Store.');
						}
						store.applyVersions(files);
					}
					switch (method) {
						case 'confirmFinal': {
							const [runId, finalId, patch] = args as [string, number, ScanPatch];
							const run = runs.get(runId), final = run?.final;
							if (!run || !final || final.id !== finalId || run.identity.projectKey !== key) { break; }
							const next = final.scan.with(patch).view();
							store.recordScan(next, run.identity.projectGeneration); closeRun(runId);
							break;
						}
						case 'barrier': break;
						case 'invalidateDescriptor':
							affected(store.mutateFile(args[0], args[2] ?? 'file', undefined, unpackDescriptor(args[1]), files));
							break;
						case 'confirm': {
							const confirm = store.rootConfirmation(args[0], key);
							affected(confirm ? confirm(unpackInventorySlice(args[1]), undefined, files) : store.mutateFile(args[0], 'file', undefined, undefined, files));
							break;
						}
						case 'invalidateUri': case 'removeUri':
							affected(store.mutateFile(args[0], method === 'removeUri' ? 'remove' : args[1] ? 'dependencies' : 'file', undefined, undefined, files));
							break;
						case 'removeDirectory': affected(store.removeFiles(files)); break;
						case 'registry': [registry, revisions, metadata = new Set()] = args; break;
						case 'directories': directories.set(key, args[0]); break;
						case 'scope': store.applyCheckScope(key, { ...args[0], changed: args[1] && ChangedTargets.fromFacts(args[1]) }); break;
						case 'layout': store.invalidateLayout(key, layoutOwnership(args[2]), args[1], args[0]); break;
						case 'begin': releases.set(args[0], store.beginSourceRead(args[1])); break;
						case 'end': releases.get(args[0])?.(); releases.delete(args[0]); break;
						default: {
							if (!isStoreUpdate(method)) { throw new Error('Недопустимый факт Store.'); }
							const result = Reflect.apply(store[method] as (...a: unknown[]) => unknown, store, args);
							if (Array.isArray(result) && result[0]?.targetKey) { affected(result); }
						}
					}
					publishObservations();
					if (method === 'removeProject' || method === 'scope' || method === 'layout') {
						for (const [id, run] of runs) {
							if (run.identity.projectKey === key && run.identity.projectGeneration !== store.projectGeneration(key)) { closeRun(id); }
						}
					}
					// A final acknowledgment advances history via recordScan itself. A duplicate has no history revision.
					for (const stamp of stamps) {
						if (method !== 'confirmFinal') { store.observeControl(stamp.key); }
						barriers.set(stamp.key, { clock: stamp.clock, applied: stamp.revision });
					}
					for (const [op, work] of pending) { tryCommit(op, work); }
					for (const wake of delayed) { wake(); }
					return;
				}
				default: throw new Error('Неизвестная операция Store.');
			}
			if ((type === 'view' || type === 'inspect' || type === 'read') && !synchronized()) {
				// The caller also compares its starting stamp, and retries only a pure first read.
				post({ type: 'response', id, retryRead: true }); return;
			}
			publishObservations();
			post({ type: 'response', id, value });
		} catch (error) {
			if (type === 'openRun' && opening.get(msg.open.runId) === id) { opening.delete(msg.open.runId); }
			if (id === undefined) { throw error; }
			post({ type: 'response', id, error: String(error) });
		}
	});
}
