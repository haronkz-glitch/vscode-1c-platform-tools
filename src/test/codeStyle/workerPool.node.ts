import { strict as assert } from 'node:assert';
import { AsyncLocalStorage } from 'node:async_hooks';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import type { CancellationToken } from 'vscode';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import type { ExecuteTarget, SourceValue, WorkerPair } from '../../features/codeStyle/workers/workerProtocol';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';

const workerEntry = path.resolve(__dirname, '../../codeStyle/worker.js');
const fixture = path.resolve(__dirname, '../../../src/test/fixtures/codeStyle/worker-probe.cjs');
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
			try { if (!pool.available) { return; } sub.dispose(); resolve(); }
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
function open(t: TestContext, count: number, entry = workerEntry) {
	const pool = new WorkerPool(entry, count);
	t.after(() => pool.dispose());
	return pool;
}
function valueOf(pairs: readonly WorkerPair[]): { threadId: number; start: number; end: number; total: number } {
	assert.equal(pairs[0].status, 'completed', pairs[0].error?.message ?? 'worker result');
	return JSON.parse(pairs[0].issues[0].message);
}

for (const count of [1, 4, 6]) {
	test('live worker bundle uses all ' + count + ' slots for both kinds', { timeout: 20_000 }, async t => {
		const pool = open(t, count);
		await pool.start();
		assert.equal(pool.available, count);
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
		assert.equal(pool.available, 0);
		Atomics.store(lock, 1, 1);
		Atomics.notify(lock, 1);
		const results = (await running).map(valueOf);
		assert.equal(new Set(results.map(r => r.threadId)).size, count);
		assert.ok(results.every(r => r.threadId > 0 && r.total > 0));
		assert.ok(Math.max(...results.map(r => r.start)) <= Math.min(...results.map(r => r.end)));
		const metadata = { ...task, target: { ...task.target, sourceKind: 'metadata' as const } };
		const next = valueOf(await pool.execute(metadata, never, () => never, async () => ({ ...snapshot, kind: 'metadata' })));
		assert.ok(results.some(result => result.threadId === next.threadId));
		assert.equal(pool.available, count);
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
	const dir = await tempDir(t);
	const file = path.join(dir, 'bad-result.cjs');
	await fs.writeFile(file, `const {parentPort, workerData:id}=require('node:worker_threads');
parentPort.postMessage({...id,type:'ready'});
parentPort.on('message',msg=>{parentPort.postMessage({...id,taskId:msg.taskId,type:'result',
targetKey:msg.task.target.targetKey,projectKey:msg.task.project.key,sourceKey:msg.task.target.sourceKey,pairs:[]});});`);
	const pool = open(t, 1, file);
	await pool.start();
	await assert.rejects(pool.execute(task, never, () => never, async () => snapshot), { code: 'workerFailed' });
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
	assert.equal(pool.available, 1);
	valueOf(await pool.execute(task, never, () => never, async () => snapshot));
	const lock = new Int32Array(new SharedArrayBuffer(8));
	const executing = assert.rejects(pool.execute(task, never, () => never, async () => ({
		...snapshot, dto: { kind: 'probe', internalName: 'barrier', barrier: lock.buffer },
	})), { code: 'workerUnavailable' });
	await waitForCount(lock, 1);
	await Promise.all([pool.dispose(), starting, executing]);
	assert.throws(() => pool.available, { code: 'workerUnavailable' });
});

test('a rule observes synchronous cancellation and one-shot events while its neighbor completes', { timeout: 15_000 }, async t => {
	const dir = await tempDir(t);
	const file = path.join(dir, 'cancel-probe.cjs');
	await fs.writeFile(file, `const probe = require(${JSON.stringify(fixture)});
module.exports = {apiVersion: 1, rule: {...probe.rule, id: 'cancel-probe', async check(ctx) {
	const state = new Int32Array((await ctx.read()).dto.signal);
	let notified;
	const event = new Promise(resolve => { notified = resolve; });
	const token = ctx.cancellation;
	token.onCancellationRequested(() => { Atomics.add(state, 2, 1); notified(); });
	token.onCancellationRequested(() => Atomics.add(state, 3, 1)).dispose();
	Atomics.store(state, 0, 1);
	const deadline = performance.now() + 10000;
	while (!token.isCancellationRequested && performance.now() < deadline) {}
	if (!token.isCancellationRequested) { throw new Error('Cancellation flag timed out'); }
	Atomics.store(state, 1, 1);
	await event;
	const late = new Promise(resolve => token.onCancellationRequested(() => { Atomics.add(state, 4, 1); resolve(); }));
	token.onCancellationRequested(() => Atomics.add(state, 3, 1)).dispose();
	await late;
	return [];
}}};`);
	const selected = { ...ref, path: file, fingerprint: fingerprint(file), id: 'cancel-probe' };
	const pool = open(t, 1);
	await pool.start();
	const token = cancellation();
	const state = new Int32Array(new SharedArrayBuffer(5 * Int32Array.BYTES_PER_ELEMENT));
	const work = pool.execute({ ...task, rules: [selected, ref] }, never, id => id === selected.id ? token.token : never, async () => ({
		...snapshot, dto: { kind: 'probe', internalName: 'cancel', signal: state.buffer },
	}));
	await waitForCount(state, 1);
	token.cancel();
	token.cancel();
	const [first, neighbor] = await work;
	assert.equal(first.status, 'cancelled');
	valueOf([neighbor]);
	assert.deepEqual(Array.from(state), [1, 1, 1, 0, 1]);
});
