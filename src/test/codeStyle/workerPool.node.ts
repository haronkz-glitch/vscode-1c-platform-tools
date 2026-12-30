import { createPathAssignments } from '../../features/codeStyle/analysis/bsl/pathAssignments';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { buildStatementLayout } from '../../features/codeStyle/analysis/bsl/statementLayout';
import { buildVariableScopes } from '../../features/codeStyle/analysis/bsl/assignmentScopes';
import { createCallScopeIndex, callFacts } from '../../features/codeStyle/analysis/bsl/callFacts';
import { normalizeBslFlowSelection } from '../../features/codeStyle/ruleApi/bslFlowSelection';
import { createFormModel } from '../../features/codeStyle/analysis/forms/formModel';
import { selectFormParts } from '../../features/codeStyle/analysis/forms/formSelection';
import { prepareRuleSelection } from '../../features/codeStyle/core/scanSelection';
import { strict as assert } from 'node:assert';
import { AsyncLocalStorage } from 'node:async_hooks';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { MessageChannel, Worker } from 'node:worker_threads';
import { once } from 'node:events';
import type { CancellationToken } from 'vscode';
import { allowed, ISSUED, OPEN, REVOKED, UPDATING, usage, type Direct, type Payload } from '../../features/codeStyle/workers/dataProtocol';
import type { Prepared, Receipt } from '../../features/codeStyle/workers/dataProtocol';
import { DataSession, failure } from '../../features/codeStyle/workers/dataSession';
import { DataOperation } from '../../features/codeStyle/workers/dataOperation';
import { StoreClient } from '../../features/codeStyle/workers/storeClient';
import { RuleRegistry } from '../../features/codeStyle/core/ruleCatalog/ruleRegistry';
import type { Slice } from '../../features/codeStyle/workers/dataProtocol';
import type { DataClient } from '../../features/codeStyle/workers/dataClient';
import { TargetInputs } from '../../features/codeStyle/sources/freshness/inputs';
import { WorkerPool, type WorkerMeasurement } from '../../features/codeStyle/workers/workerPool';
import { IssueStore } from '../../features/codeStyle/core/issueStore';
import type { Assigned, FailedReceipt, Packet, ReceiptMessage, Register, StorePeer, StoreRead, StoreUpdate } from '../../features/codeStyle/workers/storeProtocol';
import { ScanWorkQueue } from '../../features/codeStyle/core/scanWorkQueue';
import type { DispatchMessage } from '../../features/codeStyle/workers/dispatcherProtocol';
import { KnownBatch } from '../../features/codeStyle/core/requests/knownBatch';
import { validRequest } from '../../features/codeStyle/workers/workerProtocol';
import { queryReadKey } from '../../features/codeStyle/core/requests/querySourceProjection';
import { canonicalFileUri, projectKeyOf } from '../../features/codeStyle/core/identity';
import { ChangedTargets } from '../../features/codeStyle/core/checkScope';
import { checkCancellation } from '../../features/codeStyle/core/sourceError';
import { sourcePlatform } from '../../features/codeStyle/core/sourcePlatform';
import { sourceRoots } from '../../features/codeStyle/sources/project/sourcePaths';
import type { ExecuteTarget, KnownBatchResult, KnownReadValue, SourceValue, WorkerResult } from '../../features/codeStyle/core/requests/targetData';
import type { HostMessage, WorkerMessage } from '../../features/codeStyle/workers/workerProtocol';
import type { RangeDto } from '../../features/codeStyle/contracts/diagnostics';
import type { ScanResult, StoreChange } from '../../features/codeStyle/core/types';
import type { CommitTicket } from '../../features/codeStyle/core/store/contracts';
import { RULE_CONTEXT_METHODS } from '../../features/codeStyle/contracts/rule';
import { PLATFORM_TOOLS_VERSION } from '../../features/codeStyle/core/ruleCatalog/ruleVersions';
import { runTarget } from '../../features/codeStyle/execution/targetRunner';
import { tryDecodeUtf8Bom } from '../../features/codeStyle/sources/bsl/bslDecoding';
import { exportedRule, fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { queryTableFixture } from './virtualTableFiltersFixture';
import { items, partnerRef, partners, queryModule, readSchema } from './queryNameFixture';
import { resolveValueType } from '../../features/codeStyle/analysis/metadata/resolveTypes';
import { createConfigurationCache } from '../../features/codeStyle/execution/targetSources';

const workerEntry = process.env.CODE_STYLE_NODE_TEST_WORKER ?? path.resolve(__dirname, '../../codeStyle/worker.js');
const fixture = path.resolve(__dirname, '../../../src/test/fixtures/codeStyle/worker-probe.cjs');
const bslProbe = path.resolve(__dirname, '../../../src/test/fixtures/codeStyle/worker-bsl-probe.cjs');
const bslEntry = path.resolve(__dirname, '../../../src/test/fixtures/codeStyle/worker-bsl-entry.cjs');
const semanticsConsumer = require(path.resolve(__dirname, '../../../src/test/fixtures/codeStyle/query-semantics-consumer.cjs')) as {
	text(ambiguous: boolean): string;
	metadataText: string;
	expectedRange: RangeDto;
};
const settings = { enabled: true, configuredEnabled: true, area: 'bsl', category: 'style', severity: 'warning',
	options: {}, revision: 'r1' } as const;
const ref = { kind: 'module', path: fixture, fingerprint: fingerprint(fixture), id: 'worker-probe', definitionRevision: 1, settings } as const;
const uri = pathToFileURL(path.resolve('Данные теста', 'Module.bsl')).href;
const task: ExecuteTarget = { runId: 'run', project: { key: 'project', root: path.dirname(fixture), candidate: false, excludedRoots: [],
	layout: { extensions: [], testExtensions: [], others: [], processors: [], reports: [], testProcessors: [], externals: [], subProjects: [] } },
	target: { projectKey: 'project', targetKey: 'module', sourceKey: 'config', uri, sourceKind: 'bsl', sourceRoot: 'config', format: 'designer' },
	targetUri: uri, sourceVersion: '1', prefetched: {}, rules: [ref] };

function cancellation() {
	const listeners = new Set<() => void>();
	let requested = false;
	const token: CancellationToken = { get isCancellationRequested() { return requested; },
		onCancellationRequested: listener => {
			const notify = () => listener(undefined);
			listeners.add(notify);
			return { dispose: () => listeners.delete(notify) };
		} };
	return { token, cancel() { requested = true; for (const listener of listeners) { listener(); } } };
}
const never = cancellation().token;
const snapshot = { kind: 'bsl', uri, version: '1', text: 'Сообщить(123);' } as const;
function untilReady(pool: WorkerPool): Promise<void> {
	return new Promise((resolve, reject) => {
		const check = () => {
			try { if (!pool.restoreAndCountAvailable()) { return; } sub.dispose(); resolve(); }
			catch (error) { sub.dispose(); reject(error); }
		};
		const sub = pool.onDidChangeCapacity(check);
		check();
	});
}
async function tempDir(t: TestContext) {
	const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'Code Style тест '));
	t.after(() => fs.rm(folder, { recursive: true, force: true }));
	return folder;
}
async function waitForCount(lock: Int32Array, count: number): Promise<void> {
	const deadline = performance.now() + 10_000;
	while (Atomics.load(lock, 0) !== count && performance.now() < deadline) { await delay(5); }
	assert.equal(Atomics.load(lock, 0), count);
}
function open(t: TestContext, count: number, entry = workerEntry, observe?: (sample: WorkerMeasurement) => void) {
	const pool = new WorkerPool(entry, count, observe);
	t.after(() => pool.dispose());
	return pool;
}
function valueOf({ pairs }: WorkerResult): { threadId: number; start: number; end: number; total: number } {
	assert.equal(pairs[0].status, 'completed', pairs[0].error?.message ?? 'worker result');
	return JSON.parse(pairs[0].issues[0].message);
}

function dispatchedPool(t: TestContext, count: number, entry = workerEntry) {
	const pool = new WorkerPool(entry, count, undefined, path.join(path.dirname(workerEntry), 'dispatcher.js'));
	t.after(() => pool.dispose());
	return pool;
}

const localTask = { ...task, prefetched: { target: { ok: true as const, value: snapshot } } };

function storeHarness(t: TestContext) {
	const storeGeneration = 1;
	const thread = new Worker(workerEntry, { workerData: { role: 'store', storeGeneration } });
	t.after(() => thread.terminate());
	const local = new IssueStore();
	t.after(() => local.dispose());
	const inStorage: Array<{ type: string; operationId?: number; id?: number; peer?: StorePeer; value?: unknown;
		error?: string; change?: StoreChange }> = [];
	thread.on('message', msg => inStorage.push(msg));
	function receive(match: (msg: typeof inStorage[number]) => boolean) {
		const buffered = inStorage.find(match);
		if (buffered) { return Promise.resolve(buffered); }
		return new Promise<typeof inStorage[number]>((resolve, reject) => {
			const cleanup = () => {
				thread.off('message', message);
				t.signal.removeEventListener('abort', cancelled);
			};
			const message = (msg: typeof inStorage[number]) => {
				if (match(msg)) { cleanup(); resolve(msg); }
			};
			const cancelled = () => { cleanup(); reject(t.signal.reason); };
			thread.on('message', message);
			t.signal.addEventListener('abort', cancelled, { once: true });
		});
	}
	const send = (msg: object, transfers: MessageChannel['port1'][] = []) => thread.postMessage({ storeGeneration, ...msg }, transfers);
	const wire = (peer: StorePeer) => {
		const { port1, port2 } = new MessageChannel();
		t.after(() => port1.close());
		send({ type: 'connect', peer, port: port2 }, [port2]);
		return { port: port1, async pass(message: object) {
			const offset = inStorage.length;
			port1.postMessage(message);
			port1.postMessage({ type: 'connected', storeGeneration });
			await receive(msg => msg.type === 'connected' && msg.peer === peer && inStorage.indexOf(msg) >= offset);
		} };
	};
	let request = 0;
	const nextRequest = () => ++request;
	const read = (method: StoreRead = 'getIssues', projectKey = task.project.key) => {
		const id = nextRequest();
		send({ type: 'read', id, key: projectKey, method, args: [{ projectKey, status: 'current' }] });
		return receive(msg => msg.type === 'response' && msg.id === id);
	};
	const openRun = async (project = task.project, runId = task.runId, sequence = 1) => {
		const id = nextRequest(), key = project.key;
		send({ type: 'openRun', id, key, open: { project, projectKey: key, runId, sequence,
			projectGeneration: local.projectGeneration(key), checkScopeRevision: local.checkScope(key).revision,
			sourceScopeRevision: local.sourceScope.snapshot(key).revision } });
		assert.equal((await receive(msg => msg.type === 'response' && msg.id === id)).error, undefined);
	};
	return { storeGeneration, local, inStorage, receive, send, wire, read, nextRequest, openRun };
}

function storeTicket(ticket: CommitTicket, index: number): Register['tickets'][number] {
	// eslint-disable-next-line @typescript-eslint/no-unused-vars -- The Store wire ticket omits Host-only fields.
	const { cancellation, inputProof, project, target, ...facts } = ticket;
	return { ...facts, index };
}


test('#129: выборочный факт и его компенсация проходят через StoreClient в настоящий Store', { timeout: 15_000 }, async t => {
	const pool = new WorkerPool(workerEntry, 1, undefined, path.join(path.dirname(workerEntry), 'dispatcher.js'));
	const registry = new RuleRegistry();
	registry.register(require(fixture));
	const store = new StoreClient(workerEntry, pool.dispatcher!, registry, new Uint8Array(32));
	t.after(async () => { store.dispose(); await pool.dispose(); });
	await store.ready();
	const worker = store.worker!, generation = store.storeGeneration, key = task.project.key;
	const root = canonicalFileUri(pathToFileURL(path.resolve('Configuration.xml')).href);
	const file = canonicalFileUri(pathToFileURL(path.resolve('Catalogs', 'Cars.xml')).href);
	const change = { projectKey: key, root, kind: 'Catalog', name: 'catalog.cars', key: 'catalog/cars' };
	const list = { uri: root, sourceKey: task.target.sourceKey, kind: 'Catalog', objects: [] };
	let version = 'root-1', step = 0, operation = 0;
	const lists: string[] = [], lookups: (string | undefined)[][] = [];
	const slice = { get version() { return version; }, complete: true,
		list: (kind: string) => { lists.push(kind); return kind === list.kind ? list : undefined; },
		lookup: (name?: string, id?: string) => { lookups.push([name, id]); return []; } };
	store.setRuleRevisions(key, { [ref.id]: settings.revision });
	const open = (runId: string, sequence: number) => ({ project: task.project, projectKey: key, runId, sequence,
		projectGeneration: store.projectGeneration(key), checkScopeRevision: store.checkScope(key).revision,
		sourceScopeRevision: store.sourceScope.snapshot(key).revision });
	const visible = async () => (await store.getIssues({ projectKey: key, status: 'current' })).map(i => i.message).sort();
	// Seed existing bases via ordinary Store registration. Rule execution is covered by the workspace scenario.
	async function seed() {
		const sequence = ++step, runId = 'inventory-' + sequence;
		await store.openRun(open(runId, sequence), store.storeGeneration);
		try {
			for (const name of ['reader', 'neighbor']) {
				const targetUri = canonicalFileUri(pathToFileURL(path.resolve(name + '.bsl')).href);
				const target = { ...task.target, targetKey: name, uri: targetUri };
				const deps = name === 'reader' ? [{ uri: root, generation: store.fileGeneration(root), version, inventory: true as const,
					usages: [{ reason: 'kind' as const, kind: list.kind, local: true as const }] }] : [];
				const ticket = store.ticket({ project: task.project, target, projectKey: key, runId, sequence,
					ruleId: ref.id, ruleDefinitionRevision: ref.definitionRevision, settingsRevision: settings.revision,
					area: settings.area, category: settings.category, severity: settings.severity, cancellation: never, sourceVersion: '1' });
				const issue = { id: name, message: name, ruleId: ref.id, area: settings.area, category: settings.category,
					severity: settings.severity, projectKey: key, sourceKey: target.sourceKey, targetKey: name, sourceKind: target.sourceKind,
					sourceVersion: '1', location: { uri: targetUri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } } };
				const files = new Map([[targetUri, { value: '1', generation: store.fileGeneration(targetUri) }]]);
				for (const dep of deps) { files.set(dep.uri, { value: dep.version, generation: dep.generation }); }
				await store.register({ type: 'register', operationId: ++operation, storeGeneration: store.storeGeneration,
					task: { runId, target, targetUri, sourceVersion: '1', rules: [] }, tickets: [storeTicket(ticket, 0)],
					local: [{ ruleId: ref.id, status: 'completed', issues: [issue], sourceVersion: '1', dependencies: deps,
						projections: deps.length ? [list] : undefined }],
					inputs: { targetUri, ready: true, files }, flags: new SharedArrayBuffer(8), prefetched: [] });
			}
		} finally { store.discardRun(runId); }
		assert.deepEqual(await visible(), ['neighbor', 'reader']);
		assert.equal(await store.needsInventory(change), true);
	}
	type Fact = { method: string; args: unknown[]; key: string; storeGeneration: number; revision: number; clock: Int32Array };
	const sent: Fact[] = [], rejected: string[] = [], warnings: string[] = [];
	t.mock.method(console, 'warn', (...parts: unknown[]) => { warnings.push(parts.join(' ')); });
	let rejectNext = 0;
	const post = worker.postMessage.bind(worker);
	t.mock.method(worker, 'postMessage', (...args: Parameters<Worker['postMessage']>) => {
		const [message] = args;
		if (message.type === 'fact' && ['invalidateDescriptor', 'confirm', 'invalidateUri'].includes(message.method)) {
			sent.push(message);
			if (rejectNext > 0) {
				rejectNext--;
				try { return post({ ...message, uncloneableProbe() {} }); }
				catch (err) { rejected.push((err as Error).name); throw err; }
			}
		}
		return post(...args);
	});
	await seed();
	store.invalidateDescriptor(file, { ...change, current: slice });
	assert.deepEqual(await visible(), ['neighbor', 'reader']);
	const dto = (sent[0].args[1] as { current: Slice }).current;
	assert.deepEqual([dto.version, dto.complete, [...dto.lists], [...dto.names], [...dto.keys]], [
		version, true, [[list.kind, list]], [[change.name, []]], [[change.key, []]],
	]);
	assert.deepEqual(lists.splice(0), [list.kind]);
	assert.deepEqual(lookups.splice(0), [[change.name, undefined], [undefined, change.key]]);
	const confirm = await store.rootConfirmation(root, key);
	assert.ok(confirm);
	assert.deepEqual(confirm.kinds, [list.kind]);
	version = 'root-2';
	confirm({ ...slice, complete: false });
	assert.deepEqual(await visible(), ['neighbor', 'reader']);
	assert.equal(store.knownSourceVersion(root), version);
	const rootDto = sent.at(-1)!.args[1] as Slice;
	assert.deepEqual([rootDto.complete, [...rootDto.lists.keys()], [...rootDto.names], [...rootDto.keys]], [false, [list.kind], [], []]);
	assert.deepEqual(lists.splice(0), [list.kind]);
	assert.deepEqual(lookups.splice(0), []);

	// Last known-empty list was equal; a selected but unconfirmed list must revoke that reader.
	store.invalidateDescriptor(file, { ...change, current: { ...slice, list: () => undefined } }, 'remove');
	const removed = sent.at(-1)!;
	assert.equal(removed.args[2], 'remove');
	assert.deepEqual([...(removed.args[1] as { current: Slice }).current.lists], [[list.kind, undefined]]);
	assert.deepEqual(await visible(), ['neighbor']);
	await seed();

	for (const source of ['descriptor', 'root'] as const) {
		if (source === 'root') { await seed(); }
		const applyRoot = source === 'root' && await store.rootConfirmation(root, key);
		if (source === 'root') { assert.ok(applyRoot); }
		const uri = source === 'root' ? root : file, before = store.fileGeneration(uri);
		const release = store.hold(new Set([key]));
		const start = sent.length;
		try {
			rejectNext = 1;
			if (applyRoot) { applyRoot(slice); } else { store.invalidateDescriptor(file, { ...change, current: slice }, 'dependencies'); }
		} finally { release(); }
		const attempts = sent.slice(start);
		assert.equal(attempts.length, 2);
		const [first, fallback] = attempts;
		assert.deepEqual([first.key, fallback.key, first.storeGeneration, fallback.storeGeneration], [key, key, generation, generation]);
		assert.equal(first.clock, fallback.clock);
		assert.equal(first.revision, fallback.revision);
		assert.equal(Atomics.load(first.clock, 0), first.revision, 'Снятие временной ограды не изменяет ревизию');
		assert.equal(Atomics.load(first.clock, 1), 0);
		assert.deepEqual([first.method, fallback.method], source === 'root' ? ['confirm', 'invalidateUri'] : ['invalidateDescriptor', 'invalidateDescriptor']);
		if (source === 'descriptor') {
			const [id, safe, mode] = fallback.args;
			assert.deepEqual([id, mode], [file, 'dependencies']);
			assert.ok(safe && typeof safe === 'object' && !('current' in safe));
			assert.deepEqual({ contentOnly: undefined, ...safe }, { ...change, contentOnly: undefined, uncertain: true });
		} else { assert.equal(fallback.args[0], root); }
		assert.equal(store.fileGeneration(uri), before + 1);
		assert.deepEqual(await visible(), ['neighbor'], 'Позднейший барьер не может скрыть утерянную инвалидацию');
	}
	assert.deepEqual(rejected, ['DataCloneError', 'DataCloneError']);
	assert.equal(warnings.filter(line => /transport.*fallback/i.test(line)).length, 2);
	await seed();
	const before = sent.length, previous = store.fileGeneration(file);
	store.invalidateDescriptor(file, { ...change, current: { ...slice, list() { throw new Error('bad projection'); } } }, 'remove');
	assert.equal(sent.length, before + 1, 'Unpackable source is rejected before reserving the conservative fact');
	assert.equal(store.fileGeneration(file), previous + 1);
	assert.equal(sent[before].args[2], 'remove');
	assert.deepEqual(await visible(), ['neighbor']);
	assert.equal(warnings.filter(line => /pack.*fallback/i.test(line)).length, 1);
	await seed();
	const page = { kind: 'issues', filter: { projectKey: key, status: 'current' }, fields: ['id'], page: { limit: 1 } } as const;
	const first = await store.read(page);
	assert.equal(first.total, 2);
	assert.ok(first.next);
	const next = { ...page, page: { limit: 1, after: first.next } };
	const originalPage = await store.read(next);
	assert.equal(originalPage.rows.length, 1);
	// The fixed-cursor reply left Store before an unrelated candidate was ruled out.
	// Place the hold just before StoreClient receives it. R and the control query must remain usable.
	const replyId = store['serial'] + 1;
	let release: (() => void) | undefined, entered!: () => void, delivered = false;
	const held = new Promise<void>(resolve => { entered = resolve; });
	const beforeDelivery = (msg: { type: string; id?: number }) => {
		if (msg.type === 'response' && msg.id === replyId) {
			release = store.hold(new Set([key]));
			entered();
		}
	};
	worker.prependListener('message', beforeDelivery);
	const replay = store.read(next).then(answer => { delivered = true; return answer; });
	try {
		await Promise.race([held, replay.then(() => { throw new Error('Hold did not intercept fixed page'); })]);
		const control = store.prepareSelection({ kind: 'directory', file: path.resolve('unrelated-empty') });
		try { assert.deepEqual([...(await control.resolve()).uris], []); } finally { control.dispose(); }
		assert.equal((await store.read({ ...page, filter: { projectKey: 'independent' } })).total, 0);
		assert.equal(delivered, false);
	} finally { worker.off('message', beforeDelivery); release?.(); }
	assert.deepEqual(await replay, originalPage, 'The same cursor remains valid after a version-neutral hold');
	// Directory watcher admission has no single owner for a common parent. Scope R already has a fixed page.
	const parent = path.resolve('removed-projects');
	const child = (name: string) => {
		const root = path.join(parent, name);
		return { ...task.project, root, key: projectKeyOf(root) };
	};
	const [p, q, late] = ['P', 'Q', 'late'].map(child);
	t.mock.method(sourcePlatform, 'directories', () => new Set<string>()); // VS Code layout exclusions for this fixture.
	store.project(p); store.project(q);
	const inputs = [p, q].map(project => canonicalFileUri(pathToFileURL(path.join(project.root, 'Module.bsl')).href));
	const releaseP = store.retainInput(p.key, inputs[0]);
	const finish = store.hold(new Set(), parent, true);
	const selected = store.prepareSelection({ kind: 'directory', file: parent });
	try {
		const resolving = selected.resolve();
		releaseP();
		store.retainInput(q.key, inputs[1])(); // First seen and released between the Host and Store snapshots.
		store.project(late);
		for (const scope of [p, q, late]) { assert.equal(Atomics.load(store['clocks'].get(scope.key)!, 1), 1); }
		assert.deepEqual(await store.read(next), originalPage);
		await resolving;
		const found = selected.result();
		assert.deepEqual(found.uris, new Set(inputs));
		assert.deepEqual(found.projects, new Set([p.key, q.key]));
		store.removeDirectory(pathToFileURL(parent).href, found);
		assert.deepEqual(inputs.map(uri => store.fileGeneration(uri)), [1, 1]);
	} finally { selected.dispose(); finish(); releaseP(); }
	assert.deepEqual(await store.read(next), originalPage, 'The real P/Q batch does not invalidate a fixed R cursor.');
	const states: boolean[] = [], sub = store.onAvailability(value => states.push(value));
	try {
		rejectNext = 2;
		store.invalidateDescriptor(file, { ...change, current: slice }, 'remove');
		await store.ready();
		assert.deepEqual(rejected, Array(4).fill('DataCloneError'));
		assert.deepEqual(states, [false, true]);
		assert.notEqual(store.worker, worker);
		assert.equal(store.storeGeneration, generation + 1);
		assert.deepEqual(await visible(), []);
		await assert.rejects(store.openRun(open('lost-run', ++step), generation), /недоступно/);
		await assert.rejects(store.read(next), /Метка чтения Store устарела/);
		await seed();
		await assert.rejects(store.read(next), /Метка чтения Store устарела/);
	} finally { sub.dispose(); }
});

