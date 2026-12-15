import { TargetSources, createConfigurationCache } from '../../features/codeStyle/execution/targetSources';
import { queryReadKey } from '../../features/codeStyle/core/requests/querySourceProjection';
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
import { createPendingHostCache } from '../../features/codeStyle/cache/hostCache';
import { metadataSource } from '../../features/codeStyle/sources/metadata/metadataInventory';
import * as ownership from '../../features/codeStyle/sources/project/sourceOwnership';
import * as projects from '../../features/codeStyle/sources/project/projectSource';
import * as dto from '../../features/codeStyle/sources/metadata/queries/queryMetadataDto';
import * as composition from '../../features/codeStyle/sources/metadata/queries/queryMetadataComposition';
import type { QueryMetadataSource } from '../../features/codeStyle/sources/metadata/queries/queryMetadataSource';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { deferred, environment, type Environment, token, within } from './helpers';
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
	let objects = 0, layers = 0;
	metadata.consumers.queryObjects = async () => {
		objects++;
		return {
			complete: true, roots: projects.sourceRoots(e.project), dependencies: [],
			item: { target, object: { ...target, kind: kind.en, fullName: `${kind.en}.${name[1]}`, displayName: object } },
		};
	};
	metadata.read = async () => ({ kind: 'metadata', uri: projects.fileUri(objectFile), version: 'r1',
		dto: { kind: kind.en, internalName: name[1], scalars: { ChartOfAccounts: 'ChartOfAccounts.Test' } } });
	const started = deferred<void>(), release = deferred<void>();
	const nextRead = deferred<void>(), joined = deferred<void>(), third = deferred<void>();
	const tokens: vscode.CancellationToken[] = [];
	const main = { kind: 'main', name: object, fields: [], params: [] };
	const state = { dto: { object, kind: kind.en, tables: [main] } as unknown, revision: 0, fingerprint: 'A', cancelProvider: false };
	let reads = 0, cacheCalls = 0, requests = 0;
	let addChart = false;
	const subject = await loadSubject<{ QueryMetadataSource: typeof QueryMetadataSource }>('sources/metadata/queries/queryMetadataSource.ts', {
		'node:path': path, '../../../../../shared/logger': { logger }, '../../../../../shared/objectPaths': paths,
		'../../../core/sourceError': errors, '../../../core/sourceVersion': versions, '../../project/projectSource': projects,
		'../../project/sourceOwnership': ownership, '../composition/metadataEffectiveProperties': effectiveProperties,
		'../metadataInventory': { metadataSource },
		'../../../cache/hostCache': { createPendingHostCache() {
			const cache = createPendingHostCache<string, unknown>();
			return { getOrCompute(...args: Parameters<typeof cache.getOrCompute>) {
				const result = cache.getOrCompute(...args);
				if (++requests === 2) { joined.resolve(); }
				if (requests === 3) { third.resolve(); }
				return result;
			} };
		} },
		'./queryMetadataComposition': composition,
		'../../../../metadata/isAdopted': adoption, '../../../../metadata/mdSparrowSchemaVersion': {},
		'../../../../metadata/mdSparrowBootstrap': { ensureMdSparrowRuntime: async () => ({ jarPath: 'test.jar' }) },
		'./queryMetadataDto': { ...dto, readQueryMetadataNames: async () => {
			if (dictionary && !await dictionary.read()) { return undefined; }
			const balance = { ru: 'Остатки', en: 'Balance' };
			return { objects: new Map([[kind.ru.toLowerCase(), kind], [kind.en.toLowerCase(), kind]]),
				tables: new Map([['остатки', balance], ['balance', balance]]), params: new Map(), standardTabularSections: new Map() };
		} },
		'../../../../metadata/mdSparrowCache': {
			fileFingerprint: async (...args: Parameters<typeof cache.fileFingerprint>) =>
				state.fingerprint + await cache.fileFingerprint(...args),
			runtimeSalt: async () => dictionary?.version() ?? 'test',
			cachedByFiles: async (...args: Parameters<typeof cache.cachedByFiles>) => {
				cacheCalls++;
				const tables = await cache.cachedByFiles(...args);
				if (addChart) { await e.write('ChartsOfAccounts/Test.xml'); addChart = false; }
				return tables;
			},
		},
		'../../../../metadata/mdSparrowParams': { runMdSparrowParamsRead: async (_runtime: unknown, _params: unknown, options: { token: vscode.CancellationToken }) => {
			tokens.push(options.token);
			(++reads === 1 ? started : nextRead).resolve();
			await release.promise;
			if (state.cancelProvider) { throw new errors.SourceDataError('cancelled', 'provider'); }
			return { exitCode: 0, stdout: JSON.stringify(state.dto) };
		} },
	});
	const source = new subject.QueryMetadataSource(context, metadata, () => state.revision);
	const layer = source['readLayer'].bind(source);
	source['readLayer'] = (...args) => { layers++; return layer(...args); };
	const provider = Object.assign(metadata, { readQueryTable: source.read.bind(source) });
	const host = () => new TargetSources(e.project, e.target, provider, () => 0, createConfigurationCache());
	const read = (cancellation = token, uris: string[] = [], forMember = false) => source.read(e.project, e.target, name,
		uri => { uris.push(uri); return projects.ensureOwnedUri(e.project, uri); }, cancellation, undefined, forMember);
	return { read, host, main, target, name, source, operations: () => [objects, layers, reads], started, joined, nextRead, third, release, tokens, state,
		counts: () => [cacheCalls, reads], addChartOnHit: () => { addChart = true; } };
}

