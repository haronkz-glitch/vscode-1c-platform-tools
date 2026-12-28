import { MessageChannel, Worker } from 'node:worker_threads';
import { filePath } from '../sources/project/sourcePaths';
import { sameOrUnder } from '../../../shared/projectLayout';
import { Signal } from '../core/store/signal';
import { Freshness } from '../core/store/freshness';
import type { AffectedPair, IssueStore } from '../core/issueStore';
import type { ScanResult, StoreChange } from '../core/types';
import type { ProjectRef } from '../contracts/targets';
import { canonicalFileUri, originalBslUris } from '../core/identity';
import { sourcePlatform } from '../core/sourcePlatform';
import type { RuleRegistry } from '../core/ruleCatalog/ruleRegistry';
import type { DispatchClient } from './dispatchClient';
import type { StoreAnswer, StoreQuery } from '../core/store/readView';
import type { ScanPatch } from './storeRuns';
import { descriptorFields, packDescriptor, packInventorySlice } from './inventorySlice';
import { viewScope } from './storeProtocol';
import type { HostFact, InventoryFact, InventoryFallback, OpenRun, InstallStore, Register, StorePeer, StoreRead, StoreUpdate } from './storeProtocol';

type Waiter = { resolve(value: unknown): void; reject(error: Error): void };
type Connect = (install: InstallStore) => void;
const retryRead = new Error('Store ожидает актуальные версии.');
const unavailable = () => new Error('Хранилище Code Style недоступно.');

export class StoreClient {
	worker?: Worker;
	recovered?: (id: number) => void;
	storeGeneration = 0;
	readonly facts: Freshness;
	private readonly change = new Signal<StoreChange>();
	private readonly editor = new Signal<readonly string[]>();
	private readonly problems = new Signal<readonly string[]>();
	private readonly coverage = new Signal<string>();
	private readonly affected = new Signal<readonly AffectedPair[]>();
	private readonly availability = new Signal<boolean>();
	private readonly invalidated = new Signal<{ ruleIds: ReadonlySet<string>; projectKey?: string }>();
	readonly onRulesInvalidated = this.invalidated.event;
	readonly onDidChange = this.change.event;
	readonly onDidChangeEditor = this.editor.event;
	readonly onDidChangeProblems = this.problems.event;
	readonly onDidChangeCoverage = this.coverage.event;
	readonly onDidChangeBeforeCommit = this.affected.event;
	readonly onAvailability = this.availability.event;
	private readonly peers = new Map<StorePeer, Connect>();
	private readonly clocks = new Map<string, Int32Array>();
	private readonly directories = new Map<string, ReadonlySet<string>>();
	private readonly activeRoots = new Map<number, string>();
	private readonly closingRuns = new Map<string, number>();
	private readonly runs = new Map<string, { key: string; generation: number; finalId?: number; requested?: ScanResult['requested'];
		command?: Promise<unknown> }>();
	private registration = 0;
	private epoch = 0;
	private readonly requests = new Map<number, Waiter>();
	private readonly pending = new Map<number, Waiter & { registration: number }>();
	private readonly awaiting = new Set<StorePeer>();
	private readonly online = new Map<number, () => void>();
	whenConnected(id: number, ready: () => void) {
		if (this.worker && !this.awaiting.has(id)) { ready(); }
		else { this.online.set(id, ready); }
	}
	private serial = 0;
	private start?: Promise<void>;
	private started?: () => void;
	private failed?: (error: Error) => void;
	private timeout?: NodeJS.Timeout;
	private disposed = false;
	private recovering = false;
	private initialized = false;
	available = false;

	constructor(private readonly path: string, private readonly dispatcher: DispatchClient, private readonly rules: RuleRegistry, private readonly cursorKey: Uint8Array) {
		this.facts = new Freshness(id => rules.revisionOf(id));
		this.peers.set('dispatcher', message => dispatcher.send(message));
	}