test('#131 A4: смена Git-области освобождает четыре Compute, ожидающие Host, в обоих порядках отмены',
	{ timeout: 25_000 }, async t => {
	const pool = new WorkerPool(workerEntry, 4, undefined, path.join(path.dirname(workerEntry), 'dispatcher.js')), dispatcher = pool.dispatcher!;
	const registry = new RuleRegistry();
	registry.register(require(fixture));
	const store = new StoreClient(workerEntry, dispatcher, registry, new Uint8Array(32));
	pool.storeClient = store;
	t.after(async () => { store.dispose(); await pool.dispose(); });
	await store.ready(); await pool.start();
	const root = await tempDir(t), key = projectKeyOf(root);
	const project = { ...task.project, root, key, layout: { ...task.project.layout,
		configuration: { dir: root, name: 'Base', format: 'designer' as const, isExtension: false } } };
	t.mock.method(sourcePlatform, 'directories', () => new Set<string>());
	const source = sourceRoots(project)[0];
	const latch = () => {
		let resolve!: () => void;
		const promise = new Promise<void>(r => { resolve = r; });
		return { promise, resolve };
	};
	const related = canonicalFileUri(pathToFileURL(path.join(root, 'Helper.bsl')).href);
	const rule = { ...ref, settings: { ...settings, options: { related } } };
	store.setRuleRevisions(key, { [rule.id]: settings.revision });
	let sequence = 0;
	const begin = async () => {
		const runId = 'scope-' + ++sequence;
		await store.openRun({ project, projectKey: key, runId, sequence,
			projectGeneration: store.projectGeneration(key), checkScopeRevision: store.checkScope(key).revision,
			sourceScopeRevision: store.sourceScope.snapshot(key).revision }, store.storeGeneration);
		return runId;
	};
	const targets = Array.from({ length: 4 }, (_, i) => ({ ...task.target, projectKey: key, sourceKey: source.key, sourceRoot: root, targetKey: 'bsl-' + i,
		uri: canonicalFileUri(pathToFileURL(path.join(root, 'Module' + i + '.bsl')).href), sourceVersion: '1' }));
	const batch = (runId: string) => {
		const control = cancellation(), flags: Int32Array[] = [], ids: number[] = [];
		const reads = targets.map(() => latch());
		const release = latch();
		const operations = targets.map((target, i) => dispatcher.run('bsl', 12, never, Symbol(), async id => {
			const targetUri = target.uri, facts = new TargetInputs(project, target, uri => store.fileGeneration(uri));
			facts.initialFacts();
			const data = new DataOperation({ register() {}, close() {} } as unknown as DataClient,
				project, target, id!, runId, facts, [allowed(rule)], control.token, () => control.token);
			const ticket = store.ticket({ project, target, projectKey: key, sequence, runId, ruleId: rule.id,
				ruleDefinitionRevision: rule.definitionRevision, area: settings.area, category: settings.category,
				severity: settings.severity, settingsRevision: settings.revision, sourceVersion: '1', cancellation: control.token });
			data.plan = { storeGeneration: store.storeGeneration, tickets: [storeTicket(ticket, 1)], local: [] };
			data.hostReads = () => ({ requested: [{ uri: related, generation: facts.generation(related) }], missing: [] });
			flags[i] = data.flags; ids[i] = id!;
			try {
				await pool.execute({ ...task, project, target, targetUri, runId, rules: [rule] }, control.token, () => control.token,
					async (_ruleId, request) => {
						if (request.kind === 'resolveLocations' && request.uris.length === 1 && request.uris[0] === related) { return [[related, related]]; }
						if (request.kind !== 'readRelated' || request.uri !== related) { throw new Error('Unexpected source request'); }
						facts.known(related, '1');
						reads[i].resolve(); await release.promise;
						return { ...snapshot, text: runId, uri: related };
					}, id, data);
			} finally { data.dispose(); facts.dispose(); }
		}, store.storeGeneration));
		const done = Promise.allSettled(operations);
		const reading = Promise.race([Promise.all(reads.map(r => r.promise)), done.then(outcomes => {
			throw new Error('Expected four pending Host reads: ' + outcomes.map(o => o.status === 'rejected' ? String(o.reason) : o.status).join('; '));
		})]);
		return { done, reading, flags, ids, release: release.resolve, cancel: control.cancel };
	};
	const gate = () => dispatcher.run('bsl', 1, never, Symbol(), async () => {}, store.storeGeneration);
	const original = pool['slots'].map(slot => slot.instance!.worker.threadId).sort((a, b) => a - b);
	const successful = async (runId: string, work: ReturnType<typeof batch>) => {
		work.release();
		assert.deepEqual(await work.done, targets.map(() => ({ status: 'fulfilled', value: undefined })));
		const scan = await store.fence({ scan: { runId, projectKey: key, pairs: [], errors: [], registryRevision: registry.registryRevision, checkScopeRevision: store.checkScope(key).revision,
			requested: { projectRoot: root, mode: 'partial', targetKeys: targets.map(t => t.targetKey) } },
			outcome: { cancelled: false, enumerateComplete: true, inventoryCurrent: true, missing: 0, unsupported: false, inventoryCount: 4 },
			included: new Set(targets.map(t => t.targetKey)), retain: new Map(), reconcile: [], coverage: [] }, sequence);
		assert.deepEqual([scan.status, scan.complete, scan.issues, scan.errors], ['completed', true, 4, []], JSON.stringify(scan));
		const rows = await store.getIssues({ projectKey: key, ruleId: rule.id, status: 'current' });
		assert.deepEqual(rows.map(row => JSON.parse(row.message).threadId).sort((a, b) => a - b), original);
		assert.deepEqual(rows.map(row => JSON.parse(row.message).tag), targets.map(() => runId));
		assert.deepEqual(work.flags.map(flag => Atomics.load(flag, 0)), [0, 0, 0, 0], 'Normal completion is not cancellation');
		store.discardRun(runId);
	};
	const selection = (extra: string) => ({ mode: 'changes' as const, changed: new ChangedTargets(project,
		[...targets.map((_, i) => 'Module' + i), extra].map(name => ({ path: path.join(root, name + '.bsl'), exists: true }))) });
	let extra = 'initial';
	store.applyCheckScope(key, selection(extra));
	const first = await begin(), warm = batch(first);
	try { await warm.reading; await successful(first, warm); } finally { warm.release(); }
	for (const order of ['store-first', 'host-first']) {
		const old = await begin(), work = batch(old);
		try {
			await work.reading;
			assert.equal(store.applyCheckScope(key, selection(extra)), false);
			if (order === 'host-first') {
				work.cancel();
				// A same-port round trip after the ordinary cancel; it cannot authorize a made-up task.
				assert.equal(await dispatcher.authorize({ type: 'authorizeHost', operationId: work.ids[0], workerInstanceId: -1,
					taskId: -1, generation: -1, ruleId: rule.id, requestId: 999 }), false);
			}
			extra = order;
			assert.equal(store.applyCheckScope(key, selection(extra)), true);
			await gate(); // limit=1: Dispatcher has processed all four real Store terminals, not just Host settled.
			assert.deepEqual(work.flags.map(flag => Atomics.load(flag, 0)), [1, 1, 1, 1],
				'Store closed four issued assignments; their physical read waits must also be cancelled');
			const results = await work.done;
			if (order === 'store-first') {
				assert.deepEqual(results.map(result => result.status === 'rejected' && /Контекст Store закрыт/.test(String(result.reason))),
					[true, true, true, true]);
			}
			const freshId = await begin(), fresh = batch(freshId);
			try {
				await fresh.reading; // all four old physical slots are reusable concurrently, before any stale read replies
				for (const operationId of work.ids) { dispatcher.send({ type: 'cancel', operationId }); }
				work.release();
				await successful(freshId, fresh);
			} finally { fresh.release(); }
		} finally { work.release(); work.cancel(); store.discardRun(old); }
	}
});

