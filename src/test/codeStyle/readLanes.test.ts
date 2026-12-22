import * as assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'node:test';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import type { MdSparrowRuntime } from '../../features/metadata/mdSparrowBootstrap';
import { RESIDENT_TIMING } from '../../features/metadata/mdSparrowResident';
import { LocalCancellation } from '../../features/codeStyle/cache/hostCache';
import { DataReads } from '../../features/codeStyle/sources/metadata/dataReads';
import { ReadLanes } from '../../features/codeStyle/sources/metadata/readLanes';

// Only the OS child is controlled. Production queue, resident protocol,
// crash retries, jarIdentity and stop/idle are all exercised unchanged.
class Child extends EventEmitter {
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	readonly stdin = new PassThrough();
	readonly commands: { id: number; args: string[] }[] = [];
	readonly cancelledIds: number[] = [];
	killed = false;
	shutdown = false;
	closed = false;
	constructor(readonly pid: number) {
		super();
		this.stdin.on('data', data => {
			const row = JSON.parse(String(data));
			if (row.args) { this.commands.push(row); }
			if (row.cancel) { this.cancelledIds.push(row.id); }
			if (row.shutdown) { this.shutdown = true; }
		});
	}
	kill() { this.killed = true; return true; }
	ready() { this.stdout.write('{"ready":true,"protocol":1}\n'); }
	answer(code = 0, closing = false) {
		const row = this.commands.at(-1)!;
		this.stdout.write(JSON.stringify({ id: row.id, exitCode: code, stdout: row.args[2], closing }) + '\n');
	}
	close(code = 0) {
		if (!this.closed) { this.closed = true; this.emit('close', code, null); }
	}
}

function turn() { return new Promise<void>(resolve => setImmediate(resolve)); }
async function until(check: () => unknown) {
	const deadline = Date.now() + 4000;
	while (!check()) { if (Date.now() >= deadline) { assert.fail('Expected child event'); } await turn(); }
}

async function fixture(limit = 4, prepare = () : Promise<void> | undefined => undefined) {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'code-style-read-lanes-'));
	const jar = path.join(dir, 'fixture.jar');
	await fs.writeFile(jar, 'jar');
	const runtime = { java: 'fixture-java', jarPath: jar, javaVersion: 25, releaseTag: 'fixture' };
	const children: Child[] = [], errors: string[] = [], warnings: string[] = [];
	let peak = 0, fallback = 0, broken = false;
	function spawn() {
		if (broken) { throw new Error('fixture spawn failed'); }
		const child = new Child(100 + children.length);
		children.push(child);
		peak = Math.max(peak, children.filter(c => !c.closed).length);
		return child;
	}
	const sub = mock.method(require('node:child_process'), 'spawn', spawn);
	const lanes = new ReadLanes({
		launch: () => ({ command: runtime.java, args: [] }),
		runOnce: async (_, req, observe) => {
			fallback++;
			const child = spawn();
			observe(child as unknown as ChildProcess);
			await new Promise(resolve => child.once('close', resolve));
			return { exitCode: 0, stdout: req.args[2], stderr: '' };
		},
		retryable: () => true, log: { error: msg => errors.push(msg), warn: msg => warnings.push(msg), info() {}, debug() {}, trace() {} },
	}, prepare, limit);
	const read = (label: string, rt: MdSparrowRuntime = runtime, source?: LocalCancellation) =>
		lanes.run(rt, { args: ['read-json', '--params', label], token: source?.token });
	return { children, lanes, read, runtime, errors, warnings, get peak() { return peak; }, get fallback() { return fallback; },
		failSpawn() { broken = true; },
		async clean() {
			lanes.closeAdmission('now');
			for (const child of children) { child.close(); }
			await lanes.stopAll('now'); sub.mock.restore();
			await fs.rm(dir, { recursive: true, force: true });
		} };
}

