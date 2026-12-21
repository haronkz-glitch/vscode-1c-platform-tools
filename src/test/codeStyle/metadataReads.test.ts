import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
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