test('#94 A2/A3: Store ждёт факты по разным портам и скрывает устаревший результат до применения ревизии',
	{ timeout: 15_000 }, async t => {
	const { storeGeneration, local, inStorage, receive, send, wire, read, nextRequest, openRun } = storeHarness(t);
	const compute = wire(1), data = wire('data'), dispatcher = wire('dispatcher');
	const terminals: number[] = [];
	dispatcher.port.on('message', ({ type, operationId }) => { if (type === 'terminal') { terminals.push(operationId); } });
	const key = task.project.key;
	const neighbor = { ...ref, id: 'other-rule' };
	const revisions = { [ref.id]: settings.revision, [neighbor.id]: settings.revision };
	local.setRuleRevisions(key, revisions);
	send({ type: 'initial', directories: [], facts: local['freshness'].exportFacts() });
	await receive(msg => msg.type === 'ready');
	const clock = new Int32Array(new SharedArrayBuffer(12));
	const clockR = new Int32Array(new SharedArrayBuffer(12));
	const globalClock = new Int32Array(new SharedArrayBuffer(12));
	send({ type: 'clock', key: 'R', clock: clockR });
	const fact = (method: StoreUpdate | 'confirmFinal', ...args: unknown[]) =>
		send({ type: 'fact', key, method, args, clock, revision: Atomics.add(clock, 0, 1) + 1 });
	const globalFact = (revision: number, rules: Map<string, number>) =>
		send({ type: 'fact', key: '', method: 'registry', args: [revision, rules],
			clock: globalClock, revision: Atomics.add(globalClock, 0, 1) + 1 });
	globalFact(1, new Map([ref, neighbor].map(rule => [rule.id, rule.definitionRevision])));
	fact('setRuleRevisions', key, revisions);
	await openRun();
	let posted = 0;
	const assignment = { generation: 1, workerInstanceId: 1 };
	function operation(operationId: number, sourceVersion: string, project = task.project, runId = task.runId) {
		const { targetUri, rules } = task, key = project.key;
		const target = { ...task.target, projectKey: key };
		const ticket = local.ticket({
			project, runId, target, projectKey: key, sequence: 1, ruleId: ref.id, ruleDefinitionRevision: ref.definitionRevision,
			area: settings.area, category: settings.category, severity: settings.severity,
			settingsRevision: settings.revision, cancellation: never, sourceVersion, dependencies: [],
		});
		const registration: Register = { type: 'register', registration: ++posted, operationId, storeGeneration,
			task: { runId, target, targetUri, rules, sourceVersion },
			tickets: [storeTicket(ticket, 1)], local: [], flags: new SharedArrayBuffer(12), prefetched: [],
			inputs: { targetUri: canonicalFileUri(targetUri), ready: true, files: new Map([
				[canonicalFileUri(targetUri), { value: sourceVersion, generation: local.fileGeneration(targetUri) }],
			]) },
		};
		const identity = { ...assignment, taskId: Math.abs(operationId) };
		const scope = { operationId, storeGeneration, runId, projectKey: key, targetKey: target.targetKey };
		const assigned: Assigned = { type: 'assigned', ...identity, ...scope, rules: [allowed(ref)] };
		const pair: Packet['pairs'][number] = {
			ruleId: ref.id, definitionRevision: ref.definitionRevision, settingsRevision: settings.revision,
			status: 'completed', sourceVersion, usedInputs: [], usedRelatedUris: [], issues: [{
				id: 'result', ruleId: ref.id, message: sourceVersion, location: {
					uri: targetUri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
				},
			}],
		};
		const packet: Packet = { type: 'result', ...identity, ...scope, dataReads: true, hostReads: 0,
			sourceKey: target.sourceKey, pairs: [pair] };
		const receipt: ReceiptMessage = { type: 'receipt', storeGeneration, receipt: {
			assignment: identity, operationId, runId, targetKey: target.targetKey,
			proofs: [{ usage: usage(pair), dependencies: [], projections: [], retryInputs: [] }],
		} };
		return { registration, assigned, packet, receipt };
	}
	// Host's settled response is on a different port; it cannot prove receipt of Dispatcher terminal.
	const settled = async (operationId: number) => {
		const result = await receive(msg => msg.type === 'settled' && msg.operationId === operationId);
		if (!terminals.includes(operationId)) {
			await new Promise<void>((resolve, reject) => {
				const cleanup = () => {
					dispatcher.port.off('message', message);
					t.signal.removeEventListener('abort', cancelled);
				};
				const message = (msg: { type: string; operationId?: number }) => {
					if (msg.type === 'terminal' && msg.operationId === operationId) { cleanup(); resolve(); }
				};
				const cancelled = () => { cleanup(); reject(t.signal.reason); };
				dispatcher.port.on('message', message);
				t.signal.addEventListener('abort', cancelled, { once: true });
				if (t.signal.aborted) { cancelled(); }
			});
		}
		return result;
	};
	const visible = async () => (await read()).value as readonly { message: string }[];
	const first = operation(1, '10');
	await compute.pass(first.packet);
	assert.deepEqual(await visible(), []);
	await dispatcher.pass(first.assigned);
	send(first.registration);
	assert.deepEqual(await visible(), []);
	assert.deepEqual(terminals, []);
	await data.pass(first.receipt);
	assert.equal((await settled(1)).error, undefined);
	assert.deepEqual((await visible()).map(issue => issue.message), ['10']);

	// The host has already observed the new revision, but delivery of its fact is held here.
	Atomics.add(clock, 0, 1);
	const old = operation(2, '10');
	send(old.registration);
	await dispatcher.pass(old.assigned);
	await data.pass(old.receipt);
	await compute.pass(old.packet);
	const oldRead = nextRequest();
	send({ type: 'read', id: oldRead, key, method: 'getIssues', args: [{ projectKey: key, status: 'current' }] });
	const independent = await read('getIssues', 'R');
	assert.equal(independent.error, undefined);
	assert.deepEqual(independent.value, []);
	const premature = inStorage.find(msg => msg.type === 'response' && msg.id === oldRead);
	assert.ok(!premature || premature.error || Array.isArray(premature.value) && !premature.value.length);
	assert.ok(!inStorage.some(msg => msg.type === 'settled' && msg.operationId === 2));
	local.invalidateUri(task.targetUri);
	const invalidation = { type: 'fact', key, method: 'invalidateUri', args: [canonicalFileUri(task.targetUri)], clock, revision: Atomics.load(clock, 0),
		files: [{ uri: canonicalFileUri(task.targetUri), effect: 'file', fileGeneration: 1, targetGeneration: 1 }] };
	send(invalidation);
	await settled(2);
	assert.deepEqual(await visible(), []);

	const rejected = operation(3, '11');
	send(rejected.registration);
	await dispatcher.pass(rejected.assigned);
	await compute.pass(rejected.packet);
	const foreign = { ...rejected.receipt, receipt: { ...rejected.receipt.receipt, runId: 'another-run' } };
	await data.pass(foreign);
	assert.match((await settled(3)).error ?? '', /не подтверждены входы/iu);
	assert.deepEqual(await visible(), []);

	const current = operation(4, '11');
	send(current.registration);
	await dispatcher.pass(current.assigned);
	await compute.pass(current.packet);
	await data.pass(current.receipt);
	assert.equal((await settled(4)).error, undefined);
	assert.deepEqual((await visible()).map(issue => issue.message), ['11']);
	send(invalidation); // Replaying the applied envelope cannot evict the fresh, version-1 basis.
	await compute.pass(current.packet);
	await dispatcher.pass(current.assigned);
	await data.pass(current.receipt);
	send(current.registration);
	assert.deepEqual((await visible()).map(issue => issue.message), ['11']);
	assert.deepEqual(inStorage.filter(msg => msg.type === 'settled').map(msg => msg.operationId), [1, 2, 3, 4]);

	// A second scan replaces a held basis with identical public issues. No Host input clock has changed.
	const planRun = 'settings-proof', replacementRun = 'overlap';
	fact('setRuleRevisions', key, revisions, true, { [ref.id]: { enabled: true, reusable: true, semanticRevision: 'same' } });
	await openRun(task.project, planRun); await openRun(task.project, replacementRun);
	const commandId = nextRequest();
	send({ type: 'planCommand', id: commandId, key, method: 'selectMissingBatch', runId: planRun,
		payload: [{ target: { ...task.target, sourceVersion: '11' }, ruleIds: [ref.id], observable: true }] });
	const decision = await receive(m => m.type === 'response' && m.id === commandId);
	assert.equal(decision.error, undefined);
	const held = decision.value as { result: string[][]; proof: number };
	assert.deepEqual(held.result, [[]]);
	const hostVersion = Atomics.load(clock, 0);
	const late = operation(-33, '11', task.project, replacementRun);
	await data.pass(late.receipt);
	send(late.registration);
	await compute.pass(late.packet);
	await dispatcher.pass(late.assigned);
	assert.equal((await settled(-33)).error, undefined);
	assert.equal(Atomics.load(clock, 0), hostVersion);
	assert.notEqual(Atomics.load(clock, 2), held.proof);
	const verifyId = nextRequest();
	send({ type: 'verifyPlan', runId: planRun, key, id: verifyId });
	const checked = await receive(m => m.type === 'response' && m.id === verifyId);
	assert.deepEqual(checked.value, { valid: false, proof: Atomics.load(clock, 2) });
	send({ type: 'closeRun', runId: planRun });
	// Exercise the old 4096-entry eviction, not merely an immediate duplicate. No module or rule is executed.
	const fillers = 4097;
	const stopped = new Int32Array(new SharedArrayBuffer(12)); stopped.fill(1);
	const filler = operation(10_000, '11').registration;
	const hole = operation(-7, '11');
	for (let i = 0; i < fillers; i++) {
		send({ ...filler, operationId: 10_000 + i, registration: ++posted, task: { ...filler.task, rules: [] }, flags: stopped.buffer });
	}
	assert.equal((await settled(10_000 + fillers - 1)).error, undefined);
	await compute.pass(hole.packet);
	for (const done of [first, late]) {
		await compute.pass(done.packet); await data.pass(done.receipt); await dispatcher.pass(done.assigned);
		send({ ...done.registration, registration: ++posted });
	}
	await visible();
	await dispatcher.pass(hole.assigned);
	send({ ...hole.registration, registration: ++posted });
	await data.pass(hole.receipt);
	assert.equal((await settled(-7)).error, undefined);
	assert.deepEqual(terminals.filter(id => id < 10_000), [1, 2, 3, 4, -33, -7]);
	assert.equal(terminals.length, fillers + 6);
	send({ type: 'closeRun', runId: replacementRun });
	send({ ...late.registration, registration: ++posted });
	await data.pass(late.receipt); await compute.pass(late.packet); await dispatcher.pass(late.assigned);
	await visible();
	assert.equal(terminals.length, fillers + 6);
	assert.deepEqual(inStorage.filter(msg => msg.type === 'settled').map(msg => msg.operationId), terminals);
	for (const [operationId, sourceKind] of [[5, 'metadata'], [6, 'bsl']] as const) {
		const mixed = operation(operationId, '11');
		const target = { ...mixed.registration.task.target, sourceKind, targetKey: sourceKind + '-target' };
		mixed.registration.task = { ...mixed.registration.task, rules: [ref, neighbor], target };
		const [ticket] = mixed.registration.tickets;
		mixed.registration.tickets = [ticket, { ...ticket, index: 2, ruleId: neighbor.id }];
		mixed.registration.flags = new SharedArrayBuffer(4 * Int32Array.BYTES_PER_ELEMENT);
		const [firstPair] = mixed.packet.pairs;
		const otherPair = {
			...firstPair, ruleId: neighbor.id,
			issues: [{ ...firstPair.issues[0], id: sourceKind, ruleId: neighbor.id, message: sourceKind }],
		};
		const dataError = { code: 'sourceReadFailed', message: 'Вход недоступен' };
		const dataPair = sourceKind === 'bsl' ? { ...firstPair, usedCommonModuleFlags: true } as const : firstPair;
		send(mixed.registration);
		await dispatcher.pass({ ...mixed.assigned, targetKey: target.targetKey, rules: [allowed(ref), allowed(neighbor)] });
		await compute.pass({ ...mixed.packet, targetKey: target.targetKey, pairs: [dataPair, otherPair] });
		if (sourceKind === 'metadata') {
			await data.pass({ ...mixed.receipt, receipt: { ...mixed.receipt.receipt, targetKey: target.targetKey, proofs: [
				{ ...mixed.receipt.receipt.proofs[0], error: dataError },
				{ usage: usage(otherPair), dependencies: [], projections: [], retryInputs: [] },
			] } });
		} else {
			await data.pass({ ...mixed.receipt.receipt.assignment!, operationId, storeGeneration,
				type: 'failedReceipt', runId: task.runId, error: dataError } satisfies FailedReceipt);
		}
		assert.equal((await settled(operationId)).error, undefined);
		const messages = (await visible()).map(issue => issue.message);
		assert.ok(messages.includes(sourceKind), `Ожидалось замечание соседа для ${sourceKind}: ${messages.join(', ')}`);
		const states = (await read('getPairStates')).value as { targetKey: string; ruleId: string; status: string }[];
		assert.deepEqual(states.filter(state => state.targetKey === target.targetKey)
			.map(state => [state.ruleId, state.status]).sort(), [[neighbor.id, 'completed'], [ref.id, 'error']]);
	}
	// The next real terminal is a FIFO proof for the dispatcher port after the closed run replay.
	assert.deepEqual(terminals.filter(id => id < 10_000), [1, 2, 3, 4, -33, -7, 5, 6]);
	assert.equal(terminals.length, fillers + 8);
	assert.deepEqual(inStorage.filter(msg => msg.type === 'settled').map(msg => msg.operationId), terminals);
	// One URI can belong to two projects. An unscoped read must wait for B even while a scoped A read succeeds.
	const projectB = { ...task.project, key: 'other-project' }, runB = 'other-run';
	const otherClock = new Int32Array(new SharedArrayBuffer(12));
	local.setRuleRevisions(projectB.key, revisions);
	const otherFact = (method: StoreUpdate, ...args: unknown[]) => send({ type: 'fact', key: projectB.key, method, args,
		clock: otherClock, revision: Atomics.add(otherClock, 0, 1) + 1 });
	otherFact('setRuleRevisions', projectB.key, revisions);
	// Initialize B's enabled sources before accepting results, as real scan preparation does.
	const knownSourcesB = [task.target.sourceKey];
	local.applySourceScope(projectB.key, new Set(), knownSourcesB);
	otherFact('applySourceScope', projectB.key, new Set(), knownSourcesB);
	await openRun(projectB, runB);
	const other = operation(7, '11', projectB, runB);
	send(other.registration); await data.pass(other.receipt); await dispatcher.pass(other.assigned); await compute.pass(other.packet);
	assert.equal((await settled(7)).error, undefined);
	const globalIssues = () => {
		const id = nextRequest(); send({ type: 'read', id, key: '', wait: true, method: 'getIssues', args: [{ uri }] }); return id;
	};
	const projects = async (id: number) => {
		const result = await receive(msg => msg.type === 'response' && msg.id === id);
		assert.equal(result.error, undefined);
		return new Set((result.value as { projectKey: string }[]).map(row => row.projectKey));
	};
	assert.deepEqual(await projects(globalIssues()), new Set([key, projectB.key]));
	// A single dependency-only observation updates both scoped clocks but cannot consume either target's generation.
	// A third project's fixed read is not held; a second notification cannot withdraw the retained results.
	const scopes = [{ key, clock }, { key: projectB.key, clock: otherClock }];
	const r = { kind: 'issues', filter: { projectKey: 'R' } } as const;
	const view = async (query: typeof r & { at?: unknown }) => {
		const id = nextRequest(); send({ type: 'view', id, key: 'R', query });
		const answer = await receive(m => m.type === 'response' && m.id === id);
		assert.equal(answer.error, undefined);
		return answer.value as { stamp: unknown; rows: unknown[] };
	};
	const fixedR = await view(r);
	for (const scope of scopes) { Atomics.add(scope.clock, 1, 1); send({ type: 'clock', ...scope }); }
	const guarded = scopes.map(scope => {
		const id = nextRequest(); send({ type: 'read', id, key: scope.key, wait: true, method: 'getIssues', args: [{ projectKey: scope.key }] });
		return id;
	});
	const stamps = scopes.map(scope => ({ ...scope, revision: Atomics.add(scope.clock, 0, 1) + 1 }));
	const shared = { type: 'fact', ...stamps[0], stamps, method: 'invalidateUri', args: [canonicalFileUri(uri), true],
		files: [{ uri: canonicalFileUri(uri), fileGeneration: 2, targetGeneration: 1, effect: 'dependencies' }] };
	try {
		send(shared); send(shared); send(invalidation);
		assert.deepEqual(await view({ ...r, at: fixedR.stamp }), fixedR);
		assert.equal(inStorage.some(msg => msg.type === 'response' && guarded.includes(msg.id!)), false);
	} finally {
		for (const scope of scopes) { Atomics.sub(scope.clock, 1, 1); send({ type: 'clock', ...scope }); }
	}
	for (const [i,id] of guarded.entries()) {
		assert.deepEqual(await projects(id), new Set([scopes[i].key]), 'A dependency-only observation retains the unchanged target');
	}
	Atomics.add(otherClock, 0, 1);
	const waiting = globalIssues();
	await visible();
	assert.ok(!inStorage.some(msg => msg.id === waiting && msg.type === 'response'));
	send({ type: 'fact', key: projectB.key, method: 'applySourceScope', args: [projectB.key, new Set(knownSourcesB), knownSourcesB],
		clock: otherClock, revision: Atomics.load(otherClock, 0) });
	assert.deepEqual(await projects(waiting), new Set([key]));
	const clearedB = await read('getIssues', projectB.key);
	assert.equal(clearedB.error, undefined);
	assert.deepEqual(clearedB.value, []);

	// Host receives one full answer. Ordered transformations and confirmation send only the final id and small headers.
	const fenceId = nextRequest(), requested = { mode: 'full', projectRoot: task.project.root } as const;
	send({ type: 'fence', id: fenceId, key, runId: task.runId, sequence: 1, input: {
		scan: { projectKey: key, runId: task.runId, requested, registryRevision: 1,
			ruleDefinitionRevisions: { [ref.id]: ref.definitionRevision, [neighbor.id]: neighbor.definitionRevision },
			checkScopeRevision: 0, sourceScopeRevision: 0, inventoryEpoch: 0,
			inventorySources: [task.target.sourceKey], inventoryTargetCount: 3, pairs: [], errors: [] },
		included: new Set([task.target.targetKey, 'metadata-target', 'bsl-target']), retain: new Map(), coverage: [], reconcile: [],
		outcome: { cancelled: false, enumerateComplete: true, inventoryCurrent: true, missing: 0, unsupported: false, inventoryCount: 3 }
	} });
	const draft = await receive(msg => msg.type === 'response' && msg.id === fenceId);
	assert.equal(draft.error, undefined);
	const { scan, finalId } = draft.value as { scan: ScanResult; finalId: number };
	assert.ok(scan.pairs.some(p => p.ruleId === neighbor.id));
	globalFact(2, new Map([[ref.id, ref.definitionRevision]]));
	send({ type: 'transformFinal', key, runId: task.runId, finalId, patch: { status: scan.status, complete: scan.complete } });
	const selected = scan.pairs.filter(p => p.ruleId === ref.id);
	const end = { status: 'cancelled', complete: false, inventoryCurrent: false, inventoryTargetCount: 9,
		requested: { ...requested, mode: 'partial', files: [uri] } } as const;
	fact('confirmFinal', task.runId, finalId, end);
	fact('confirmFinal', task.runId, finalId, { ...end, inventoryTargetCount: 999 });
	const id = nextRequest(); send({ type: 'view', id, key, query: { kind: 'scans', filter: { projectKey: key } } });
	const answer = await receive(msg => msg.type === 'response' && msg.id === id);
	assert.equal(answer.error, undefined);
	const rows = (answer.value as { rows: ScanResult[] }).rows;
	assert.equal(rows.length, 1);
	// History has the documented JSON semantics (undefined optional keys are absent).
	assert.deepEqual(rows[0], JSON.parse(JSON.stringify({ ...scan, ...end, pairs: selected,
		actualTargets: [...new Set(selected.map(p => p.targetKey))].sort(), issues: selected.reduce((n, p) => n + p.issues, 0),
		errors: scan.errors.filter(error => !error.ruleId || error.ruleId === ref.id) })));
	});

for (const { payloadFirst, kind } of [
	{ payloadFirst: true, kind: 'metadata' }, { payloadFirst: false, kind: 'metadata' },
	{ payloadFirst: true, kind: 'form' },
] as const) {
	const title = kind === 'form' ? '#125: диспетчер передаёт уточнённый список читателей формы в Data' :
		'#84: реальный диспетчер ждёт обе части операции, payloadFirst=' + payloadFirst;
	test(title, { timeout: 10_000 }, async t => {
		const dispatch = new Worker(path.join(path.dirname(workerEntry), 'dispatcher.js'));
		const data = new MessageChannel();
		const compute = new MessageChannel();
		t.after(async () => {
			await dispatch.terminate();
			data.port1.close();
			compute.port1.close();
		});
		const post = (message: DispatchMessage, ports: MessageChannel['port2'][] = []) => dispatch.postMessage(message, ports);
		const reply = () => once(dispatch, 'message', { signal: t.signal }).then(([msg]) => msg);
		const assignment = () => once(compute.port1, 'message', { signal: t.signal }).then(([msg]) => msg);
		const identity = { generation: 1, workerInstanceId: 1 };
		post({ type: 'data', port: data.port2 }, [data.port2]);
		post({ type: 'worker', identity, port: compute.port2 }, [compute.port2]);
		const dataBarrier = async () => {
			const barrier = once(data.port1, 'message', { signal: t.signal });
			data.port1.postMessage({ ...identity, type: 'authorize', operationId: 0, taskId: 1 });
			assert.deepEqual((await barrier)[0], { type: 'authorization', operationId: 0, context: undefined, initial: undefined });
		};
		const admit = async (operationId: number) => {
			const result = reply();
			post({ type: 'request', kind, operationId, limit: 2 });
			assert.deepEqual(await result, { type: 'admit', operationId });
		};
		const operation = (operationId: number) => {
			const target = { ...task.target, sourceKind: kind, targetKey: String(operationId) };
			const rules = [ref, { ...ref, id: 'neighbor' }];
			const payload: Payload = { type: 'payload', operationId, task: { ...task, target, rules }, indices: [1, 2] };
			const gates = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
			const flags = new Int32Array(new SharedArrayBuffer(4 * Int32Array.BYTES_PER_ELEMENT));
			const permit: DispatchMessage = { type: 'permit', operationId, targetKey: target.targetKey, runId: task.runId,
				rules: rules.map(allowed), gate: gates.buffer as SharedArrayBuffer, flags: flags.buffer as SharedArrayBuffer, measure: false };
			return { payload, permit, gates, flags };
		};
		await admit(1);
		const first = operation(1);
		const computeReply = assignment();
		if (payloadFirst) {
			data.port1.postMessage(first.payload);
			await dataBarrier();
		} else {
			post(first.permit);
			await admit(2);
			post({ type: 'release', operationId: 2 });
		}
		assert.equal(Atomics.load(first.gates, 0), OPEN);
		Atomics.store(first.gates, 0, UPDATING);
		if (payloadFirst) {
			post(first.permit);
			await admit(2);
			post({ type: 'release', operationId: 2 });
		} else {
			data.port1.postMessage(first.payload);
			await dataBarrier();
		}
		assert.equal(Atomics.load(first.gates, 0), UPDATING);
		Atomics.store(first.flags, 1, 1);
		Atomics.store(first.gates, 0, OPEN);
		const formReaders = kind === 'form' ? once(data.port1, 'message', { signal: t.signal }) : undefined;
		post({ type: 'wake', operationId: 1 });
		const issued = await computeReply;
		assert.equal(Atomics.load(first.gates, 0), ISSUED);
		assert.equal(issued.operationId, 1);
		assert.deepEqual(issued.indices, [2]);
		assert.deepEqual((issued.task as ExecuteTarget).rules.map(rule => rule.id), ['neighbor']);
		if (formReaders) { assert.deepEqual((await formReaders)[0], { type: 'formReaders', operationId: 1, ids: ['neighbor'] }); }
		const second = operation(3);
		await admit(3);
		post(second.permit);
		Atomics.store(second.gates, 0, REVOKED);
		data.port1.postMessage(second.payload);
		await dataBarrier();
		const rejected = reply();
		compute.port1.postMessage({ ...identity, type: 'finishedAssignment', operationId: 1, taskId: issued.taskId });
		assert.deepEqual(await rejected, { type: 'reject', operationId: 3 });
		post({ type: 'release', operationId: 3 });
		post({ type: 'release', operationId: 1 });
		await admit(4);
		const next = operation(4);
		const nextReply = assignment();
		data.port1.postMessage(first.payload);
		data.port1.postMessage(next.payload);
		await dataBarrier();
		post(first.permit);
		post(next.permit);
		assert.equal((await nextReply).operationId, 4);
	});
}

test('#125: Store однократно публикует актуальную форму при позднем ответе прежнего назначения', { timeout: 10_000 }, async t => {
	const { storeGeneration, local, inStorage, receive, send, wire, read, openRun } = storeHarness(t);
	const identity = { generation: 1, workerInstanceId: 1 };
	const data = new MessageChannel();
	const worker = new Worker(workerEntry, { workerData: { ...identity, dataPort: data.port2 }, transferList: [data.port2] });
	t.after(async () => { await worker.terminate(); data.port1.close(); });
	const rule = { kind: 'builtin', id: 'form-data-path-missing-member', definitionRevision: 1,
		settings: { ...settings, area: 'forms', category: 'reliability' } } as const;
	const key = task.project.key;
	const revisions = { [rule.id]: rule.settings.revision };
	local.setRuleRevisions(key, revisions);
	send({ type: 'initial', directories: [], facts: local['freshness'].exportFacts() });
	const globalClock = new Int32Array(new SharedArrayBuffer(12));
	const clock = new Int32Array(new SharedArrayBuffer(12));
	send({ type: 'fact', key: '', method: 'registry', args: [1, new Map([[rule.id, rule.definitionRevision]])],
		clock: globalClock, revision: Atomics.add(globalClock, 0, 1) + 1 });
	send({ type: 'fact', key, method: 'setRuleRevisions', args: [key, revisions], clock, revision: Atomics.add(clock, 0, 1) + 1 });
	const compute = wire(identity.workerInstanceId), receiptPort = wire('data'), dispatcher = wire('dispatcher');
	const forwarded = new MessageChannel();
	t.after(() => forwarded.port1.close());
	forwarded.port1.on('message', message => compute.port.postMessage(message));
	const target = { ...task.target, sourceKind: 'form', form: { descriptorUri: uri, moduleUri: uri, own: true } } as const;
	const input = { ...task, target, rules: [rule] };
	const nextHostMessage = () => once(worker, 'message', { signal: t.signal }).then(([message]) => message as WorkerMessage);
	const nextDataMessage = () => once(data.port1, 'message', { signal: t.signal }).then(([message]) => message as Direct);
	const nextResult = () => once(forwarded.port1, 'message', { signal: t.signal }).then(([message]) => message as Packet);
	const settled = (operationId: number) => receive(msg => msg.type === 'settled' && msg.operationId === operationId);
	const visible = async () => (await read()).value as readonly { message: string }[];
	const commits = () => inStorage.flatMap(msg => msg.change?.reason === 'commit' ? [msg.change] : []);
	assert.equal((await nextHostMessage()).type, 'ready');
	worker.postMessage({ type: 'installStore', storeGeneration, port: forwarded.port2 }, [forwarded.port2]);
	await receive(msg => msg.type === 'connected' && msg.peer === identity.workerInstanceId);
	await openRun(input.project, input.runId);
	const inputs = { targetUri: canonicalFileUri(uri), ready: true, files: new Map([
		[canonicalFileUri(uri), { value: input.sourceVersion, generation: local.fileGeneration(uri) }],
	]) };
	async function start(operationId: number) {
		const assignment = { ...identity, taskId: operationId };
		const flags = new Int32Array(new SharedArrayBuffer(3 * Int32Array.BYTES_PER_ELEMENT));
		const ticket = local.ticket({
			project: input.project, runId: input.runId, target, projectKey: key, sequence: 1,
			ruleId: rule.id, ruleDefinitionRevision: rule.definitionRevision, area: rule.settings.area, category: rule.settings.category,
			severity: rule.settings.severity, settingsRevision: rule.settings.revision, cancellation: never,
			sourceVersion: input.sourceVersion, dependencies: [],
		});
		const scope = { operationId, storeGeneration, runId: input.runId, projectKey: key, targetKey: target.targetKey };
		const registration: Register = { ...scope, type: 'register', registration: operationId, task: { target, runId: input.runId,
			targetUri: input.targetUri, rules: input.rules, sourceVersion: input.sourceVersion }, tickets: [storeTicket(ticket, 1)],
			local: [], flags: flags.buffer as SharedArrayBuffer, inputs, prefetched: [] };
		send(registration);
		await dispatcher.pass({ ...scope, ...assignment, type: 'assigned', rules: [allowed(rule)] } satisfies Assigned);
		const request = nextDataMessage();
		worker.postMessage({ ...assignment, type: 'execute', operationId, storeGeneration, measure: false,
			flags: registration.flags, task: input } satisfies HostMessage);
		const message = await request;
		assert.equal(message.type, 'sourceRequest');
		assert.equal(message.operationId, operationId);
		assert.equal(message.ruleId, rule.id);
		assert.equal(message.request.kind, 'readFormParts');
		return { assignment, flags, requestId: message.requestId };
	}
	function receipt(packet: Packet, end: Extract<Direct, { type: 'endReads' }>) {
		const { operationId, generation, workerInstanceId, taskId, pairs } = end;
		assert.equal(operationId, packet.operationId);
		assert.deepEqual(pairs, packet.pairs.map(usage));
		return { type: 'receipt', storeGeneration, receipt: { operationId, runId: packet.runId, targetKey: packet.targetKey,
			assignment: { generation, workerInstanceId, taskId },
			proofs: pairs.map(value => ({ usage: value, dependencies: [], projections: [], retryInputs: [] })),
		} } satisfies ReceiptMessage;
	}
	const first = await start(1);
	const cancelledResult = nextResult();
	const refresh = nextDataMessage();
	Atomics.store(first.flags, 0, 1);
	Atomics.store(first.flags, 1, 1);
	worker.postMessage({ ...first.assignment, type: 'cancel' } satisfies HostMessage);
	assert.deepEqual(await refresh, { ...first.assignment, type: 'refresh', operationId: 1 });
	const [cancelled, firstUsage] = await Promise.all([cancelledResult, nextDataMessage()]);
	assert.equal(cancelled.type, 'result');
	assert.deepEqual(cancelled.pairs.map(pair => [pair.ruleId, pair.status, pair.issues]), [[rule.id, 'cancelled', []]]);
	assert.equal(firstUsage.type, 'endReads');
	const abandoned = receipt(cancelled, firstUsage);
	await receiptPort.pass(abandoned);
	assert.equal((await settled(1)).error, undefined);
	assert.deepEqual(await visible(), []);
	assert.deepEqual(commits(), []);

	const second = await start(2);
	assert.equal(first.requestId, second.requestId);
	const reply = (work: typeof second, rawPath: string) => data.port1.postMessage({ ...work.assignment,
		type: 'sourceResponse', requestId: work.requestId, ok: true, value: { parts: [{ section: 'dataPaths',
			records: [{ key: 'field', rawPath, rootsClosed: true, rootFound: false }],
			coverage: { status: 'ready', scope: 'full', complete: true, reasons: [] },
		}] } } satisfies HostMessage);
	const moduleRead = nextHostMessage();
	reply(first, 'OldField');
	reply(second, 'NewField');
	const related = await moduleRead;
	assert.equal(related.type, 'sourceRequest');
	assert.deepEqual(related.request, { kind: 'readRelated', uri });
	send({ ...second.assignment, type: 'hostFact', runId: input.runId, operationId: 2, requestId: related.requestId, ruleId: rule.id,
		kind: related.request.kind, ok: true, inputs, related: { requested: [{ uri, generation: local.fileGeneration(uri) }], missing: [] } });
	const done = Promise.all([nextResult(), nextDataMessage()]);
	worker.postMessage({ ...second.assignment, type: 'sourceResponse', requestId: related.requestId,
		ok: true, value: { uri, version: '1', text: '' } } satisfies HostMessage);
	const [completed, secondUsage] = await done;
	assert.equal(completed.type, 'result');
	assert.equal(completed.taskId, 2);
	assert.deepEqual(completed.pairs.map(pair => [pair.ruleId, pair.status, pair.issues.length]), [[rule.id, 'completed', 1]],
		JSON.stringify(completed.pairs.map(pair => pair.error)));
	assert.match(completed.pairs[0].issues[0].message, /NewField/);
	assert.equal(secondUsage.type, 'endReads');
	const current = receipt(completed, secondUsage);
	assert.deepEqual(await visible(), []);
	await receiptPort.pass(current);
	assert.equal((await settled(2)).error, undefined);
	await receiptPort.pass(abandoned);
	await receiptPort.pass(current);
	await compute.pass(completed);
	const issues = await visible();
	assert.equal(issues.length, 1);
	assert.match(issues[0].message, /NewField/);
	assert.deepEqual(commits().map(change => [change.ruleIds, change.uris]), [[[rule.id], [canonicalFileUri(uri)]]]);
	assert.deepEqual(inStorage.filter(msg => msg.type === 'settled').map(msg => msg.operationId), [1, 2]);
});

