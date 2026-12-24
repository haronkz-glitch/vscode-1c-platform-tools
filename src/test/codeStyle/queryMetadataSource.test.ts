import { InputGroup } from '../../features/codeStyle/sources/freshness/inputGroups';
import { mock } from 'node:test';
import type { SourceProvider } from '../../features/codeStyle/contracts/sourceProvider';
import { TargetSources, createConfigurationCache } from '../../features/codeStyle/execution/targetSources';
import { queryReadKey } from '../../features/codeStyle/core/requests/querySourceProjection';
import * as assert from 'node:assert';
import * as freshness from '../../features/codeStyle/sources/freshness/inputs';
import * as identity from '../../features/codeStyle/core/identity';
import * as caches from '../../features/codeStyle/cache/cache';
import { sourceCalls } from './sourceCalls';
import fs from 'node:fs/promises';
import * as path from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import * as vscode from 'vscode';
import * as paths from '../../shared/objectPaths';
import * as adoption from '../../features/codeStyle/sources/metadata/isAdopted';
import { metadataReadsFixture } from './metadataReadsFixture';
import * as effectiveProperties from '../../features/codeStyle/sources/metadata/composition/metadataEffectiveProperties';
import * as errors from '../../features/codeStyle/core/sourceError';
import * as versions from '../../features/codeStyle/core/sourceVersion';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { createPendingHostCache } from '../../features/codeStyle/cache/hostCache';
import { metadataSource, type Item } from '../../features/codeStyle/sources/metadata/metadataInventory';
import * as ownership from '../../features/codeStyle/sources/project/sourceOwnership';
import * as projects from '../../features/codeStyle/sources/project/projectSource';
import * as definitionInputs from '../../features/codeStyle/sources/metadata/queries/queryDefinitionInputs';
import * as queryTableSchema from '../../features/codeStyle/analysis/sdbl/queryTableSchema';
import * as dto from '../../features/codeStyle/sources/metadata/queries/queryMetadataDto';
import * as composition from '../../features/codeStyle/sources/metadata/queries/queryMetadataComposition';
import type { QueryMetadataSource } from '../../features/codeStyle/sources/metadata/queries/queryMetadataSource';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { withFacts, deferred, environment, type Environment, token, within } from './helpers';
import { loadSubject } from './loadSubject';

const defined = { source: 'cfg:DefinedType.X', kind: 'DefinedType', file: 'DefinedTypes/X.xml' };
const chart = { source: 'cfg:Characteristic.X', kind: 'ChartOfCharacteristicTypes', file: 'ChartsOfCharacteristicTypes/X.xml' };
const entry = (source: string) => ({ name: 'Value', kind: 'attribute', type: { typeSets: [source] } });