suite('Code Style: совместное чтение схем запросов', () => {
	let e: Environment;
	setup(async () => { e = await environment(); });
	teardown(async () => { await e.cleanup(); });

	test('S9 проверяет исходный DTO до потери повреждённых записей и скрытых ссылок', async function () {
		this.timeout(15000);
		const { main, state, read, release, counts } = await querySource(e);
		release.resolve();
		const section = { ...main, kind: 'tabularSection', name: main.name + '.Rows' };
		const virtual = { ...main, kind: 'virtual', name: main.name + '.Остатки' };
		const good = { object: main.name, kind: 'AccountingRegister', tables: [main] };
		const broken: unknown[] = [
			{ ...good, object: 'Other' }, { ...good, kind: 'Catalog' }, { ...good, notes: 42 }, { ...good, notes: ['missing'] },
			{ ...good, typeCompositions: [{}] }, { ...good, typeCompositions: 'invalid' },
			...[
				[], [null], [main, main], [section, { ...section, name: main.name + '.ROWS' }],
				[virtual, { ...section, name: main.name + '.Balance' }], [{ ...main, fields: null }, section],
				[{ ...main, name: 'Other' }, section], [main, { ...section, kind: 'unknown' }],
				[{ ...main, fields: [{}] }], [{ ...main, params: [null] }], [main, { ...section, name: main.name + '.' }],
				[main, { ...section, name: main.name + '.   ' }],
			].map(tables => ({ ...good, tables })),
		];
		const valid: unknown[] = [good, { ...good, tables: [section] }];
		for (const table of [main, virtual, section]) {
			for (const part of ['fields', 'params']) {
				const typed = (type: unknown) => ({ ...good, tables: [{ ...table, [part]: [{ name: 'Value', kind: 'attribute', type }] }] });
				for (const key of ['types', 'typeSets']) {
					for (const name of ['cfg:CatalogRef', 'cfg:CatalogRef.X']) { valid.push(typed({ [key]: [name] })); }
					for (const name of ['cfg:DefinedType.Outer', 'cfg:Characteristic.X', 'unsupported']) { broken.push(typed({ [key]: [name] })); }
				}
				broken.push(typed({ typeIds: ['opaque'] }), typed({ types: 123 }), typed('unknown'));
			}
		}
		for (const candidate of [...broken, ...valid]) {
			const before = counts()[1];
			state.fingerprint = String(before);
			state.dto = candidate;
			await read();
			state.dto = good;
			const corrected = await read();
			const retain = valid.includes(candidate);
			assert.strictEqual(counts()[1] - before, retain ? 1 : 2, JSON.stringify(candidate));
			if (!retain) { assert.strictEqual(corrected?.name, main.name); }
		}
	});

	for (const reverse of [false, true]) {
		test('Группа SDBL на Host, русские и английские имена, обратный порядок ' + reverse, async () => {
			const { host, operations, main, state, release } = await querySource(e);
			release.resolve();
			const field = { name: 'Value', kind: 'attribute', type: { types: ['xs:string'] } };
			state.dto = { object: main.name, kind: 'AccountingRegister', tables: [
				{ ...main, fields: [field] }, { ...main, kind: 'tabularSection', name: main.name + '.Rows' },
				{ ...main, kind: 'virtual', name: main.name + '.Остатки' },
			] };
			const source = host();
			const request = (table: string) => ({ kind: 'readQueryTable' as const, name: table.split('.') });
			const pair = { ruleId: 'reader', definitionRevision: 1, settingsRevision: 'r1', status: 'completed',
				issues: [], sourceVersion: 'v', usedInputs: [], usedRelatedUris: [] } as const;
			const names = [main.name, 'AccountingRegister.Test.Rows', main.name + '.Balance'];
			if (reverse) { names.reverse(); }
			const expected = [];
			for (const table of [...names, main.name + '.Absent']) {
				const req = request(table);
				const response = await source.request(req, token, token, 'v');
				assert.ok(response && 'schema' in response);
				assert.strictEqual(!!response.schema, !table.endsWith('.Absent'));
				const usedQueryReads = [queryReadKey(req)];
				expected.push(await source.dependencies({ ...pair, usedQueryReads }));
				assert.deepStrictEqual(await source.dependencies({ ...pair, ruleId: 'copy', usedQueryReads }), expected[0]);
			}
			assert.ok(expected[0].some(dep => dep.version === null && dep.uri.endsWith('/chartsofaccounts/test.xml')));
			assert.ok('types' in (await source.request({ ...request(main.name), typesOnly: true }, token, token, 'v'))!);
			assert.deepStrictEqual(operations(), [1, 1, 1]);
			await assert.rejects(source.dependencies({ ...pair, usedQueryReads: ['group:AccountingRegister.test'] }), { code: 'workerFailed' });
			await assert.rejects(source.request({ kind: 'readQueryType', table: main.name, field: 'Absent' }, token, token, 'v'), { code: 'workerFailed' });
			await host().request(request(main.name), token, token, 'v');
			assert.deepStrictEqual(operations(), [2, 2, 1]);
			await e.write('ChartsOfAccounts/Test.xml');
			await assert.rejects(source.request(request(main.name + '.Other'), token, token, 'v'), { code: 'staleSource' });
		});
	}

	for (const change of ['revision', 'runtime', 'fingerprint', 'common', 'schema']) {
		test('Группа не подтверждает другое имя после изменения ' + change, async () => {
			let runtime = '1';
			const { state, host, release, name, operations, target } = await querySource(e, {
				version: () => runtime, read: async () => true,
			});
			release.resolve();
			const source = host();
			const read = (name: string[]) => source.request({ kind: 'readQueryTable', name }, token, token, 'v');
			await read(name);
			if (change === 'revision') { state.revision++; }
			if (change === 'runtime') { runtime = '2'; }
			if (change === 'fingerprint') { state.fingerprint = 'B'; }
			if (change === 'common') { await e.write('CommonAttributes/Extra.xml'); }
			if (change === 'schema') { target.metadata.schemaVersion = 'V2_18'; }
			if (change === 'schema') {
				await host().request({ kind: 'readQueryTable', name }, token, token, 'v');
				assert.deepStrictEqual(operations(), [2, 2, 2]);
			} else {
				await assert.rejects(read([...name, 'Rows']), { code: 'staleSource' });
				assert.deepStrictEqual(operations(), [1, 1, 1]);
			}
		});
	}

	for (const part of ['params', 'fields']) {
		test('Скрытое определение характеристики в ' + part + ' перечитывается на новой цели', async () => {
			const { host, main, state, release, name, operations } = await querySource(e);
			release.resolve();
			const source = 'cfg:Characteristic.Outer';
			for (const value of [undefined, 'xs:string', 'xs:decimal']) {
				const entry = { name: 'Value', kind: 'attribute', type: { typeSets: [source] } };
				state.dto = { object: main.name, kind: 'AccountingRegister', tables: [{ ...main, [part]: [entry] }],
					...(value && { typeCompositions: [{ source, types: [value] }] }) };
				const target = host();
				const request = { kind: 'readQueryTable', name, full: true } as const;
				const result = await target.request(request, token, token, 'v');
				assert.ok(result && 'schema' in result && result.schema);
				assert.strictEqual(result.schema.typeCompositions?.[0]?.types?.[0], value);
				const dependencies = await target.dependencies({ ruleId: 'reader', status: 'completed', definitionRevision: 1,
					settingsRevision: 'r1', sourceVersion: 'v', usedInputs: [], issues: [], usedRelatedUris: [], usedQueryReads: [queryReadKey(request)] });
				const content = dependencies.flatMap(dep => dep.usages?.flatMap(u => u.reason === 'content' ? [u.kind] : []) ?? []);
				assert.deepStrictEqual(content.sort(), ['ChartOfCharacteristicTypes', 'DefinedType']);
			}
			assert.deepStrictEqual(operations(), [3, 3, 3]);
		});
	}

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
		test('Отмена ' + (cancelFirst ? 'инициатора' : 'ожидающего') + ' сохраняет общее чтение', async () => {
			const h = await querySource(e);
			const cancelled = new vscode.CancellationTokenSource();
			const a: string[] = [], b: string[] = [];
			try {
				const first = h.read(cancelFirst ? cancelled.token : token, a);
				await within(h.started.promise);
				const second = h.read(cancelFirst ? token : cancelled.token, b);
				await within(h.joined.promise);
				assert.deepStrictEqual(h.counts(), [1, 1]);
				const rejected = assert.rejects(cancelFirst ? first : second, { code: 'cancelled' });
				cancelled.cancel();
				await within(rejected);
				assert.strictEqual(h.tokens[0].isCancellationRequested, false);
				assert.deepStrictEqual(a, ['Configuration.xml', 'AccountingRegisters/Test.xml', 'ChartsOfAccounts/Test.xml']
					.map(file => projects.fileUri(path.join(e.dir, file))));
				assert.deepStrictEqual(b, a);
				h.release.resolve();
				assert.strictEqual((await (cancelFirst ? second : first))?.complete, true);
				assert.deepStrictEqual(h.counts(), [1, 1]);
				assert.strictEqual((await h.read())?.complete, true);
				assert.deepStrictEqual(h.counts(), [2, 1]);
			} finally { h.release.resolve(); cancelled.dispose(); }
		});
	}

	test('После отмены обоих новая работа стартует до завершения старой', async () => {
		const h = await querySource(e);
		const a = new vscode.CancellationTokenSource(), b = new vscode.CancellationTokenSource();
		try {
			const first = assert.rejects(h.read(a.token), { code: 'cancelled' });
			await within(h.started.promise);
			const second = assert.rejects(h.read(b.token), { code: 'cancelled' });
			await within(h.joined.promise);
			a.cancel();
			b.cancel();
			await within(Promise.all([first, second]));
			assert.strictEqual(h.tokens[0].isCancellationRequested, true);
			assert.deepStrictEqual(h.counts(), [1, 1]);
			const current = h.read();
			await within(h.nextRead.promise);
			h.release.resolve();
			assert.strictEqual((await current)?.complete, true);
			assert.deepStrictEqual(h.counts(), [2, 2]);
		} finally { h.release.resolve(); a.dispose(); b.dispose(); }
	});

	for (const change of ['revision', 'fingerprint'] as const) {
		test('Параллельные A → B → A, меняется только ' + change, async () => {
			const h = await querySource(e);
			try {
				const first = h.read();
				await within(h.started.promise);
				if (change === 'revision') { h.state.revision++; }
				else { h.state.fingerprint = 'B'; }
				const stale = assert.rejects(h.read(), { code: 'staleSource' });
				await within(h.nextRead.promise);
				h.state.revision = 0;
				h.state.fingerprint = 'A';
				const third = h.read();
				await within(h.third.promise);
				h.release.resolve();
				await stale;
				assert.strictEqual((await first)?.complete, true);
				assert.deepStrictEqual(await third, await first);
				assert.deepStrictEqual(h.counts(), [2, 2]);
			} finally { h.release.resolve(); }
		});
	}

	test('Отмена поставщиком передаётся обоим без автоматического повтора', async () => {
		const h = await querySource(e);
		h.state.cancelProvider = true;
		try {
			const first = assert.rejects(h.read(), { code: 'cancelled', message: 'provider' });
			await within(h.started.promise);
			const second = assert.rejects(h.read(), { code: 'cancelled', message: 'provider' });
			await within(h.joined.promise);
			h.release.resolve();
			await Promise.all([first, second]);
			assert.deepStrictEqual(h.counts(), [1, 1]);
			h.state.cancelProvider = false;
			assert.strictEqual((await h.read())?.complete, true);
			assert.deepStrictEqual(h.counts(), [2, 2]);
		} finally { h.release.resolve(); }
	});

	test('forMember читает с личным токеном в обход кэша и общей работы', async () => {
		const h = await querySource(e);
		try {
			const common = h.read();
			await within(h.started.promise);
			const member = h.read(token, [], true);
			await within(h.nextRead.promise);
			assert.strictEqual(h.tokens[1], token);
			h.release.resolve();
			assert.strictEqual((await common)?.complete, true);
			assert.deepStrictEqual(await member, await common);
			assert.deepStrictEqual(h.counts(), [1, 2]);
		} finally { h.release.resolve(); }
	});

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