test('#84: поставленный Node Worker обслуживает роль Data', { timeout: 10_000 }, async t => {
	const data = new Worker(workerEntry, { workerData: { role: 'data', dirty: [], generations: [] } });
	t.after(() => data.terminate());
	const result = once(data, 'message', { signal: t.signal });
	data.postMessage({ type: 'call', id: 1, command: { type: 'stop', mode: 'now' } });
	assert.deepEqual((await result)[0], { type: 'reply', id: 1, value: undefined });
});

for (const assigned of [false, true]) {
	test('#84: изменение входа подготовки отзывается только у его потребителя, assigned=' + assigned, async t => {
		const targetUri = 'file:///Target.xml', configuration = 'file:///Configuration.xml', dependency = 'file:///Catalog.xml';
		const rules = [ref, { ...ref, id: 'neighbor' }];
		const target = { ...task.target, sourceKind: 'metadata' as const, uri: targetUri,
			metadata: { objectFile: 'Target.xml', configurationFile: 'Configuration.xml', targetVersion: '1', configurationVersion: '1' } };
		const generations = new Map<string, number>();
		const changes: number[] = [];
		const facts = {
			targetUri, configuration, capture: () => 0, known: () => {},
			generation: (key: string) => generations.get(key) ?? 0
		} as unknown as TargetInputs;
		const prepared: Prepared = { operationId: 1, targetKey: target.targetKey, rules: rules.map(allowed),
			excluded: [], sourceVersion: '1', prefetched: [],
			files: [
				{ uri: targetUri, version: '1', generation: 0, ruleIds: rules.map(rule => rule.id) },
				{ uri: dependency, version: '1', generation: 0, ruleIds: [ref.id] },
			] };
		const client = {
			register() {}, refresh(id: number) { changes.push(id); },
			call: async () => prepared, current: () => true, close() {}
		} as unknown as DataClient;
		const op = new DataOperation(client, task.project, target, 1, task.runId, facts, rules.map(allowed), never, () => never);
		t.after(() => op.dispose());
		await op.prepare(rules);
		if (assigned) { Atomics.store(op.gate!, 0, ISSUED); }
		generations.set(dependency, 1);
		op.revoke(dependency);
		assert.doesNotThrow(() => op.assertCurrent());
		assert.deepEqual(op.staleInputs(ref.id), [{ uri: dependency, generation: 1 }]);
		assert.equal(op.staleInputs('neighbor'), undefined);
		assert.deepEqual([...op.flags.subarray(0, 3)], [0, assigned ? 0 : 1, 0]);
		assert.deepEqual(changes, assigned ? [] : [1]);
		op.revoke(configuration);
		assert.throws(() => op.assertCurrent(), { code: 'staleSource' });
		assert.equal(Atomics.load(op.gate!, 0), assigned ? ISSUED : REVOKED);
	});
}

test('#84: квитанция привязана к конкретному назначению и обрыв снимает ожидание', async t => {
	const facts = {} as TargetInputs;
	const client = { register() {}, close() {} } as unknown as DataClient;
	const op = new DataOperation(client, task.project, task.target, 1, task.runId, facts, [allowed(ref)], never, () => never);
	t.after(() => op.dispose());
	const assignment = { generation: 1, workerInstanceId: 1, taskId: 1 };
	const receipt: Receipt = { operationId: 1, targetKey: task.target.targetKey, runId: task.runId, proofs: [],
		assignment: { ...assignment, taskId: 2 } };
	const completion = assert.rejects(op.join(assignment), /Не подтверждено назначение Data/);
	op.receive(receipt);
	await completion;
	const lost = new DataOperation(client, task.project, task.target, 2, task.runId, facts, [allowed(ref)], never, () => never);
	t.after(() => lost.dispose());
	const interrupted = assert.rejects(lost.join(assignment), /порт закрыт/);
	lost.fail(new Error('порт закрыт'));
	await interrupted;
});

// Keep started(A) visible and hold the entire FIFO from result(A) onwards.
function holdResults(t: TestContext, pool: WorkerPool) {
	const worker = pool['slots'][0].instance!.worker;
	const emit = worker.emit.bind(worker);
	const held: WorkerMessage[] = [];
	const barrier = t.mock.method(worker, 'emit', function (event: string, msg: WorkerMessage) {
		if (event === 'message' && (held.length || msg.type === 'result')) {
			held.push(msg);
			return true;
		}
		return Reflect.apply(emit, worker, arguments);
	});
	return {
		worker,
		async wait(count: number, reading = false) {
			while (held.length < count) { await delay(5, undefined, { signal: t.signal }); }
			assert.deepEqual(held.map(msg => msg.type), ['result', 'started', 'result', 'started', reading ? 'sourceRequest' : 'result'].slice(0, count));
			assert.equal(new Set(held.map(msg => msg.workerInstanceId)).size, 1);
		},
		replay(invalid = false) {
			barrier.mock.restore();
			for (const msg of held) { emit('message', invalid && msg === held[0] ? { ...msg, pairs: [] } : msg); }
		},
	};
}

for (const lateCancel of [false, true]) {
	test('#83: Worker runs ahead of Host acceptance within the admitted window, cancel=' + lateCancel,
		{ timeout: 15_000 }, async t => {
			const pool = dispatchedPool(t, 1);
			await pool.start();
			const queue = new ScanWorkQueue(pool);
			t.after(() => queue.dispose());
			const barrier = holdResults(t, pool);
			const first = cancellation(), admissions: string[] = [];
			const jobs = ['A', 'B', 'C', 'D'].map(name => queue.run(name, 'bsl', 3, never, id => {
				admissions.push(name);
				return pool.execute({ ...localTask, runId: name, target: { ...task.target, targetKey: name } },
					name === 'A' ? first.token : never, () => never, unexpectedSource, id);
			}));
			const results = Promise.allSettled(jobs);
			await barrier.wait(5);
			if (lateCancel) { first.cancel(); await delay(175); }
			assert.deepEqual(admissions, ['A', 'B', 'C']);
			assert.equal(pool['slots'][0].instance?.worker, barrier.worker);
			barrier.replay();
			const completed = await results;
			if (lateCancel) { await assert.rejects(jobs[0], { code: 'cancelled' }); }
			for (const result of completed.slice(lateCancel ? 1 : 0)) {
				assert.equal(result.status, 'fulfilled');
				assert.equal(valueOf(result.value).threadId, barrier.worker.threadId);
			}
			assert.deepEqual(admissions, ['A', 'B', 'C', 'D']);
			assert.equal(pool['pending'].size, 0);
		});
}

test('#85: dispatcher binds saved BSL once and reuses the worker within the shared limit', { timeout: 15_000 }, async t => {
	const dir = await tempDir(t), file = path.join(dir, 'Saved.bsl');
	await fs.writeFile(file, '\uFEFFСообщить(123);');
	const pool = dispatchedPool(t, 1);
	await pool.start();
	const queue = new ScanWorkQueue(pool);
	t.after(() => queue.dispose());
	const barrier = holdResults(t, pool);
	const client = pool.dispatcher!, planId = client.nextId();
	const messages: DispatchMessage[] = [];
	const send = client.send.bind(client);
	client.send = message => { messages.push(message); send(message); };
	const uri = pathToFileURL(file).href;
	const target = { ...task.target, uri, targetKey: 'saved', sourceVersion: 'saved-version' };
	const bslInput = { kind: 'bsl-file' as const, fsPath: file, prefetchTarget: false };
	client.send({ type: 'plan', id: planId, plan: { project: task.project, runId: 'saved-run', rules: [ref], limit: 3 } });
	let result: WorkerResult | undefined;
	let failure: unknown;
	const scan = client.open(planId, async ({ targetKey, sequence, operationId }) => {
		try {
			assert.deepEqual([targetKey, sequence], ['saved', 17]);
			result = await pool.submit({ runId: 'saved-run', target, project: task.project, targetUri: uri, rules: [ref],
				sourceVersion: target.sourceVersion, bslInput }, never, () => never, unexpectedSource, operationId);
		} catch (error) { failure = error; }
	}, () => {});
	const admissions: string[] = [];
	const run = (name: string) => queue.run(name, 'bsl', 3, never, id => {
		admissions.push(name);
		return pool.execute({ ...localTask, runId: name }, never, () => never, unexpectedSource, id);
	});
	scan.send({ type: 'batch', entries: [{ target, generation: 2, sequence: 17, input: { fsPath: file } }] });
	scan.send({ type: 'end' });
	const others = Promise.all(['A', 'B', 'C'].map(run));
	try {
		await barrier.wait(5);
		assert.deepEqual(admissions, ['A', 'B']);
		assert.equal(messages.filter(message => message.type === 'bind').length, 1);
		assert.equal(messages.filter(message => message.type === 'batch').length, 1);
		assert.deepEqual(messages.flatMap(message => message.type === 'ready' ? [message.task.runId] : []), ['A', 'B']);
	} finally { barrier.replay(); }
	await scan.drained;
	client.send({ type: 'forget', id: planId });
	await others;
	assert.ifError(failure);
	assert.ok(result);
	assert.equal(valueOf(result).threadId, barrier.worker.threadId);
	assert.equal(result.pairs[0].issues[0].targetKey, 'saved');
	assert.equal(result.pairs[0].sourceVersion, 'saved-version');
	assert.deepEqual(admissions, ['A', 'B', 'C']);
	assert.equal(pool['pending'].size, 0);
});

for (const invalid of [false, true]) {
	test('#83: drain posted results before exit, corrupt A=' + invalid, { timeout: 15_000 }, async t => {
		const pool = dispatchedPool(t, 1);
		await pool.start();
		const barrier = holdResults(t, pool);
		let reads = 0;
		const jobs = [localTask, localTask, invalid ? localTask : task].map(input =>
			pool.execute(input, never, () => never, async () => { reads++; return snapshot; }));
		const results = Promise.allSettled(jobs);
		// C waits for a source response in the drain case. No new read may start.
		if (invalid) { await barrier.wait(5); }
		else {
			await barrier.wait(5, true);
			barrier.worker.emit('error', new Error('worker failed'));
			void barrier.worker.terminate();
		}
		barrier.replay(invalid);
		const completed = await results;
		assert.equal(reads, 0);
		assert.deepEqual(completed.map(item => item.status), invalid ?
			['rejected', 'rejected', 'rejected'] : ['fulfilled', 'fulfilled', 'rejected']);
		for (const item of completed) {
			if (item.status === 'fulfilled') { valueOf(item.value); }
			else { assert.equal(item.reason.code, 'workerFailed'); }
		}
		assert.equal(pool['pending'].size, 0);
	});
}

test('#83: cancellation terminates a blocked dispatched worker', { timeout: 15_000 }, async t => {
	const pool = dispatchedPool(t, 1);
	await pool.start();
	const original = pool['slots'][0].instance!.worker;
	const lock = new Int32Array(new SharedArrayBuffer(8)), first = cancellation();
	const blocked = pool.execute(task, first.token, () => never,
		async () => ({ ...snapshot, dto: { kind: 'probe', internalName: 'barrier', barrier: lock.buffer } }));
	await waitForCount(lock, 1);
	first.cancel();
	await assert.rejects(blocked, { code: 'cancelled' });
	valueOf(await pool.execute(localTask, never, () => never, unexpectedSource));
	assert.notEqual(pool['slots'][0].instance?.worker, original);
});

test('#83: failed result clone cannot free the slot before replacement', { timeout: 15_000 }, async t => {
	const file = path.join(await tempDir(t), 'clone.cjs');
	await fs.writeFile(file, `const { parentPort, workerData } = require('node:worker_threads');
		if (workerData.workerInstanceId === 1) {
			const post = parentPort.postMessage.bind(parentPort);
			parentPort.postMessage = msg => post(msg.type === 'result' ? { ...msg, uncloneable() {} } : msg);
			workerData.dispatchPort.postMessage = () => post({ type: 'unexpectedSuccess' });
		}
		require(${JSON.stringify(workerEntry)});`);
	const pool = dispatchedPool(t, 1, file);
	await pool.start();
	const original = pool['slots'][0].instance!;
	const messages: WorkerMessage[] = [];
	original.worker.on('message', msg => messages.push(msg));
	const run = () => pool.execute(localTask, never, () => never, unexpectedSource);
	const failed = run(), next = run();
	await assert.rejects(failed, { code: 'workerFailed' });
	valueOf(await next);
	assert.deepEqual(messages.map(msg => msg.type), ['started']);
	assert.notEqual(pool['slots'][0].instance, original);
	assert.equal(pool['pending'].size, 0);
});

test('#83: replay of finishedAssignment(A) cannot release B', { timeout: 15_000 }, async t => {
	const file = path.join(await tempDir(t), 'duplicate.cjs');
	await fs.writeFile(file, `const { workerData: { dispatchPort } } = require('node:worker_threads');
		const post = dispatchPort.postMessage.bind(dispatchPort);
		let first;
		dispatchPort.postMessage = msg => { first ??= msg; post(msg); };
		dispatchPort.on('message', msg => { if (msg.task.runId === 'B') post(first); });
		require(${JSON.stringify(workerEntry)});`);
	const pool = dispatchedPool(t, 1, file);
	await pool.start();
	const started: number[] = [];
	pool['slots'][0].instance!.worker.on('message', msg => { if (msg.type === 'started') {started.push(msg.taskId);} });
	let resume!: (value: typeof snapshot) => void;
	const blocked = new Promise<typeof snapshot>(resolve => { resume = resolve; });
	const jobs = ['A', 'B', 'C'].map(runId => pool.execute({ ...(runId === 'B' ? task : localTask), runId },
		never, () => never, () => blocked));
	const done = Promise.all(jobs);
	while (started.length < 2) { await delay(5, undefined, { signal: t.signal }); }
	await delay(100);
	assert.equal(started.length, 2);
	resume(snapshot);
	(await done).forEach(valueOf);
	assert.equal(started.length, 3);
});

test('#80: overlapping host operations share a fair dispatcher and the smallest active limit', async t => {
	const pool = dispatchedPool(t, 1);
	const queue = new ScanWorkQueue(pool);
	t.after(() => queue.dispose());
	const order: string[] = [];
	const run = (name: string, limit: number) => queue.run(name, name.startsWith('m') ? 'metadata' : 'bsl',
		limit, never, async () => { order.push(name); });
	let release!: () => void;
	const held = new Promise<void>(resolve => { release = resolve; });
	const first = queue.run('one', 'bsl', 1, never, () => held);
	const jobs = [run('b1', 8), run('b2', 8), run('m1', 1), run('m2', 1)];
	const id = pool.dispatcher!.nextId();
	pool.dispatcher!.send({ type: 'plan', id, plan: { ...task, limit: 8 } });
	const barrier = pool.dispatcher!.open(id, async () => assert.fail(), () => {});
	barrier.send({ type: 'end' });
	await barrier.drained;
	pool.dispatcher!.send({ type: 'forget', id });
	assert.deepEqual(order, []);
	release();
	await Promise.all([first, ...jobs]);
	assert.deepEqual(order, ['m1', 'b1', 'm2', 'b2']);
});

test('#80: one dispatcher sends prepared jobs, drops queued cancellations and filters rules at assignment',
	{ timeout: 15_000 }, async t => {
		const dir = await tempDir(t);
		const entry = path.join(dir, 'count.cjs'), log = path.join(dir, 'commands');
		await fs.writeFile(entry, `require('node:worker_threads').workerData.dispatchPort.on('message', msg =>
			require('node:fs').appendFileSync(${JSON.stringify(log)}, msg.task.runId + '\\n'));
			require(${JSON.stringify(workerEntry)});`);
		const post = Worker.prototype.postMessage;
		const ready: string[] = [];
		let direct = 0;
		t.mock.method(Worker.prototype, 'postMessage', function (this: Worker, msg: HostMessage | DispatchMessage) {
			if (msg.type === 'ready') { ready.push(msg.task.runId); }
			if (msg.type === 'execute') { direct++; }
			return Reflect.apply(post, this, arguments);
		});
		const pool = dispatchedPool(t, 4, entry);
		await pool.start();
		const lock = new Int32Array(new SharedArrayBuffer(8));
		const holders = Array.from({ length: 4 }, (_, i) => pool.execute({ ...task, runId: String(i) }, never, () => never,
			async () => ({ ...snapshot, dto: { kind: 'probe', internalName: 'barrier', barrier: lock.buffer } })));
		await waitForCount(lock, 4);
		const cancelled = cancellation(), removed = cancellation();
		const skipped = pool.execute({ ...task, runId: 'skip' }, cancelled.token, () => never, async () => snapshot);
		cancelled.cancel();
		await assert.rejects(skipped, { code: 'cancelled' });
		const bsl = pool.execute({ ...task, runId: 'bsl', rules: [{ ...ref, id: 'removed' }, ref] },
			never, id => id === 'removed' ? removed.token : never, async () => snapshot);
		const meta = pool.execute({ ...task, runId: 'meta', target: { ...task.target, sourceKind: 'metadata' } },
			never, () => never, async () => ({ ...snapshot, kind: 'metadata' }));
		removed.cancel();
		Atomics.store(lock, 1, 1);
		Atomics.notify(lock, 1);
		assert.equal(new Set((await Promise.all(holders)).map(result => valueOf(result).threadId)).size, 4);
		for (const result of await Promise.all([bsl, meta])) {
			assert.equal(result.pairs.length, 1);
			valueOf(result);
		}
		assert.deepEqual(ready, ['0', '1', '2', '3', 'skip', 'bsl', 'meta']);
		assert.equal(direct, 0);
		assert.deepEqual((await fs.readFile(log, 'utf8')).trim().split('\n').sort(), ['0', '1', '2', '3', 'bsl', 'meta']);
		assert.equal(pool['pending'].size, 0);
	});

