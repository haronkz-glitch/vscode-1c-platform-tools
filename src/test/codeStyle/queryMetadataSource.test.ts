import { TargetSources, createConfigurationCache } from '../../features/codeStyle/execution/targetSources';
import { queryReadKey } from '../../features/codeStyle/core/requests/querySourceProjection';
import * as assert from 'node:assert';
import { mock } from 'node:test';
import { sourceCalls } from './sourceCalls';
import fs from 'node:fs/promises';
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
import { metadataSource, type Item } from '../../features/codeStyle/sources/metadata/metadataInventory';
import * as ownership from '../../features/codeStyle/sources/project/sourceOwnership';
import * as projects from '../../features/codeStyle/sources/project/projectSource';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import * as definitionInputs from '../../features/codeStyle/sources/metadata/queries/queryDefinitionInputs';
import * as dto from '../../features/codeStyle/sources/metadata/queries/queryMetadataDto';
import * as composition from '../../features/codeStyle/sources/metadata/queries/queryMetadataComposition';
import type { QueryMetadataSource } from '../../features/codeStyle/sources/metadata/queries/queryMetadataSource';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { deferred, environment, type Environment, token, within } from './helpers';
import { loadSubject } from './loadSubject';

const defined = { source: 'cfg:DefinedType.X', kind: 'DefinedType', file: 'DefinedTypes/X.xml' };
const chart = { source: 'cfg:Characteristic.X', kind: 'ChartOfCharacteristicTypes', file: 'ChartsOfCharacteristicTypes/X.xml' };
const entry = (source: string) => ({ name: 'Value', kind: 'attribute', type: { typeSets: [source] } });

