import * as assert from 'node:assert';
import * as path from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import * as vscode from 'vscode';
import { logger } from '../../shared/logger';
import * as paths from '../../shared/objectPaths';
import * as adoption from '../../features/metadata/isAdopted';
import * as cache from '../../features/metadata/mdSparrowCache';
import * as effectiveProperties from '../../features/codeStyle/sources/metadata/composition/metadataEffectiveProperties';
import * as errors from '../../features/codeStyle/core/sourceError';
import * as versions from '../../features/codeStyle/core/sourceVersion';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { metadataSource } from '../../features/codeStyle/sources/metadata/metadataInventory';
import * as ownership from '../../features/codeStyle/sources/project/sourceOwnership';
import * as projects from '../../features/codeStyle/sources/project/projectSource';
import * as dto from '../../features/codeStyle/sources/metadata/queries/queryMetadataDto';
import * as composition from '../../features/codeStyle/sources/metadata/queries/queryMetadataComposition';
import type { QueryMetadataSource } from '../../features/codeStyle/sources/metadata/queries/queryMetadataSource';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { deferred, environment, type Environment, token } from './helpers';
import { loadSubject } from './loadSubject';

async function querySource(e: Environment, dictionary?: {
	version(): string;
	read(): Promise<boolean | undefined>;
}) {
	const context = createMockExtensionContext(e.root);
	const metadata = new MetadataSourceProvider(context);
	const objectFile = await e.write('AccountingRegisters/Test.xml');
	const configurationFile = path.join(e.dir, 'Configuration.xml');
	const kind = { ru: 'РегистрБухгалтерии', en: 'AccountingRegister' };
	const name = [kind.ru, 'Test'];
	const object = name.join('.');
	const target = { ...e.target, sourceKind: 'metadata' as const, objectType: kind.en, name: name[1],
		uri: projects.fileUri(objectFile), metadata: { objectFile, configurationFile, schemaVersion: 'V2_17' } };
	metadata.consumers.queryObjects = async () => ({
		complete: true, roots: projects.sourceRoots(e.project), dependencies: [],
		item: { target, object: { ...target, kind: kind.en, fullName: `${kind.en}.${name[1]}`, displayName: object } },
	});
	metadata.read = async () => ({ kind: 'metadata', uri: projects.fileUri(objectFile), version: 'r1',
		dto: { kind: kind.en, internalName: name[1], scalars: { ChartOfAccounts: 'ChartOfAccounts.Test' } } });
	const started = deferred<void>(), release = deferred<void>();
	let reads = 0, cacheCalls = 0;
	let addChart = false;
	const subject = await loadSubject<{ QueryMetadataSource: typeof QueryMetadataSource }>('sources/metadata/queries/queryMetadataSource.ts', {
		'node:path': path, '../../../../../shared/logger': { logger }, '../../../../../shared/objectPaths': paths,
		'../../../core/sourceError': errors, '../../../core/sourceVersion': versions, '../../project/projectSource': projects,
		'../../project/sourceOwnership': ownership, '../composition/metadataEffectiveProperties': effectiveProperties,
		'../metadataInventory': { metadataSource },
		'./queryMetadataComposition': composition,
		'../../../../metadata/isAdopted': adoption, '../../../../metadata/mdSparrowSchemaVersion': {},
		'../../../../metadata/mdSparrowBootstrap': { ensureMdSparrowRuntime: async () => ({ jarPath: 'test.jar' }) },
		'./queryMetadataDto': { ...dto, readQueryMetadataNames: async () => {
			if (dictionary && !await dictionary.read()) { return undefined; }
			return { objects: new Map([[kind.ru.toLowerCase(), kind]]) };
		} },
		'../../../../metadata/mdSparrowCache': {
			fileFingerprint: cache.fileFingerprint, runtimeSalt: async () => dictionary?.version() ?? 'test',
			cachedByFiles: async (...args: Parameters<typeof cache.cachedByFiles>) => {
				cacheCalls++;
				const tables = await cache.cachedByFiles(...args);
				if (addChart) { await e.write('ChartsOfAccounts/Test.xml'); addChart = false; }
				return tables;
			},
		},
		'../../../../metadata/mdSparrowParams': { runMdSparrowParamsRead: async () => {
			reads++;
			started.resolve();
			await release.promise;
			return { exitCode: 0, stdout: JSON.stringify({ object, kind: kind.en,
				tables: [{ kind: 'main', name: object, fields: [], params: [] }] }) };
		} },
	});
	const joined = deferred<void>();
	let checks = 0;
	const source = new subject.QueryMetadataSource(context, metadata, () => {
		// Второй запрос сверяет ревизию до инвентаризации и после проверки снимка перед совместным ожиданием.
		if (reads === 1 && ++checks === 2) { setImmediate(() => joined.resolve()); }
		return 0;
	});
	const read = (cancellation = token) => source.read(e.project, e.target, name,
		uri => projects.ensureOwnedUri(e.project, uri), cancellation);
	return { read, started, joined, release, counts: () => [cacheCalls, reads], addChartOnHit: () => { addChart = true; } };
}