for (const failure of ['exit', 'port close']) {
	test('#80: ' + failure + ' before started rejects only that reservation and never retries it',
		{ timeout: 15_000 }, t => checkLostAssignment(t, failure));
}

async function checkLostAssignment(t: TestContext, failure: string) {
	const file = path.join(await tempDir(t), 'early-exit.cjs');
	await fs.writeFile(file, `const { parentPort, workerData: { dispatchPort, ...id } } = require('node:worker_threads');
		if (id.workerInstanceId === 1) {
			parentPort.on('message', () => {});
			dispatchPort.once('message', () => ${failure === 'exit' ? 'process.exit(1)' : 'dispatchPort.close()'});
			parentPort.postMessage({ ...id, type: 'ready' });
		} else { require(${JSON.stringify(workerEntry)}); }`);
	const pool = dispatchedPool(t, 1, file);
	await pool.start();
	const first = pool.execute(task, never, () => never, async () => snapshot);
	const next = pool.execute(task, never, () => never, async () => snapshot);
	await assert.rejects(first, { code: 'workerFailed' });
	pool.dispatcher!.send({ type: 'exit', workerInstanceId: 1 });
	valueOf(await next);
	assert.equal(pool['pending'].size, 0);
}

test('ID-039-06-0002: standalone author template uses each project’s UTF-16 limit in Worker', { timeout: 10_000 }, async t => {
	const pool = open(t, 1);
	await pool.start();
	const file = path.join(await tempDir(t), 'template.js');
	await fs.copyFile(path.resolve(__dirname, '../../../docs/code-style-authoring/template.js'), file);
	const moduleId = require.resolve(file); // require.cache uses real paths, including macOS temporary directories.
	const { rule, execution } = exportedRule(require(file));
	t.after(() => { delete require.cache[moduleId]; });
	assert.equal(execution, 'worker');
	assert.deepEqual([rule.id, rule.defaultEnabled, rule.defaultSeverity, rule.requires, rule.minPlatformToolsVersion],
		['sample-long-comment', false, 'hint', ['bsl.tokens', 'checkCancellation'], '0.9.40-rev19']);
	const limit = rule.options?.maxLength;
	assert.deepEqual([limit?.type, limit?.default, limit?.min, limit?.integer], ['number', 80, 1, true]);
	const text = 'Текст = "// это строковый литерал";\n//😀\n//😀а\n//😀аб';
	const workerRule = { ...ref, id: rule.id, path: file, fingerprint: fingerprint(file) };
	for (const [key, maxLength, expected] of [['first', 4, [2, 3]], ['second', 6, []]] as const) {
		const project = { ...task.project, key, root: path.join(task.project.root, key) };
		const targetUri = pathToFileURL(path.join(project.root, 'Module.bsl')).href;
		const assignment = {
			...task, project, targetUri, target: { ...task.target, projectKey: key, uri: targetUri },
			prefetched: { target: { ok: true as const, value: { ...snapshot, uri: targetUri, text } } },
			rules: [{ ...workerRule, settings: { ...settings, options: { maxLength }, revision: key } }],
		};
		const { pairs: [pair] } = await pool.execute(assignment, never, () => never, unexpectedSource);
		assert.equal(pair.status, 'completed', pair.error?.message ?? pair.ruleId);
		assert.equal(pair.settingsRevision, key);
		assert.deepEqual(pair.issues.map(issue => issue.location.range), expected.map(line => ({
			start: { line, character: 0 }, end: { line, character: text.split('\n')[line].length },
		})));
	}
});

test('ID-039-02-0001: Worker validates each new revision before check and continues with its neighbor', async t => {
	const pool = open(t, 1);
	await pool.start();
	const file = path.join(await tempDir(t), 'validation.cjs');
	let definitionRevision = 0;
	for (const [patch, reason] of [
		["execution: 'host'", 'execution'],
		['apiVersion: 2', 'apiVersion'], ["minPlatformToolsVersion: '9007199254740991.0.0'", PLATFORM_TOOLS_VERSION],
		["requires: ['constructor']", 'constructor'], ["requires: ['read', 'read']", 'read'],
		['requires: [,]', 'requires'], ["requires: ['missing']", 'missing'],
	] as const) {
		await fs.writeFile(file, `module.exports = { ...require(${JSON.stringify(fixture)}), id: 'invalid', ${patch},
			check() { throw new Error('check must not run'); } };`);
		const invalid = { ...ref, id: 'invalid', path: file, fingerprint: fingerprint(file), definitionRevision: ++definitionRevision };
		const { pairs: [first, neighbor] } = await pool.execute({ ...task, rules: [invalid, ref] },
			never, () => never, async () => snapshot);
		assert.equal(first.status, 'error');
		assert.ok(first.error?.message.includes(reason), first.error?.message ?? reason);
		assert.deepEqual(first.issues, []);
		valueOf({ pairs: [neighbor] });
	}
});

test('ID-042-11-0001: invalidation waits for the active check and never removes a later revision', async t => {
	const pool = open(t, 1);
	await pool.start();
	const file = path.join(await tempDir(t), 'revision.cjs');
	const version = async (definitionRevision: number) => {
		await fs.writeFile(file, `module.exports = { ...require(${JSON.stringify(fixture)}), async check(ctx) {
			const issues = await require(${JSON.stringify(fixture)}).check(ctx);
			if (require.cache[__filename] !== module) { throw Error('evicted during check'); }
			issues[0].message = '${definitionRevision}';
			return issues;
		} };`);
		return { ...ref, definitionRevision, path: file, fingerprint: fingerprint(file) };
	};
	const first = await version(1);
	let second!: Awaited<ReturnType<typeof version>>;
	const result = await pool.execute({ ...task, rules: [first] }, never, () => never, async () => {
		second = await version(2);
		pool.invalidateRules(first.id, first.definitionRevision);
		return snapshot;
	});
	assert.equal(result.pairs[0].issues[0].message, '1');
	const next = () => pool.execute({ ...task, rules: [second] }, never, () => never, async () => snapshot);
	assert.equal((await next()).pairs[0].issues[0].message, '2');
	pool.invalidateRules(first.id, first.definitionRevision);
	await fs.unlink(file);
	assert.equal((await next()).pairs[0].issues[0].message, '2');
});

test('one loaded block-blank-lines module uses each project’s effective threshold in Worker', { timeout: 10_000 }, async t => {
	const pool = open(t, 1);
	await pool.start();
	const script = path.resolve(__dirname, '../../../user-rules/block-blank-lines.js');
	const rule = { ...ref, id: 'block-blank-lines', path: script, fingerprint: fingerprint(script) };
	const text = ['Procedure Example()', '    A();', '    B();', '    C();', 'EndProcedure'].join('\n');
	for (const [key, maxCompactLines, expectedIssues] of [['first', 2, 2], ['second', 10, 0]] as const) {
		const root = path.join(task.project.root, key);
		const targetUri = pathToFileURL(path.join(root, 'Module.bsl')).href;
		const assignment: ExecuteTarget = {
			...task,
			project: { ...task.project, key, root },
			target: { ...task.target, projectKey: key, uri: targetUri },
			targetUri,
			prefetched: { target: { ok: true, value: { ...snapshot, uri: targetUri, text } } },
			rules: [{ ...rule, settings: { ...settings, options: { maxCompactLines }, revision: key } }],
		};
		const { pairs: [pair] } = await pool.execute(assignment, never, () => never, unexpectedSource);
		assert.equal(pair.status, 'completed', pair.error?.message ?? 'worker result');
		assert.equal(pair.settingsRevision, key);
		assert.equal(pair.issues.length, expectedIssues);
		for (const issue of pair.issues) { assert.match(issue.message, /порог — 2\./u); }
	}
});

test('DataSession keeps a shared metadata snapshot when the first rule is cancelled', async t => {
	const flags = new Int32Array(new SharedArrayBuffer(3 * Int32Array.BYTES_PER_ELEMENT));
	const root = task.project.root;
	const configuration = { dir: root, format: 'designer' as const, name: 'Test', isExtension: false };
	const project = { ...task.project, layout: { ...task.project.layout, configuration } };
	t.mock.method(sourcePlatform, 'directories', () => new Set<string>());
	const target = { ...task.target, sourceKind: 'metadata' as const, sourceRoot: root,
		sourceKey: sourceRoots(project)[0].key, uri: pathToFileURL(path.join(root, 'Configuration.xml')).href };
	const result = { kind: target.sourceKind, uri: target.uri, version: '1' };
	let reads = 0;
	const data = new DataSession({ operationId: 1, flags: flags.buffer, indices: [1, 2], runId: task.runId,
		projectKey: task.project.key, target, rules: ['a', 'b'].map(id => allowed({ ...ref, id })) },
	project, { async read(_project, _target, token) {
		reads++;
		Atomics.store(flags, 1, 1);
		checkCancellation(token);
		return result;
	} }, createConfigurationCache(), () => 0, async () => {});
	t.after(() => data.dispose());
	const first = assert.rejects(data.request('a', { kind: 'readTarget' }), { code: 'cancelled' });
	const second = data.request('b', { kind: 'readTarget' });
	const [, value] = await Promise.all([first, second]);
	assert.equal(value, result);
	assert.equal(reads, 1);
});

for (const count of [1, 4, 6]) {
	test('live worker bundle uses all ' + count + ' slots for both kinds', { timeout: 20_000 }, async t => {
		const pool = open(t, count);
		await pool.start();
		assert.equal(pool.restoreAndCountAvailable(), count);
		const lock = new Int32Array(new SharedArrayBuffer(8));
		const scope = new AsyncLocalStorage<number>();
		const jobs = Array.from({ length: count }, (_, index) => scope.run(index, () =>
			pool.execute(task, never, () => never, async (_rule, request) => {
				assert.equal(scope.getStore(), index);
				assert.equal(request.kind, 'readTarget');
				return { ...snapshot, dto: { kind: 'probe', internalName: 'barrier', barrier: lock.buffer } };
			})));
		const running = Promise.all(jobs);
		void running.catch(() => {});
		await waitForCount(lock, count);
		assert.equal(pool.restoreAndCountAvailable(), 0);
		Atomics.store(lock, 1, 1);
		Atomics.notify(lock, 1);
		const results = (await running).map(valueOf);
		assert.equal(new Set(results.map(r => r.threadId)).size, count);
		assert.ok(results.every(r => r.threadId > 0 && r.total > 0));
		assert.ok(Math.max(...results.map(r => r.start)) <= Math.min(...results.map(r => r.end)));
		const metadata = { ...task, target: { ...task.target, sourceKind: 'metadata' as const } };
		const next = valueOf(await pool.execute(metadata, never, () => never, async () => ({ ...snapshot, kind: 'metadata' })));
		assert.ok(results.some(result => result.threadId === next.threadId));
		assert.equal(pool.restoreAndCountAvailable(), count);
	});
}

test('cancellation drains source I/O and an earlier timer cannot kill a reused worker', { timeout: 15_000 }, async t => {
	const pool = open(t, 1);
	await pool.start();
	const first = cancellation();
	first.cancel();
	await assert.rejects(pool.execute(task, never, () => first.token, async () => snapshot), { code: 'cancelled' });
	const second = cancellation();
	let entered!: () => void;
	const reading = new Promise<void>(resolve => { entered = resolve; });
	let finishRead!: (snapshot: SourceValue) => void;
	const gate = new Promise<SourceValue>(resolve => { finishRead = resolve; });
	const result = pool.execute(task, second.token, () => second.token, async () => { entered(); return gate; });
	await reading;
	second.cancel();
	await untilReady(pool);
	const next = pool.execute(task, never, () => never, async () => { await delay(200); return snapshot; });
	let drained = false;
	const check = assert.rejects(result, { code: 'cancelled' }).then(() => { drained = true; });
	assert.equal(drained, false);
	finishRead(snapshot);
	await check;
	valueOf(await next);
});

test('ID-042-03-0002: late reads are suppressed only after full cancellation', { timeout: 15_000 }, async t => {
	const pool = open(t, 1);
	await pool.start();
	const file = path.join(await tempDir(t), 'neighbor.cjs');
	await fs.writeFile(file, `module.exports = { ...require(${JSON.stringify(fixture)}), id: 'neighbor' };`);
	const neighbor = { ...ref, id: 'neighbor', path: file, fingerprint: fingerprint(file) };
	const input = { ...task, rules: [ref, neighbor] };
	const sent = t.mock.method(Worker.prototype, 'postMessage');
	for (const fail of [false, true]) {
		const stop = cancellation();
		await assert.rejects(pool.execute(input, stop.token, () => never, async () => {
			stop.cancel();
			if (fail) { throw new Error('late rejection'); }
			return snapshot;
		}), { code: 'cancelled' });
		assert.equal(pool.restoreAndCountAvailable(), 1);
	}
	const replies = () => sent.mock.calls.filter(call => call.arguments[0].type === 'sourceResponse');
	assert.equal(replies().length, 0);
	const partial = cancellation();
	const { pairs } = await pool.execute(input, never, id => id === ref.id ? partial.token : never, async () => {
		partial.cancel();
		return snapshot;
	});
	assert.equal(replies().length, 1);
	assert.equal(pairs[0].status, 'cancelled');
	valueOf({ pairs: [pairs[1]] });
});

test('repeated failure without a successful target disables the pool and lost checks do not repeat', { timeout: 15_000 }, async t => {
	const dir = await tempDir(t);
	const file = path.join(dir, 'fault.cjs');
	await fs.writeFile(file, `const {parentPort, workerData:id}=require('node:worker_threads');
parentPort.postMessage({...id,type:'ready'});
parentPort.on('message',msg=>{if(msg.type==='execute'){process.exit(0);}});`);
	const pool = open(t, 1, file);
	await pool.start();
	await assert.rejects(pool.execute(task, never, () => never, async () => snapshot), { code: 'workerFailed' });
	await untilReady(pool);
	await assert.rejects(pool.execute(task, never, () => never, async () => snapshot), { code: 'workerFailed' });
	await assert.rejects(untilReady(pool), { code: 'workerUnavailable' });
	await assert.rejects(pool.start(), { code: 'workerUnavailable' });
});

test('missing bundle and a silent start both reject initialization and close the threads', { timeout: 20_000 }, async t => {
	const dir = await tempDir(t);
	const file = path.join(dir, 'silent.cjs');
	await assert.rejects(open(t, 1, file).start(), { code: 'workerUnavailable' });
	await fs.writeFile(file, "require('node:worker_threads').parentPort.on('message',()=>{});");
	const silent = open(t, 2, file);
	const start = silent.start();
	assert.equal(start, silent.start());
	await assert.rejects(start, { code: 'workerUnavailable' });
	await silent.dispose();
});

test('uncloneable input settles once and replacement executes a fresh target', { timeout: 15_000 }, async t => {
	const pool = open(t, 1);
	await pool.start();
	const invalid = { ...task, extra: () => {} };
	await assert.rejects(pool.execute(invalid, never, () => never, async () => snapshot), { code: 'workerFailed' });
	await untilReady(pool);
	valueOf(await pool.execute(task, never, () => never, async () => snapshot));
	await pool.dispose();
	await assert.rejects(pool.execute(task, never, () => never, async () => snapshot), { code: 'workerUnavailable' });
});

test('a synchronous rule ignoring cancellation is terminated and replaced without consuming a retry', { timeout: 15_000 }, async t => {
	const pool = open(t, 1);
	await pool.start();
	for (let i = 0; i < 2; i++) {
		const token = cancellation();
		const lock = new Int32Array(new SharedArrayBuffer(8));
		const work = pool.execute(task, token.token, () => token.token, async () => ({
			...snapshot, dto: { kind: 'probe', internalName: 'barrier', barrier: lock.buffer },
		}));
		await waitForCount(lock, 1);
		token.cancel();
		await assert.rejects(work, { code: 'cancelled' });
		await untilReady(pool);
	}
	valueOf(await pool.execute(task, never, () => never, async () => snapshot));
});

test('malformed or incomplete response cannot be accepted as a successful empty target', { timeout: 15_000 }, async t => {
	const pool = await protocolProbe(t, 'answer(msg, { pairs: [] });');
	await assert.rejects(pool.execute(task, never, () => never, unexpectedSource),
		{ code: 'workerFailed', message: /пакет результатов Worker/ });
});

test('ready worker executes before its peer starts; disposal settles both starting and computing workers', { timeout: 15_000 }, async t => {
	const dir = await tempDir(t);
	const file = path.join(dir, 'partial-start.cjs');
	await fs.writeFile(file, `const {workerData, parentPort} = require('node:worker_threads');
if (workerData.workerInstanceId === 1) { require(${JSON.stringify(workerEntry)}); }
else { parentPort.on('message', () => {}); }`);
	const pool = open(t, 2, file);
	const starting = assert.rejects(pool.start(), { code: 'workerUnavailable' });
	await untilReady(pool);
	assert.equal(pool.restoreAndCountAvailable(), 1);
	valueOf(await pool.execute(task, never, () => never, async () => snapshot));
	const lock = new Int32Array(new SharedArrayBuffer(8));
	const executing = assert.rejects(pool.execute(task, never, () => never, async () => ({
		...snapshot, dto: { kind: 'probe', internalName: 'barrier', barrier: lock.buffer },
	})), { code: 'workerUnavailable' });
	await waitForCount(lock, 1);
	await Promise.all([pool.dispose(), starting, executing]);
	assert.throws(() => pool.restoreAndCountAvailable(), { code: 'workerUnavailable' });
});

test('Worker retries a shared configuration read only after the first consumer is cancelled', async t => {
	const pool = open(t, 1);
	await pool.start();
	const dir = await tempDir(t);
	const rules = await Promise.all(['a', 'b'].map(async id => {
		const file = path.join(dir, id + '.cjs');
		await fs.writeFile(file, `module.exports = { ...require(${JSON.stringify(fixture)}), id: '${id}',
			requires: ['readConfiguration'], async check(ctx) {
				require('node:assert/strict').deepEqual(await ctx.readConfiguration(), { usePurposes: [] });
				return [];
			} };`);
		return { ...ref, id, path: file, fingerprint: fingerprint(file) };
	}));
	for (const code of ['cancelled', 'sourceReadFailed']) {
		const first = cancellation();
		const requests: string[] = [];
		const { pairs } = await pool.execute({ ...task, target: { ...task.target, sourceKind: 'metadata' }, rules },
			never, id => id === 'a' ? first.token : never, async (id, request) => {
				assert.equal(request.kind, 'readConfiguration');
				requests.push(id);
				if (id === 'a') {
					if (code === 'cancelled') { first.cancel(); }
					throw Object.assign(new Error(code), { code });
				}
				return { usePurposes: [] };
			});
		assert.deepEqual(requests, code === 'cancelled' ? ['a', 'b'] : ['a']);
		assert.deepEqual(pairs.map(pair => [pair.ruleId, pair.status]), code === 'cancelled'
			? [['a', 'cancelled'], ['b', 'completed']] : [['a', 'error'], ['b', 'error']]);
	}
});

test('a rule observes synchronous cancellation and one-shot events while its neighbor completes', { timeout: 15_000 }, async t => {
	const dir = await tempDir(t);
	const file = path.join(dir, 'cancel-probe.cjs');
	await fs.writeFile(file, `const probe = require(${JSON.stringify(fixture)});
module.exports = {...probe, id: 'cancel-probe', requires: ${JSON.stringify(RULE_CONTEXT_METHODS)}, async check(ctx) {
	require(${JSON.stringify(bslProbe)}).assertContext(ctx, module.exports.requires);
	const { checkCancellation } = ctx;
	const state = new Int32Array((await ctx.read()).dto.signal);
	let notified;
	const event = new Promise(resolve => { notified = resolve; });
	const token = ctx.cancellation;
	token.onCancellationRequested(() => { Atomics.add(state, 2, 1); notified(); });
	token.onCancellationRequested(() => Atomics.add(state, 3, 1)).dispose();
	Atomics.store(state, 0, 1);
	const deadline = performance.now() + 10000;
	try {
		while (performance.now() < deadline) { checkCancellation(); }
		throw new Error('Cancellation check timed out');
	} catch (error) {
		if (error.code !== 'cancelled') { throw error; }
	}
	if (!token.isCancellationRequested) { throw new Error('Cancellation flag timed out'); }
	Atomics.store(state, 1, 1);
	await event;
	const late = new Promise(resolve => token.onCancellationRequested(() => { Atomics.add(state, 4, 1); resolve(); }));
	token.onCancellationRequested(() => Atomics.add(state, 3, 1)).dispose();
	await late;
	require('node:assert/strict').throws(checkCancellation, { code: 'cancelled' });
	Atomics.store(state, 5, 1);
	return [{ message: 'partial', location: { uri: ctx.target.uri, range: {
		start: { line: 0, character: 0 }, end: { line: 0, character: 1 }
	} } }];
}};`);
	const selected = { ...ref, path: file, fingerprint: fingerprint(file), id: 'cancel-probe' };
	const pool = open(t, 1);
	await pool.start();
	const token = cancellation();
	const state = new Int32Array(new SharedArrayBuffer(6 * Int32Array.BYTES_PER_ELEMENT));
	const work = pool.execute({ ...task, rules: [selected, ref] }, never, id => id === selected.id ? token.token : never, async () => ({
		...snapshot, dto: { kind: 'probe', internalName: 'cancel', signal: state.buffer },
	}));
	await waitForCount(state, 1);
	token.cancel();
	token.cancel();
	const { pairs: [first, neighbor] } = await work;
	assert.equal(first.status, 'cancelled');
	assert.deepEqual(first.issues, []);
	valueOf({ pairs: [neighbor] });
	assert.deepEqual(Array.from(state), [1, 1, 1, 0, 1, 1]);
});

