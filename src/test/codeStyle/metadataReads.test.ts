import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { MetadataReads } from '../../features/codeStyle/sources/metadata/metadataReads';
import { cachedByFiles, forgetCachedReads } from '../../features/metadata/mdSparrowCache';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { deferred, environment, token, within } from './helpers';
import { metadataReadsFixture } from './metadataReadsFixture';

suite('Code Style: #86 metadata read cache', () => {
	test('stores 10000 Code Style answers and evicts the first on entry 10001', async () => {
		const reads = new MetadataReads(createMockExtensionContext());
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
		const context = createMockExtensionContext();
		const reads = new MetadataReads(context);
		const fresh = new MetadataReads(context);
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