	connect(peer: StorePeer, send: Connect) {
		this.peers.set(peer, send);
		if (this.worker) { this.install(peer, send); }
	}
	disconnect(peer: StorePeer) {
		this.peers.delete(peer);
		this.awaiting.delete(peer);
		if (typeof peer === 'number') { this.online.delete(peer); }
		this.checkReady();
	}
	private install(peer: StorePeer, send: Connect) {
		const { port1, port2 } = new MessageChannel();
		if (this.available && !this.awaiting.size) {
			const generation = this.storeGeneration;
			this.timeout = setTimeout(() => this.lost(generation), 10000);
		}
		this.awaiting.add(peer);
		this.worker!.postMessage({ type: 'connect', peer, storeGeneration: this.storeGeneration, port: port1 }, [port1]);
		send({ type: 'installStore', port: port2, storeGeneration: this.storeGeneration });
	}
	private checkReady() {
		if (!this.initialized || this.awaiting.size) { return; }
		clearTimeout(this.timeout);
		if (this.available) { return; }
		this.available = true;
		this.started?.();
		this.availability.fire(true);
	}
	ready(): Promise<void> {
		if (this.disposed) { return Promise.reject(unavailable()); }
		if (this.start) { return this.start; }
		const storeGeneration = ++this.storeGeneration;
		const start = this.start = new Promise<void>((resolve, reject) => { this.started = resolve; this.failed = reject; });
		const fail = () => this.lost(storeGeneration);
		this.timeout = setTimeout(fail, 10000);
		try {
			const worker = this.worker = new Worker(this.path, { execArgv: [], workerData: { role: 'store', storeGeneration, cursorKey: this.cursorKey } });
			worker.on('error', fail).on('messageerror', fail).on('exit', fail);
			worker.on('message', msg => {
				if (worker !== this.worker || msg.storeGeneration !== storeGeneration) { return; }
				switch (msg.type) {
					case 'failed': fail(); break;
					case 'connected':
						this.awaiting.delete(msg.peer);
						this.online.get(msg.peer)?.();
						this.online.delete(msg.peer);
						this.checkReady();
						break;
					case 'ready': this.initialized = true; this.checkReady(); break;
					case 'change': this.change.fire(msg.change); break;
					case 'problems': this.problems.fire(msg.uris); break;
					case 'editor': this.editor.fire(msg.uris); break;
					case 'coverage': this.coverage.fire(msg.key); break;
					case 'observed':
						for (const [uri, facts] of msg.changes) {
							if (facts) { this.observed.set(uri, facts); } else { this.observed.delete(uri); }
						}
						break;
					case 'affected':
						for (const pair of msg.pairs) { if (pair.original) { originalBslUris.set(pair, pair.original); } }
						this.affected.fire(msg.pairs);
						break;
					case 'registrationRefused': {
						const offer = this.pending.get(msg.operationId);
						if (offer && offer.registration === msg.registration) {
							this.pending.delete(msg.operationId);
							this.dispatcher.send({ type: 'abortOffer', operationId: msg.operationId, storeGeneration });
							offer.reject(unavailable());
						}
						break;
					}
					case 'response':
					case 'settled': {
						const waits = msg.type === 'response' ? this.requests : this.pending;
						const id = msg.operationId ?? msg.id;
						if (msg.workerInstanceId && !msg.error) { this.recovered?.(msg.workerInstanceId); }
						const wait = waits.get(id);
						waits.delete(id);
						if (msg.retryRead) { wait?.reject(retryRead); }
						else if (msg.error) { wait?.reject(new Error(msg.error)); }
						else { wait?.resolve(msg.value); }
						break;
					}
				}
			});
			for (const [peer, send] of this.peers) { this.install(peer, send); }
			this.registry();
			this.post({ type: 'initial', activeRoots: this.activeRoots, facts: this.facts.exportFacts(), directories: this.directories, clocks: this.clocks,
				applied: new Map([...this.clocks].map(([key, clock]) => [key, clock[0]])) });
		} catch { fail(); }
		return start;
	}
	private lost(generation: number) {
		if (generation !== this.storeGeneration || this.disposed) { return; }
		const retry = !this.recovering;
		this.recovering = true;
		this.close();
		this.availability.fire(false);
		if (retry) { void this.ready().catch(() => {}); }
		else { this.disposed = true; }
	}
	private close() {
		clearTimeout(this.timeout);
		this.available = this.initialized = false;
		this.start = undefined;
		this.awaiting.clear();
		this.observed.clear();
		this.runs.clear();
		const worker = this.worker;
		this.worker = undefined;
		this.dispatcher.send({ type: 'storeLost', storeGeneration: this.storeGeneration });
		this.failed?.(unavailable());
		for (const waits of [this.requests, this.pending]) {
			for (const waiter of waits.values()) { waiter.reject(unavailable()); }
			waits.clear();
		}
		void worker?.terminate();
	}
	dispose() { this.disposed = true; this.close(); this.closingRuns.clear(); this.facts.dispose(); }
	private post(message: object) { this.worker?.postMessage({ ...message, storeGeneration: this.storeGeneration }); }
	private clock(key: string) {
		let clock = this.clocks.get(key);
		if (!clock) { this.clocks.set(key, clock = new Int32Array(new SharedArrayBuffer(12))); }
		return clock;
	}
	version(key: string) { return [this.storeGeneration, this.clock('')[0], key ? this.clock(key)[0] : this.epoch].join(':'); }
	private owner(uri: string) {
		const file = filePath(uri);
		if (!file) { return ''; }
		const projects = this.trackedProjects(uri);
		if (projects.length) { return projects.length === 1 ? projects[0] : ''; }
		let owner = '';
		for (const key of this.clocks.keys()) {
			if (key.length > owner.length && sameOrUnder(file, key)) { owner = key; }
		}
		return owner;
	}
	hold(keys: ReadonlySet<string>) {
		const projects = keys.size ? [...keys] : [''];
		for (const key of projects) {
			Atomics.add(this.clock(key), 1, 1);
			this.fact(key, 'barrier');
		}
		return () => {
			for (const key of projects) {
				Atomics.sub(this.clock(key), 1, 1);
				this.fact(key, 'barrier');
			}
		};
	}
	private reserveFact(key: string) {
		this.epoch++;
		const clock = this.clock(key);
		return { type: 'fact' as const, key, clock, revision: Atomics.add(clock, 0, 1) + 1, storeGeneration: this.storeGeneration };
	}
	fact(key: string, method: Exclude<StoreUpdate, 'invalidateDescriptor'> | 'barrier' | 'registry' | 'scope' | 'directories' | 'begin' | 'end' | 'layout' | 'confirmFinal', ...args: unknown[]) {
		const envelope = this.reserveFact(key);
		this.worker?.postMessage({ ...envelope, method, args });
	}
	private inventoryFact(key: string, uri: string, dependenciesOnly: boolean, method: InventoryFact['method'],
		pack: () => InventoryFact, fallback: InventoryFallback) {
		let fact: InventoryFact | InventoryFallback;
		let reason = '';
		const errorName = (error: unknown) => error instanceof Error ? error.name : 'unknown';
		try { fact = pack(); }
		catch (error) { reason = 'pack/' + errorName(error); fact = fallback; }

		this.facts.bumpFile(uri, dependenciesOnly);
		const worker = this.worker, envelope = this.reserveFact(key);
		const report = (outcome: string) => console.warn(`[code-style] Store inventory transport: ${method}, generation=${envelope.storeGeneration}, revision=${envelope.revision}, ${reason}: ${outcome}`);
		// No old port while starting/recovering: initial importFacts carries the Host generations.
		if (!worker) { if (reason) { report('no Store'); } return; }
		try { worker.postMessage({ ...envelope, ...fact }); }
		catch (error) {
			const cloneRejected = error instanceof DOMException && error.name === 'DataCloneError';
			reason += (reason ? '; ' : '') + 'post/' + errorName(error);
			if (cloneRejected && fact !== fallback && worker === this.worker && envelope.storeGeneration === this.storeGeneration) {
				// postMessage did not enqueue the fact. Replace the payload, not the reservation.
				try { worker.postMessage({ ...envelope, ...fallback }); report('fallback'); return; }
				catch (failure) { reason += '; fallback/' + errorName(failure); }
			}
			this.lost(envelope.storeGeneration);
			report('Store lost');
			return;
		}
		if (reason) { report('fallback'); }
	}
	registry() {
		this.fact('', 'registry', this.rules.registryRevision, new Map(this.rules.list().map(rule => [rule.id, this.rules.revisionOf(rule.id)])),
			new Set(this.rules.list().filter(rule => rule.sourceKinds.includes('metadata')).map(rule => rule.id)));
	}
	project(project: ProjectRef) {
		const dirs = sourcePlatform.directories(project);
		this.directories.set(project.key, dirs);
		this.fact(project.key, 'directories', dirs);
	}
	private request<T>(command: object, timeout = 60000): Promise<T> {
		if (!this.available) { return Promise.reject(unavailable()); }
		const id = ++this.serial;
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => { this.requests.delete(id); reject(unavailable()); }, timeout);
			this.requests.set(id, {
				resolve: value => { clearTimeout(timer); resolve(value as T); },
				reject: reason => { clearTimeout(timer); reject(reason); },
			});
			try { this.post({ ...command, id, deadline: performance.now() + timeout }); }
			catch (error) { clearTimeout(timer); this.requests.delete(id); reject(error); }
		});
	}
	private async requestRead<K extends StoreRead>(key: string, method: K, ...args: Parameters<IssueStore[K]>): Promise<Awaited<ReturnType<IssueStore[K]>>> {
		await this.ready();
		const generation = this.storeGeneration;
		const deadline = performance.now() + 60000;
		while (generation === this.storeGeneration && performance.now() < deadline) {
			const stamp = this.version(key);
			try {
				const value = await this.request<Awaited<ReturnType<IssueStore[K]>>>({ type: 'read', key, method,
					args: method === 'changedVersionUris' ? [] : args, wait: true }, deadline - performance.now());
				if (stamp === this.version(key)) { return value; }
			} catch (error) { if (error !== retryRead) { throw error; } }
		}
		throw unavailable();
	}
	async read<Q extends StoreQuery>(query: Q): Promise<StoreAnswer<Q>> {
		await this.ready();
		const fixed = query.at ?? ('page' in query ? query.page?.after?.stamp : undefined);
		const key = viewScope(query);
		const generation = this.storeGeneration, deadline = performance.now() + 60000;
		while (this.storeGeneration === generation && performance.now() < deadline) {
			const version = this.version(key);
			try {
				const result = await this.request<StoreAnswer<Q>>({ type: 'view', key, query }, deadline - performance.now());
				if (generation !== this.storeGeneration) { break; }
				if (version === this.version(key)) { return result; }
			} catch (error) { if (error !== retryRead) { throw error; } }
			if (fixed) { throw new Error('Метка чтения Store устарела.'); }
		}
		throw unavailable();
	}
	metadataSlice(filter: Parameters<IssueStore['metadataSlice']>[0]) { return this.requestRead(filter.projectKey ?? '', 'metadataSlice', filter); }
	resultRevisionFor(key: string) { return this.requestRead(key, 'resultRevision', key); }

	inspect(key: string, facts: import('../core/issueReadState').ReadFacts, revision?: string, page?: import('../actions/issuesOperations').PageQuery, timeout?: number) {
		return this.request<import('../core/resultsReadiness').IssueReadMarker & {
			revision?: string; answer?: import('../actions/types').ActionResult;
		}>({ type: 'inspect', key, facts, revision, page }, timeout);
	}
	private planCommand<K extends 'planSettingsRoutes' | 'selectMissingBatch'>(method: K, key: string, runId: string,
		payload: Parameters<IssueStore[K]>[2]): Promise<ReturnType<IssueStore[K]>> {
		const run = this.runs.get(runId);
		if (!run || run.key !== key || run.finalId !== undefined) { return Promise.reject(unavailable()); }
		// One ordered mutating command per plan. Retry only the read-only proof, never the command.
		const next = (run.command ?? Promise.resolve()).then(async () => {
			if (run !== this.runs.get(runId)) { throw unavailable(); }
			const before = this.version(key), deadline = performance.now() + 60000;
			const reply = await this.request<{ result: ReturnType<IssueStore[K]>; proof: number }>({ type: 'planCommand', method, key, runId, payload });
			let checked = before, proof = reply.proof;
			while (checked !== this.version(key) || proof !== Atomics.load(this.clock(key), 2)) {
				if (run !== this.runs.get(runId) || performance.now() >= deadline) { throw unavailable(); }
				checked = this.version(key);
				const verified = await this.request<{ valid: boolean; proof: number }>({ type: 'verifyPlan', runId, key },
					deadline - performance.now());
				if (!verified.valid) { throw new Error('План настроек Store устарел.'); }
				proof = verified.proof;
			}
			if (run !== this.runs.get(runId)) { throw unavailable(); }
			return reply.result;
		}).catch(error => { if (this.runs.get(runId) === run) { this.abandonRun(runId); } throw error; });
		run.command = next;
		void next.then(() => { if (run.command === next) { delete run.command; } }, () => {});
		return next;
	}
	planSettingsRoutes(...args: Parameters<IssueStore['planSettingsRoutes']>) { return this.planCommand('planSettingsRoutes', ...args); }
	selectMissingBatch(...args: Parameters<IssueStore['selectMissingBatch']>) { return this.planCommand('selectMissingBatch', ...args); }
	shouldKeepWatch(key: string) { return this.requestRead(key, 'shouldKeepWatch', key); }
	invalidateReuseInputs(...args: Parameters<IssueStore['invalidateReuseInputs']>) {
		this.facts.environment.change(...args);
		this.fact(args[0], 'invalidateReuseInputs', ...args);
	}
	forgetReusedTarget(...args: Parameters<IssueStore['forgetReusedTarget']>) {
		const [key, runId] = args, run = this.runs.get(runId);
		if (!run || run.key !== key) { return; }
		const forget = () => { if (run === this.runs.get(runId)) { this.fact(key, 'forgetReusedTarget', ...args); } };
		if (!run.command) { forget(); return; }
		const next = run.command.then(forget);
		run.command = next;
		void next.then(() => { if (run.command === next) { delete run.command; } }, () => {});
	}
	releaseReuse(runId: string) { if (this.available) { this.post({ type: 'releaseReuse', runId }); } }
	async openRun(open: OpenRun, generation: number) {
		const { runId, projectKey: key } = open;
		if (!this.available || generation !== this.storeGeneration || this.runs.has(runId)) { throw unavailable(); }
		const run = { generation, key };
		this.runs.set(runId, run);
		if (!this.closingRuns.get(runId)) { this.closingRuns.set(runId, generation); }
		try {
			await this.request({ type: 'openRun', key, open });
			if (this.runs.get(runId) !== run) { throw unavailable(); }
		} catch (error) { if (this.runs.get(runId) === run) { this.abandonRun(runId); } throw error; }
	}
	abandonRun(runId: string) {
		const run = this.runs.get(runId);
		this.runs.delete(runId);
		if (run && this.storeGeneration === run.generation) { this.post({ type: 'closeRun', runId }); }
	}
	discardRun(runId: string) { this.abandonRun(runId); this.closingRuns.delete(runId); }
	endPlanning(runId: string) {
		if (this.runs.get(runId)?.finalId === undefined) { this.abandonRun(runId); }
	}
	async fence(input: import('../core/store/scanLedger').ScanFence, sequence: number) {
		const { projectKey: key, runId } = input.scan, run = this.runs.get(runId);
		if (!run || run.key !== key || run.finalId !== undefined) { throw unavailable(); }
		if (run.command) { await run.command; }
		if (this.runs.get(runId) !== run) { throw unavailable(); }
		let version = this.version(key);
		const deadline = performance.now() + 60000;
		const { scan, finalId, proof: accepted } = await this.request<{ scan: ScanResult; finalId: number; proof: number }>({ type: 'fence', key, runId, sequence, input });
		if (this.runs.get(runId) !== run) { throw unavailable(); }
		run.finalId = finalId;
		run.requested = scan.requested;
		let changed = false, proof = accepted;
		while (version !== this.version(key) || proof !== Atomics.load(this.clock(key), 2)) {
			changed = true;
			version = this.version(key);
			if (performance.now() >= deadline) { throw unavailable(); }
			const verified = await this.request<{ valid: boolean; proof: number }>({ type: 'verifyFence', runId, finalId, key },
				deadline - performance.now());
			proof = verified.proof;
			if (this.runs.get(runId) !== run) { throw unavailable(); }
			if (!verified.valid || (scan.requested.mode !== 'partial' && scan.inventoryEpoch !== this.inventoryRevision(key))) {
				return { ...scan, status: 'stale' as const, complete: false, inventoryCurrent: false };
			}
		}
		return changed ? this.currentScan(scan) : scan;
	}
	register(plan: Omit<Register, 'registration'>) {
		const { operationId } = plan;
		const run = this.runs.get(plan.task.runId);
		if (!this.available || !run || run.generation !== plan.storeGeneration || this.pending.has(operationId)) { throw unavailable(); }
		const registration = ++this.registration;
		const settled = new Promise<void>((resolve, reject) => this.pending.set(operationId, { registration, resolve: () => resolve(), reject }));
		// A failed transfer must throw before WorkerPool permits execution; Dispatcher still owns the slot.
		try { this.post({ ...plan, registration }); this.dispatcher.transfer(operationId); }
		catch (error) { this.pending.delete(operationId); throw error; }
		return settled;
	}
	hostFact(message: HostFact) {
		if (message.storeGeneration === this.storeGeneration) { this.post(message); }
	}
	reject(operationId: number, error?: string) {
		if (!this.pending.has(operationId)) { return false; }
		this.post({ type: 'reject', operationId, error: error ?? 'Операция отменена.' });
		return true;
	}
	recordScan(scan: ScanResult, projectGeneration = this.facts.projectGeneration(scan.projectKey)) {
		if (this.facts.projectGeneration(scan.projectKey) !== projectGeneration ||
			scan.checkScopeRevision !== undefined && this.facts.checkScope(scan.projectKey).revision !== scan.checkScopeRevision) {
			this.abandonRun(scan.runId); this.closingRuns.delete(scan.runId); return false;
		}
		if (scan.status === 'queued' || scan.status === 'running') {
			if (!this.closingRuns.has(scan.runId)) { this.closingRuns.set(scan.runId, this.storeGeneration); }
		} else {
			const generation = this.closingRuns.get(scan.runId);
			this.closingRuns.delete(scan.runId);
			if (generation && generation !== this.storeGeneration) { return false; }
			if (scan.pairs.some(pair => pair.status === 'completed')) { this.recovering = false; }
		}
		const run = this.runs.get(scan.runId);
		if (run?.finalId !== undefined && scan.status !== 'running' && scan.status !== 'queued') {
			this.fact(scan.projectKey, 'confirmFinal', scan.runId, run.finalId, this.patch(scan, run.requested));
			this.runs.delete(scan.runId);
		} else { this.fact(scan.projectKey, 'recordScan', scan, projectGeneration); }
		return true;
	}

	get sourceScope() { return this.facts.sources; }
	setRevisionResolver(...args: Parameters<Freshness['setRevisionResolver']>) { return this.facts.setRevisionResolver(...args); }
	fileGeneration(...args: Parameters<Freshness['fileGeneration']>) { return this.facts.fileGeneration(...args); }
	inventoryRevision(...args: Parameters<Freshness['inventoryRevision']>) { return this.facts.inventoryRevision(...args); }
	projectGeneration(...args: Parameters<Freshness['projectGeneration']>) { return this.facts.projectGeneration(...args); }
	ruleGeneration(...args: Parameters<Freshness['ruleGeneration']>) { return this.facts.ruleGeneration(...args); }
	checkScope(...args: Parameters<Freshness['checkScope']>) { return this.facts.checkScope(...args); }
	retainInput(...args: Parameters<Freshness['retainInput']>) { return this.facts.retainInput(...args); }
	isDirtyFile(...args: Parameters<Freshness['isDirtyFile']>) { return this.facts.isDirtyFile(...args); }
	watchMetadataTargets(...args: Parameters<Freshness['watchMetadataTargets']>) { return this.facts.watchMetadataTargets(...args); }
	ticket(...args: Parameters<Freshness['ticket']>) { return this.facts.ticket(...args); }
	publishInputChanges(publish: Freshness['publish']) { this.facts.publish = publish; }
	private patch(scan: ScanResult, requested?: ScanResult['requested']): ScanPatch {
		const { status, complete } = scan;
		return { status, complete, ...('inventoryCurrent' in scan && { inventoryCurrent: scan.inventoryCurrent }),
			...('inventoryTargetCount' in scan && { inventoryTargetCount: scan.inventoryTargetCount }),
			...(scan.requested !== requested && { requested: scan.requested }) };
	}
	currentScan(scan: ScanResult) {
		const result = this.facts.currentScan(scan, () => this.rules.registryRevision);
		const run = this.runs.get(scan.runId);
		if (run?.finalId !== undefined && result !== scan) {
			// Replay exactly this transform at its position among FIFO Host facts, not at a later read.
			this.post({ type: 'transformFinal', key: run.key, runId: scan.runId, finalId: run.finalId,
				patch: this.patch(scan, run.requested) });
			run.requested = scan.requested;
		}
		return result;
	}
	applyCheckScope(key: string, next: Parameters<IssueStore['applyCheckScope']>[1]) {
		const { changed } = this.facts.applyScope(key, next);
		if (changed) { this.facts.bumpProject(key); this.facts.bumpInventory(key); }
		this.fact(key, 'scope', { ...next, changed: undefined }, next.changed?.exportFacts());
		return changed;
	}
	applySourceScope(...args: Parameters<IssueStore['applySourceScope']>) {
		const [key, disabled] = args;
		const delta = this.sourceScope.apply(...args);
		this.fact(key, 'applySourceScope', ...args);
		if (delta.changed) {
			this.facts.publish?.({ type: 'remove', key, project: false, sources: disabled && [...delta.disabled, ...delta.enabled] });
			this.sourceScope.notify(key);
		}
		return delta;
	}
	setRuleRevisions(...args: Parameters<IssueStore['setRuleRevisions']>) {
		const [key, revisions, refresh, evidence] = args;
		const { accepted, rules, apply } = this.facts.prepareSettings(key, revisions);
		apply();
		for (const [id] of accepted) { this.facts.setEvidence(key, id, evidence?.[id]); }
		this.fact(key, 'setRuleRevisions', key, Object.fromEntries(accepted), refresh, evidence);
		if (rules.size) { this.invalidated.fire({ projectKey: key, ruleIds: rules }); }
		return [...rules];
	}
	removeRule(id: string, removed: boolean) {
		this.facts.removeRule(id, removed);
		this.fact('', 'removeRule', id, removed);
		this.invalidated.fire({ ruleIds: new Set([id]) });
	}
	removeProject(key: string) {
		this.facts.removeProject(key);
		this.directories.delete(key);
		this.fact(key, 'removeProject', key);
		this.sourceScope.notify(key);
	}
	bumpInventory(key: string) { this.facts.bumpInventory(key); this.fact(key, 'bumpInventory', key); }
	invalidateLayout(...args: Parameters<IssueStore['invalidateLayout']>) {
		const [key, , inventoryChanged = true, sources] = args;
		this.facts.bumpProject(key);
		this.facts.publish?.({ type: 'remove', key, project: false, sources });
		if (inventoryChanged) { this.facts.bumpInventory(key); }
		this.fact(key, 'layout', sources, inventoryChanged, args[4]);
	}
	applyFileChange<T>(apply: () => T) { return apply(); }
	beginSourceRead(root: string) {
		const id = ++this.serial;
		this.activeRoots.set(id, root);
		const key = this.owner(root);
		this.fact(key, 'begin', id, root);
		return () => { this.activeRoots.delete(id); this.fact(key, 'end', id); };
	}
	setDirtyFile(uri: string, dirty: boolean) {
		this.fact(this.owner(uri), 'setDirtyFile', uri, dirty);
		return this.facts.setDirtyFile(uri, dirty);
	}
	setDirtyKind(...args: Parameters<IssueStore['setDirtyKind']>) {
		this.fact(args[1].projectKey, 'setDirtyKind', args[0], descriptorFields(args[1]), args[2]);
		return this.facts.setDirtyKind(...args);
	}
	invalidateUri(uri: string, dependenciesOnly = false): AffectedPair[] {
		this.facts.bumpFile(canonicalFileUri(uri), dependenciesOnly);
		this.fact(this.owner(uri), 'invalidateUri', uri, dependenciesOnly);
		return [];
	}
	invalidateDescriptor(...[uri, change, mode]: Parameters<IssueStore['invalidateDescriptor']>): AffectedPair[] {
		this.inventoryFact(change.projectKey, canonicalFileUri(uri), mode === 'dependencies', 'invalidateDescriptor',
			() => ({ method: 'invalidateDescriptor', args: [uri, packDescriptor(change), mode] }),
			{ method: 'invalidateDescriptor', args: [uri, { ...descriptorFields(change), uncertain: true }, mode] });
		return [];
	}
	removeUri(uri: string): AffectedPair[] {
		this.facts.bumpFile(canonicalFileUri(uri));
		this.facts.setDirtyFile(uri, false);
		this.fact(this.owner(uri), 'removeUri', uri);
		return [];
	}
	removeDirectory(uri: string): AffectedPair[] | undefined {
		this.fact(this.owner(uri), 'removeDirectory', uri);
		const file = filePath(uri);
		if (!file) { return; }
		let known = false;
		for (const item of this.observed.keys()) {
			const path = filePath(item);
			if (path && sameOrUnder(path, file)) {
				known = true;
				this.facts.bumpFile(item);
				this.observed.delete(item);
			}
		}
		return known ? [] : undefined;
	}
	invalidateInventory(uri: string): AffectedPair[] { this.fact(this.owner(uri), 'invalidateInventory', uri); return []; }
	invalidateMetadataFile(project: ProjectRef, file: string) {
		for (const uri of this.facts.metadataFiles(project, file)) { this.facts.bumpFile(uri); }
		this.fact(project.key, 'invalidateMetadataFile', project, file);
	}
	changedVersionUris(key: string, current: () => boolean) {
		return this.requestRead(key, 'changedVersionUris', key, current).then(uris => current() ? uris : []);
	}
	tracksUri(uri: string) { return this.facts.tracksUri(uri) || this.observed.has(canonicalFileUri(uri)); }
	trackedProjects(uri: string) { return [...new Set([...this.facts.trackedProjects(uri), ...this.observed.get(canonicalFileUri(uri))?.projects ?? []])]; }
	knownSourceVersion(uri: string) { return this.observed.get(canonicalFileUri(uri))?.version; }
	private readonly observed = new Map<string, { projects: string[]; version?: string }>();
	needsInventory(change: Parameters<IssueStore['needsInventory']>[0]) {
		return change.current ? Promise.resolve(false) : this.request<boolean>({ type: 'needsInventory', change: descriptorFields(change) });
	}
	async rootConfirmation(root: string, key: string) {
		const kinds = await this.request<string[] | undefined>({ type: 'confirmation', root, key });
		if (!kinds) { return; }
		const confirm = (slice: import('../contracts/inputs').InventorySlice): AffectedPair[] => {
			this.inventoryFact(key, root, false, 'confirm', () => ({ method: 'confirm', args: [root, packInventorySlice(slice, kinds)] }),
				{ method: 'invalidateUri', args: [root] });
			return [];
		};
		confirm.kinds = kinds;
		return confirm;
	}
	applyCoverageInventory(...args: Parameters<IssueStore['applyCoverageInventory']>) { this.fact(args[0].projectKey, 'applyCoverageInventory', ...args); }
	confirmCoverageResolution(...args: Parameters<IssueStore['confirmCoverageResolution']>) { this.fact(args[0], 'confirmCoverageResolution', ...args); }
	invalidateSourceCoverage(...args: Parameters<IssueStore['invalidateSourceCoverage']>) { this.fact(args[0], 'invalidateSourceCoverage', ...args); }
	invalidateFileCoverage(...args: Parameters<IssueStore['invalidateFileCoverage']>) { this.fact(args[0], 'invalidateFileCoverage', ...args); }
	invalidateBslRetryInput(...args: Parameters<IssueStore['invalidateBslRetryInput']>) { this.fact(args[0].projectKey, 'invalidateBslRetryInput', ...args); }
	getIssueTreeSummary(...args: Parameters<IssueStore['getIssueTreeSummary']>) { return this.requestRead('', 'getIssueTreeSummary', ...args); }
	getIssueTreeFiles({ grouping, groupKey, ruleId }: import('../core/types').IssueTreeBranch, context?: boolean) {
		return this.requestRead('', 'getIssueTreeFiles', { grouping, groupKey, ruleId }, context);
	}
	getIssueTreeFile(...args: Parameters<IssueStore['getIssueTreeFile']>) { return this.requestRead(args[0]?.projectKey ?? '', 'getIssueTreeFile', ...args); }
	getIssueTreeIssues({ projectKey, uri, grouping, groupKey, ruleId }: import('../core/types').IssueTreeFileKey) {
		return this.requestRead(projectKey, 'getIssueTreeIssues', { projectKey, uri, grouping, groupKey, ruleId });
	}
	getIssues(...args: Parameters<IssueStore['getIssues']>) { return this.requestRead(args[0]?.projectKey ?? '', 'getIssues', ...args); }
	getPairStates(...args: Parameters<IssueStore['getPairStates']>) { return this.requestRead(args[0]?.projectKey ?? '', 'getPairStates', ...args); }
	getTarget(...args: Parameters<IssueStore['getTarget']>) { return this.requestRead(args[0]?.projectKey ?? '', 'getTarget', ...args); }
	query(...args: Parameters<IssueStore['query']>) { return this.requestRead(args[0]?.projectKey ?? '', 'query', ...args); }
}