function directTask(file: string, rules = task.rules, prefetchTarget = false) {
	const uri = pathToFileURL(file).href;
	return { ...task, target: { ...task.target, uri, sourceVersion: task.sourceVersion }, targetUri: uri, rules,
		bslInput: { kind: 'bsl-file', fsPath: file, prefetchTarget } as const,
		probe: new SharedArrayBuffer(4 * Int32Array.BYTES_PER_ELEMENT) };
}

async function bslScenario(t: TestContext) {
	const dir = await tempDir(t);
	const measurements: WorkerMeasurement[] = [];
	const pool = open(t, 1, bslEntry, sample => measurements.push(sample));
	const file = path.join(dir, 'Модуль #% тест.bsl');
	await pool.start();
	return {
		pool, file, measurements,
		async rule(action: string, options: typeof settings.options = {}, hinted = false) {
			const id = action + '-' + ++nextRule;
			const location = path.join(dir, id + '.cjs');
			await fs.writeFile(location, 'module.exports = require(' + JSON.stringify(bslProbe) + ')(' +
				[id, action, hinted].map(value => JSON.stringify(value)).join(', ') + ');');
			return { ...ref, id, path: location, fingerprint: fingerprint(location), settings: { ...settings, options },
				...(hinted && { prefetchBslTarget: true as const }) };
		},
	};
}
let nextRule = 0;

const unexpectedSource = async () => assert.fail('Unexpected source bridge call');
function completed(result: WorkerResult, inputs: readonly (readonly string[])[]) {
	for (const pair of result.pairs) { assert.equal(pair.status, 'completed', pair.error?.message ?? pair.ruleId); }
	assert.deepEqual(result.pairs.map(pair => pair.usedInputs), inputs);
}

test('UTF-8 BOM helper preserves exact text and leaves ambiguous or broken data to VS Code', () => {
	const bom = Buffer.from([0xef, 0xbb, 0xbf]);
	const utf8Bom = (text: string) => Buffer.concat([bom, Buffer.from(text)]);
	for (const text of ['', 'ASCII', 'Первая\r\n\tстрока\n😀\r', 'Перем Пример; 🙂\r\n\tПерем Ввод;\n\r',
		'\ufeffтекст\ufeff', '\ufeffASCII', 'a\ufeffb']) {
		assert.equal(tryDecodeUtf8Bom(utf8Bom(text)), text);
	}
	const offset = Buffer.concat([Buffer.from([0x00]), utf8Bom('offset'), Buffer.from([0xff])]);
	assert.equal(tryDecodeUtf8Bom(offset.subarray(1, offset.length - 1)), 'offset');
	for (const bytes of [[], [0xef, 0xbb], [0xef, 0xbb, 0xbf, 0], [0xef, 0xbb, 0xbf, 0xc2],
		[0xef, 0xbb, 0xbf, 0xcf, 0xf0], [0xff, 0xfe, 50, 0], [0xfe, 0xff, 0, 50], [65, 66], [0, 255],
		[0xff, 0xfe, 0x41, 0x00], [0xfe, 0xff, 0x00, 0x41], [0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2], [0, 0, 0, 0xff, 0],
		[0xef, 0xbb, 0xbf, 0xe2, 0x82], [0xef, 0xbb, 0xbf, 0xff]]) {
		assert.equal(tryDecodeUtf8Bom(Uint8Array.from(bytes)), undefined, Buffer.from(bytes).toString('hex'));
	}
	for (const bytes of [utf8Bom('a\0b'), Buffer.from('Перем Пример; 🙂\r\n\tПерем Ввод;\n\r'), Buffer.from('ASCII'), Buffer.alloc(0)]) {
		assert.equal(tryDecodeUtf8Bom(bytes), undefined, bytes.toString('hex'));
	}
});

test('the assigned Worker shares query analysis and preserves both temporary table packages', { timeout: 15_000 }, async t => {
	const { pool, file, rule } = await bslScenario(t);
	const expectedText = 'Процедура Тест()\nА = "ВЫБРАТЬ 1 КАК Код ПОМЕСТИТЬ ВТ; ВЫБРАТЬ Типы.Код ИЗ ВТ КАК Типы";\n' +
		'Б = "ВЫБРАТЬ 1 КАК Код ПОМЕСТИТЬ ВТ2 ИЗ РегистрНакопления.Товары.Обороты(&Начало, &Конец, День, ); ВЫБРАТЬ ВТ2.Код ИЗ ВТ2";\nКонецПроцедуры';
	await fs.writeFile(file, '\ufeff' + expectedText);
	const assignment = directTask(file, [await rule('queries', { expectedText }), await rule('queries', { expectedText })]);
	const result = await pool.execute(assignment, never, () => never, unexpectedSource);
	completed(result, [['target'], ['target']]);
});

for (const ambiguous of [false, true]) {
	test('Worker: semantic context for self-join, ambiguous=' + ambiguous, { timeout: 15_000 }, async t => {
		const { pool, file, rule, measurements } = await bslScenario(t);
		const expectedText = semanticsConsumer.text(ambiguous);
		await fs.writeFile(file, '\ufeff' + expectedText);
		const assignment = directTask(file, [await rule('query-semantics', { expectedText, ambiguous })]);
		completed(await pool.execute(assignment, never, () => never, unexpectedSource), [['target']]);
		assert.equal(measurements.length, 1);
		assert.ok(measurements[0].threadId > 0);
	});
}

test('#79: по одному ответу на пакет, поздний ответ прежнего назначения игнорируется', { timeout: 15_000 }, async t => {
	const { pool, file } = await bslScenario(t);
	const id = 'query-ambiguous-field';
	const location = path.resolve(__dirname, '../../../user-rules/' + id + '.js');
	const input = directTask(file, [{ ...ref, id, path: location, fingerprint: fingerprint(location) }]);
	const post = Worker.prototype.postMessage;
	let previous: HostMessage | undefined;
	let requests = 0, replies = 0;
	t.mock.method(Worker.prototype, 'postMessage', function (this: Worker, msg: HostMessage) {
		if (msg.type === 'sourceResponse') {
			if (previous) { post.call(this, previous); }
			previous = msg;
			replies++;
		}
		post.call(this, msg);
	});
	for (const names of [['A'], ['A', 'B'], ['A', 'B', 'C']]) {
		const query = 'ВЫБРАТЬ ' + names.map(name => 'Catalog.' + name + '.Code').join(', ');
		await fs.writeFile(file, '\ufeffЗапрос.Текст = "' + query + '";');
		const result = await pool.execute(input, never, () => never, async (rule, req) => {
			assert.equal(rule, id);
			assert.equal(req.kind, 'readKnownBatch');
			assert.deepEqual(req.items, names.map(name => ({ kind: 'readQueryTable', name: ['Catalog', name] })));
			requests++;
			await delay(1);
			assert.equal(replies, requests - 1);
			return { kind: 'knownBatchResult', items: names.map(() => ({ ok: true, value: { schema: undefined } })),
				settledOrder: [...names.keys()].reverse() };
		});
		completed(result, [['target']]);
		assert.deepEqual(result.pairs[0].usedQueryReads, names.map(name => 'table:catalog.' + name.toLowerCase()));
		assert.deepEqual([requests, replies], [names.length, names.length]);
	}
});

test('#92 A3: SELECT sends two known root types directly to Data in one request', { timeout: 15_000 }, async t => {
	const root = await tempDir(t);
	const file = path.join(root, 'names.cjs');
	await fs.writeFile(file, `module.exports = { ...require(${JSON.stringify(fixture)}), requires: ['sdbl.packages'], async check(ctx) {
		const result = await ctx.sdbl.packages({ include: { semantics: { facts: ['nameProblems'] } } });
		const problems = result.packages[0].semantics.nameProblems;
		return { issues: problems.map(problem => ({ anchor: problem.displayName, message: problem.displayName,
			location: { uri: ctx.target.uri, range: problem.range } })) };
	} };`);
	const rule = { ...ref, path: file, fingerprint: fingerprint(file) };
	const text = queryModule(`SELECT Д.Контрагент.Код, Д.Договор.Номер, Д.Missing FROM ${items} AS Д`);
	const module = path.join(root, 'Module.bsl');
	await fs.writeFile(module, text);
	await fs.writeFile(path.join(root, 'Configuration.xml'), '<Configuration/>');
	const uri = pathToFileURL(module).href;
	const layout = { ...task.project.layout, configuration: { dir: root, format: 'designer' as const, name: 'Test', isExtension: false } };
	const project = { ...task.project, root, layout };
	t.mock.method(sourcePlatform, 'directories', () => new Set<string>());
	const [configuration] = sourceRoots(project);
	const target = { ...task.target, uri, sourceRoot: root, sourceKey: configuration.key, sourceVersion: task.sourceVersion };
	const input = { ...task, targetUri: canonicalFileUri(uri), target, project,
		rules: [rule], prefetched: { target: { ok: true as const, value: { ...snapshot, uri, text } } } };
	const keys = ['Контрагент', 'Договор'];
	const roots = keys.map(field => ({ kind: 'readQueryType', table: items, field } as const));
	const identity = { generation: 1, workerInstanceId: 1 };
	const flags = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT * 2);
	const operationId = 1;
	const origin = { ...identity, taskId: 1 };
	let release!: () => void;
	const secondSettled = new Promise<void>(resolve => { release = resolve; });
	const providerReads: string[] = [];
	const doc = 'Документ.Поставка';
	const source = await readSchema(items.split('.'));
	assert.ok(source);
	const owner = { sourceKey: configuration.key, targetKey: 'catalog', kind: 'catalog', name: 'Номенклатура',
		fullName: items, displayName: items, uri };
	const createSession = (reverse: boolean) => {
		const data = new DataSession({ operationId, flags, indices: [1], runId: input.runId, projectKey: task.project.key,
			target: input.target, rules: [allowed(rule)] }, input.project, {
			readQueryTable: async (_project, _target, name) => name.join('.') === items ?
				{ ...source, owner, fields: [...source.fields, ...keys.map(name => ({ name, kind: 'attribute' }))] } : readSchema(name),
			readMetadataMembers: async () => ({ status: 'skipped', reason: 'fixture has no member provider' }),
			readQueryFieldType: async (_project, _target, table, field) => {
				assert.equal(table.name, items);
				assert.ok(keys.includes(field.name));
				providerReads.push(field.name);
				if (reverse && field.name === keys[0]) { await secondSettled; }
				const type = await resolveValueType({ types: [field.name === keys[0] ? partnerRef : 'cfg:DocumentRef.Поставка'] });
				if (reverse && field.name === keys[1]) { setImmediate(release); }
				return { status: 'ready', type, complete: type.complete };
			}
		}, createConfigurationCache(), () => 0, async () => {});
		t.after(() => data.dispose());
		return data;
	};
	const channel = new MessageChannel();
	const worker = new Worker(workerEntry, { workerData: { ...identity, dataPort: channel.port2 }, transferList: [channel.port2] });
	t.after(async () => { await worker.terminate(); channel.port1.close(); });
	const session = createSession(true);
	const requests: Extract<Direct, { type: 'sourceRequest' }>[] = [];
	const responses: SourceValue[] = [];
	channel.port1.on('message', async (message: Direct) => {
		if (message.type !== 'sourceRequest') { return; }
		requests.push(message);
		const { requestId, ruleId, request } = message;
		const reply = { ...origin, type: 'sourceResponse', requestId } as const;
		try {
			const value = await session.request(ruleId, request);
			responses.push(value);
			channel.port1.postMessage({ ...reply, ok: true, value });
		} catch (error) { channel.port1.postMessage({ ...reply, ok: false, error: failure(error) }); }
	});
	assert.equal((await once(worker, 'message', { signal: t.signal }))[0].type, 'ready');
	worker.postMessage({ ...origin, type: 'execute', operationId, flags, task: input });
	const [message] = await once(worker, 'message', { signal: t.signal });
	assert.equal(message.type, 'result', 'all reads must stay off the Host channel');
	assert.equal(message.dataReads, true);
	const pair = message.pairs[0];
	assert.equal(pair.status, 'completed', pair.error?.message);
	assert.equal(pair.issues.length, 1);
	const [{ anchor, message: description, location }] = pair.issues;
	const character = text.split('\n')[1].indexOf('Д.Missing');
	assert.deepEqual({ anchor, description, location }, { anchor: 'Д.Missing', description: 'Д.Missing', location: { uri: canonicalFileUri(uri),
		range: { start: { line: 1, character }, end: { line: 1, character: character + 'Д.Missing'.length } } } });
	assert.deepEqual(requests.flatMap(({ request }) => request.kind === 'readQueryType' ? [request] : []), []);
	assert.deepEqual(requests.flatMap(({ request }) => request.kind === 'readKnownBatch' &&
		request.items[0].kind === 'readQueryType' ? [request.items] : []), [roots]);
	assert.deepEqual(providerReads, keys);
	const typeReplies = responses.filter((value): value is KnownBatchResult => 'kind' in value && value.kind === 'knownBatchResult' &&
		value.items.length === 2);
	assert.equal(typeReplies.length, 1);
	assert.deepEqual(typeReplies[0].settledOrder, [1, 0]);
	assert.deepEqual(pair.usedQueryReads, [queryReadKey({ kind: 'readQueryTable', name: items.split('.') }),
		queryReadKey(roots[0]), queryReadKey({ kind: 'readQueryTable', name: partners.split('.') }),
		queryReadKey(roots[1]), queryReadKey({ kind: 'readQueryTable', name: doc.split('.') })]);
	const memberBatch = new KnownBatch();
	const member = memberBatch.add({ kind: 'readMetadataMembers', object: { sourceKey: owner.sourceKey, targetKey: owner.targetKey } });
	await memberBatch.send((id, request) => session.request(id, request), rule.id);
	assert.deepEqual(await member, { status: 'skipped', reason: 'fixture has no member provider' });
	const scalar = createSession(false);
	const [control] = await runTarget(input, input.rules, () => exportedRule(require(file)).rule, never, () => never,
		async (id, request) => {
			if (request.kind !== 'readKnownBatch') { return scalar.request(id, request); }
			const items: KnownBatchResult['items'][number][] = [];
			for (const item of request.items) {
				items.push({ ok: true, value: await scalar.request(id, item) as KnownReadValue });
			}
			return { kind: 'knownBatchResult', items, settledOrder: [...items.keys()] };
		}, 'compact');
	assert.deepEqual(pair, control);
});

for (const metadataFirst of [false, true]) {
	test('Worker: metadata query semantics shares the AST and opts in, metadataFirst=' + metadataFirst, { timeout: 15_000 }, async t => {
		const { pool, file, rule, measurements } = await bslScenario(t);
		await fs.writeFile(file, '\ufeff' + semanticsConsumer.metadataText);
		const legacy = await rule('query-semantics', { plainOnly: true });
		const selected = await Promise.all(['first', 'neighbor'].map(phase =>
			rule('query-semantics', { metadata: true, metadataFirst, phase })));
		const plain = await pool.execute(directTask(file, [legacy]), never, () => never, unexpectedSource);
		completed(plain, [['target']]);
		assert.deepEqual(plain.pairs[0].usedQueryReads ?? [], []);
		const requests: string[][] = [];
		const execute = (source: string, rules: typeof selected) => pool.execute(directTask(source, rules), never, () => never,
			async (_, request) => {
				assert.equal(request.kind, 'readQueryTable');
				requests.push([...request.name]);
				return { schema: queryTableFixture(request.name), uris: [] };
			});
		const result = await execute(file, selected);
		completed(result, [['target'], ['target']]);
		assert.deepEqual(requests, [['РегистрНакопления', 'Товары', 'Остатки']]);
		const key = queryReadKey({ kind: 'readQueryTable', name: requests[0] });
		for (const pair of result.pairs) {
			assert.deepEqual(pair.usedQueryReads, [key, queryReadKey({ kind: 'readQueryTable', name: requests[0], full: true })]);
			assert.equal(pair.issues.length, 1);
			assert.deepEqual(pair.issues[0].location.range, semanticsConsumer.expectedRange);
			assert.match(pair.issues[0].message, /Неоднозначное поле «Склад».*«А».*«Б»/u);
		}
		const thread = measurements.at(-1)!.threadId;
		assert.ok(thread > 0);
		const next = path.join(path.dirname(file), 'next.bsl');
		await fs.writeFile(next, '\ufeff' + semanticsConsumer.metadataText);
		requests.length = 0;
		completed(await execute(next, [await rule('query-semantics', { metadata: true, metadataFirst, phase: 'next' })]), [['target']]);
		assert.equal(measurements.at(-1)!.threadId, thread);
		assert.deepEqual(requests, [['РегистрНакопления', 'Товары', 'Остатки']]);
	});
}

test('the assigned Worker reads lazily and shares a frozen BSL snapshot and analysis', { timeout: 15_000 }, async t => {
	const { pool, file, measurements, rule } = await bslScenario(t);
	const expectedText = 'Перем Проба;\r\n// 😀\n';
	await fs.writeFile(file, '\ufeff' + expectedText);
	const descriptor = await rule('descriptor', { readsAtStart: 0 });
	const unused = directTask(file, [descriptor]);
	const ignored = await pool.execute(unused, never, () => never, unexpectedSource);
	completed(ignored, [[]]);
	assert.deepEqual(ignored.bslRead, { state: 'unused' });
	assert.equal(Atomics.load(new Int32Array(unused.probe), 0), 0);
	assert.equal(measurements[0].bslRoute, undefined);

	const selected = [descriptor, await rule('read', { expectedText, readsAtStart: 0 }),
		await rule('analysis', { expectedText }), await rule('related', { expectedText }), await rule('analysis', { expectedText })];
	const assignment = directTask(file, selected);
	const result = await pool.execute(assignment, never, () => never, unexpectedSource);
	completed(result, [[], ['target'], ['target'], ['target'], ['target']]);
	assert.deepEqual(result.bslRead, { state: 'read', uri: assignment.target.uri, version: assignment.sourceVersion });
	assert.deepEqual(result.pairs.map(pair => pair.usedRelatedUris), [[], [], [], [], []]);
	assert.deepEqual(Object.keys(result).sort(), ['bslRead', 'pairs']);
	assert.ok(!JSON.stringify(result).includes(expectedText.trim()));
	const [reads, decodes, thread] = new Int32Array(assignment.probe);
	assert.deepEqual([reads, decodes], [1, 1]);
	assert.ok(thread > 0);
	assert.equal(measurements[1].threadId, thread);
	assert.equal(measurements[1].sourceMs, 0);
	assert.equal(measurements[1].bslRoute, 'fast');
	assert.equal(measurements[1].bslBytes, Buffer.byteLength('\ufeff' + expectedText));
});

test('a single local prefetch runs before the first check and does not mark descriptor rules as readers', { timeout: 15_000 }, async t => {
	const { pool, file, rule } = await bslScenario(t);
	await fs.writeFile(file, '\ufeff');
	const selected = await Promise.all([rule('descriptor', { readsAtStart: 1 }),
		rule('descriptor', { readsAtStart: 1 }, true), rule('descriptor', { readsAtStart: 1 }, true)]);
	const assignment = directTask(file, selected, true);
	const result = await pool.execute(assignment, never, () => never, unexpectedSource);
	completed(result, [[], [], []]);
	assert.equal(result.bslRead?.state, 'read');
	assert.deepEqual(Array.from(new Int32Array(assignment.probe).subarray(0, 2)), [1, 1]);

	const reader = directTask(file, [await rule('read', { expectedText: '', readsAtStart: 1 }, true)], true);
	completed(await pool.execute(reader, never, () => never, unexpectedSource), [['target']]);
});