async function querySource(e: Environment, dictionary?: {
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
		uri: projects.fileUri(objectFile), metadata: { objectFile, configurationFile, configurationVersion: await versions.persistedVersion(projects.fileUri(configurationFile)),
			schemaVersion: 'V2_17' as string | undefined } };
	const definitions = new Map<string, Item[]>();
	const addDefinition = async ({ file, kind }: typeof defined, root = projects.sourceRoots(e.project)[0]) => {
		const objectFile = await e.write(path.relative(e.dir, path.join(root.root, file)), 'xs:string');
		const uri = projects.fileUri(objectFile);
		const item = { ...target, sourceKey: root.key, uri, name: 'X', objectType: kind,
			metadata: { objectFile, configurationFile: root.entry, targetVersion: await versions.persistedVersion(uri) } };
		const key = kind.toLowerCase() + '.x';
		definitions.set(key, [...definitions.get(key) ?? [], { target: item, object: { ...item, kind, fullName: kind + '.X', displayName: kind + '.X' } }]);
		await survey();
		return uri;
	};
	let objects = 0, layers = 0;
	metadata.consumers.queryObjects = async () => {
		objects++;
		return {
			complete: true, layers: definitions, roots: inputs.paths.roots,
			neighbors: new Map(inputs.paths.roots.map(root => [root.key, {
				survey: inputs.survey(root), siblings: caches.createCache((_kind: string) =>
					state.common === undefined ? undefined : { stamp: state.common, files: [] }),
			}])),
			item: { target, object: { ...target, kind: kind.en, fullName: `${kind.en}.${name[1]}`, displayName: object } },
		};
	};
	metadata.read = async () => ({ kind: 'metadata', uri: projects.fileUri(objectFile), version: 'r1',
		dto: { kind: kind.en, internalName: name[1], scalars: { ChartOfAccounts: 'ChartOfAccounts.Test' } } });
	const started = deferred<void>(), release = deferred<void>();
	const nextRead = deferred<void>(), joined = deferred<void>(), third = deferred<void>();
	const tokens: vscode.CancellationToken[] = [];
	const main = { kind: 'main', name: object, fields: [], params: [] };
	const state = { dto: { object, kind: kind.en, tables: [main] } as unknown, revision: 0, common: '[]' as string | undefined, cancelProvider: false };
	let reads = 0, requests = 0;
	const inputs = freshness.sourceInputs(e.project);
	inputs.revision = () => state.revision;
	const survey = async (excluded = new Set<string>()) => {
		const files = new Map<string, string>();
		for (const file of [objectFile, configurationFile, ...[defined.file, chart.file, 'ChartsOfAccounts/Test.xml',
			'CommonAttributes/Extra.xml', 'DefinedTypes/Outer.xml'].map(file => path.join(e.dir, file)),
			...[...definitions.values()].flat().map(item => item.target.metadata!.objectFile)]) {
			const version = await versions.persistedVersion(projects.fileUri(file), false, true);
			const key = identity.keyOfPath(file);
			if (version && !excluded.has(key)) { files.set(key, version); }
		}
		const common = identity.keyOfPath(path.join(e.dir, 'CommonAttributes/Extra.xml'));
		state.common = JSON.stringify(files.has(common) ? [[common, files.get(common)]] : []);
		const current = { id: inputs.nextSurvey(), revision: state.revision, versions: files, excluded,
			includes: (_root: string, file: string) => !excluded.has(identity.keyOfPath(file)) };
		for (const root of inputs.paths.roots) { inputs.surveys.set(root.key, current); }
	};
	await survey();
	const subject = await loadSubject<{ QueryMetadataSource: typeof QueryMetadataSource }>('sources/metadata/queries/queryMetadataSource.ts', {
		'node:path': path, '../../../../../shared/objectPaths': paths,
		'../../../analysis/sdbl/queryTableSchema': queryTableSchema, '../../../core/sourceError': errors, '../../../cache/cache': caches,
		'../../../core/identity': identity, '../../freshness/inputs': freshness, '../../project/sourcePaths': projects,
		'../../project/sourceOwnership': ownership, '../composition/metadataEffectiveProperties': effectiveProperties,
		'../metadataInventory': { metadataSource },
		'../../../cache/hostCache': { createPendingHostCache },
		'./queryMetadataComposition': composition, './queryDefinitionInputs': definitionInputs,
		'../isAdopted': adoption,
		'./queryMetadataDto': { ...dto, readQueryMetadataNames: async () => {
			if (dictionary && !await dictionary.read()) { return undefined; }
			const balance = { ru: 'Остатки', en: 'Balance' };
			return { objects: new Map([[kind.ru.toLowerCase(), kind], [kind.en.toLowerCase(), kind]]),
				tables: new Map([['остатки', balance], ['balance', balance]]), params: new Map(), standardTabularSections: new Map() };
		} },
	});
	const Reads = await metadataReadsFixture(async (_params, options) => {
		tokens.push(options.token);
		(++reads === 1 ? started : nextRead).resolve();
		await release.promise;
		if (state.cancelProvider) { throw new errors.SourceDataError('cancelled', 'provider'); }
		return { exitCode: 0, stdout: JSON.stringify(state.dto) };
	});
	const reader = new Reads(context);
	const cached = reader.cached.bind(reader);
	reader.cached = (...args) => {
		const result = cached(...args);
		if (args[0][0] === 'query-tables') {
			if (++requests === 2) { joined.resolve(); }
			if (requests === 3) { third.resolve(); }
		}
		return result;
	};
	readers.push(reader, metadata.reads);
	const source = new subject.QueryMetadataSource(reader, metadata, () => state.revision);
	const layer = source['readLayer'].bind(source);
	source['readLayer'] = (...args) => { layers++; return layer(...args); };
	const provider = Object.assign(metadata, { readQueryTable: source.read.bind(source), readQueryFieldType: source.fieldType.bind(source) });
	const host = () => new TargetSources(e.project, e.target, provider, uri => e.store.fileGeneration(uri), createConfigurationCache());
	const read = (cancellation = token, uris: string[] = [], forMember = false) => source.read(e.project, e.target, name,
		uri => {
			uris.push(identity.canonicalFileUri(uri));
			return freshness.diskVersion(vscode.Uri.parse(uri).fsPath);
		}, cancellation, undefined, forMember);
	return { read, host, addDefinition, definitions, main, target, name, source, provider, operations: () => [objects, layers, reads], started, joined, nextRead, third, release, tokens, state,
		reads: () => reads, survey, fileChanged: (file: string) => reader.fileChanged(file, false) };
}

const readers: vscode.Disposable[] = [];

