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
import type { HostFact, InstallStore, Register, StorePeer, StoreRead, StoreUpdate } from './storeProtocol';

type Waiter = { resolve(value: unknown): void; reject(error: Error): void };
type Connect = (install: InstallStore) => void;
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
	private epoch = 0;
	private readonly requests = new Map<number, Waiter>();
	private readonly pending = new Map<number, Waiter>();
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
					case 'response':
					case 'settled': {
						const waits = msg.type === 'response' ? this.requests : this.pending;
						const id = msg.operationId ?? msg.id;
						if (msg.workerInstanceId && !msg.error) { this.recovered?.(msg.workerInstanceId); }
						const wait = waits.get(id);
						waits.delete(id);
						if (msg.error) { wait?.reject(new Error(msg.error)); }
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
	dispose() { this.disposed = true; this.close(); this.facts.dispose(); }
	private post(message: object) { this.worker?.postMessage({ ...message, storeGeneration: this.storeGeneration }); }
	private clock(key: string) {
		let clock = this.clocks.get(key);
		if (!clock) { this.clocks.set(key, clock = new Int32Array(new SharedArrayBuffer(8))); }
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
	fact(key: string, method: StoreUpdate | 'barrier' | 'confirm' | 'registry' | 'scope' | 'directories' | 'begin' | 'end' | 'layout', ...args: unknown[]) {
		this.epoch++;
		const clock = this.clock(key);
		const revision = Atomics.add(clock, 0, 1) + 1;
		this.post({ type: 'fact', method, key, args, clock, revision });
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
			this.post({ ...command, id, deadline: performance.now() + timeout });
		});
	}
	async read<K extends StoreRead>(key: string, method: K, ...args: Parameters<IssueStore[K]>): Promise<Awaited<ReturnType<IssueStore[K]>>> {
		await this.ready();
		const generation = this.storeGeneration;
		const deadline = performance.now() + 60000;
		while (generation === this.storeGeneration && performance.now() < deadline) {
			const stamp = this.version(key);
			const value = await this.request<Awaited<ReturnType<IssueStore[K]>>>({ type: 'read', key, method,
				args: method === 'changedVersionUris' ? [] : args, wait: true }, deadline - performance.now());
			if (stamp === this.version(key)) { return value; }
		}
		throw unavailable();
	}
	inspect(key: string, facts: import('../core/issueReadState').ReadFacts, revision?: string, page?: import('../actions/issuesOperations').PageQuery, timeout?: number) {
		return this.request<import('../core/resultsReadiness').IssueReadMarker & {
			revision?: string; answer?: import('../actions/types').ActionResult;
		}>({ type: 'inspect', key, facts, revision, page }, timeout);
	}
	planSettingsRoutes(...args: Parameters<IssueStore['planSettingsRoutes']>) { return this.read(args[0], 'planSettingsRoutes', ...args); }
	selectMissingBatch(...args: Parameters<IssueStore['selectMissingBatch']>) { return this.read(args[0], 'selectMissingBatch', ...args); }
	shouldKeepWatch(key: string) { return this.read(key, 'shouldKeepWatch', key); }
	invalidateReuseInputs(...args: Parameters<IssueStore['invalidateReuseInputs']>) {
		this.facts.environment.change(...args);
		this.fact(args[0], 'invalidateReuseInputs', ...args);
	}
	forgetReusedTarget(...args: Parameters<IssueStore['forgetReusedTarget']>) { this.fact(args[0], 'forgetReusedTarget', ...args); }
	releaseReuse(runId: string) { if (this.available) { this.post({ type: 'releaseReuse', runId }); } }
	async fence(input: import('../core/store/scanLedger').ScanFence, sequence: number) {
		const key = input.scan.projectKey, generation = this.storeGeneration;
		const version = this.version(key);
		const { scan, revision, reuse } = await this.request<{ scan: ScanResult; revision: number; reuse: boolean }>({ type: 'fence', key, input });
		if (generation !== this.storeGeneration) { throw unavailable(); }
		if (version === this.version(key)) { return scan; }
		// An unrelated notification can race the reply without changing the applied result.
		const unchanged = !reuse && await this.read(key, 'resultRevision', key) === revision ||
			await this.read(key, 'scanPairsCurrent', key, sequence,
				scan.pairs.map(({ targetKey, ruleId, status }) => ({ targetKey, ruleId, status })), input.scan.runId);
		if (generation !== this.storeGeneration) { throw unavailable(); }
		const inventoryCurrent = scan.requested.mode === 'partial' || scan.inventoryEpoch === this.inventoryRevision(key);
		return unchanged && inventoryCurrent ? this.currentScan(scan) :
			{ ...scan, status: 'stale' as const, complete: false, inventoryCurrent: false };
	}
	register(plan: Register) {
		const { operationId } = plan;
		if (!this.available || plan.storeGeneration !== this.storeGeneration) { return Promise.reject(unavailable()); }
		return new Promise<void>((resolve, reject) => {
			this.pending.set(operationId, { resolve: () => resolve(), reject });
			this.post(plan);
			this.dispatcher.transfer(operationId);
		});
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
			scan.checkScopeRevision !== undefined && this.facts.checkScope(scan.projectKey).revision !== scan.checkScopeRevision) { return false; }
		if (scan.status === 'queued' || scan.status === 'running') {
			if (!this.closingRuns.has(scan.runId)) { this.closingRuns.set(scan.runId, this.storeGeneration); }
		} else {
			const generation = this.closingRuns.get(scan.runId);
			this.closingRuns.delete(scan.runId);
			if (generation !== undefined && generation !== this.storeGeneration) { return false; }
			if (scan.pairs.some(pair => pair.status === 'completed')) { this.recovering = false; }
		}
		this.fact(scan.projectKey, 'recordScan', scan, projectGeneration);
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
	currentScan(scan: ScanResult) { return this.facts.currentScan(scan, () => this.rules.registryRevision); }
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
		this.fact(args[1].projectKey, 'setDirtyKind', ...args);
		return this.facts.setDirtyKind(...args);
	}
	invalidateUri(uri: string, dependenciesOnly = false): AffectedPair[] {
		this.facts.bumpFile(canonicalFileUri(uri), dependenciesOnly);
		this.fact(this.owner(uri), 'invalidateUri', uri, dependenciesOnly);
		return [];
	}
	invalidateDescriptor(...args: Parameters<IssueStore['invalidateDescriptor']>): AffectedPair[] {
		this.facts.bumpFile(canonicalFileUri(args[0]), args[2] === 'dependencies');
		this.fact(args[1].projectKey, 'invalidateDescriptor', ...args);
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
		return this.read(key, 'changedVersionUris', key, current).then(uris => current() ? uris : []);
	}
	tracksUri(uri: string) { return this.facts.tracksUri(uri) || this.observed.has(canonicalFileUri(uri)); }
	trackedProjects(uri: string) { return [...new Set([...this.facts.trackedProjects(uri), ...this.observed.get(canonicalFileUri(uri))?.projects ?? []])]; }
	knownSourceVersion(uri: string) { return this.observed.get(canonicalFileUri(uri))?.version; }
	private readonly observed = new Map<string, { projects: string[]; version?: string }>();
	needsInventory(change: Parameters<IssueStore['needsInventory']>[0]) {
		return this.request<boolean>({ type: 'needsInventory', change });
	}
	async rootConfirmation(root: string, key: string) {
		const kinds = await this.request<string[] | undefined>({ type: 'confirmation', root, key });
		if (!kinds) { return; }
		const confirm = (slice: import('../contracts/inputs').InventorySlice): AffectedPair[] => {
			this.facts.bumpFile(root);
			this.fact(key, 'confirm', root, slice);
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
	getIssueTreeSummary(...args: Parameters<IssueStore['getIssueTreeSummary']>) { return this.read('', 'getIssueTreeSummary', ...args); }
	getIssueTreeFiles({ grouping, groupKey, ruleId }: import('../core/types').IssueTreeBranch, context?: boolean) {
		return this.read('', 'getIssueTreeFiles', { grouping, groupKey, ruleId }, context);
	}
	getIssueTreeFile(...args: Parameters<IssueStore['getIssueTreeFile']>) { return this.read(args[0]?.projectKey ?? '', 'getIssueTreeFile', ...args); }
	getIssueTreeIssues({ projectKey, uri, grouping, groupKey, ruleId }: import('../core/types').IssueTreeFileKey) {
		return this.read(projectKey, 'getIssueTreeIssues', { projectKey, uri, grouping, groupKey, ruleId });
	}
	getIssues(...args: Parameters<IssueStore['getIssues']>) { return this.read(args[0]?.projectKey ?? (args[0]?.uri ? this.owner(args[0].uri) : ''), 'getIssues', ...args); }
	getPairStates(...args: Parameters<IssueStore['getPairStates']>) { return this.read(args[0]?.projectKey ?? '', 'getPairStates', ...args); }
	getTarget(...args: Parameters<IssueStore['getTarget']>) { return this.read(args[0]?.projectKey ?? '', 'getTarget', ...args); }
	query(...args: Parameters<IssueStore['query']>) { return this.read(args[0]?.projectKey ?? '', 'query', ...args); }
}