test('real Worker fallback sends the exact byte range once for each encoding', { timeout: 15_000 }, async t => {
	const { pool, file, measurements, rule } = await bslScenario(t);
	const expectedText = 'Привет';
	const caseData = [
		{ bytes: Buffer.from(expectedText), strict: 0 },
		{ bytes: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(expectedText, 'utf16le')]), strict: 0 },
		{ bytes: Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]), strict: 0 },
		{ bytes: Buffer.from([0xef, 0xbb, 0xbf, 0xc2]), strict: 1 },
	];
	const descriptor = await rule('descriptor', { readsAtStart: 1 });
	const hint = await rule('read', { expectedText, readsAtStart: 1 }, true);
	const later = await rule('related', { expectedText }, true);
	for (const { bytes, strict } of caseData) {
		await fs.writeFile(file, bytes);
		const assignment = directTask(file, [descriptor, hint, later], true);
		let requests = 0;
		const result = await pool.execute(assignment, never, () => never, async (ruleId, request) => {
			++requests;
			assert.equal(ruleId, hint.id);
			assert.ok(request.kind === 'decodeBslTarget');
			assert.deepEqual(request.bytes, Uint8Array.from(bytes));
			assert.equal(request.bytes.byteOffset, 0);
			assert.equal(request.bytes.buffer.byteLength, bytes.length);
			return { kind: 'decodedBslTarget', text: expectedText };
		});
		completed(result, [[], ['target'], ['target']]);
		assert.equal(result.bslRead?.state, 'read');
		assert.equal(requests, 1);
		assert.deepEqual(Array.from(new Int32Array(assignment.probe).subarray(0, 2)), [1, strict]);
		assert.equal(measurements.at(-1)?.bslRoute, 'fallback');
		assert.equal(measurements.at(-1)?.strictDecodeFailures, strict);
		assert.equal(measurements.at(-1)?.bslDecoded, true);
	}
});

test('prefetch and file failures do not retry or fail descriptor rules; background readers settle', { timeout: 15_000 }, async t => {
	const { pool, file, measurements, rule } = await bslScenario(t);
	const selected = [await rule('read', {}, true), await rule('descriptor'), await rule('background')];
	const assignment = directTask(file, selected, true);
	await fs.writeFile(file, 'fallback');
	const decodeFailure = await pool.execute(assignment, never, () => never, async () => {
		throw new Error('test decoder refused the source');
	});
	assert.deepEqual(decodeFailure.pairs.map(pair => [pair.status, pair.error?.code]), [
		['error', 'sourceReadFailed'], ['completed', undefined], ['error', 'sourceReadFailed'],
	]);
	assert.equal(decodeFailure.bslRead?.state, 'failed');
	assert.equal(measurements[0].bslDecoded, false);
	assert.equal(Atomics.load(new Int32Array(assignment.probe), 0), 1);

	await fs.unlink(file);
	const accessRules = [await rule('read'), selected[1], selected[2]];
	const accessFailure = await pool.execute(directTask(file, accessRules), never, () => never, unexpectedSource);
	assert.deepEqual(accessFailure.bslRead, { state: 'failed', uri: assignment.target.uri,
		version: assignment.sourceVersion, code: 'sourceReadFailed' });
	assert.deepEqual(accessFailure.pairs.map(pair => pair.status), ['error', 'completed', 'error']);

	await fs.writeFile(file, '\ufeff');
	const recovered = await pool.execute(directTask(file, [selected[2]]), never, () => never, unexpectedSource);
	completed(recovered, [['target']]);
	assert.equal(recovered.bslRead?.state, 'read');
	assert.equal(new Set(measurements.map(sample => sample.threadId)).size, 1);
});

test('cancelling a hinted rule leaves its in-flight local input available to another rule', { timeout: 15_000 }, async t => {
	const { pool, file, rule } = await bslScenario(t);
	const expectedText = 'fallback';
	await fs.writeFile(file, expectedText);
	const hinted = await rule('read', { expectedText }, true);
	const neighbor = await rule('related', { expectedText });
	const stopRule = cancellation();
	const result = await pool.execute(directTask(file, [hinted, neighbor], true), never,
		id => id === hinted.id ? stopRule.token : never, async (ruleId, request) => {
			assert.equal(ruleId, hinted.id);
			assert.equal(request.kind, 'decodeBslTarget');
			stopRule.cancel();
			return { kind: 'decodedBslTarget', text: expectedText };
		});
	assert.deepEqual(result.pairs.map(pair => pair.status), ['cancelled', 'completed']);
	assert.deepEqual(result.pairs[1].usedInputs, ['target']);
	assert.equal(result.bslRead?.state, 'read');
});

test('the atomic target flag is observed after a held read returns', { timeout: 15_000 }, async t => {
	const { pool, file, rule, measurements } = await bslScenario(t);
	await fs.writeFile(file, '\ufeff');
	const reader = await rule('read', { expectedText: '' }, true);
	const stopTarget = cancellation();
	const assignment = { ...directTask(file, [reader], true), holdRead: true };
	const state = new Int32Array(assignment.probe);
	const result = assert.rejects(pool.execute(assignment, stopTarget.token, () => never, unexpectedSource), { code: 'cancelled' });
	await waitForCount(state, 1);
	assert.equal(pool.restoreAndCountAvailable(), 0);
	stopTarget.cancel();
	Atomics.store(state, 3, 1);
	Atomics.notify(state, 3);
	await result;
	assert.equal(Atomics.load(state, 1), 0);
	completed(await pool.execute(directTask(file, [reader], true), never, () => never, unexpectedSource), [['target']]);
	assert.equal(measurements.at(-1)?.threadId, Atomics.load(state, 2));
});

test('cancellation past grace keeps a held reader slot occupied until Worker exit', { timeout: 15_000 }, async t => {
	const { pool, file, rule } = await bslScenario(t);
	await fs.writeFile(file, '\ufeff');
	const reader = await rule('read', { expectedText: '' }, true);
	const stopTarget = cancellation();
	const assignment = { ...directTask(file, [reader], true), holdRead: true };
	const state = new Int32Array(assignment.probe);
	const terminate = Worker.prototype.terminate;
	let requested!: () => void;
	let release!: () => void;
	const stopping = new Promise<void>(resolve => { requested = resolve; });
	const gate = new Promise<void>(resolve => { release = resolve; });
	t.mock.method(Worker.prototype, 'terminate', async function (this: Worker) {
		requested();
		await gate;
		return terminate.call(this);
	});
	let settled = false;
	const result = assert.rejects(pool.execute(assignment, stopTarget.token, () => never, unexpectedSource),
		{ code: 'cancelled' }).then(() => { settled = true; });
	try {
		await waitForCount(state, 1);
		stopTarget.cancel();
		await stopping;
		assert.equal(settled, false);
		assert.equal(pool.restoreAndCountAvailable(), 0);
		await assert.rejects(pool.execute(directTask(file, [reader], true), never, () => never, unexpectedSource),
			{ code: 'workerFailed' });
	} finally {
		release();
	}
	await result;
	await untilReady(pool);
	const next = directTask(file, [reader], true);
	completed(await pool.execute(next, never, () => never, unexpectedSource), [['target']]);
	assert.notEqual(Atomics.load(new Int32Array(next.probe), 2), Atomics.load(state, 2));
});

test('a rule retaining a reader cannot start it in the next Worker assignment', { timeout: 15_000 }, async t => {
	const { pool, file, rule } = await bslScenario(t);
	await fs.writeFile(file, '\ufeff');
	const first = directTask(file, [await rule('deferred')]);
	const previous = await pool.execute(first, never, () => never, unexpectedSource);
	completed(previous, [[]]);
	assert.deepEqual(previous.bslRead, { state: 'unused' });

	const next = directTask(file, [await rule('invoke-deferred')]);
	const result = await pool.execute(next, never, () => never, unexpectedSource);
	completed(result, [[]]);
	assert.deepEqual(result.bslRead, { state: 'unused' });
	const [reads, decodes, thread] = new Int32Array(next.probe);
	assert.deepEqual([reads, decodes, thread], [0, 0, Atomics.load(new Int32Array(first.probe), 2)]);
});

test('cancel and dispose settle a local decode without waiting for VS Code and ignore its late outcome', { timeout: 15_000 }, async t => {
	for (const dispose of [false, true]) {
		const { pool, file, rule } = await bslScenario(t);
		const expectedText = 'fallback';
		await fs.writeFile(file, expectedText);
		const assignment = directTask(file, [await rule('background')]);
		const stopTarget = cancellation();
		let started!: () => void;
		let failDecode!: (error: Error) => void;
		const entered = new Promise<void>(resolve => { started = resolve; });
		const gate = new Promise<SourceValue>((_, reject) => { failDecode = reject; });
		const result = assert.rejects(pool.execute(assignment, stopTarget.token, () => never, async () => {
			started();
			return gate;
		}), { code: dispose ? 'workerUnavailable' : 'cancelled' });
		await entered;
		if (dispose) { await pool.dispose(); }
		else { stopTarget.cancel(); }
		await result;
		if (!dispose) {
			const next = pool.execute(directTask(file, [await rule('read', { expectedText })]), never, () => never, async () => {
				failDecode(new Error('late first decode rejection'));
				return { kind: 'decodedBslTarget', text: expectedText };
			});
			completed(await next, [['target']]);
		} else { failDecode(new Error('late decode rejection after dispose')); }
	}
});

test('malformed and uncloneable decode replies stop the assignment', { timeout: 15_000 }, async t => {
	const { pool, file, rule } = await bslScenario(t);
	await fs.writeFile(file, 'plain');
	const reader = await rule('read', { expectedText: 'plain' });
	const assignment = directTask(file, [reader]);
	await assert.rejects(pool.execute(assignment, never, () => never, async () => ({
		kind: 'decodedBslTarget', text: 'plain', uncloneable: () => {},
	})), { code: 'workerFailed' });
	await untilReady(pool);
	completed(await pool.execute(assignment, never, () => never, async () => ({ kind: 'decodedBslTarget', text: 'plain' })), [['target']]);
	await assert.rejects(pool.execute(assignment, never, () => never, async () => snapshot), { code: 'workerFailed' });
});

async function protocolProbe(t: TestContext, body: string, respond = '') {
	const dir = await tempDir(t);
	const entry = path.join(dir, 'protocol.cjs');
	await fs.writeFile(entry, `const { parentPort, workerData } = require('node:worker_threads');
function answer(msg, extra) {
	const { task } = msg;
	parentPort.postMessage({ ...workerData, taskId: msg.taskId, type: 'result',
		targetKey: task.target.targetKey, projectKey: task.project.key, sourceKey: task.target.sourceKey,
		pairs: task.rules.map(rule => ({ ruleId: rule.id, definitionRevision: rule.definitionRevision,
			settingsRevision: rule.settings.revision, sourceVersion: task.sourceVersion, status: rule.status ?? 'completed',
			issues: rule.issues ?? [], usedInputs: [], usedRelatedUris: [] })), ...extra });
}
function request(msg, requestId, data, ruleId = 'worker-probe') {
	parentPort.postMessage({ ...workerData, type: 'sourceRequest', taskId: msg.taskId,
		ruleId, requestId, request: { kind: 'decodeBslTarget', ...data } });
}
let previous, assignment;
parentPort.postMessage({ ...workerData, type: 'ready' });
parentPort.on('message', msg => {
	if (msg.type === 'execute') { assignment = msg; ${body} }
	else if (msg.type === 'sourceResponse') { ${respond} }
});
`);
	const pool = open(t, 1, entry);
	await pool.start();
	return pool;
}

test('ID-038-03-0001 ID-042-03-0001: пары восстанавливаются по идентификатору, порядок сохраняется', { timeout: 15_000 }, async t => {
	const position = { line: 1, character: 2 };
	const location = { uri, range: { start: position, end: position } };
	const issue = { message: 'text', location, id: 'hash', ruleId: 'changed' };
	const input = { ...task, rules: [{ ...ref, issues: [issue] }, { ...ref, id: 'other',
		issues: [{ ...issue, id: 'other-hash' }],
		settings: { ...settings, area: 'queries', category: 'performance', severity: 'hint', revision: 'r2' } }] } as const;
	const pool = await protocolProbe(t, 'msg.task.rules.reverse(); answer(msg);');
	const result = await pool.execute(input, never, () => never, unexpectedSource);
	assert.deepEqual(result.pairs.map(pair => pair.ruleId), ['other', ref.id]);
	for (const [index, rule] of [...input.rules].reverse().entries()) {
		const { area, category, severity } = rule.settings;
		const { projectKey, sourceKey, targetKey, sourceKind } = task.target;
		const expected = { ...rule.issues[0], area, category, severity, projectKey, sourceKey, targetKey, sourceKind,
			sourceVersion: task.sourceVersion };
		const actual = result.pairs[index].issues[0];
		assert.deepEqual(actual, expected);
		assert.deepEqual(Object.keys(actual), Object.keys(expected));
	}
	for (const change of [
		'first.id = second.id', 'first.id = "unknown"', 'first.definitionRevision++',
		'first.settings.revision = "old"', 'first.status = "unknown"', 'task.sourceVersion = "old"', 'task.target.targetKey = "other"',
	]) {
		const invalid = await protocolProbe(t, `const { task } = msg; const [first, second] = task.rules; ${change}; answer(msg);`);
		await assert.rejects(invalid.execute(input, never, () => never, unexpectedSource),
			{ code: 'workerFailed', message: /пакет результатов Worker/ });
		await invalid.dispose();
	}
	for (const change of ['item.sourceVersion = "forged"', 'delete item.message', 'delete item.location',
		'delete item.location.uri', 'delete item.location.range.end.character', 'item.location.uri = "untitled:x"',
		'item.relatedLocations = {}', 'item.relatedLocations = new Array(1)',
		'item.relatedLocations = [{ ...item.location, uri: "untitled:x" }]']) {
		const corrupt = await protocolProbe(t, `const item = msg.task.rules[1].issues[0]; ${change}; answer(msg);`);
		await assert.rejects(corrupt.execute(input, never, () => never, unexpectedSource),
			{ code: 'workerFailed', message: /замечание Worker/ });
		await corrupt.dispose();
	}
});

test('ID-042-03-0001: Worker sends normalized IDs and no pair fields, Host restores exact keys', async t => {
	const file = path.join(await tempDir(t), 'changed-id.cjs');
	await fs.writeFile(file, `module.exports = { ...require(${JSON.stringify(fixture)}), check(ctx) {
		let reads = 0;
		Object.defineProperty(this, 'id', { get: () => 'changed-' + ++reads });
		const point = { line: 0, character: 2 };
		const location = { uri: ctx.target.uri, range: { start: point, end: point } };
		const issue = { message: '😀', anchor: 'repeat', location, relatedLocations: [location] };
		return { issues: [issue, issue], checkedPropertyKeys: ['p'], unverifiedPropertyKeys: ['q'] };
	} };`);
	const rule = { ...ref, path: file, fingerprint: fingerprint(file) };
	const input = { ...task, rules: [rule] };
	const host = await runTarget(input, input.rules, () => exportedRule(require(file)).rule, never, () => never, unexpectedSource);
	t.after(() => { delete require.cache[file]; });
	const pool = open(t, 1);
	await pool.start();
	let wireKeys: string[][] = [];
	const post = Worker.prototype.postMessage;
	t.mock.method(Worker.prototype, 'postMessage', function (this: Worker, msg: HostMessage) {
		this.prependOnceListener('message', (response: WorkerMessage) => {
			if (response.type === 'result') { wireKeys = response.pairs[0].issues.map(issue => Object.keys(issue)); }
		});
		post.call(this, msg);
	});
	const { pairs } = await pool.execute(input, never, () => never, unexpectedSource);
	assert.deepEqual(pairs, host);
	assert.deepEqual(pairs[0].issues.map(issue => issue.ruleId), ['changed-2', 'changed-4']);
	const keys = host[0].issues.map(issue => Object.keys(issue));
	assert.deepEqual(pairs[0].issues.map(issue => Object.keys(issue)), keys);
	assert.deepEqual(wireKeys, keys.map(fields => fields.slice(0, -8)));
});

test('#79: Worker/Host проверяют весь пакет перед чтением и перед выдачей', async t => {
	const table = { kind: 'readQueryTable', name: ['Catalog', 'A'] } as const;
	const member = { kind: 'readMetadataMembers', object: 'Catalog.A' } as const;
	const request = { kind: 'readKnownBatch', items: [table] } as const;
	assert.ok(validRequest(request));
	assert.ok(validRequest({ ...request, items: [member] }));
	for (const items of [[], [table, , table], [table, member], [request], [{ ...member, extra: 1 }],
		[{ ...table, full: true }], [{ ...table, typesOnly: true }], [{ kind: 'readTarget' }]]) {
		assert.ok(!validRequest({ ...request, items } as unknown as typeof request));
	}
	const damaged = { ...request, items: [table, { ...table, name: [] }, table] };
	const pool = await protocolProbe(t, 'request(msg, 1, ' + JSON.stringify(damaged) + ')');
	let calls = 0;
	await assert.rejects(pool.execute(task, never, () => never, async () => { calls++; return snapshot; }), { code: 'workerFailed' });
	assert.equal(calls, 0);
	const ok = { ok: true, value: { schema: undefined } };
	const reply = { kind: 'knownBatchResult', items: [ok, ok], settledOrder: [1, 0] };
	const schema = { name: 'Catalog.B', object: 'Catalog.B', objectKind: 'catalog', kind: 'main', complete: true,
		fields: [null], parameters: [] };
	for (const patch of [
		{ items: [ok, { ok: true, value: { schema } }] },
		{ kind: 'other' }, { items: [ok] }, { items: [ok, ,] }, { items: [ok, { ok: false, code: '', message: 'B' }] },
		{ items: [ok, { ok: true, value: { status: 'skipped', reason: 'B' } }] },
		...[[], [0, 0], [1, 2], [0, 0.5], [0, ,]].map(settledOrder => ({ settledOrder })),
	]) {
		const batch = new KnownBatch();
		const pending = [batch.add(table), batch.add({ ...table, name: ['Catalog', 'B'] })];
		await batch.send(async () => ({ ...reply, ...patch } as SourceValue), ref.id);
		await Promise.all(pending.map(result => assert.rejects(result, { code: 'workerFailed' })));
	}
	for (const alternatives of [[null], [{}], new Array(1)]) {
		const batch = new KnownBatch();
		const pending = batch.add({ ...member, selection: { select: 'types', names: ['code'] } });
		const value = { status: 'ready', complete: true, select: 'types', fields: [{ name: 'code', complete: true, alternatives }] };
		await batch.send(async () => ({ ...reply, items: [{ ok: true, value }], settledOrder: [0] } as SourceValue), ref.id);
		await assert.rejects(pending, { code: 'workerFailed' });
	}
});

test('ID-038-03-0002: неверный ruleId и повторный requestId не доходят до источника', { timeout: 15_000 }, async t => {
	for (const [body, expected] of [
		["request(msg, 1, { kind: 'readTarget' }, 'other')", 0],
		["request(msg, 1, { kind: 'readTarget' }); request(msg, 1, { kind: 'readTarget' })", 1],
	] as const) {
		const pool = await protocolProbe(t, body);
		let calls = 0;
		await assert.rejects(pool.execute(task, never, () => never, async () => { calls++; return snapshot; }),
			{ code: 'workerFailed', message: /запрос данных от Worker/ });
		assert.equal(calls, expected);
		await pool.dispose();
	}
});

test('a malformed plan or a conflicting Host snapshot is rejected before Worker I/O', { timeout: 15_000 }, async t => {
	const file = path.resolve('guard.bsl');
	const assignment = directTask(file);
	const invalid = [null, { kind: 'other', fsPath: file, prefetchTarget: false },
		{ kind: 'bsl-file', fsPath: 'relative', prefetchTarget: false }, { kind: 'bsl-file', fsPath: file }];
	const tasks = invalid.map(bslInput => ({ ...assignment, bslInput }) as ExecuteTarget);
	tasks.push({ ...assignment, prefetched: { target: { ok: true, value: snapshot } } });
	for (const task of tasks) {
		const pool = open(t, 1, bslEntry);
		await pool.start();
		await assert.rejects(pool.execute(task, never, () => never, unexpectedSource), { code: 'workerFailed', message: /план/ });
		const probe = new Int32Array(assignment.probe);
		assert.ok(Atomics.load(probe, 2) > 0);
		assert.equal(Atomics.load(probe, 0), 0);
		await untilReady(pool);
	}
});