suite('Code Style: совместное чтение схем запросов', () => {
	let e: Environment;
	setup(async () => { e = await environment(); });
	teardown(async () => {
		for (const reader of readers.splice(0)) { reader.dispose(); }
		await e.cleanup();
	});

	test('S9 проверяет исходный DTO до потери повреждённых записей и скрытых ссылок', async function () {
		this.timeout(15000);
		const { main, state, read, release, reads, addDefinition, survey } = await querySource(e);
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
						const type = typed({ [key]: [composition.source, composition.source.toLowerCase()] });
						valid.push(key === 'typeSets' ? { ...type, typeCompositions: [composition] } : type);
					}
					broken.push(typed({ [key]: ['unsupported'] }));
					if (key === 'typeSets') { broken.push(typed({ typeSets: ['cfg:Characteristic.X'] })); }
				}
				broken.push(typed({ typeIds: ['opaque'] }), typed({ types: 123 }), typed('unknown'));
			}
		}
		for (const candidate of [...broken, ...valid]) {
			const before = reads();
			await e.write('AccountingRegisters/Test.xml', String(before));
			await survey();
			state.dto = candidate;
			await read();
			state.dto = good;
			const corrected = await read();
			const retain = valid.includes(candidate);
			assert.strictEqual(reads() - before, retain ? 1 : 2, JSON.stringify(candidate));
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
				const response = await source.request(req, token, token);
				assert.ok(response && 'schema' in response);
				assert.strictEqual(!!response.schema, !table.endsWith('.Absent'));
				const usedQueryReads = [queryReadKey(req)];
				expected.push(await source.dependencies({ ...pair, usedQueryReads }));
				assert.deepStrictEqual(await source.dependencies({ ...pair, ruleId: 'copy', usedQueryReads }), expected[0]);
			}
			const chartUri = identity.canonicalFileUri(projects.fileUri(path.join(e.dir, 'ChartsOfAccounts', 'Test.xml')));
			assert.ok(expected[0].some(dep => dep.version === null && dep.uri === chartUri));
			assert.ok('types' in (await source.request({ ...request(main.name), full: true, typesOnly: true }, token, token))!);
			assert.deepStrictEqual(operations(), [1, 1, 1]);
			await assert.rejects(source.dependencies({ ...pair, usedQueryReads: ['group:AccountingRegister.test'] }), { code: 'workerFailed' });
			await assert.rejects(source.request({ kind: 'readQueryType', table: main.name, field: 'Absent' }, token, token), { code: 'workerFailed' });
			await host().request(request(main.name), token, token);
			assert.deepStrictEqual(operations(), [2, 2, 1]);
			await e.write('ChartsOfAccounts/Test.xml');
			state.revision++;
			await assert.rejects(source.request(request(main.name + '.Other'), token, token), { code: 'staleSource' });
		});
	}

	for (const size of [1, 3, 19, 20]) {
		test('#79: Host возвращает один ответ на ' + size + ' схем, отмена при 20', async () => {
			const stop = new vscode.CancellationTokenSource();
			const gates = Array.from({ length: size }, () => deferred<void>());
			const started: number[] = [];
			const host = new TargetSources(e.project, e.target, {
				kind: 'bsl', read: async () => assert.fail(), enumerate: async () => assert.fail(),
				readQueryTable: async (_, __, name) => {
					const i = Number(name[1].slice(1));
					started.push(i);
					await gates[i].promise;
					if (i === 5) { throw new errors.SourceDataError('sourceReadFailed', '5'); }
					return undefined;
				},
			}, () => 0, createConfigurationCache());
			const items = gates.map((_, i) => ({ kind: 'readQueryTable' as const, name: ['Catalog', 'T' + i] }));
			let replies = 0;
			const pending = host.request({ kind: 'readKnownBatch', items }, stop.token, token, 'rule')
				.then(result => { replies++; return result; });
			try {
				assert.deepStrictEqual(started, [...items.keys()].slice(0, 4));
				if (size === 20) { stop.cancel(); }
				const rejected = size === 20 && assert.rejects(pending, { code: 'cancelled' });
				for (const gate of gates.slice(1)) { gate.resolve(); }
				await nextTurn();
				assert.strictEqual(replies, 0);
				assert.deepStrictEqual(started, [...items.keys()].slice(0, size === 20 ? 4 : size));
				gates[0].resolve();
				if (rejected) { await rejected; return; }
				const result = await within(pending);
				assert.ok('kind' in result && result.kind === 'knownBatchResult');
				assert.strictEqual(replies, 1);
				assert.strictEqual(result.settledOrder.at(-1), 0);
				assert.deepStrictEqual([...result.settledOrder].sort((a, b) => a - b), [...items.keys()]);
				assert.deepStrictEqual(result.items.map(item => item.ok ? item.value : item.message),
					items.map((_, i) => i === 5 ? '5' : { schema: undefined }));
			} finally {
				for (const gate of gates) { gate.resolve(); }
				stop.dispose();
			}
		});
	}

	test('#71: typesOnly отклоняет перестановку полей между чтениями одной таблицы', async () => {
		const name = ['Catalog', 'Goods'];
		let calls = 0;
		const provider: SourceProvider = {
			kind: 'bsl', read: async () => assert.fail(), enumerate: async () => assert.fail(),
			readQueryTable: async () => {
				const names = ++calls === 1 ? ['Code', 'Name'] : ['Name', 'Code'];
				return { name: name.join('.'), object: name.join('.'), objectKind: 'Catalog', kind: 'main', complete: true,
					fields: names.map(name => ({ name, kind: 'attribute' })), parameters: [] };
			},
		};
		const host = new TargetSources(e.project, e.target, provider, () => 0, createConfigurationCache());
		const request = { kind: 'readQueryTable' as const, name };
		await host.request(request, token, token);
		await assert.rejects(host.request({ ...request, full: true, typesOnly: true }, token, token), { code: 'staleSource' });
		assert.strictEqual(calls, 2);
	});

	test('#71: слои S9 делят чтение неизвестной схемы Designer одной конфигурации', async () => {
		await e.write('Configuration.xml', '<MetaDataObject version="2.17"/>');
		const layers = [await querySource(e), await querySource(e, undefined, 'Second')];
		for (const h of layers) {
			h.target.metadata.schemaVersion = undefined;
			h.release.resolve();
		}
		const schemas = layers.map(h => mock.method(h.provider, 'schemaVersion'));
		try {
			const tables = await Promise.all(layers.map(h => h.read()));
			assert.deepStrictEqual(tables.map(table => table?.name), layers.map(h => h.main.name));
			const [first, second] = schemas.map(spy => spy.mock.calls[0].result);
			assert.ok(first instanceof Promise);
			assert.strictEqual(first, second);
			assert.strictEqual(await first, 'V2_17');
		} finally { schemas.forEach(spy => spy.mock.restore()); }
	});

	for (const change of ['общий реквизит', 'определение']) {
		test('#71: S9 повторяет команду после непригодного обновления, вход — ' + change, async () => {
			const h = await querySource(e);
			await h.addDefinition(defined);
			h.release.resolve();
			const valid = (type: string) => ({ object: h.main.name, kind: 'AccountingRegister',
				tables: [{ ...h.main, fields: [entry(defined.source)] }],
				typeCompositions: [{ source: defined.source, types: [type] }] });
			h.state.dto = valid('xs:string');
			assert.deepStrictEqual((await h.read())?.typeCompositions?.[0].types, ['xs:string']);
			const common = change === 'общий реквизит';
			await e.write(common ? 'CommonAttributes/Extra.xml' : defined.file, 'changed');
			await h.survey();
			h.state.dto = common ? { ...valid('xs:string'), tables: [] } :
				{ ...valid('xs:decimal'), typeCompositions: [{ source: defined.source, typeIds: ['opaque'] }] };
			const broken = await h.read();
			assert.ok(!broken?.typeCompositions?.[0]?.types?.length);
			assert.strictEqual(h.reads(), 2);
			h.state.dto = valid('xs:decimal');
			for (let i = 0; i < 2; i++) {
				assert.deepStrictEqual((await h.read())?.typeCompositions?.[0].types, ['xs:decimal']);
				assert.strictEqual(h.reads(), 3);
			}
		});
	}

	for (const surveyed of [true, false]) {
		test('#86: событие определения до ответа Java отклоняет старый тип, есть обследование: ' + surveyed, async () => {
			const h = await querySource(e);
			const file = vscode.Uri.parse(await h.addDefinition(defined)).fsPath;
			if (!surveyed) { freshness.sourceInputs(e.project).surveys.clear(); }
			const dto = (type: string) => ({ object: h.main.name, kind: 'AccountingRegister',
				tables: [{ ...h.main, fields: [entry(defined.source)] }],
				typeCompositions: [{ source: defined.source, types: [type] }] });
			h.state.dto = dto('xs:string');
			const outdated = assert.rejects(h.read(), { code: 'staleSource' });
			try {
				await within(h.started.promise);
				h.fileChanged(file);
				h.release.resolve();
				await outdated;
				h.state.dto = dto('xs:decimal');
				assert.deepStrictEqual((await h.read())?.typeCompositions?.[0].types, ['xs:decimal']);
				assert.strictEqual(h.reads(), 2);
				if (surveyed) {
					assert.deepStrictEqual((await h.read())?.typeCompositions?.[0].types, ['xs:decimal']);
					assert.strictEqual(h.reads(), 2);
					h.fileChanged(file);
					h.state.dto = dto('xs:boolean');
					assert.deepStrictEqual((await h.read())?.typeCompositions?.[0].types, ['xs:boolean']);
					assert.strictEqual(h.reads(), 3);
				}
			} finally { h.release.resolve(); }
		});
	}

	for (const incompleteNeighbors of [false, true]) {
		test('#71: доступная часть прямых определений, неполные соседи ' + incompleteNeighbors, async () => {
			const h = await querySource(e);
			const visible = identity.canonicalFileUri(await h.addDefinition(defined));
			const hidden = identity.canonicalFileUri(await h.addDefinition(chart));
			const hiddenFile = vscode.Uri.parse(hidden).fsPath;
			const excluded = new Set([identity.keyOfPath(hiddenFile)]);
			h.state.dto = { object: h.main.name, kind: 'AccountingRegister',
				tables: [{ ...h.main, fields: [entry(defined.source)], params: [entry(chart.source)] }],
				typeCompositions: [defined, chart].map(({ source }) => ({ source, types: ['xs:string'] })) };
			h.release.resolve();
			const read = (host: TargetSources) => host.request({ kind: 'readQueryTable', name: h.name, full: true }, token, token);
			const version = await versions.persistedVersion(visible);
			for (const count of [1, 2]) {
				await h.survey(excluded);
				if (incompleteNeighbors) { h.state.common = undefined; }
				const host = h.host(), calls = sourceCalls();
				try {
					const response = await read(host);
					assert.ok(response && 'schema' in response && response.schema);
					assert.deepStrictEqual(response.schema.typeCompositions?.map(item => item.source), [defined.source]);
					const deps = await dependencies(host, h.name);
					assert.strictEqual(deps.find(dep => dep.uri === visible)?.version, version);
					assert.ok(!deps.some(dep => dep.uri === hidden));
					assert.strictEqual(calls.stat(hiddenFile), 0);
					assert.strictEqual(h.reads(), count);
				} finally { calls.restore(); }
			}
			const docs = mock.getter(vscode.workspace, 'textDocuments', () =>
				[{ isDirty: true, uri: vscode.Uri.parse(visible) } as vscode.TextDocument]);
			try { await assert.rejects(read(h.host()), { code: 'dirtySource' }); }
			finally { docs.mock.restore(); }
		});
	}

	for (const conflict of [false, true]) {
		test('#71: присоединение факта к незавершённому stat, конфликт ' + conflict, async () => {
			const uri = projects.fileUri(await e.write('Related.xml'));
			const file = vscode.Uri.parse(uri).fsPath;
			const version = await versions.persistedVersion(uri);
			const inputs = new freshness.TargetInputs(e.project, e.target, () => 1);
			const reader = new InputGroup(inputs).reader();
			const calls = sourceCalls();
			try {
				const pending = reader(uri);
				const joined = definitionInputs.registerInputs(new Map([[identity.keyOfPath(file), conflict ? 'other' : version]]), reader);
				if (conflict) {
					await Promise.all([pending, joined].map(result => assert.rejects(result, { code: 'staleSource' })));
				} else {
					await joined;
					assert.strictEqual(await pending, version);
				}
				assert.strictEqual(calls.stat(file), 1);
			} finally { calls.restore(); }
		});
	}

	for (const change of ['revision', 'common', 'schema', 'object']) {
		test('Повторное обследование и изменение ' + change, async () => {
			const { state, host, release, name, operations, target, survey } = await querySource(e);
			release.resolve();
			const read = () => host().request({ kind: 'readQueryTable', name }, token, token);
			await read();
			if (change === 'revision') { state.revision++; }
			if (change === 'common') { await e.write('CommonAttributes/Extra.xml'); }
			if (change === 'object') { await e.write('AccountingRegisters/Test.xml', 'updated'); }
			if (change === 'schema') { target.metadata.schemaVersion = 'V2_18'; }
			await survey();
			await read();
			assert.deepStrictEqual(operations(), [2, 2, change === 'revision' ? 1 : 2]);
		});
	}

	const dependencies = (source: TargetSources, name: string[], ruleId = 'test-a', full = true) =>
		source.dependencies({ ruleId, status: 'completed', definitionRevision: 1,
			settingsRevision: 'r1', sourceVersion: 'v', usedInputs: [], issues: [], usedRelatedUris: [],
			usedQueryReads: [queryReadKey({ kind: 'readQueryTable', name, full: full || undefined })] });

	for (const upgrade of [false, true]) {
		for (const present of [false, true]) {
			const order = upgrade ? 'names → typesOnly' : 'full';
			test('#71: ' + order + ' → отдельное поле, определение ' + (present ? 'вне дерева' : 'отсутствует'), async () => {
				const h = await querySource(e);
				if (present) { await e.write(defined.file, 'xs:string'); }
				const neighbor = await e.write('DefinedTypes/Outer.xml', 'xs:decimal');
				await h.survey();
				const uri = identity.canonicalFileUri(projects.fileUri(path.join(e.dir, defined.file)));
				const other = identity.canonicalFileUri(projects.fileUri(neighbor));
				const version = await versions.persistedVersion(uri, false, true);
				const outer = 'cfg:DefinedType.Outer';
				h.state.dto = { object: h.main.name, kind: 'AccountingRegister',
					tables: [{ ...h.main, fields: [entry(defined.source), { ...entry(outer), name: 'Other' }] }],
					typeCompositions: [{ source: defined.source, types: ['xs:string'] }, { source: outer, types: ['xs:decimal'] }] };
				// Logical lookup must not supply a missing physical dependency in this test.
				h.provider.objects.type = async () => ({ status: 'skipped', reason: 'Нет определения в логическом составе' });
				h.release.resolve();
				const host = h.host();
				const table = { kind: 'readQueryTable', name: h.name } as const;
				const field = { kind: 'readQueryType', table: h.main.name, field: 'Value' } as const;
				if (upgrade) { await host.request(table, token, token); }
				await host.request({ ...table, full: true, typesOnly: upgrade || undefined }, token, token);
				await host.request(table, token, token);
				await host.request(field, token, token);
				const names = await dependencies(host, h.name, 'names', false);
				const full = await dependencies(host, h.name, 'full');
				const typed = await host.dependencies({ ruleId: 'field', status: 'completed', definitionRevision: 1,
					settingsRevision: 'r1', sourceVersion: 'v', usedInputs: [], issues: [], usedRelatedUris: [],
					usedQueryReads: [queryReadKey(table), queryReadKey(field)] });
				assert.ok(!names.some(dep => dep.uri === uri || dep.uri === other));
				assert.ok(full.some(dep => dep.uri === other));
				assert.strictEqual(full.find(dep => dep.uri === uri)?.version, version);
				assert.strictEqual(typed.find(dep => dep.uri === uri)?.version, version);
				assert.ok(!typed.some(dep => dep.uri === other));
				assert.deepStrictEqual(h.operations(), [1, 1, 1]);
			});
		}
	}

	for (const mode of ['names', 'full', 'typesOnly']) {
		test('#71: смена обследования без события — ' + mode, async () => {
			e.project.layout.extensions.push({ dir: e.dir + '.Extra', name: 'Extra', format: 'designer', isExtension: true });
			const h = await querySource(e);
			await e.write(defined.file, 'xs:string');
			await h.survey();
			h.state.dto = { object: h.main.name, kind: 'AccountingRegister',
				tables: [{ ...h.main, fields: [entry(defined.source)] }],
				typeCompositions: [{ source: defined.source, types: ['xs:string'] }] };
			h.provider.objects.type = async () => assert.fail('Устаревшее определение дошло до логического поиска');
			h.release.resolve();
			const host = h.host();
			const table = { kind: 'readQueryTable', name: h.name } as const;
			if (mode !== 'full') { await host.request(table, token, token); }
			if (mode !== 'names') {
				await host.request({ ...table, full: true, typesOnly: mode === 'typesOnly' || undefined }, token, token);
			}
			const inputs = freshness.sourceInputs(e.project);
			const extra = inputs.paths.roots.find(root => root.kind === 'extension')!;
			inputs.surveys.delete(extra.key);
			await host.request({ ...table, name: ['AccountingRegister', 'Test'] }, token, token);
			await e.write(defined.file, 'xs:decimal');
			await h.survey();
			const stale = { code: 'staleSource' };
			await assert.rejects(host.request({ kind: 'readQueryType', table: h.main.name, field: 'Value' }, token, token), stale);
			await assert.rejects(host.request({ ...table, name: [...h.name, 'Rows'] }, token, token), stale);
			assert.deepStrictEqual(h.operations(), [1, 1, 1]);

			const consumers = h.provider.consumers;
			const snapshot = consumers.queryObjects.bind(consumers);
			consumers.queryObjects = async (...args) => {
				const result = await snapshot(...args);
				await h.survey();
				return result;
			};
			await assert.rejects(h.host().request({ ...table, full: mode !== 'names' || undefined }, token, token), stale);
			assert.deepStrictEqual(h.operations(), [2, 2, 1]);
		});
	}

	test('#71: смешанный слой, два корня и два читателя без опроса файлов', async () => {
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
		const request = (target: TargetSources, name = h.name) => target.request({ kind: 'readQueryTable', name, full: true }, token, token);
		const a = h.host(), b = h.host(), calls = sourceCalls();
		const check = () => {
			assert.strictEqual(calls.roots(), 0);
			assert.deepStrictEqual(calls.stats(e.root), []);
			assert.deepStrictEqual(files.map(calls.real), [0, 0, 0, 0]);
			assert.deepStrictEqual(files.map(calls.last), [0, 0, 0, 0]);
		};
		try {
			const first = request(a);
			await within(h.started.promise);
			const second = request(b);
			await within(h.joined.promise);
			check();
			h.release.resolve();
			await Promise.all([first, second]);
			assert.deepStrictEqual(h.operations(), [2, 2, 1]);
			const deps = await dependencies(a, h.name);
			assert.deepStrictEqual(await dependencies(b, h.name), deps);
			for (const file of files) {
				const dep = deps.find(dep => dep.uri === identity.canonicalFileUri(projects.fileUri(file)));
				if (file.startsWith(extension.root)) { assert.strictEqual(dep, undefined); }
				else { assert.ok(dep?.version); }
			}
			await request(a);
			await request(a, [...h.name, 'Rows']);
			await request(h.host());
			assert.deepStrictEqual(h.operations(), [3, 3, 1]);
			check();
		} finally { h.release.resolve(); calls.restore(); }
	});

	test('#71: согласование известных фактов сохраняет исходное поколение и различает отсутствие', async () => {
		const h = await querySource(e), host = h.host();
		const uri = await h.addDefinition(defined);
		const key = identity.keyOfPath(vscode.Uri.parse(uri).fsPath);
		const reader = host['metadataConsumer']().fileVersion;
		const version = await reader(uri);
		const initial = host['inputs'].files.get(identity.canonicalFileUri(uri))!;
		await e.write(defined.file, 'changed-without-event');
		const calls = sourceCalls();
		try {
			await definitionInputs.registerInputs(new Map([[key, version]]), reader);
			for (const different of [null, 'different']) {
				await assert.rejects(definitionInputs.registerInputs(new Map([[key, different]]), reader), { code: 'staleSource' });
			}
			assert.strictEqual(host['inputs'].files.get(identity.canonicalFileUri(uri)), initial);
			assert.strictEqual(await reader(uri), version);
			assert.strictEqual(initial.generation, 0);
			assert.deepStrictEqual(calls.stats(e.root), []);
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
			const other = await querySource({ ...e, project: { ...e.project } }, undefined, 'Independent');
			other.release.resolve();
			await other.read();
			const read = async (target: TargetSources, name: string[], full?: true) => {
				const result = await target.request({ kind: 'readQueryTable', name, full }, token, token);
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
				const names = await dependencies(target, h.name, 'test-a', false);
				const deps = await dependencies(target, rows, 'test-b');
				assert.ok(!names.some(dep => uris.some(uri => identity.canonicalFileUri(uri) === dep.uri)));
				assert.ok(!deps.some(dep => dep.usages?.some(u => u.reason === 'content')));
				for (const uri of uris) {
					assert.strictEqual(deps.find(dep => dep.uri === identity.canonicalFileUri(uri))?.version, await versions.persistedVersion(uri));
				}
				return { target, deps, schema };
			};
			await check(1, 1);
			let ready = await check(2, 1);
			assert.ok(await e.store.commit(await e.ticket(1, 'test-b'), [e.issue('independent', 'test-b')]));
			for (const [i, input] of inputs.entries()) {
				const ticket = withFacts({ ...await e.ticket(i + 1), dependencies: ready.deps });
				assert.ok((await e.store.commitTarget([{ ticket, status: 'completed', issues: [e.issue()] }]))[0].applied);
				await e.write(input.file, 'xs:decimal');
				compositions[i].types = ['xs:decimal'];
				h.state.revision++;
				await h.survey();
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
			await h.survey();
			// MD-Sparrow по-прежнему возвращает оба состава.
			const target = h.host();
			for (const name of [h.name, [...h.name, 'Rows']]) {
				const result = await target.request({ kind: 'readQueryTable', name, full: true }, token, token);
				assert.ok(result && 'schema' in result && result.schema);
				if (name === h.name) { assert.strictEqual(result.schema.nestedTables?.length, 1); }
				for (const table of [result.schema, ...result.schema.nestedTables ?? []]) {
					assert.deepStrictEqual(table.typeCompositions?.map(c => [c.source, c.types]), [[kept.source, ['xs:decimal']]]);
				}
				const deps = await dependencies(target, name);
				assert.strictEqual(deps.find(dep => dep.uri === identity.canonicalFileUri(removed))?.version, null);
				assert.strictEqual(deps.find(dep => dep.uri === identity.canonicalFileUri(remaining))?.version, await versions.persistedVersion(remaining));
			}
			assert.deepStrictEqual(h.operations(), [3, 3, 2]);
			assert.strictEqual(before.typeCompositions?.length, 2);
		});
	}

	for (const { source, file } of [defined, chart]) {
		for (const part of ['params', 'fields']) {
			test('S9: отсутствие, создание, замена и удаление ' + source + ' в ' + part + ' при прежнем S1', async () => {
				const { host, main, state, release, name, operations, survey } = await querySource(e);
				release.resolve();
				const uri = projects.fileUri(path.join(e.dir, file));
				const check = async (value: string | undefined, sends: number) => {
					await survey();
					state.dto = { object: main.name, kind: 'AccountingRegister', tables: [{ ...main, [part]: [entry(source)] }],
						...(value && { typeCompositions: [{ source, types: [value] }] }) };
					const target = host();
					const result = await target.request({ kind: 'readQueryTable', name, full: true }, token, token);
					assert.ok(result && 'schema' in result && result.schema);
					assert.strictEqual(result.schema.typeCompositions?.[0]?.types?.[0], value);
					const deps = await dependencies(target, name);
					assert.strictEqual(deps.find(dep => dep.uri === identity.canonicalFileUri(uri))?.version, await versions.persistedVersion(uri, false, true));
					if (value) { assert.ok(!deps.some(dep => dep.usages?.some(u => u.reason === 'content'))); }
					assert.strictEqual(operations()[2], sends);
				};
				await check(undefined, 1);
				await check(undefined, 1);
				await e.write(file, 'xs:string');
				await check('xs:string', 2);
				await check('xs:string', 2);
				await e.write(file, 'xs:decimal');
				await check('xs:decimal', 3);
				await check('xs:decimal', 3);
				await fs.unlink(path.join(e.dir, file));
				await check(undefined, 4);
				await check(undefined, 4);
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
			if (change) { await e.write(chart.file, 'xs:decimal'); await h.survey(); }
			h.release.resolve();
			for (const [result, files] of [[first, a], [second, b]] as const) {
				if (change) { await assert.rejects(result, { code: 'staleSource' }); }
				else {
					assert.ok((await result)?.complete);
					assert.ok(uris.every(uri => files.includes(identity.canonicalFileUri(uri))));
				}
			}
			assert.deepStrictEqual(h.operations(), [2, 2, 1]);
		});
	}

	test('Команда CF учитывает отсутствие и появление прямого определения только своего слоя', async () => {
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
			await target.request({ kind: 'readQueryTable', name: h.name, full: true }, token, token);
			const deps = await dependencies(target, h.name);
			assert.strictEqual(deps.find(dep => dep.uri === identity.canonicalFileUri(cf))?.version, await versions.persistedVersion(cf, false, true));
			assert.ok(!deps.some(dep => dep.uri === identity.canonicalFileUri(edt)));
			assert.strictEqual(h.operations()[2], sends);
			if (h.operations()[0] === 2) { await e.write(chart.file); await h.survey(); }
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
		await h.survey();
		await h.read(token, files);
		assert.ok(!files.includes(identity.canonicalFileUri(uri)));
		assert.deepStrictEqual(h.operations(), [2, 2, 1]);
	});

	for (const outcome of ['success', 'undefined', 'error']) {
		test('ID-042-08-0005: отказ словаря позволяет общий повтор с независимой отменой, результат ' + outcome, async () => {
			const old = deferred<void>(), current = deferred<void>();
			let reads = 0;
			const h = await querySource(e, {
				async read() {
					switch (++reads) {
						case 1: await old.promise; throw new Error('A₁');
						case 2:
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
			old.resolve();
			await firstRejected;
			const second = h.read();
			const third = h.read();
			const cancellation = new vscode.CancellationTokenSource();
			try {
				const cancelled = outcome === 'error' && h.read(cancellation.token);
				const requests = outcome === 'error' ? Promise.all([
					assert.rejects(second, { code: 'sourceReadFailed', message: 'A₂' }),
					assert.rejects(third, { code: 'sourceReadFailed', message: 'A₂' }),
				]) : Promise.all([second, third]);
				await nextTurn();
				assert.strictEqual(reads, 2);
				cancellation.cancel();
				current.resolve();
				if (cancelled) { await assert.rejects(cancelled, { code: 'cancelled' }); }
				const [a, b] = await requests;
				assert.deepStrictEqual(a, b);
				assert.strictEqual(a && a.complete, outcome === 'success' ? true : undefined);
				assert.strictEqual((await h.read())?.complete, outcome === 'undefined' ? undefined : true);
				assert.strictEqual(reads, outcome === 'error' ? 3 : 2);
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
				assert.strictEqual(h.reads(), 1);
				const rejected = assert.rejects(cancelFirst ? first : second, { code: 'cancelled' });
				cancelled.cancel();
				await within(rejected);
				assert.strictEqual(h.tokens[0].isCancellationRequested, false);
				assert.deepStrictEqual(a, ['AccountingRegisters/Test.xml', 'ChartsOfAccounts/Test.xml']
					.map(file => identity.canonicalFileUri(projects.fileUri(path.join(e.dir, file)))));
				assert.deepStrictEqual(b, a);
				h.release.resolve();
				assert.strictEqual((await (cancelFirst ? second : first))?.complete, true);
				assert.strictEqual(h.reads(), 1);
				assert.strictEqual((await h.read())?.complete, true);
				assert.strictEqual(h.reads(), 1);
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
			assert.strictEqual(h.reads(), 1);
			const current = h.read();
			await within(h.nextRead.promise);
			h.release.resolve();
			assert.strictEqual((await current)?.complete, true);
			assert.strictEqual(h.reads(), 2);
		} finally { h.release.resolve(); a.dispose(); b.dispose(); }
	});

	for (const change of ['revision', 'survey'] as const) {
		test('Параллельные A → B → A, меняется только ' + change, async () => {
			const h = await querySource(e);
			try {
				const first = assert.rejects(h.read(), { code: 'staleSource' });
				await within(h.started.promise);
				if (change === 'revision') { h.state.revision++; }
				const inputs = freshness.sourceInputs(e.project);
				const previous = new Map(inputs.surveys);
				await h.survey();
				const stale = assert.rejects(h.read(), { code: 'staleSource' });
				await within(h.nextRead.promise);
				h.state.revision = 0;
				for (const [key, survey] of previous) { inputs.surveys.set(key, survey); }
				const third = h.read();
				await within(h.third.promise);
				h.release.resolve();
				await stale;
				await first;
				assert.strictEqual((await third)?.complete, true);
				assert.strictEqual(h.reads(), 3);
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
			assert.strictEqual(h.reads(), 1);
			h.state.cancelProvider = false;
			assert.strictEqual((await h.read())?.complete, true);
			assert.strictEqual(h.reads(), 2);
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
			assert.strictEqual(h.reads(), 2);
		} finally { h.release.resolve(); }
	});

	test('Появление плана счетов меняет схему при повторном обследовании', async () => {
		const h = await querySource(e);
		h.release.resolve();
		assert.strictEqual((await h.read())?.complete, true);
		await e.write('ChartsOfAccounts/Test.xml');
		assert.strictEqual((await h.read())?.complete, true);
		assert.strictEqual(h.reads(), 1);
		await h.survey();
		assert.strictEqual((await h.read())?.complete, true);
		assert.strictEqual(h.reads(), 2);
	});
});