async function holdReads(f: Awaited<ReturnType<typeof fixture>>, labels: string[], runtime: MdSparrowRuntime = f.runtime) {
	const runs = labels.map(label => f.read(label, runtime));
	await until(() => f.children.length === labels.length);
	for (const child of f.children) { child.ready(); }
	await until(() => f.children.every(child => child.commands.length));
	const children = labels.map(label => f.children.find(child => child.commands[0].args[2] === label)!);
	return { runs, children };
}

suite('Code Style: Data read lanes #95', () => {
	test('A1/A2: reserves before preparation, FIFO completion, warm MRU even after a failed read', async () => {
		let preparations = 0, release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		const f = await fixture(4, () => { preparations++; return gate; });
		try {
			assert.equal(f.children.length, 0);
			const jobs = ['a','b','c','d','e','f'].map(k => f.read(k));
			assert.equal(preparations, 4); assert.equal(f.children.length, 0);
			release();
			await until(() => f.children.length === 4);
			for (const c of f.children) { c.ready(); }
			await until(() => f.children.every(c => c.commands.length));
			const by = (key: string) => f.children.find(c => c.commands[0].args[2] === key)!;
			by('c').answer(); assert.equal((await jobs[2]).stdout, 'c');
			await until(() => by('c').commands.length === 2); assert.equal(by('c').commands[1].args[2], 'e');
			by('d').answer(); await until(() => by('d').commands.length === 2);
			assert.equal(by('d').commands[1].args[2], 'f');
			for (const key of ['a','c','d','b']) { by(key).answer(key === 'b' ? 2 : 0); await turn(); }
			await Promise.all(jobs);
			for (const key of ['g','h']) {
				const run = f.read(key); await until(() => by('b').commands.at(-1)?.args[2] === key);
				by('b').answer(); assert.equal((await run).stdout, key);
			}
			assert.equal(f.peak, 4);
		} finally { release(); await f.clean(); }
	});

	test('A2: MRU keeps one child warm while the other three and eventually the last shut down on idle', async () => {
		const f = await fixture();
		try {
			const labels = ['one', 'two', 'three', 'four'];
			const first = f.read(labels[0]);
			await until(() => f.children.length === 1);
			const jobs = [first, ...labels.slice(1).map(label => f.read(label))];
			await until(() => f.children.length === 4);
			for (const child of f.children) { child.ready(); }
			await until(() => f.children.every(child => child.commands.length));
			const byLabel = labels.map(label => f.children.find(child => child.commands[0].args[2] === label)!);
			const older = byLabel.slice(0, 3);
			const last = byLabel[3];

			mock.timers.enable({ apis: ['setTimeout'] });
			for (const [index, child] of byLabel.entries()) {
				child.answer();
				assert.equal((await jobs[index]).stdout, labels[index]);
			}
			const readOnLast = async (label: string) => {
				const read = f.read(label);
				await until(() => last.commands.at(-1)?.args[2] === label);
				last.answer();
				assert.equal((await read).stdout, label);
				assert.equal(f.children.length, 4);
			};
			mock.timers.tick(RESIDENT_TIMING.idleMs / 2);
			await readOnLast('keep-last-busy');
			mock.timers.tick(RESIDENT_TIMING.idleMs / 2);
			assert.ok(older.every(child => child.shutdown));
			assert.equal(last.shutdown, false);
			await readOnLast('older-lanes-closing');
			for (const child of older) { child.close(); }

			mock.timers.tick(RESIDENT_TIMING.idleMs);
			assert.ok(last.shutdown);
			last.close();
			const r = f.read('after-idle');
			await until(() => f.children.length === 5);
			const replacement = f.children[4];
			replacement.ready();
			await until(() => replacement.commands.length);
			replacement.answer();
			assert.equal((await r).stdout, 'after-idle');
			assert.equal(f.children.filter(child => !child.closed).length, 1);
		} finally { mock.timers.reset(); await f.clean(); }
	});

	test('A2: closing reply frees the FIFO head to use the next healthy child before close', async () => {
		const f = await fixture(2);
		try {
			const { runs: [first, second], children: [closing, healthy] } = await holdReads(f, ['first', 'second']);
			const third = f.read('third');
			await turn();
			assert.deepEqual(f.children.map(child => child.commands.length), [1, 1]);

			closing.answer(2, true);
			assert.equal((await first).exitCode, 2);
			assert.ok(f.warnings.includes(`резидент md-sparrow завершается после сбоя, pid ${closing.pid}`));
			healthy.answer();
			assert.equal((await second).stdout, 'second');
			await until(() => healthy.commands.length === 2);
			assert.equal(healthy.commands[1].args[2], 'third');
			assert.equal(closing.commands.length, 1);
			assert.equal(closing.closed, false);
			assert.equal(f.children.length, 2);
			assert.equal(f.peak, 2);
			healthy.answer();
			assert.equal((await third).stdout, 'third');
			closing.close();
		} finally { await f.clean(); }
	});

	test('A2: a child cancelled before ready does not take a read from a warm child', async () => {
		const f = await fixture(2), source = new LocalCancellation();
		try {
			const first = f.read('first');
			await until(() => f.children.length === 1);
			const warm = f.children[0];
			warm.ready(); await until(() => warm.commands.length === 1);

			const cancelled = f.read('cancel-before-ready', undefined, source);
			await until(() => f.children.length === 2);
			const starting = f.children[1];
			warm.answer(); await first;
			source.cancel();
			assert.equal((await cancelled).exitCode, 130);
			assert.equal(starting.commands.length, 0);

			const answerWarm = async () => {
				await until(() => warm.commands.at(-1)?.args[2] === 'next');
				warm.answer();
			};
			const [next] = await Promise.all([f.read('next'), answerWarm()]);
			assert.equal(next.stdout, 'next');
			assert.equal(starting.commands.length, 0);
		} finally { source.dispose(); await f.clean(); }
	});

	test('A5: a queued read wakes at ready during drain without starting a new child', async () => {
		const f = await fixture(1), source = new LocalCancellation();
		try {
			const cancelled = f.read('cancel-before-ready', undefined, source);
			await until(() => f.children.length === 1);
			const child = f.children[0];
			source.cancel(); assert.equal((await cancelled).exitCode, 130);

			const queued = f.read('queued');
			f.lanes.closeAdmission('drain');
			child.ready();
			const answer = async () => {
				await until(() => child.commands.length === 1);
				child.answer();
			};
			const [result] = await Promise.all([queued, answer()]);
			assert.equal(result.stdout, 'queued');
			assert.equal(f.children.length, 1);
		} finally { source.dispose(); await f.clean(); }
	});

	test('A2: a warm child that acknowledges active cancellation becomes MRU', async () => {
		const f = await fixture(2), source = new LocalCancellation();
		try {
			const { runs: [first, second], children: [older, newest] } = await holdReads(f, ['first', 'second']);
			older.answer(); await first;
			newest.answer(); await second;

			const cancelled = f.read('cancelled', undefined, source);
			await until(() => newest.commands.length === 2);
			const stillWorking = f.read('still-working');
			await until(() => older.commands.length === 2);
			older.answer(); assert.equal((await stillWorking).stdout, 'still-working');

			source.cancel();
			assert.deepEqual(newest.cancelledIds, [newest.commands[1].id]);
			newest.answer(130);
			assert.equal((await cancelled).exitCode, 130);
			const next = f.read('next');
			await until(() => newest.commands.length === 3);
			assert.equal(newest.commands[2].args[2], 'next');
			assert.equal(older.commands.length, 2);
			newest.answer();
			assert.equal((await next).stdout, 'next');
			assert.equal(f.children.length, 2);
		} finally { source.dispose(); await f.clean(); }
	});

	test('A3: shared cached load survives one cancellation; stale answer never enters current cache', async () => {
		const f = await fixture(), reads = new DataReads(async () => assert.fail('Unexpected Host request'));
		const consumer = new LocalCancellation(), other = new LocalCancellation();
		const file = path.join(path.dirname(f.runtime.jarPath), 'Catalog.xml');
		const root = path.dirname(file), params = { op: 'cf-md-object-get', objectXml: file } as const;
		const request = (caller: LocalCancellation) => {
			const facts = reads.files([file]);
			const env = { runtime: f.runtime, stamp: 1, support: true, current: facts.current };
			return reads.cached(['object', file], [facts.stamp], [], caller.token, facts.current,
				token => reads.read(env, root, params, token), answer => answer.exitCode === 0);
		};
		try {
			const one = assert.rejects(request(consumer), { code: 'cancelled' }), two = request(other);
			await until(() => f.children.length === 1);
			const c = f.children[0]; c.ready(); await until(() => c.commands.length === 1);
			const paramsFile = c.commands[0].args[2]; assert.deepEqual(JSON.parse(await fs.readFile(paramsFile,'utf8')), params);
			consumer.cancel(); await one; c.answer();
			assert.equal((await two).stdout, paramsFile);
			await assert.rejects(fs.stat(paramsFile), { code: 'ENOENT' });
			assert.equal((await request(other)).stdout, paramsFile); assert.equal(c.commands.length, 1);
			reads.fileChanged(file, false);
			const old = assert.rejects(request(other), { code: 'staleSource' });
			await until(() => c.commands.length === 2); reads.fileChanged(file, false); c.answer(); await old;
			const fresh = request(other); await until(() => c.commands.length === 3); c.answer();
			assert.equal((await fresh).stdout, c.commands[2].args[2]); assert.equal(f.peak, 1);
		} finally {
			for (const c of f.children) { c.close(); }
			await reads.stop('now'); reads.dispose(); consumer.dispose(); other.dispose(); await f.clean();
		}
	});

	test('A5: cancellation before spawn or during detached close never starts delayed work', async () => {
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		const f = await fixture(1, () => gate), early = new LocalCancellation(), late = new LocalCancellation();
		try {
			const before = assert.rejects(f.read('before', undefined, early), { code: 'cancelled' });
			early.cancel(); release(); await before; assert.equal(f.children.length, 0);
			const during = assert.rejects(f.read('during', undefined, late), { code: 'cancelled' });
			await until(() => f.children.length === 1); const c = f.children[0];
			c.stdout.write('unsupported\n'); await until(() => c.killed);
			late.cancel(); await during;
			f.lanes.closeAdmission('now');
			let stopped = false; const stopping = f.lanes.stopAll('now').then(() => { stopped = true; });
			await turn(); assert.equal(stopped, false); assert.equal(f.fallback, 0);
			c.close(); await stopping; assert.equal(f.fallback, 0);
		} finally { release(); early.dispose(); late.dispose(); await f.clean(); }
	});

	test('A4: unsupported waits for actual close; one fallback; three independent children stay alive', async () => {
		const f = await fixture();
		try {
			const runs = ['a','b','c','d'].map(k => f.read(k));
			await until(() => f.children.length === 4);
			for (const c of f.children.slice(0, 3)) { c.ready(); }
			const rejectedServe = f.children[3];
			rejectedServe.stdout.write('unsupported\n');
			await until(() => rejectedServe.killed); await turn();
			assert.equal(f.fallback, 0);
			rejectedServe.close(1); await until(() => f.fallback === 1);
			f.children[4].close();
			for (const c of f.children.slice(0, 3)) { c.answer(); }
			assert.deepEqual((await Promise.all(runs)).map(r => r.stdout), ['a','b','c','d']); assert.equal(f.peak, 4);
		} finally { await f.clean(); }
	});

	test('A4: same path/new size waits before replacement without a false error; real failures logged', async () => {
		const f = await fixture();
		try {
			const { runs: [first, ...held], children: [a, ...busy] } = await holdReads(f, ['first', 'a', 'b', 'c']);
			a.answer(); await first;
			await fs.appendFile(f.runtime.jarPath, 'more bytes');
			const newer = f.read('new');
			await until(() => a.shutdown);
			await turn();
			assert.equal(f.children.length, 4);
			assert.ok(busy.every(child => !child.shutdown && child.commands.length === 1));
			a.close(); await until(() => f.children.length === 5); const b = f.children[4];
			b.ready(); await until(() => b.commands.length); b.answer();
			assert.equal((await newer).stdout, 'new');
			assert.equal(b.commands.length, 1); assert.equal(f.errors.length, 0);
			b.close(); f.failSpawn();
			await assert.rejects(f.read('failure'), /fixture spawn failed/);
			assert.ok(f.errors.some(e => e.includes('fixture spawn failed')));
			for (const child of busy) { child.answer(); }
			assert.deepEqual((await Promise.all(held)).map(result => result.stdout), ['a', 'b', 'c']);
			assert.equal(f.peak, 4);
		} finally { await f.clean(); }
	});

	test('A4: auto/explicit Java with identical paths rebinds, and missing identity retires before fallback', async () => {
		const f = await fixture();
		try {
			const automatic = { ...f.runtime, autoJava: true };
			const { runs: [first, ...held], children: [a, ...busy] } = await holdReads(f, ['initial', 'a', 'b', 'c'], automatic);
			a.answer(); await first;

			const switched = f.read('explicit', { ...f.runtime, autoJava: false });
			await until(() => a.shutdown);
			await turn();
			assert.equal(f.children.length, 4);
			a.close(); await until(() => f.children.length === 5); const b = f.children[4];
			b.ready(); await until(() => b.commands.length); b.answer(); assert.equal((await switched).stdout, 'explicit');

			await fs.unlink(f.runtime.jarPath);
			const missing = f.read('missing');
			await until(() => b.shutdown);
			await turn();
			assert.equal(f.fallback, 0);
			assert.equal(f.children.length, 5);
			assert.ok(busy.every(child => !child.shutdown && child.commands.length === 1));
			b.close(); await until(() => f.fallback === 1); f.children[5].close();
			assert.equal((await missing).stdout, 'missing');
			for (const child of busy) { child.answer(); }
			assert.deepEqual((await Promise.all(held)).map(result => result.stdout), ['a', 'b', 'c']);
			assert.equal(f.peak, 4);
		} finally { await f.clean(); }
	});

	test('A4: two post-ready crashes use exactly two sends, with no extra outer retry', async () => {
		const f = await fixture();
		try {
			const job = f.read('bad');
			for (let i = 0; i < 2; i++) {
				await until(() => f.children.length === i + 1);
				const c = f.children[i]; c.ready(); await until(() => c.commands.length);
				assert.equal(c.commands.length, 1); c.close(2);
			}
			assert.notEqual((await job).exitCode, 0); assert.equal(f.fallback, 0); assert.equal(f.children.length, 2);
		} finally { await f.clean(); }
	});

	test('A5: cancel before assignment; drain admits no new request and completes previously queued warm reads', async () => {
		const f = await fixture(1), source = new LocalCancellation();
		try {
			const a = f.read('a'); await until(() => f.children.length === 1);
			const child = f.children[0]; child.ready(); await until(() => child.commands.length);
			const cancelled = assert.rejects(f.read('cancelled', undefined, source), { code: 'cancelled' });
			const incompatible = assert.rejects(f.read('other', { ...f.runtime, autoJava: true }), { code: 'staleSource' });
			const b = f.read('b'); source.cancel(); await cancelled;
			f.lanes.closeAdmission('drain'); assert.throws(() => f.read('too-late'), { code: 'staleSource' });
			child.answer(); await a; await incompatible; await until(() => child.commands.length === 2);
			assert.equal(child.commands[1].args[2], 'b'); child.answer(); await b;
			assert.equal(f.children.length, 1);
		} finally { source.dispose(); await f.clean(); }
	});
});