test('Worker receipt and decode guards reject malformed messages', { timeout: 15_000 }, async t => {
	const assignment = directTask(path.resolve('guard.bsl'));
	const cases = [
		{ body: 'answer(msg)', direct: true, sources: 0 },
		{ body: "answer(msg, { bslRead: { state: 'unused' } })", direct: false, sources: 0 },
		{ body: "answer(msg, { bslRead: { state: 'unknown' } })", direct: true, sources: 0 },
		{ body: "answer(msg, { bslRead: { state: 'read', uri: 'file:///other.bsl', version: msg.task.sourceVersion } })", direct: true, sources: 0 },
		{ body: "answer(msg, { bslRead: { state: 'read', uri: msg.task.target.uri, version: 'old' } })", direct: true, sources: 0 },
		{ body: 'request(msg, 1, { bytes: new Uint8Array(4) })', direct: false, sources: 0 },
		{ body: 'request(msg, 1, { bytes: [1, 2] })', direct: true, sources: 0 },
		{ body: 'request(msg, 0, { bytes: new Uint8Array(4) })', direct: true, sources: 0 },
		{ body: "request(msg, 1, { bytes: new Uint8Array(4), uri: 'file:///other.bsl' })", direct: true, sources: 0 },
		{ body: 'request(msg, 1, { bytes: new Uint8Array(4) }); request(msg, 2, { bytes: new Uint8Array(4) });', direct: true, sources: 1 },
	];
	for (const { body, direct, sources } of cases) {
		const pool = await protocolProbe(t, body);
		let called = 0;
		await assert.rejects(pool.execute(direct ? assignment : task, never, () => never, async () => {
			++called;
			return { kind: 'decodedBslTarget', text: 'test' };
		}), { code: 'workerFailed' });
		assert.equal(called, sources);
		await pool.dispose();
	}
});

test('a request or receipt of an earlier assignment cannot affect its replacement task', { timeout: 15_000 }, async t => {
	const pool = await protocolProbe(t, `
		if (previous) {
			request(previous, 1, { bytes: new Uint8Array(4) });
			answer(previous, { bslRead: { state: 'invalid' } });
		}
		answer(msg, { bslRead: { state: 'unused' } });
		previous = msg;
	`);
	const first = await pool.execute(directTask(path.resolve('first.bsl')), never, () => never, unexpectedSource);
	const next = await pool.execute(directTask(path.resolve('next.bsl')), never, () => never, unexpectedSource);
	assert.deepEqual(first.bslRead, { state: 'unused' });
	assert.deepEqual(next.bslRead, { state: 'unused' });
});

test('a receipt cannot contradict the completed fallback response', { timeout: 15_000 }, async t => {
	const input = directTask(path.resolve('fallback.bsl'));
	const request = 'request(msg, 1, { bytes: new Uint8Array(4) });';
	for (const success of [true, false]) {
		const pool = await protocolProbe(t, request, `
			const { uri } = assignment.task.target;
			const version = assignment.task.sourceVersion;
			const bslRead = msg.ok ? { state: 'failed', uri, version, code: 'sourceReadFailed' } : { state: 'read', uri, version };
			answer(assignment, { bslRead });
		`);
		await assert.rejects(pool.execute(input, never, () => never, async () => {
			if (!success) { throw new Error('test fallback rejected'); }
			return { kind: 'decodedBslTarget', text: 'test' };
		}), { code: 'workerFailed', message: /подтверждение чтения BSL/ });
		await pool.dispose();
	}
});

test('Task 104: real Compute worker, independent user scripts and packed Az dictionaries', { timeout: 30_000 }, async t => {
	const pool = open(t, 1);
	await pool.start();
	const folder = await tempDir(t);
	const ids = ['procedure-name-action','variable-parameter-naming'] as const;
	const definitions: import('../../features/codeStyle/contracts/rule').RuleDefinition[] = [];
	const bindings: ExecuteTarget['rules'][number][] = [];
	// Derive script path from the worker distribution. The same test runs against an extracted VSIX.
	const rulesRoot = path.resolve(path.dirname(workerEntry),'../../user-rules');
	for (const id of ids) {
		const script = path.join(folder,id+'.js');
		await fs.copyFile(path.join(rulesRoot,id+'.js'),script);
		const definition = exportedRule(require(script)).rule;
		definitions.push(definition);
		bindings.push({ ...ref,id,path:script,fingerprint:fingerprint(script),
			settings:{...settings,options:Object.fromEntries(Object.entries(definition.options??{}).map(([key,o])=>[key,o.default]))} });
	}
	const readUri = pathToFileURL(path.join(folder,'CommonModules','Test','Ext','Module.bsl')).href;
	const text = '#Region Private\nProcedure ЗагрузкаОстатков()\nПерем суммаДокумента;\nEndProcedure\n#EndRegion';
	const assignment: ExecuteTarget = {
		...task, targetUri:readUri, target:{...task.target,uri:readUri,sourceRoot:folder},
		prefetched:{},rules:bindings,
	};
	for (const selected of [bindings.slice(0,1),bindings.slice(1),bindings]) {
		let reads=0;
		const result=await pool.execute({...assignment,rules:selected},never,()=>never,async (_,request)=>{
			assert.equal(request.kind,'readTarget');
			reads++;
			return {...snapshot,uri:readUri,text};
		});
		completed(result,selected.map(()=>['target']));
		assert.equal(reads,1);
		assert.deepEqual(result.pairs.map(p=>[p.ruleId,p.issues.length]),selected.map(b=>[b.id,1]));
		for(const pair of result.pairs) {
			assert.equal(pair.issues[0].location.range.start.line,pair.ruleId===ids[0]?1:2);
		}
	}
	const [variable] = (await pool.execute({...assignment,rules:[{...bindings[1],settings:{...bindings[1].settings,
		options:{...bindings[1].settings.options,checkInitialCapital:false}}}]},never,()=>never,
		async ()=>({...snapshot,uri:readUri,text}))).pairs;
	assert.equal(variable.status,'completed',variable.error?.message ?? 'variable rule');
	assert.deepEqual(variable.issues,[]);
	const hostResult = await runTarget(assignment,bindings, binding => definitions.find(d=>d.id===binding.id)!,never,()=>never,unexpectedSource);
	assert.deepEqual(hostResult.map(p=>[p.status,p.usedInputs]),[['skipped',[]],['skipped',[]]]);
});

test('Task 104: public naming API empty requests, strict arguments and shared filtered facts in Compute', { timeout: 30_000 }, async t => {
	const pool=open(t,1);
	await pool.start();
	const folder=await tempDir(t);
	const create=async (id:string, body:string, requires = ['bsl.bodies', 'bsl.variables', 'analyzeWords']) => {
		const script=path.join(folder,id+'.cjs');
		await fs.writeFile(script,
			`const assert=require('node:assert/strict'); module.exports={...require(${JSON.stringify(fixture)}), id:'${id}',
			requires:${JSON.stringify(requires)}, async check(ctx){${body}; return [];}};`);
		return {...ref,id,path:script,fingerprint:fingerprint(script)};
	};
	const empty=await create('naming-empty',`
		for (const filter of [{kinds:[]},{regions:[]}]) {
			assert.deepEqual(await ctx.bsl.bodies({filter,include:{naming:true}}),
				{status:'ready',uri:ctx.target.uri,sourceVersion:ctx.sourceVersion,records:[],namingStatus:{status:'ready'}});
		}
		assert.deepEqual(await ctx.bsl.variables({names:false,rhs:false}),
			{status:'ready',declarations:[],assignments:[]});
		assert.deepEqual(await ctx.analyzeWords([]),{status:'ready',records:[]});`);
	completed(await pool.execute({...task,rules:[empty]},never,()=>never,unexpectedSource),[[]]);
	for(const [index,body] of [
		"await ctx.bsl.variables({section:'variables'})",
		"await ctx.bsl.variables({names:true,rhs:1})",
		"await ctx.bsl.bodies({filter:{regions:['bad']}})",
		"await ctx.bsl.bodies({filter:{kinds:[,]}})",
		"await ctx.bsl.bodies({include:{naming:true,extra:true}})",
		"await ctx.analyzeWords([,])",
		"await ctx.analyzeWords([42])",
	].entries()){
		const invalid=await create('naming-invalid-'+index,body);
		const [pair]=(await pool.execute({...task,rules:[invalid]},never,()=>never,unexpectedSource)).pairs;
		assert.equal(pair.status,'error');
		assert.equal(pair.error?.code,'ruleCheckFailed');
		assert.deepEqual(pair.usedInputs,[]);
	}
	const filtered=await create('naming-filtered',`
		const a=await ctx.bsl.bodies({filter:{regions:['private']},include:{naming:true}});
		const b=await ctx.bsl.bodies({filter:{kinds:['procedure','procedure'],exported:false},include:{naming:true}});
		assert.equal(a.status,'ready'); assert.equal(a.records.length,1);
		assert.strictEqual(a.records[0],b.records[0]); assert.ok(Object.isFrozen(a.records)); assert.ok(Object.isFrozen(a.records[0]));
		assert.equal(a.records[0].naming.firstWord,'Загрузка');
		const v=await ctx.bsl.variables();
		const onlyNames=await ctx.bsl.variables({rhs:false});
		const onlyRhs=await ctx.bsl.variables({names:false});
		assert.ok(v.assignments.length); assert.equal(onlyNames.assignments[0].rhsForm,undefined);
		assert.equal(onlyNames.assignments[0].nameWords,undefined); assert.deepEqual(onlyRhs.declarations,[]);
		assert.deepEqual(v.assignments[0].rhsForm,{kind:'constructor',name:'Массив'});
		assert.strictEqual((await ctx.bsl.variables({names:true,rhs:true})).assignments,v.assignments);
		const words=await ctx.analyzeWords(['Загрузка','загрузка','English']);
		assert.equal(words.records[0].partsOfSpeech[0],'NOUN');
		assert.equal(words.records[1].word,'загрузка'); assert.equal(words.records[2].status,'unknown');
	`);
	const neighbor=await create('naming-consumer',`
		const result=await ctx.bsl.tokens({filter:{kinds:['comment']}});
		assert.equal(result.status,'ready');`, ['bsl.tokens']);
	const text='#Region Private\nProcedure ЗагрузкаОстатков()\nПерем Выборка;\nВыборка = Новый Массив;\nEndProcedure\n#EndRegion';
	let reads=0;
	const result=await pool.execute({...task,rules:[filtered,neighbor]},never,()=>never,async (_,req)=>{
		assert.equal(req.kind,'readTarget'); reads++; return {...snapshot,text};
	});
	completed(result,[['target'],['target']]);
	assert.equal(reads,1);
});


test('#148: selected neutral path assignments and context reuse existing module syntax', () => {
	const text=[
		'&AtClientAtServerNoContext','Procedure Process(TheForm)',
		'  Els = TheForm.Items;',
		'  P = Els.TitleInput;',
		'  If P.Visible = False Then',
		'    P.Visible = Filled(TheForm.Object.Contract);',
		'  EndIf;',
		'  // P.Visible = False;',
		'  S = "Items.Visible = True";',
		'  Other(Els);',
		'  Els = New Structure;',
		'EndProcedure',
		'&AtClientAtServerNoContext','Procedure Other(Val E)',
		'  E.TitleInput.Enabled = True;',
		'EndProcedure',
	].join('\n');
	const result=analyzeBsl({text,uri,version:'module-v'},never);
	assert.equal(result.status,'ready');
	const model=result.model, check=()=>{}, layout=buildStatementLayout(model,check);
	const index=createPathAssignments(model,layout,check);
	const select=normalizeBslFlowSelection({section:'pathAssignments',filter:{memberNames:['VISIBLE','enabled']}});
	assert.equal(select.section,'pathAssignments');
	const noContext=()=>assert.fail('context must not be built');
	const records=index.select(select,noContext);
	assert.equal(records.uri,uri);assert.equal(records.sourceVersion,'module-v');assert.ok(records.complete);
	assert.deepEqual(records.records.map(r=>[r.target,r.location.range]),[
		[['P','Visible'],{start:{line:5,character:4},end:{line:5,character:13}}],
		[['E','TitleInput','Enabled'],{start:{line:14,character:2},end:{line:14,character:22}}],
	]);
	const requested=normalizeBslFlowSelection({section:'pathAssignments',filter:{memberNames:['visible','enabled']},
		include:{context:true,prefixMembers:['Object']}});
	assert.equal(requested.section,'pathAssignments');
	const caller=createCallScopeIndex(model,check), facts=callFacts(result,check,caller);
	const detail=index.select(requested,()=>index.context(caller,facts,buildVariableScopes(model,check),['Object']));
	assert.ok(detail.context?.complete);
	assert.deepEqual(detail.context.bareAssignments.map(r=>[r.target,r.value]),[
		[['Els'],['TheForm','Items']],[['P'],['Els','TitleInput']],[['S'],undefined],[['Els'],undefined],
	]);
	assert.deepEqual(detail.context.uses.map(r=>r.path),[['TheForm','Object','Contract']]);
	const other=detail.context.methods.find(m=>m.name==='Other');assert.ok(other);
	assert.deepEqual(detail.context.calls.filter(c=>c.calleeKey===other.key).map(c=>c.arguments[0]),
		[{index:0,path:['Els'],byValue:true}]);
	assert.equal(index.select({section:'pathAssignments',filter:{memberNames:['Nothing']},include:{context:true}},noContext).records.length,0);
	assert.throws(()=>normalizeBslFlowSelection({section:'pathAssignments',include:{prefixMembers:['Object']}}),/отбор/);
});

test('#148: form state rule in actual Compute, selected form model only after BSL candidate', {timeout:30_000}, async t=>{
	const pool=open(t,1);await pool.start();
	const file=path.resolve(__dirname,'../../../user-rules/form-element-state-management.js');
	const {rule}=exportedRule(require(file));
	assert.equal(rule.minPlatformToolsVersion,'0.9.40-rev25');
	assert.deepEqual(rule.sourceKinds,['form']);
	assert.deepEqual(prepareRuleSelection({mode:'full',projectRoot:task.project.root},[rule])(task.target),[]);
	const formUri=pathToFileURL(path.resolve('Данные теста','Form.xml')).href;
	const target={...task.target,uri:formUri,sourceKind:'form' as const,name:'Card',form:{descriptorUri:formUri,moduleUri:uri,own:true}};
	const ref148={...ref,id:rule.id,path:file,fingerprint:fingerprint(file)};
	const root={name:'Object',main:true,type:{types:['cfg:DocumentObject.Order']}};
	const list={name:'List',type:{types:['cfg:DynamicList']}};
	const fixture={attributes:[root,list],items:[{name:'TitleInput',type:'InputField'},{name:'Lines',type:'Table',
		items:[{name:'ColumnX',type:'InputField'}]}],parameters:[],commands:[],events:[]};
	const proc=(name:string,body:string,params='',directive='&AtClient')=>directive+'\nProcedure '+name+'('+params+')\n'+body+'\nEndProcedure\n';
	const outside=proc('Click','Items.TitleInput.Visible=True;\nItems.Lines.Enabled=False;\nItems.ColumnX.Visible=False;');
	const center=proc('УправлениеФормой','E=F.Items;\nO=F.Object;\nE.TitleInput.Visible=Filled(O.Contract);\nHelper(E);','F','&AtClientAtServerNoContext');
	const helper=proc('Helper','E.Lines.Enabled=False;','Val E','&AtClientAtServerNoContext');
	const cases=[
		{label:'no candidate',text:proc('Click','#If Client Then\nIf Items.TitleInput.Visible=True Then\n EndIf;\n#EndIf;'),locations:[],reads:0},
		{label:'field and table, not column',text:outside,locations:['Items.TitleInput.Visible','Items.Lines.Enabled'],reads:1},
		{label:'valid center and helper',text:center+helper,locations:[],reads:1},
		{label:'both centers, export and whole form',text:[
			'&НаКлиентеНаСервереБезКонтекста','Процедура УправлениеФормой(Форма) Экспорт',
			'Объект=Форма.Объект;','Элементы=Форма.Элементы;',
			'Элементы.TitleInput.Видимость=Объект.Flag И Форма.Flag;',
			'Helper(Форма);','КонецПроцедуры;',
		].join('\n')+'\n'+proc('Helper','F.Items.Lines.Enabled=True;','Val F','&AtClientAtServerNoContext')+
			proc('УправлениеФормойНаСервере','Items.TitleInput.ReadOnly=True;','','&AtServer'),locations:[],reads:1},
		{label:'helper event bypass',text:center+helper,events:[{name:'OnOpen',handler:'Helper'}],locations:['E.Lines.Enabled'],reads:1},
		{label:'unknown local graph',text:proc('УправлениеФормой','#If Client Then\nHelper();\n#EndIf;','F','&AtClient')+
			proc('Helper','Items.Lines.Visible=True;'),locations:[],reads:1,unchecked:true},
		{label:'bypass',text:center+helper+proc('Click','Helper(Items);'),locations:['Helper'],reads:1},
		{label:'missing aliases and nested access',text:proc('УправлениеФормой','F.Items.TitleInput.Visible=Filled(F.Object.Contract);','F','&AtClientAtServerNoContext'),
			locations:['F.Items.TitleInput.Visible','F.Object.Contract'],reads:1},
		{label:'server context',text:proc('УправлениеФормойНаСервере','Items.TitleInput.Visible=True;','','&AtServer'),locations:[],reads:1},
		{label:'shadowed name',text:proc('Click','Items=New Structure;\nItems.TitleInput.Visible=True;'),locations:[],reads:1},
		{label:'element alias',text:proc('Click','E=Items.TitleInput;\nE.ReadOnly=True;'),locations:['E.ReadOnly'],reads:1},
		{label:'reassigned alias',text:proc('Click','E=Items.TitleInput;\nE=New Structure;\nE.ReadOnly=True;'),locations:[],reads:1},
		{label:'escaped alias',text:proc('Click','E=Items.TitleInput;\nUnknownCall(E);\nE.ReadOnly=True;'),locations:[],reads:1},
		{label:'unknown item type',text:proc('Click','Items.TitleInput.Visible=True;'),items:[{name:'TitleInput'}],locations:[],reads:1,unchecked:true},
		{label:'ordinary rootless form',text:outside,attributes:[{name:'Title',type:{types:['xs:string']}}],locations:['Items.TitleInput.Visible','Items.Lines.Enabled'],reads:1},
		{label:'list form',text:outside,attributes:[{...list,main:true}],locations:[],reads:1,skipped:true},
		{label:'unconfirmed main',text:outside,attributes:[list],locations:[],reads:1,unchecked:true},
		{label:'choice role without list type',text:outside,owner:true,choice:true,locations:[],reads:1,skipped:true},
		{label:'non-default ordinary card',text:outside,owner:true,locations:['Items.TitleInput.Visible','Items.Lines.Enabled'],reads:1},
	];
	const owner={sourceKey:target.sourceKey,targetKey:'owner',kind:'Document',name:'Order',fullName:'Document.Order',
		displayName:'Order',uri:pathToFileURL(path.resolve('Order.xml')).href};
	for (const c of cases) {
		let formReads=0,relatedReads=0,ownerReads=0;
		const result=await pool.execute({...task,target:c.owner?{...target,form:{...target.form,ownerFullName:owner.fullName}}:target,targetUri:formUri,rules:[ref148]},
			never,()=>never,async (_id,request)=>{
				switch(request.kind) {
					case 'resolveLocations':return request.uris.map(u=>[u,u] as [string,string]);
					case 'readRelated':relatedReads++;assert.equal(request.uri,uri);return {uri,version:'module-v',text:c.text};
					case 'readFormParts':formReads++;return selectFormParts(createFormModel({...fixture,attributes:c.attributes??fixture.attributes,items:c.items??fixture.items,events:c.events??fixture.events},true),request.selection,()=>{});
					case 'readMetadataOwner':ownerReads++;assert.ok(c.owner);return {status:'ready',object:owner,complete:true};
					case 'readMetadataProperties':assert.ok(c.owner);return {status:'ready',object:owner,complete:true,properties:{
						kind:'Document',internalName:'Order',document:{defaultListForm:'',defaultChoiceForm:c.choice?'Document.Order.Form.Card':'',auxiliaryListForm:'',auxiliaryChoiceForm:''}}};
					default:throw Error('unexpected '+request.kind);
				}
			});
		const [pair]=result.pairs;assert.equal(pair.ruleId,rule.id,c.label);
		assert.equal(pair.status,c.skipped?'skipped':'completed',c.label+': '+JSON.stringify(pair.error));
		assert.equal(formReads,c.reads,c.label);assert.equal(relatedReads,1,c.label);assert.equal(ownerReads,c.owner?1:0,c.label);
		assert.deepEqual(pair.usedRelatedUris,[uri],c.label);
		const lines=c.text.split('\n');
		assert.deepEqual(pair.issues.map(i=>{
			assert.equal(i.location.uri,uri,c.label);
			const r=i.location.range;return lines[r.start.line].slice(r.start.character,r.end.character);
		}),c.locations,c.label);
		if (c.unchecked) { assert.ok(pair.unchecked?.length,c.label); } else { assert.equal(pair.unchecked?.length??0,0,c.label); }
	}
});