suite('Code Style: совместное чтение схем запросов', () => {
	let e: Environment;
	setup(async () => { e = await environment(); });
	teardown(async () => { await e.cleanup(); });

	for (const outcome of ['success', 'undefined', 'error']) {
		test('ID-042-08-0005: поздний отказ A₁ не стирает A₂ после B, результат ' + outcome, async () => {
			const old = deferred<void>(), current = deferred<void>();
			let version = 'A', reads = 0;
			const h = await querySource(e, {
				version: () => version,
				async read() {
					switch (++reads) {
						case 1: await old.promise; throw new Error('A₁');
						case 2: return undefined;
						case 3:
							await current.promise;
							if (outcome === 'error') { throw new Error('A₂'); }
							return outcome === 'success';
						default: return true;
					}
				},
			});
			h.release.resolve();
			const first = h.read();
			const firstRejected = assert.rejects(first, { code: 'sourceReadFailed', message: 'A₁' });
			await nextTurn();
			version = 'B';
			assert.strictEqual(await h.read(), undefined);
			version = 'A';
			const second = h.read();
			await nextTurn();
			old.resolve();
			await firstRejected;
			const third = h.read();
			const cancellation = new vscode.CancellationTokenSource();
			try {
				const cancelled = outcome === 'error' && h.read(cancellation.token);
				const requests = outcome === 'error' ? Promise.all([
					assert.rejects(second, { code: 'sourceReadFailed', message: 'A₂' }),
					assert.rejects(third, { code: 'sourceReadFailed', message: 'A₂' }),
				]) : Promise.all([second, third]);
				await nextTurn();
				assert.strictEqual(reads, 3);
				cancellation.cancel();
				current.resolve();
				if (cancelled) { await assert.rejects(cancelled, { code: 'cancelled' }); }
				const [a, b] = await requests;
				assert.deepStrictEqual(a, b);
				assert.strictEqual(a && a.complete, outcome === 'success' ? true : undefined);
				assert.strictEqual((await h.read())?.complete, outcome === 'undefined' ? undefined : true);
				assert.strictEqual(reads, outcome === 'error' ? 4 : 3);
			} finally { current.resolve(); cancellation.dispose(); }
		});
	}

	for (const cancelFirst of [false, true]) {
		test('Отмена ' + (cancelFirst ? 'инициатора повторяет чтение' : 'ожидающего сохраняет общее чтение'), async () => {
			const h = await querySource(e);
			const cancelled = new vscode.CancellationTokenSource();
			try {
				const first = h.read(cancelFirst ? cancelled.token : token);
				await h.started.promise;
				const second = h.read(cancelFirst ? token : cancelled.token);
				await h.joined.promise;
				assert.deepStrictEqual(h.counts(), [1, 1]);
				cancelled.cancel();
				h.release.resolve();
				await assert.rejects(cancelFirst ? first : second, { code: 'cancelled' });
				assert.strictEqual((await (cancelFirst ? second : first))?.complete, true);
				const expected = cancelFirst ? 2 : 1;
				assert.deepStrictEqual(h.counts(), [expected, expected]);
			} finally { h.release.resolve(); cancelled.dispose(); }
		});
	}

	test('Появление плана счетов при попадании в кэш делает схему устаревшей', async () => {
		const h = await querySource(e);
		h.release.resolve();
		assert.strictEqual((await h.read())?.complete, true);
		h.addChartOnHit();
		await assert.rejects(h.read(), { code: 'staleSource' });
		assert.deepStrictEqual(h.counts(), [2, 1]);
		assert.strictEqual((await h.read())?.complete, true);
		assert.deepStrictEqual(h.counts(), [3, 2]);
	});
});