async function querySource(e: Environment, dictionary?: {
	version(): string;
	read(): Promise<boolean | undefined>;
}, objectName = 'Test') {
	const context = createMockExtensionContext(e.root);
	const metadata = new MetadataSourceProvider(context);
	const objectFile = await e.write('AccountingRegisters/' + objectName + '.xml');
	const configurationFile = path.join(e.dir, 'Configuration.xml');
	const kind = { ru: 'РегистрБухгалтерии', en: 'AccountingRegister' };
	const name = [kind.ru, objectName];
	const object = name.join('.');
	const target = { ...e.target, sourceKind: 'metadata' as const, objectType: kind.en, name: name[1],
		uri: projects.fileUri(objectFile), metadata: { objectFile, configurationFile, schemaVersion: 'V2_17' } };
	const definitions = new Map<string, Item[]>();
	const addDefinition = async ({ file, kind }: typeof defined, root = projects.sourceRoots(e.project)[0]) => {
		const objectFile = await e.write(path.relative(e.dir, path.join(root.root, file)), 'xs:string');
		const uri = projects.fileUri(objectFile);
		const item = { ...target, sourceKey: root.key, uri, name: 'X', objectType: kind,
			metadata: { objectFile, configurationFile: root.entry, targetVersion: await versions.persistedVersion(uri) } };
		const key = kind.toLowerCase() + '.x';
		definitions.set(key, [...definitions.get(key) ?? [], { target: item, object: { ...item, kind, fullName: kind + '.X', displayName: kind + '.X' } }]);
		return uri;
	};
	let objects = 0, layers = 0;
	metadata.consumers.queryObjects = async () => {
		objects++;
		return {
			complete: true, layers: definitions, roots: projects.sourceRoots(e.project), dependencies: [],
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
		'./queryMetadataComposition': composition, './queryDefinitionInputs': definitionInputs,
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
	const host = () => new TargetSources(e.project, e.target, provider, uri => e.store.fileGeneration(uri), createConfigurationCache());
	const read = (cancellation = token, uris: string[] = [], forMember = false) => source.read(e.project, e.target, name,
		uri => { uris.push(uri); return projects.ensureOwnedUri(e.project, uri); }, cancellation, undefined, forMember);
	return { read, host, addDefinition, definitions, main, target, name, source, operations: () => [objects, layers, reads], started, joined, nextRead, third, release, tokens, state,
		counts: () => [cacheCalls, reads], addChartOnHit: () => { addChart = true; } };
}

suite('Code Style: совместное чтение схем запросов', () => {
	let e: Environment;
	setup(async () => { e = await environment(); });
	teardown(async () => { await e.cleanup(); });

	test('S9 проверяет исходный DTO до потери повреждённых записей и скрытых ссылок', async function () {
		this.timeout(15000);
		const { main, state, read, release, counts, addDefinition } = await querySource(e);
		release.resolve();
		await addDefinition(defined);
		await addDefinition(chart);
		const section = { ...main, kind: 'tabularSection', name: main.name + '.Rows' };
		const virtual = { ...main, kind: 'virtual', name: main.name + '.Остатки' };
		const good = { object: main.name, kind: 'AccountingRegister', tables: [main] };
		const mixed = { ...good, tables: [{ ...section, fields: [entry(defined.source)] }, { ...virtual, params: [entry(chart.source)] }] };
		const x = { source: defined.source, types: ['xs:string'] };
		const y = { source: chart.source, types: ['xs:decimal'] };
		const broken: unknown[] = [
			...[[x], [x, x], [x, { ...y, source: 'cfg:Characteristic.Y' }], [x, { ...y, types: [] }],
				[x, { ...y, typeIds: ['opaque'] }], [x, { ...y, types: 1 }], [x, y, y]].map(typeCompositions => ({ ...mixed, typeCompositions })),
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
		const valid: unknown[] = [good, { ...good, tables: [section] }, { ...mixed, typeCompositions: [y, x] }];
		for (const table of [main, virtual, section]) {
			for (const part of ['fields', 'params']) {
				const typed = (type: unknown) => ({ ...good, tables: [{ ...table, [part]: [{ name: 'Value', kind: 'attribute', type }] }] });
				for (const key of ['types', 'typeSets']) {
					for (const name of ['cfg:CatalogRef', 'cfg:CatalogRef.X']) { valid.push(typed({ [key]: [name] })); }
					for (const composition of [x, y]) {
						valid.push({ ...typed({ [key]: [composition.source, composition.source.toLowerCase()] }), typeCompositions: [composition] });
					}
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

	const dependencies = (source: TargetSources, name: string[], ruleId = 'test-a') =>
		source.dependencies({ ruleId, status: 'completed', definitionRevision: 1,
			settingsRevision: 'r1', sourceVersion: 'v', usedInputs: [], issues: [], usedRelatedUris: [],
			usedQueryReads: [queryReadKey({ kind: 'readQueryTable', name })] });

	test('#69: смешанный слой, два корня, отдельное подтверждение ответа и каждого читателя', async () => {
		e.project.layout.extensions.push({ dir: e.dir + '.Extra', name: 'Extra', format: 'designer', isExtension: true });
		const roots = projects.sourceRoots(e.project);
		const extension = roots.find(root => root.kind === 'extension')!;
		await e.write(path.relative(e.dir, extension.entry));
		const h = await querySource(e);
		await h.addDefinition(defined);
		await h.addDefinition(chart);
		h.state.dto = { object: h.main.name, kind: 'AccountingRegister',
			tables: [{ ...h.main, fields: [entry(defined.source)], params: [entry(chart.source)] }],
			typeCompositions: [defined, chart].map(({ source }) => ({ source, types: ['xs:string'] })) };
		const files = roots.flatMap(root => [defined, chart].map(type => path.join(root.root, type.file)));
		const request = (target: TargetSources, name = h.name) => target.request({ kind: 'readQueryTable', name }, token, token, 'v');
		const a = h.host(), b = h.host(), calls = sourceCalls();
		const check = (sets: number) => {
			assert.deepStrictEqual([calls.roots(), calls.real(e.root)], [sets, sets]);
			assert.deepStrictEqual(files.map(calls.real), files.map(() => sets));
			assert.deepStrictEqual(files.map(calls.stat), files.map(file => file.startsWith(extension.root) ? 0 : sets));
			assert.deepStrictEqual(files.map(calls.last), files.map(file => file.startsWith(extension.root) ? sets : 0));
		};
		try {
			const first = request(a);
			await within(h.started.promise);
			assert.strictEqual(calls.roots(), 3); // Корни схемы, объект и резервный план счетов.
			assert.deepStrictEqual(roots.map(root => calls.real(root.entry)), [1, 1]);
			const second = request(b);
			await within(h.joined.promise);
			assert.strictEqual(calls.roots(), 6);
			calls.reset();
			h.release.resolve();
			await Promise.all([first, second]);
			check(3);
			assert.deepStrictEqual([calls.roots(a['paths']), calls.roots(b['paths'])], [1, 1]);
			assert.deepStrictEqual(h.operations(), [2, 2, 1]);
			const deps = await dependencies(a, h.name);
			assert.deepStrictEqual(await dependencies(b, h.name), deps);
			for (const file of files) {
				const uri = projects.fileUri(file);
				assert.strictEqual(deps.find(dep => dep.uri === canonicalFileUri(uri))?.version, await versions.persistedVersion(uri, false, true));
			}
			calls.reset();
			await request(a);
			check(0);
			await request(a, [...h.name, 'Rows']);
			check(1);
			assert.strictEqual(calls.roots(a['paths']), 1);
			calls.reset();
			await request(h.host());
			assert.deepStrictEqual(h.operations(), [3, 3, 1]);
			assert.strictEqual(calls.roots(), 4);
			assert.deepStrictEqual(files.map(calls.real), [1, 1, 1, 1]);
			assert.deepStrictEqual(files.map(calls.stat), [2, 2, 1, 1]);
		} finally { h.release.resolve(); calls.restore(); }
	});

	test('#69: сверка related не заменяет исходную версию и поколение, расхождение останавливает чтение', async () => {
		const h = await querySource(e), host = h.host();
		const uri = await h.addDefinition(defined);
		const version = await versions.persistedVersion(uri);
		const key = canonicalFileUri(uri), reader = host['metadataConsumer']().fileVersion;
		await reader(uri);
		const initial = host['related'].peek(key)!;
		await e.write(defined.file, 'changed-without-event');
		const calls = sourceCalls();
		try {
			for (const read of [reader, async () => version]) {
				await assert.rejects(definitionInputs.registerInputs(new Map([[uri, null]]), read), { code: 'staleSource' });
				assert.strictEqual(calls.stats(e.root).length, 0);
				assert.strictEqual(calls.roots(), 0);
				await assert.rejects(definitionInputs.registerInputs(new Map([[uri, version]]), read), { code: 'staleSource' });
				assert.strictEqual(calls.stats(e.root).length, 1);
				calls.reset();
			}
			assert.strictEqual(host['related'].peek(key), initial);
			assert.strictEqual(await reader(uri), version);
			assert.strictEqual(initial.generation, 0);
			assert.strictEqual(calls.stats(e.root).length, 0);
		} finally { calls.restore(); }
		await fs.unlink(vscode.Uri.parse(uri).fsPath);
		await assert.rejects(versions.batchFileVersion(reader, 'required')(uri), { code: 'sourceReadFailed' });
	});

	for (const waiting of [false, true]) {
		test('#69: отсутствие не сохраняется после подмены предка, ожидание ' + waiting, async function () {
			const host = (await querySource(e)).host();
			const dir = path.join(e.dir, 'Definitions'), outside = path.join(e.root, 'outside');
			await fs.mkdir(dir);
			await fs.mkdir(outside);
			const link = path.join(e.dir, 'link');
			try { await fs.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir'); }
			catch (error) {
				if (['EPERM', 'EACCES', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? '')) { this.skip(); }
				throw error;
			}
			const inputs = new Map(['x.xml', 'y.xml'].map(name => [projects.fileUri(path.join(dir, name)), null]));
			const reader = host['metadataConsumer']().fileVersion;
			const captured = versions.batchFileVersion(reader);
			const release = deferred<void>(), reached = deferred<void>();
			let arrived = 0;
			const original = fs.lstat;
			const last = mock.method(fs, 'lstat', new Proxy(original, { async apply(method, receiver, args) {
				try { return await Reflect.apply(method, receiver, args); }
				catch (error) {
					if (++arrived === inputs.size) { reached.resolve(); }
					if (String(args[0]).endsWith('x.xml')) { await release.promise; }
					throw error;
				}
			} }));
			const roots = mock.method(projects.PreparedProjectSources.prototype, 'trustedRoots');
			try {
				const first = Promise.all([...inputs.keys()].map(uri => assert.rejects(captured(uri), { code: 'ENOENT' })));
				await within(reached.promise);
				if (!waiting) { release.resolve(); await first; }
				const verify = () => assert.rejects(definitionInputs.registerInputs(inputs, reader), /выходит за разрешённую область/);
				const next = waiting ? verify() : undefined;
				await fs.rmdir(dir);
				await fs.rename(link, dir);
				assert.strictEqual(roots.mock.callCount(), 1);
				release.resolve();
				await first;
				await (next ?? verify());
				assert.strictEqual(roots.mock.callCount(), 2);
			} finally { release.resolve(); last.mock.restore(); roots.mock.restore(); }
		});
	}

	test('#69: known имеет приоритет при смене написания URI, регистрация сохраняет текущий URI', async () => {
		const h = await querySource(e);
		const uri = await h.addDefinition(defined);
		const file = vscode.Uri.parse(uri).fsPath;
		const old = uri.replace('X.xml', process.platform === 'win32' ? 'x.xml' : '%58.xml');
		const paths = projects.prepareProjectSources(e.project);
		const version = await versions.persistedVersion(uri);
		const layer: dto.QueryLayer = { definitions: [{ kind: 'definedType', name: 'X' }], complete: true, hidden: false, retain: true };
		const read = (known: string | null) => definitionInputs.definitionInputs(paths, {
			roots: paths.roots, layers: h.definitions,
		}, layer, new Map([[old, known]]));
		const calls = sourceCalls();
		try {
			await assert.rejects(read(null), { code: 'staleSource' });
			assert.strictEqual(calls.stat(file), 1);
			await e.write(defined.file, 'newer version');
			const current = await versions.persistedVersion(uri);
			assert.notStrictEqual(current, version);
			calls.reset();
			const { inputs } = await read(current);
			assert.deepStrictEqual([...inputs], [[uri, current]]);
			assert.deepStrictEqual([calls.roots(), calls.real(file), calls.stat(file)], [1, 1, 1]);
			const reader = h.host()['metadataConsumer']();
			await definitionInputs.registerInputs(inputs, reader.fileVersion);
			assert.deepStrictEqual([...reader.group.uris], [canonicalFileUri(uri)]);
			await fs.unlink(file);
			calls.reset();
			const absent = await read(null);
			assert.deepStrictEqual([...absent.inputs], [[uri, null]]);
			assert.deepStrictEqual([calls.real(file), calls.last(file), calls.stat(file)], [1, 1, 0]);
		} finally { calls.restore(); }
	});

	test('#69: проверка прежнего пути, исчезнувшего из нового ответа', async () => {
		const uri = projects.fileUri(await e.write(defined.file));
		const known = new Map([[uri, await versions.persistedVersion(uri)]]);
		const paths = projects.prepareProjectSources(e.project);
		const read = () => definitionInputs.definitionInputs(paths, { roots: paths.roots, layers: new Map() },
			{ definitions: [], complete: true, hidden: false, retain: true }, known);
		const calls = sourceCalls();
		try {
			assert.strictEqual((await read()).inputs.size, 0);
			assert.strictEqual(calls.stats(e.root).length, 1);
			assert.strictEqual(calls.roots(), 0);
			await e.write(defined.file, 'different');
			await assert.rejects(read(), { code: 'staleSource' });
		} finally { calls.restore(); }
	});

	for (const inputs of [[defined], [chart], [defined, chart]]) {
		test('S9 и группа проверяют прямые определения ' + inputs.map(input => input.source).join(' + '), async () => {
			const h = await querySource(e);
			const uris = await Promise.all(inputs.map(input => h.addDefinition(input)));
			const compositions = inputs.map(({ source }) => ({ source, types: ['xs:string'] }));
			const { main } = h;
			h.state.dto = { object: main.name, kind: 'AccountingRegister', typeCompositions: compositions, tables: [
				main, { ...main, kind: 'tabularSection', name: main.name + '.Rows', fields: [entry(inputs[0].source)] },
				{ ...main, kind: 'virtual', name: main.name + '.Остатки', params: [entry(inputs.at(-1)!.source)] },
			] };
			h.release.resolve();
			const other = await querySource(e, undefined, 'Independent');
			other.release.resolve();
			await other.read();
			const read = async (target: TargetSources, name: string[], full?: true) => {
				const result = await target.request({ kind: 'readQueryTable', name, full }, token, token, 'v');
				assert.ok(result && 'schema' in result);
				return result.schema;
			};
			const rows = ['AccountingRegister', 'Test', 'Rows'];
			const check = async (calls: number, sends: number) => {
				const target = h.host();
				assert.strictEqual((await read(target, h.name))?.kind, 'main');
				const schema = await read(target, rows, true);
				assert.strictEqual(schema?.kind, 'tabularSection');
				assert.deepStrictEqual(schema.typeCompositions?.map(c => [c.source, c.types]), compositions.map(c => [c.source, c.types]));
				assert.strictEqual((await read(target, [...h.name, 'Balance']))?.kind, 'virtual');
				assert.strictEqual(await read(target, [...h.name, 'Absent']), undefined);
				assert.deepStrictEqual(h.operations(), [calls, calls, sends]);
				const deps = await dependencies(target, h.name);
				assert.deepStrictEqual(await dependencies(target, rows, 'test-b'), deps);
				assert.ok(!deps.some(dep => dep.usages?.some(u => u.reason === 'content')));
				for (const uri of uris) {
					assert.strictEqual(deps.find(dep => dep.uri === canonicalFileUri(uri))?.version, await versions.persistedVersion(uri));
				}
				return { target, deps, schema };
			};
			await check(1, 1);
			let ready = await check(2, 1);
			assert.ok(await e.store.commit(await e.ticket(1, 'test-b'), [e.issue('independent', 'test-b')]));
			for (const [i, input] of inputs.entries()) {
				const ticket = { ...await e.ticket(i + 1), dependencies: ready.deps };
				assert.ok((await e.store.commitTarget([{ ticket, status: 'completed', issues: [e.issue()] }]))[0].applied);
				await e.write(input.file, 'xs:decimal');
				compositions[i].types = ['xs:decimal'];
				await assert.rejects(read(ready.target, [...h.name, 'Other']), { code: 'staleSource' });
				assert.deepStrictEqual(h.operations(), [2 + 2 * i, 2 + 2 * i, 1 + i]);
				e.store.invalidateUri(uris[i]);
				assert.deepStrictEqual(e.store.getIssues().map(issue => issue.id), ['independent']);
				await check(3 + 2 * i, 2 + i);
				assert.strictEqual(ready.schema.typeCompositions?.[i].types?.[0], 'xs:string');
				ready = await check(4 + 2 * i, 2 + i);
				await other.read();
				assert.strictEqual(other.operations()[2], 1);
			}
		});
	}

	for (const [deleted, kept] of [[defined, chart], [chart, defined]]) {
		test('Смешанная схема исключает устаревший состав после удаления ' + deleted.source, async () => {
			const h = await querySource(e);
			const removed = await h.addDefinition(deleted);
			const remaining = await h.addDefinition(kept);
			h.state.dto = { object: h.main.name, kind: 'AccountingRegister', tables: [
				{ ...h.main, fields: [entry(deleted.source)] },
				{ ...h.main, kind: 'tabularSection', name: h.main.name + '.Rows', fields: [entry(kept.source)] },
			], typeCompositions: [{ source: deleted.source, types: ['xs:string'] }, { source: kept.source, types: ['xs:decimal'] }] };
			h.release.resolve();
			const before = await h.read();
			assert.strictEqual(before?.typeCompositions?.length, 2);
			await fs.unlink(path.join(e.dir, deleted.file));
			// MD-Sparrow по-прежнему возвращает оба состава.
			const target = h.host();
			for (const name of [h.name, [...h.name, 'Rows']]) {
				const result = await target.request({ kind: 'readQueryTable', name, full: true }, token, token, 'v');
				assert.ok(result && 'schema' in result && result.schema);
				if (name === h.name) { assert.strictEqual(result.schema.nestedTables?.length, 1); }
				for (const table of [result.schema, ...result.schema.nestedTables ?? []]) {
					assert.deepStrictEqual(table.typeCompositions?.map(c => [c.source, c.types]), [[kept.source, ['xs:decimal']]]);
				}
				const deps = await dependencies(target, name);
				assert.strictEqual(deps.find(dep => dep.uri === canonicalFileUri(removed))?.version, null);
				assert.strictEqual(deps.find(dep => dep.uri === canonicalFileUri(remaining))?.version, await versions.persistedVersion(remaining));
			}
			assert.deepStrictEqual(h.operations(), [3, 3, 3]);
			assert.strictEqual(before.typeCompositions?.length, 2);
		});
	}

	for (const { source, file } of [defined, chart]) {
		for (const part of ['params', 'fields']) {
			test('S9: отсутствие, создание, замена и удаление ' + source + ' в ' + part + ' при прежнем S1', async () => {
				const { host, main, state, release, name, operations } = await querySource(e);
				release.resolve();
				const uri = projects.fileUri(path.join(e.dir, file));
				const check = async (value: string | undefined, sends: number) => {
					state.dto = { object: main.name, kind: 'AccountingRegister', tables: [{ ...main, [part]: [entry(source)] }],
						...(value && { typeCompositions: [{ source, types: [value] }] }) };
					const target = host();
					const result = await target.request({ kind: 'readQueryTable', name, full: true }, token, token, 'v');
					assert.ok(result && 'schema' in result && result.schema);
					assert.strictEqual(result.schema.typeCompositions?.[0]?.types?.[0], value);
					const deps = await dependencies(target, name);
					assert.strictEqual(deps.find(dep => dep.uri === canonicalFileUri(uri))?.version, await versions.persistedVersion(uri, false, true));
					if (value) { assert.ok(!deps.some(dep => dep.usages?.some(u => u.reason === 'content'))); }
					assert.strictEqual(operations()[2], sends);
				};
				await check(undefined, 1);
				await check(undefined, 2);
				await e.write(file, 'xs:string');
				await check('xs:string', 3);
				await check('xs:string', 3);
				await e.write(file, 'xs:decimal');
				await check('xs:decimal', 4);
				await check('xs:decimal', 4);
				await fs.unlink(path.join(e.dir, file));
				await check(undefined, 5);
				await check(undefined, 6);
			});
		}
	}

	for (const change of [false, true]) {
		test('Прямые URI у двух ожидающих, изменение во время чтения ' + change, async () => {
			const h = await querySource(e);
			const uris = await Promise.all([h.addDefinition(defined), h.addDefinition(chart)]);
			h.state.dto = { object: h.main.name, kind: 'AccountingRegister', tables: [
				{ ...h.main, fields: [entry(defined.source)], params: [entry(chart.source)] },
			], typeCompositions: [defined, chart].map(({ source }) => ({ source, types: ['xs:string'] })) };
			const a: string[] = [], b: string[] = [];
			const first = h.read(token, a);
			await within(h.started.promise);
			const second = h.read(token, b);
			await within(h.joined.promise);
			if (change) { await e.write(chart.file, 'xs:decimal'); }
			h.release.resolve();
			for (const [result, files] of [[first, a], [second, b]] as const) {
				if (change) { await assert.rejects(result, { code: 'staleSource' }); }
				else {
					assert.ok((await result)?.complete);
					assert.ok(uris.every(uri => files.includes(uri)));
				}
			}
			assert.deepStrictEqual(h.operations(), [2, 2, 1]);
		});
	}

	test('Определение из EDT учитывает отсутствующий путь в CF и появление второго кандидата', async () => {
		e.project.layout.extensions.push({ dir: e.dir + '.Extra', name: 'Extra', format: 'edt', isExtension: true });
		const extension = projects.sourceRoots(e.project).find(root => root.kind === 'extension')!;
		await e.write(path.relative(e.dir, extension.entry));
		const h = await querySource(e);
		const edt = await h.addDefinition({ ...chart, file: 'ChartsOfCharacteristicTypes/X/X.mdo' }, extension);
		const cf = projects.fileUri(path.join(e.dir, chart.file));
		h.state.dto = { object: h.main.name, kind: 'AccountingRegister', tables: [{ ...h.main, fields: [entry(chart.source)] }],
			typeCompositions: [{ source: chart.source, types: ['xs:string'] }] };
		h.release.resolve();
		for (const sends of [1, 1, 2, 2]) {
			const target = h.host();
			await target.request({ kind: 'readQueryTable', name: h.name }, token, token, 'v');
			const deps = await dependencies(target, h.name);
			for (const uri of [cf, edt]) {
				assert.strictEqual(deps.find(dep => dep.uri === canonicalFileUri(uri))?.version, await versions.persistedVersion(uri, false, true));
			}
			assert.strictEqual(h.operations()[2], sends);
			if (h.operations()[0] === 2) { await e.write(chart.file); }
		}
	});

	test('Ссылка на ПВХ не подписывает схему на его тип значений', async () => {
		const h = await querySource(e);
		const uri = await h.addDefinition(chart);
		h.state.dto = { object: h.main.name, kind: 'AccountingRegister', tables: [
			{ ...h.main, fields: [entry('cfg:ChartOfCharacteristicTypesRef.X')] },
		] };
		h.release.resolve();
		const files: string[] = [];
		await h.read(token, files);
		await e.write(chart.file, 'xs:decimal');
		await h.read(token, files);
		assert.ok(!files.includes(uri));
		assert.deepStrictEqual(h.operations(), [2, 2, 1]);
	});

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
