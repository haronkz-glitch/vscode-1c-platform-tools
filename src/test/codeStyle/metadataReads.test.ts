import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mock } from 'node:test';
import { DataClient } from '../../features/codeStyle/workers/dataClient';
import { RESIDENT_TIMING } from '../../features/metadata/mdSparrowResident';
import { DataReads } from '../../features/codeStyle/sources/metadata/dataReads';
import { cachedByFiles, forgetCachedReads } from '../../features/metadata/mdSparrowCache';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { deferred, environment, token, within } from './helpers';
import { metadataReadsFixture } from './metadataReadsFixture';

suite('Code Style: #86 metadata read cache', () => {
	test('stores 10000 Code Style answers and evicts the first on entry 10001', async () => {
		const reads = new DataReads(async () => assert.fail('Unexpected Host control'));
		let misses = 0;
		const request = (key: number) => reads.cached(['answer', key], [], [], token, () => {}, async () => ++misses, () => true);
		try {
			for (let key = 1; key <= 10_000; key++) { assert.equal(await request(key), key); }
			assert.equal(await request(1), 1);
			assert.equal(await request(10_001), 10_001);
			assert.equal(await request(2), 2);
			assert.equal(await request(1), 10_002);
		} finally { reads.dispose(); }
	});

	test('shared and Code Style caches neither populate nor clear each other', async () => {
		const reads = new DataReads(async () => assert.fail('Unexpected Host control'));
		const fresh = new DataReads(async () => assert.fail('Unexpected Host control'));
		const key = ['same request'];
		let misses = 0;
		const read = async () => ++misses;
		const shared = () => cachedByFiles(JSON.stringify(key), [], [], read, () => true);
		const own = (cache = reads) => cache.cached(key, [], [], token, () => {}, read, () => true);
		forgetCachedReads();
		try {
			assert.equal(await shared(), 1);
			assert.equal(await own(), 2);
			assert.equal(await shared(), 1);
			forgetCachedReads();
			assert.equal(await own(), 2);
			assert.equal(await shared(), 3);
			assert.equal(await own(fresh), 4);
			reads.dispose();
			assert.equal(await shared(), 3);
			assert.equal(await own(fresh), 4);
		} finally { reads.dispose(); fresh.dispose(); forgetCachedReads(); }
	});

	test('#84: Data coalesces a miss and serves the next hit with the published environment', async () => {
		const fixture = await environment();
		const started = deferred<void>(), release = deferred<void>(), shared = deferred<void>();
		const controls: string[] = [];
		const reads = new DataReads(async kind => { controls.push(kind); });
		const { key } = fixture.project;
		const res = { exitCode: 0, stdout: 'Товары', stderr: '' };
		const params = { op: 'cf-md-object-get', objectXml: path.join(fixture.dir, 'Товары.xml') } as const;
		let loads = 0, attempts = 0;
		const runtime = { java: 'java', javaVersion: 25, jarPath: 'test.jar', releaseTag: 'fixture' };
		const pool = reads['pool'];
		pool.run = async (_runtime, { args }) => {
			assert.deepEqual(args.slice(0, 2), ['read-json', '--params']);
			assert.deepEqual(JSON.parse(await fs.readFile(args[2], 'utf8')), params);
			loads++;
			started.resolve();
			await release.promise;
			return res;
		};
		const request = async () => {
			const env = await reads.environment(fixture.project, token);
			const pending = reads.cached([key, 'property'], [env.stamp], [], token, env.current,
				active => reads.read(env, fixture.root, params, active), () => true);
			if (++attempts === 2) { shared.resolve(); }
			return pending;
		};
		try {
			reads.set(key, { runtime, stamp: 1, support: true, storage: fixture.root });
			const first = request();
			await within(started.promise);
			const second = request();
			await within(shared.promise);
			release.resolve();
			assert.deepEqual(await Promise.all([first, second]), [res, res]);
			assert.deepEqual(await request(), res);
			assert.equal(loads, 1);
			reads.forgetProject(key);
			reads.set(key, { runtime, stamp: 2, support: true, storage: fixture.root });
			assert.deepEqual(await request(), res);
			assert.equal(loads, 2);
			assert.deepEqual(controls, []);
		} finally {
			release.resolve();
			await reads.stop('now');
			reads.dispose();
			await fixture.cleanup();
		}
	});

	test('#84: late watch acknowledgement cannot hide a replacement watcher failure', async () => {
		const root = process.cwd(), source = path.join(root, 'configuration');
		const file = path.join(source, 'Catalogs', 'Cars', 'Ext', 'Object.xml');
		const watch = () => reads.propertyFiles('fixture', file, path.join(source, 'Configuration.xml'), source);
		const first = deferred<void>(), second = deferred<void>();
		const failure = new Error('Replacement watcher unavailable');
		const calls: string[] = [];
		const reads = new DataReads((kind, directory) => {
			assert.equal(directory, root);
			calls.push(kind);
			if (kind === 'unwatch') { return Promise.resolve(); }
			return calls.length === 1 ? first.promise : second.promise.then(() => { throw failure; });
		});
		try {
			watch();
			reads.forgetProject('fixture');
			watch();
			assert.deepEqual(calls, ['watch', 'unwatch', 'watch']);
			reads.set('fixture', { runtime: { java: 'unused', jarPath: 'test.jar', javaVersion: 25, releaseTag: 'fixture' },
				stamp: 1, support: true, storage: root });
			first.resolve();
			await first.promise;
			second.resolve();
			await assert.rejects(reads.environment({ key: 'fixture' }, token), error => error === failure);
		} finally { first.resolve(); second.resolve(); reads.dispose(); }
	});

	test('#84: DataClient rejects late watches and retains while shutting down', async () => {
		const key = process.cwd();
		const client: DataClient = Object.assign(Object.create(DataClient.prototype), {
			environment: { dispose() {} }, stopHook: { dispose() {} },
			watches: new Map(), retained: new Map(), calls: new Map(),
			operations: new Map([[1, { project: { key }, fail() {} }]]),
			store: { retainInput: () => () => {} },
		});
		const closing = client.dispose();
		try {
			const replies = await Promise.allSettled((['watch', 'retain'] as const).map(kind =>
				client['control']({ type: 'control', id: 1, kind, key, operationId: 1 })));
			assert.equal(client['watches'].size, 0);
			assert.equal(client['retained'].size, 0);
			assert.deepEqual(replies.map(reply => reply.status === 'rejected' && reply.reason.code), ['cancelled', 'cancelled']);
		} finally {
			await closing;
			for (const sub of client['watches'].values()) { sub.dispose(); }
		}
	});

	test('#89 A02: the initial managed JAR installation does not invalidate its own setup', async () => {
		const key = 'fixture';
		const runtime = { java: 'unused', jarPath: 'test.jar', javaVersion: 25, releaseTag: 'fixture' };
		const context = createMockExtensionContext(process.cwd());
		const installed = deferred<void>();
		const messages: unknown[] = [];
		const client: DataClient = Object.assign(Object.create(DataClient.prototype), {
			published: false, environments: new Map(), projects: new Map([[key, { key }]]),
			context,
			environment: {
				async environment() {
					await installed.promise;
					return { runtime, support: true, stamp: 1, current() {} };
				},
				clearRuntime() { assert.fail('No previously published runtime to clear'); },
			},
			send(message: unknown) { messages.push(message); },
		});
		const setup = client['initialize'](key);
		try {
			// The release installer invokes the stop hook before installing even the first JAR.
			await client['stop']('drain');
			assert.deepEqual(messages, []);
			installed.resolve();
			await setup;
			assert.equal(client['published'], true);
			assert.deepEqual(messages, [{ type: 'environment', key, value: {
				runtime, support: true, stamp: 1, storage: context.storageUri!.fsPath,
			} }]);
		} finally {
			installed.resolve();
			await Promise.allSettled([setup]);
		}
	});

	test('#89 A02: drain allows a short read and releases the runtime after exit', async () => {
		const reads = new DataReads(async () => assert.fail());
		const runtime = { java: 'unused', jarPath: 'test.jar', javaVersion: 25, releaseTag: 'fixture' };
		const result = { exitCode: 0, stdout: '', stderr: '' };
		const release = deferred<void>();
		reads['pool'].run = async (_, request) => {
			await release.promise;
			assert.ok(!request.token?.isCancellationRequested);
			return result;
		};
		const run = () => reads['run'](runtime, ['read-json', '--params', 'fixture']);
		try {
			const short = run();
			const stop = reads.stop('drain');
			await assert.rejects(run(), { code: 'staleSource' });
			release.resolve();
			assert.equal(await short, result);
			await stop;
			assert.equal(await run(), result);
		} finally { release.resolve(); reads.dispose(); }
	});

	for (const resident of [true, false]) {
		test('#89 A02: unconfirmed exit blocks repeated replacement, resident=' + resident, async () => {
			const reads = new DataReads(async () => assert.fail());
			const started = deferred<void>();
			let kills = 0, stops = 0;
			const child = Object.assign(new EventEmitter(), {
				stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(),
				kill() { kills++; return false; },
			});
			const spawn = mock.method(require('node:child_process'), 'spawn', () => { started.resolve(); return child; });
			const runtime = { java: 'unused', jarPath: resident ? __filename : __filename + '.absent', javaVersion: 25, releaseTag: 'fixture' };
			const run = () => reads['run'](runtime, ['read-json', '--params', 'fixture']);
			let stopped: Promise<void> | undefined;
			const client: DataClient = Object.assign(Object.create(DataClient.prototype), {
				published: true, environments: new Map(), environment: { clearRuntime() {} },
				call(command: { mode: 'now' | 'drain' }) { stops++; return stopped = reads.stop(command.mode); },
				send() { reads.interrupt(); },
			});
			const pending = run();
			try {
				await within(started.promise);
				mock.timers.enable({ apis: ['setTimeout'] });
				const stop = client['stop'](resident ? 'now' : 'drain');
				if (!resident) {
					assert.equal(kills, 0);
					mock.timers.tick(RESIDENT_TIMING.drainMs);
					child.emit('error', new Error('kill failed'));
				}
				assert.ok(kills > 0);
				await assert.rejects(run(), { code: 'staleSource' });
				mock.timers.tick(120_000);
				await assert.rejects(stop, /не подтвердил/);
				await assert.rejects(client['stop']('now'), /не подтвердил/);
				await assert.rejects(client['initialize']('fixture'), /не подтвердил/);
				assert.equal(stops, 1);
			} finally {
				mock.timers.reset();
				child.emit('close', 1, null);
				spawn.mock.restore();
				await Promise.allSettled([pending, stopped]);
				reads.dispose();
			}
		});
	}

	for (const reason of ['ready timeout', 'incompatible handshake']) {
		test('#89 A02: drain waits for the abandoned resident to close after ' + reason, async () => {
			const reads = new DataReads(async () => assert.fail());
			const started = deferred<void>();
			let kills = 0, stopped = false;
			const child = Object.assign(new EventEmitter(), {
				stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(),
				kill() { kills++; return true; },
			});
			const spawn = mock.method(require('node:child_process'), 'spawn', () => { started.resolve(); return child; });
			const runtime = { java: 'unused', jarPath: __filename, javaVersion: 25, releaseTag: 'fixture' };
			mock.timers.enable({ apis: ['setTimeout'] });
			const pending = reads['run'](runtime, ['read-json', '--params', 'fixture']);
			let stop: Promise<void> | undefined;
			try {
				await within(started.promise);
				mock.timers.tick(1);
				stop = reads.stop('drain').then(() => { stopped = true; });
				if (reason === 'ready timeout') { mock.timers.tick(RESIDENT_TIMING.readyTimeoutMs - 1); }
				else { child.stdout.write('unsupported protocol\n'); }
				await assert.rejects(pending, /Транспорт остановлен/);
				await new Promise<void>(resolve => setImmediate(resolve));
				assert.equal(kills, 1);
				assert.equal(stopped, false);
				child.emit('close', 1, null);
				await stop;
				assert.equal(stopped, true);
			} finally {
				mock.timers.reset();
				child.emit('close', 1, null);
				spawn.mock.restore();
				await Promise.allSettled([pending, stop]);
				reads.dispose();
			}
		});
	}

	test('passes UTF-8 read-json, support and cancellation to the low runner and removes its temporary files', async () => {
		const fixture = await environment();
		const started = deferred<void>(), release = deferred<void>();
		const files: string[] = [];
		const objectXml = path.join(fixture.dir, 'Справочники', 'Товары.xml');
		const params = { op: 'cf-md-object-get', objectXml } as const;
		const cancel = new vscode.CancellationTokenSource();
		let support = true;
		const Reads = await metadataReadsFixture(async (request, options, file) => {
			files.push(file);
			assert.deepEqual(request, support ? params : { ...params, ignoreSupport: true });
			assert.equal(options.cwd, fixture.root);
			assert.equal(options.token, support ? token : cancel.token);
			if (!support) {
				started.resolve();
				await release.promise;
				assert.ok(options.token.isCancellationRequested);
			}
			return { exitCode: 0, stdout: 'прочитано' };
		}, undefined, () => support);
		const reads = new Reads(createMockExtensionContext(fixture.root));
		try {
			const first = await reads.environment(fixture.project, token);
			assert.equal((await reads.read(first, fixture.root, params, token)).stdout, 'прочитано');
			await assert.rejects(fs.stat(path.dirname(files[0])), { code: 'ENOENT' });
			support = false;
			assert.throws(first.current, { code: 'staleSource' });
			const next = await reads.environment(fixture.project, token);
			const rejected = assert.rejects(reads.read(next, fixture.root, params, cancel.token), { code: 'cancelled' });
			await within(started.promise);
			cancel.cancel();
			release.resolve();
			await rejected;
			await assert.rejects(fs.stat(path.dirname(files[1])), { code: 'ENOENT' });
		} finally { release.resolve(); cancel.dispose(); reads.dispose(); await fixture.cleanup(); }
	});
});
