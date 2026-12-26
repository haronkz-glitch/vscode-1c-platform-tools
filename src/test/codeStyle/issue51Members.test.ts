import { queryReadKey } from '../../features/codeStyle/core/requests/querySourceProjection';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import { queryModule, items, itemRef, partnerRef, balance } from './queryNameFixture';
import { TargetSources, createConfigurationCache } from '../../features/codeStyle/execution/targetSources';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { mock } from 'node:test';
import { serialize } from 'node:v8';
import type { Worker } from 'node:worker_threads';
import type { DeclaredMember } from '../../features/codeStyle/analysis/metadata/metadataMembers';
import { resolveValueType } from '../../features/codeStyle/analysis/metadata/resolveTypes';
import { CodeStyleEngine } from '../../features/codeStyle/execution/engine';
import { metadataMemberTransport, omittedKnownMembers } from '../../features/codeStyle/core/requests/metadataMemberTransport';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import type { SourceRequest } from '../../features/codeStyle/core/requests/targetData';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import { bslStandardAttributes } from '../../features/codeStyle/sources/metadata/bslStandardAttributes';
import { projectMembers } from '../../features/codeStyle/sources/metadata/composition/metadataMemberProjection';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { ensureOwnedUri, fileUri } from '../../features/codeStyle/sources/project/projectSource';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import type { HostMessage, WorkerMessage } from '../../features/codeStyle/workers/workerProtocol';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { effective, environment, token } from './helpers';
import { metadataRuntime, metadataWriter } from './roleRightsFormats';

const requireFile = createRequire(__filename);
const rulePath = fixturePath('codeStyle', 'issue51-members.cjs');
const rule = requireFile(rulePath) as RuleDefinition;
const fixture = fixturePath('codeStyle', 'task35-platform', 'cf');

function attribute(i: number) {
	const suffix = i.toString(16).padStart(12, '0');
	const name = i ? 'Сосед' + i : 'ИНН';
	const type = i ? `<v8:TypeSet>cfg:DefinedType.Отдельный${i}</v8:TypeSet>` :
		'<v8:Type>xs:string</v8:Type><v8:StringQualifiers><v8:Length>12</v8:Length><v8:AllowedLength>Variable</v8:AllowedLength></v8:StringQualifiers>';
	return `<Attribute uuid="b3133ee1-ec62-46bc-aa51-${suffix}"><Properties><Name>${name}</Name><Type>${type}</Type></Properties></Attribute>`;
}

async function addDefinitions(e: Awaited<ReturnType<typeof environment>>, count: number, type = 'xs:decimal') {
	const entry = path.join(e.dir, 'Configuration.xml');
	const configuration = await fs.readFile(entry, 'utf8');
	const names = Array.from({ length: count }, (_, i) => 'Отдельный' + (i + 1));
	await fs.writeFile(entry, configuration.replace(/<\/ChildObjects>/u,
		names.map(name => `<DefinedType>${name}</DefinedType>`).join('') + '</ChildObjects>'));
	await Promise.all(names.map((name, i) => e.write(`DefinedTypes/${name}.xml`,
		'<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.21">' +
		`<DefinedType uuid="b3133ee3-ec62-46bc-aa51-${i.toString(16).padStart(12, '0')}">` +
		`<Properties><Name>${name}</Name><Type><v8:Type>${type}</v8:Type></Type></Properties></DefinedType></MetaDataObject>`)));
}

async function queryDefinitionFixture(e: Awaited<ReturnType<typeof environment>>, virtual = false) {
	await fs.cp(fixture, e.dir, { recursive: true });
	await addDefinitions(e, 2, partnerRef);
	const owner = path.join(e.dir, virtual ? 'AccumulationRegisters/ОстаткиТоваров.xml' : 'Catalogs/Номенклатура.xml');
	const xml = await fs.readFile(owner, 'utf8');
	await fs.writeFile(owner, virtual
		? xml.replace('<v8:Type>' + itemRef + '</v8:Type>', '<v8:TypeSet>cfg:DefinedType.Отдельный1</v8:TypeSet>')
		: xml.replace('</ChildObjects>', attribute(1) + attribute(2) + '</ChildObjects>'));
	const file = path.join(e.dir, 'DefinedTypes/Отдельный1.xml');
	const definition = await fs.readFile(file, 'utf8');
	const provider = new MetadataSourceProvider(createMockExtensionContext(e.root, e.root));
	const bsl = new BslSourceProvider(provider, provider.queryMetadata);
	return { provider, bsl, file, definition };
}

suite('Code Style #71: раскрытие DefinedType после запроса имён', () => {
	for (const [id, query, expected] of [
		['query-ambiguous-field', 'ВЫБРАТЬ Н.Сосед1.Код ИЗ ' + items + ' КАК Н', 0],
		['query-composite-reference-field-coverage', 'ВЫБРАТЬ Н.Сосед1.ТолькоУКонтрагента ИЗ ' + items + ' КАК Н', 1],
		['virtual-table-filters', 'ВЫБРАТЬ О.Номенклатура ИЗ ' + balance + '() КАК О ГДЕ О.Номенклатура ССЫЛКА ' + items, 1],
	] as const) {
		test(id + ' в Host и Worker', async function () {
			const jar = process.env.MD_SPARROW_JAR;
			if (!jar) { this.skip(); }
			this.timeout(60_000);
			const e = await environment();
			const config = metadataRuntime(e.root, jar);
			const pool = new WorkerPool(fixturePath('../../../out/codeStyle/worker.js'), 1);
			try {
				const { bsl, file, definition } = await queryDefinitionFixture(e, id === 'virtual-table-filters');
				await fs.writeFile(file, definition.replace('</Type>', '<v8:Type>' + itemRef + '</v8:Type></Type>'));
				const moduleFile = await e.write('CommonModules/Test/Ext/Module.bsl', queryModule(query));
				const { targets: [target] } = await bsl.enumerate(e.project, { files: [fileUri(moduleFile)] }, token);
				const script = fixturePath('../../../user-rules', id + '.js');
				const check = requireFile(script) as RuleDefinition;
				const bindings = new Map([[id, { id, kind: 'module' as const, definitionRevision: 1, path: script, fingerprint: fingerprint(script) }]]);
				const engine = new CodeStyleEngine();
				await pool.start();
				const run = (worker: boolean) => engine.checkTarget(e.project, target, bsl, [check], { [id]: effective },
					token, () => 0, undefined, undefined, worker ? { runId: id, bindings, pool, dispatch: (_token, start) => start() } : undefined);
				const host = await run(false);
				assert.deepEqual(await run(true), host);
				const [pair] = host.pairs;
				assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
				assert.deepEqual([pair.issues.length, pair.unchecked?.map(item => item.code) ?? []], [expected, []]);
				const paths = pair.dependencies.map(dep => decodeURI(dep.uri).toLowerCase());
				assert.ok(paths.some(uri => uri.endsWith('/definedtypes/отдельный1.xml')));
				assert.ok(!paths.some(uri => uri.endsWith('/definedtypes/отдельный2.xml')));
			} finally {
				config.mock.restore();
				await pool.dispose();
				await stopMdSparrowResidents();
				await e.cleanup();
			}
		});
	}

	test('Имена без определений и тип отдельного поля после повторного обследования', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(60_000);
		const e = await environment();
		const config = metadataRuntime(e.root, jar);
		try {
			const { provider, bsl, file, definition } = await queryDefinitionFixture(e);
			for (const type of [partnerRef, itemRef]) {
				if (type === itemRef) { await fs.writeFile(file, definition.replace(partnerRef, itemRef)); }
				assert.ok((await provider.enumerate(e.project, {}, token)).complete);
				const host = new TargetSources(e.project, e.target, bsl, () => 0, createConfigurationCache());
				const table = { kind: 'readQueryTable', name: items.split('.') } as const;
				const field = { kind: 'readQueryType', table: items, field: 'Сосед1' } as const;
				const names = await host.request(table, token, token);
				assert.ok(names && 'schema' in names && names.schema?.fields.some(f => f.name === field.field && !f.type));
				const value = await host.request(field, token, token);
				assert.ok(value && 'type' in value && value.status === 'ready' && value.complete);
				assert.deepEqual(value.type.alternatives.map(alt => alt.name), [type]);
				const pair = { status: 'completed', definitionRevision: 1, settingsRevision: 'r1', sourceVersion: 'v',
					usedInputs: [], issues: [], usedRelatedUris: [] } as const;
				const namesOnly = await host.dependencies({ ...pair, ruleId: 'names', usedQueryReads: [queryReadKey(table)] });
				const typed = await host.dependencies({ ...pair, ruleId: 'typed', usedQueryReads: [queryReadKey(table), queryReadKey(field)] });
				const definitions = (deps: typeof typed) => deps.filter(dep => dep.uri.includes('/definedtypes/')).map(dep => dep.uri);
				assert.deepEqual(definitions(namesOnly), []);
				assert.deepEqual(definitions(typed), [canonicalFileUri(fileUri(file))]);
			}
		} finally {
			config.mock.restore();
			await stopMdSparrowResidents();
			await e.cleanup();
		}
	});
});

suite('Code Style #51: выборка реквизитов', () => {
	test('S9: создание, повтор, изменение и удаление прямого определения', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(60_000);
		const e = await environment();
		const config = metadataRuntime(e.root, jar);
		try {
			await fs.cp(fixture, e.dir, { recursive: true });
			await addDefinitions(e, 1, 'xs:string');
			const catalog = path.join(e.dir, 'Catalogs/Номенклатура.xml');
			const xml = await fs.readFile(catalog, 'utf8');
			await fs.writeFile(catalog, xml.replace('</ChildObjects>', attribute(1) + '</ChildObjects>'));
			const file = path.join(e.dir, 'DefinedTypes/Отдельный1.xml');
			const template = await fs.readFile(file, 'utf8');
			await fs.unlink(file);
			let revision = 0;
			const metadata = new MetadataSourceProvider(createMockExtensionContext(e.root, e.root), () => revision);
			const bsl = new BslSourceProvider(metadata, metadata.queryMetadata);
			const engine = new CodeStyleEngine();
			const check = async (expected?: string) => {
				const target = { ...e.target };
				const read = (member: boolean) => metadata.queryMetadata.read(e.project, target, ['Catalog', 'Номенклатура'],
					uri => ensureOwnedUri(e.project, uri), token, {}, member);
				const table = await read(false);
				assert.ok(table);
				assert.deepEqual(table, await read(true));
				const composition = table.typeCompositions?.find(item => item.source === 'cfg:DefinedType.Отдельный1');
				assert.deepEqual(composition?.types, expected ? [expected] : undefined);
				const field = table.fields.find(item => item.name === 'Сосед1')!;
				assert.ok(field);
				const type = await metadata.queryMetadata.fieldType(e.project, target, table, field, uri => ensureOwnedUri(e.project, uri), token, {});
				assert.ok(type.status === 'ready');
				assert.equal(type.complete, !!expected);
				if (expected) { assert.deepEqual(type.type.alternatives.map(item => item.name), [expected]); }
				const probe: RuleDefinition = { ...rule, id: 'test-a', requires: ['metadata.members'], async check({ metadata }) {
					const members = await metadata.members('Catalog.Номенклатура', { select: 'types', names: ['Сосед1'] });
					assert.ok(members.status === 'ready' && 'fields' in members);
					const resolved = members.fields[0].alternatives[0].member?.type;
					assert.equal(resolved?.complete, !!expected);
					if (expected) { assert.deepEqual(resolved?.alternatives.map(item => item.name), [expected]); }
					return [];
				} };
				const { pairs: [pair] } = await engine.checkTarget(e.project, target, bsl, [probe], { 'test-a': effective }, token, () => 0);
				assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
			};
			await check();
			await fs.writeFile(file, template);
			revision++;
			await check('xs:string');
			await check('xs:string');
			await fs.writeFile(file, template.replace('xs:string', 'xs:decimal'));
			revision++;
			await check('xs:decimal');
			await fs.unlink(file);
			revision++;
			await check();
		} finally {
			config.mock.restore();
			await stopMdSparrowResidents();
			await e.cleanup();
		}
	});

	test('#52: переопределение в CFE заменяет встроенный состав определяемого типа', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(60_000);
		const e = await environment();
		const config = metadataRuntime(e.root, jar);
		try {
			await fs.cp(fixture, e.dir, { recursive: true });
			await addDefinitions(e, 1);
			const dir = e.dir + '.Extension';
			e.project.layout.extensions.push({ dir, name: 'Extension', format: 'designer', isExtension: true });
			const write = metadataWriter((file, text) => e.write(path.relative(e.dir, path.join(dir, file)), text), 'designer');
			const adopted = '<ObjectBelonging>Adopted</ObjectBelonging>';
			await write('Configuration', 'Configuration', 1, '<DefinedType>Отдельный1</DefinedType>', adopted);
			const file = await write('DefinedType', 'Отдельный1', 2, '', adopted);
			const source = 'cfg:DefinedType.Отдельный1';
			const provider = new MetadataSourceProvider(createMockExtensionContext(e.root, e.root));
			const read = provider.read.bind(provider);
			let type = 'xs:string';
			// У Designer 0.8.0 нет свойства типа в cf-md-object-get. Проверяем контракт при его наличии.
			provider.read = async (...args) => {
				const result = await read(...args);
				if (args[1].sourceRoot !== dir) { return result; }
				return { ...result, dto: { kind: 'definedType', internalName: 'Отдельный1', objectBelonging: 'Adopted',
					definedType: { propertyStates: { type: 'Extended' }, type: { types: [type] } } } };
			};
			const check = async () => {
				const dependencies = new Set<string>();
				const result = await provider.objects.type(e.project, e.target, { typeSets: [source] },
					uri => { dependencies.add(uri); return persistedVersion(uri); }, token, {}, [{ source, types: ['xs:decimal'] }]);
				assert.ok(result.status === 'ready' && result.complete);
				assert.deepEqual(result.type.alternatives.map(value => value.name), [type]);
				assert.ok(dependencies.has(fileUri(file)));
			};
			await check();
			type = 'xs:boolean';
			await fs.appendFile(file, '\n');
			await provider.enumerate(e.project, {}, token);
			await check();
		} finally {
			config.mock.restore();
			await stopMdSparrowResidents();
			await e.cleanup();
		}
	});

	test('Состав определяемого типа из схемы владельца доступен metadata.members и #25', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(60_000);
		const e = await environment();
		const config = metadataRuntime(e.root, jar);
		const pool = new WorkerPool(fixturePath('..', '..', '..', 'out/codeStyle/worker.js'), 1);
		try {
			await fs.cp(fixture, e.dir, { recursive: true });
			await addDefinitions(e, 3, 'cfg:CatalogRef.Контрагенты');
			const catalog = path.join(e.dir, 'Catalogs/Номенклатура.xml');
			const xml = await fs.readFile(catalog, 'utf8');
			await fs.writeFile(catalog, xml.replace('</ChildObjects>', attribute(1) + attribute(2) + attribute(3) + '</ChildObjects>'));
			const file = await e.write('Catalogs/Номенклатура/Ext/ObjectModule.bsl', 'Результат = ЭтотОбъект.Сосед1.Код;');
			const provider = new MetadataSourceProvider(createMockExtensionContext(e.root, e.root));
			const bsl = new BslSourceProvider(provider);
			const { targets: [target] } = await bsl.enumerate(e.project, { files: [fileUri(file)] }, token);
			assert.ok(target);
			const engine = new CodeStyleEngine();
			const path25 = fixturePath('..', '..', '..', 'user-rules', 'read-attributes-by-reference.js');
			const script = requireFile(path25) as RuleDefinition;
			const scripts = [rule, script];
			const bindings = new Map(scripts.map(({ id }, index) => {
				const file = index ? path25 : rulePath;
				return [id, { id, kind: 'module' as const, definitionRevision: 1, path: file, fingerprint: fingerprint(file) }];
			}));
			await pool.start();
			const run = (worker: boolean, complete = true) => engine.checkTarget(e.project, target, bsl, scripts,
				{ [rule.id]: { ...effective, options: { select: 'definition', complete } }, [script.id]: effective }, token, () => 0,
				undefined, undefined, worker ? { runId: 'definition', bindings, pool, dispatch: (_token, start) => start() } : undefined);
			const writes = mock.method(requireFile('node:fs/promises') as typeof fs, 'writeFile');
			const commands = () => writes.mock.calls.filter(({ arguments: [file, text] }) =>
				String(file).includes('code-style-read-') && typeof text === 'string' && text.includes('"cf-md-query-tables"')).length;
			const members = (select: 'types' | 'presence', names = ['Сосед1', 'Сосед2'], metadataTarget = {}) =>
				provider.readMetadataMembers(e.project, target, 'Catalog.Номенклатура', undefined,
					new TargetSources(e.project, target, bsl, () => 0, createConfigurationCache())['metadataConsumer']().fileVersion,
					token, { metadataTarget }, { select, names });
			const assertType = async (name: string, type: string) => {
				const result = await members('types', [name]);
				assert.ok(result.status === 'ready' && result.complete && 'select' in result && result.select === 'types', name);
				assert.deepEqual(result.fields.map(field => field.name), [name.toLowerCase()], name);
				const [field] = result.fields;
				assert.equal(field.complete, true, name);
				assert.equal(field.alternatives.length, 1, name);
				const [alternative] = field.alternatives;
				assert.equal(alternative.state, 'present', name);
				assert.ok(alternative.member?.type.complete, name);
				assert.deepEqual(alternative.member.type.alternatives.map(item => item.name), [type], name);
			};
			try {
				const presence = await members('presence');
				assert.ok(presence.status === 'ready' && presence.complete && 'select' in presence && presence.select === 'presence');
				assert.deepEqual(presence.fields.map(field => [field.name, field.complete, field.alternatives.map(item => [item.state, 'member' in item])]),
					[['сосед1', true, [['present', false]]], ['сосед2', true, [['present', false]]]]);
				assert.equal(commands(), 0);
				const both = await members('types');
				assert.ok(both.status === 'ready' && 'select' in both && both.select === 'types' && both.fields.length === 2);
				assert.ok(both.fields.every(field => field.alternatives[0].member?.type.complete));
				assert.equal(commands(), 1);
			} finally { writes.mock.restore(); }
			const host = await run(false);
			for (const pair of host.pairs) {
				assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
				assert.deepEqual(pair.unchecked ?? [], []);
				const uris = pair.dependencies.map(dep => decodeURI(dep.uri).toLowerCase());
				assert.ok(uris.some(uri => uri.endsWith('/definedtypes/отдельный1.xml')));
				assert.ok(!uris.some(uri => uri.endsWith('/definedtypes/отдельный2.xml')));
			}
			assert.equal(host.pairs.find(pair => pair.ruleId === script.id)?.issues.length, 1);
			assert.deepEqual(await run(true), host);
			const read = provider.queryMetadata.read.bind(provider.queryMetadata);
			const first = 'cfg:DefinedType.Отдельный1';
			const second = 'cfg:DefinedType.Отдельный2';
			const schema = mock.method(provider.queryMetadata, 'read', async (...args: Parameters<typeof read>) => {
				const table = await read(...args);
				assert.ok(table?.typeCompositions?.length);
				return { ...table, typeCompositions: table.typeCompositions.map(item => item.source === first
					? { source: first, typeSets: [second] } : item) };
			});
			const nested = await run(false);
			for (const pair of nested.pairs) {
				assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
				assert.ok(pair.dependencies.some(dep => decodeURI(dep.uri).toLowerCase().endsWith('/definedtypes/отдельный2.xml')));
			}
			assert.deepEqual(await run(true), nested);
			await assertType('Сосед3', 'cfg:CatalogRef.Контрагенты');
			schema.mock.mockImplementation(async (...args: Parameters<typeof read>) => {
				const table = await read(...args);
				assert.ok(table?.typeCompositions?.length);
				return { ...table, typeCompositions: [...table.typeCompositions, { source: first, types: ['xs:string'] }] };
			});
			for (const mode of ['conflict', 'absent']) {
				if (mode === 'absent') { schema.mock.mockImplementation(async () => undefined); }
				const partial = await run(false, false);
				for (const pair of partial.pairs) {
					assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
					assert.deepEqual(pair.issues, []);
				}
				assert.deepEqual(partial.pairs.find(pair => pair.ruleId === script.id)?.unchecked?.map(item => item.code), ['type-definition']);
				assert.deepEqual(await run(true, false), partial);
			}
			schema.mock.restore();
			await assertType('Сосед1', 'cfg:CatalogRef.Контрагенты');
			const definition = path.join(e.dir, 'DefinedTypes/Отдельный2.xml');
			await fs.writeFile(definition, (await fs.readFile(definition, 'utf8')).replace('cfg:CatalogRef.Контрагенты', 'xs:string'));
			await provider.enumerate(e.project, {}, token);
			await assertType('Сосед2', 'xs:string');
			await assertType('Сосед1', 'cfg:CatalogRef.Контрагенты');
		} finally {
			config.mock.restore();
			await pool.dispose();
			await stopMdSparrowResidents();
			await e.cleanup();
		}
	});

	test('Проекции не вычисляют соседние типы и различают отсутствие, конфликт и неизвестность', async () => {
		const declared: DeclaredMember[] = Array.from({ length: 200 }, (_, i) => ({
			name: i ? 'Сосед' + i : 'ИНН', aliases: i === 1 || i === 2 ? ['Conflict'] : i ? [] : ['TaxId'],
			kind: 'attribute', description: () => i ? { typeSets: ['cfg:DefinedType.Отдельный' + i] } : { types: ['xs:string'] },
		}));
		const resolutions: string[] = [];
		const resolve = async (field: DeclaredMember) => {
			resolutions.push(field.name);
			return { name: field.name, kind: field.kind, aliases: field.aliases, origin: 'Catalog.Тест',
				type: await resolveValueType(field.description()) };
		};
		const presence = await projectMembers(declared, true, { select: 'presence', names: ['ИНН', 'TaxId', 'taxid', 'Missing'] }, resolve);
		assert.ok(presence.status === 'ready' && 'select' in presence && presence.select === 'presence');
		assert.deepEqual(new Map(presence.fields.map(field => [field.name, field.alternatives[0].state])),
			new Map([['инн', 'present'], ['taxid', 'present'], ['missing', 'absent']]));
		const names = await projectMembers(declared, true, { select: 'names' }, resolve);
		assert.ok(names.status === 'ready' && 'select' in names && names.select === 'names');
		assert.equal(names.names.length, 200);
		assert.deepEqual(resolutions, []);
		const types = await projectMembers(declared, false, { select: 'types', names: ['TaxId', 'Conflict', 'Missing'] }, resolve);
		assert.ok(types.status === 'ready' && 'select' in types && types.select === 'types');
		const alternatives = new Map(types.fields.map(field => [field.name, field.alternatives[0]]));
		assert.equal(alternatives.get('taxid')?.member?.type.alternatives[0].name, 'xs:string');
		assert.equal(alternatives.get('conflict')?.state, 'unknown');
		assert.equal(alternatives.get('conflict')?.incomplete?.key, 'metadata-member-ambiguous');
		assert.equal(alternatives.get('missing')?.state, 'unknown');
		assert.equal(alternatives.get('missing')?.incomplete?.key, 'metadata-composition');
		assert.deepEqual(resolutions, ['ИНН']);
	});

	test('Код и Номер отражают подтверждённые настройки существования и типа', () => {
		for (const [kind, alias, prefix] of [['Catalog', 'Code', 'code'], ['Document', 'Number', 'number']]) {
			const field = (properties: Readonly<Record<string, unknown>>) => bslStandardAttributes(kind, 'Тест', properties)
				.fields.find(member => member.aliases.includes(alias));
			assert.deepEqual(field({ [prefix + 'Length']: '12', [prefix + 'Type']: 'STRING' })?.description(),
				{ types: ['xs:string'], stringQualifiers: { length: 12 } });
			assert.deepEqual(field({ [prefix + 'Length']: 7, [prefix + 'Type']: 'NUMBER' })?.description(),
				{ types: ['xs:decimal'], numberQualifiers: { digits: 7, fractionDigits: 0 } });
			assert.equal(field({ [prefix + 'Length']: 0, [prefix + 'Type']: 'STRING' }), undefined);
			assert.equal(field({})?.availability, 'unknown');
			assert.deepEqual(field({ [prefix + 'Length']: 9 })?.description(), {});
			assert.equal(field({ [prefix + 'Length']: 9 })?.availability, undefined);
		}
	});

	test('После полной выборки псевдоним сохраняет свой факт без повторной отправки типа', async () => {
		const fields: DeclaredMember[] = [
			{ name: 'ИНН', aliases: ['TaxId'], kind: 'attribute', description: () => ({ types: ['xs:string'] }) },
			{ name: 'Другое', aliases: ['ИНН'], kind: 'attribute', description: () => ({ types: ['xs:boolean'] }) },
		];
		const resolve = async (field: DeclaredMember) => ({ name: field.name, kind: field.kind, aliases: field.aliases,
			origin: 'Catalog.Тест', type: await resolveValueType(field.description()) });
		const owner = { kind: 'readMetadataMembers', object: 'Catalog.Тест' } as const;
		const selected = { ...owner, selection: { select: 'types', names: ['taxid', 'инн'] } } as const;
		const calls: Extract<SourceRequest, { kind: 'readMetadataMembers' }>[] = [];
		const request = metadataMemberTransport(async (_id, req) => {
			assert.equal(req.kind, 'readMetadataMembers');
			calls.push(req);
			const response = omittedKnownMembers(req, await projectMembers(fields, true, req.selection, resolve));
			if (Array.isArray(req.knownNames) && req.knownNames.length) {
				assert.ok('fields' in response);
				assert.deepEqual(response.fields, []);
			}
			return response;
		});
		await request('full', owner);
		const result = await request('types', selected);
		const independent = await projectMembers(fields, true, selected.selection, resolve);
		assert.deepEqual(result, independent);
		assert.deepEqual(calls[1].knownNames, ['taxid', 'инн']);
	});

	test('На прогретом инвентаре ИНН стоит одинаково среди 1 и 200 объявлений', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(120_000);
		const pool = new WorkerPool(fixturePath('..', '..', '..', 'out/codeStyle/worker.js'), 1);
		const engine = new CodeStyleEngine();
		const bindings = new Map([[rule.id, {
			id: rule.id, kind: 'module' as const, definitionRevision: 1, path: rulePath, fingerprint: fingerprint(rulePath),
		}]]);
		const worker = (requireFile('node:worker_threads') as { Worker: typeof Worker }).Worker.prototype;
		const inbound = mock.method(worker, 'emit');
		const outbound = mock.method(worker, 'postMessage');
		const samples = new Map<string, { bytes: number; dependencies: unknown; responses: number }>();
		try {
			await pool.start();
			let sequence = 0;
			for (const width of [1, 200]) {
				const e = await environment();
				const config = metadataRuntime(e.root, jar);
				try {
					await fs.cp(fixture, e.dir, { recursive: true });
					const catalog = path.join(e.dir, 'Catalogs/Номенклатура.xml');
					const xml = await fs.readFile(catalog, 'utf8');
					await fs.writeFile(catalog, xml.replace(/<ChildObjects>[\s\S]*?<\/ChildObjects>/u,
						'<ChildObjects>' + Array.from({ length: width }, (_, i) => attribute(i)).join('') + '</ChildObjects>'));
					const partner = path.join(e.dir, 'Catalogs/Контрагенты.xml');
					if (width === 1) {
						const description = await fs.readFile(partner, 'utf8');
						await fs.writeFile(partner, description.replace(/<\/ChildObjects>/u,
							attribute(0).replace('b3133ee1', 'b3133ee2')
								.replace(/<Type>.*?<\/Type>/u, '<Type><v8:Type>xs:decimal</v8:Type></Type>') + '</ChildObjects>'));
					} else { await addDefinitions(e, width - 1); }
					const provider = new MetadataSourceProvider(createMockExtensionContext(e.root, e.root));
					const bsl = new BslSourceProvider(provider);
					const inventory = await provider.enumerate(e.project, {}, token);
					assert.ok(inventory.complete, JSON.stringify(inventory.errors));
					const original = provider.read.bind(provider);
					// md-sparrow 0.8.0 не выдаёт состав DefinedType в свойствах Designer.
					const properties = mock.method(provider, 'read', async (...args: Parameters<typeof original>) => {
						const [, target] = args;
						if (target.objectType !== 'DefinedType') { return original(...args); }
						return { kind: 'metadata' as const, uri: target.uri, version: target.metadata!.targetVersion!,
							dto: { kind: 'definedType', internalName: target.name!, definedType: { type: { types: ['xs:decimal'] } } } };
					});
					const projections = ['empty', 'presence', 'types', 'names', 'full'];
					if (width === 1) { projections.push('compound'); }
					for (const mode of [...projections, 'layered-presence', 'layered-types']) {
						if (mode === 'layered-presence') {
							for (let index = 1; index <= 3; index++) {
								const dir = path.join(e.root, 'Ext' + index, 'configuration');
								e.project.layout.extensions.push({ dir, name: 'Ext' + index, format: 'designer', isExtension: true });
								const write = metadataWriter((file, text) => e.write(path.relative(e.dir, path.join(dir, file)), text), 'designer');
								const adopted = '<ObjectBelonging>Adopted</ObjectBelonging>';
								await write('Configuration', 'Configuration', index, '<Catalog>Номенклатура</Catalog>', adopted);
								await write('Catalog', 'Номенклатура', 10 + index, '', adopted);
							}
							e.project = { ...e.project };
						}
						const select = mode.replace('layered-', '');
						const settings = { [rule.id]: { ...effective, options: { select, width } } };
						inbound.mock.resetCalls();
						outbound.mock.resetCalls();
						properties.mock.resetCalls();
						const start = performance.now();
						const result = await engine.checkTarget(e.project, e.target, bsl, [rule], settings, token,
							() => 0, undefined, undefined, { runId: 'members-' + ++sequence, bindings, pool,
								dispatch: <T>(_token: typeof token, execute: () => Promise<T>) => execute() });
						const elapsedMs = performance.now() - start;
						assert.equal(result.pairs.length, 1);
						const [pair] = result.pairs;
						assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
						const requests = inbound.mock.calls.flatMap(({ arguments: [event, value] }) => {
							const message = value as WorkerMessage;
							return event === 'message' && message.type === 'sourceRequest' && message.request.kind === 'readMetadataMembers'
								? [message.requestId] : [];
						});
						const replies = outbound.mock.calls.flatMap(({ arguments: [value] }) => {
							const message = value as HostMessage;
							return message.type === 'sourceResponse' && message.ok && requests.includes(message.requestId) ? [message.value] : [];
						});
						const bytes = replies.reduce((sum, response) => sum + serialize(response).length, 0);
						const neighborReads = properties.mock.calls.filter(({ arguments: [, target] }) => /^Отдельный/u.test(target.name ?? '')).length;
						const dependencies = pair.dependencies.map(dep =>
							[decodeURI(dep.uri).split('/configuration/').at(-1), dep.version === null, dep.inventory ?? false]);
						if (select === 'empty') {
							assert.equal(requests.length + properties.mock.callCount() + dependencies.length, 0);
						} else if (select !== 'compound') {
							assert.equal(requests.length, 1);
						}
						if (select === 'presence' || select === 'types' || select === 'names') {
							assert.ok(!dependencies.some(([file]) => typeof file === 'string' && /отдельный/i.test(file)));
							assert.equal(neighborReads, 0);
						}
						if (select === 'full') { assert.equal(neighborReads, width - 1); }
						if (select === 'presence' || select === 'types') {
							assert.ok(!JSON.stringify(replies).includes('Сосед'));
							const measured = { bytes, dependencies, responses: replies.length };
							assert.equal(dependencies.length, (e.project.layout.extensions.length + 1) * 2);
							if (width === 1) { samples.set(mode, measured); }
							else { assert.deepEqual(measured, samples.get(mode)); }
						}
						const host = await engine.checkTarget(e.project, e.target, bsl, [rule], settings, token, () => 0);
						assert.deepEqual(host.pairs, result.pairs);
						console.log('Issue51 members ' + JSON.stringify({ select: mode, width, bytes, requests: requests.length,
							neighborReads, dependencies: dependencies.length, absentDependencies: dependencies.filter(([, missing]) => missing).length, elapsedMs }));
					}
				} finally {
					config.mock.restore();
					await e.cleanup();
				}
			}
		} finally {
			inbound.mock.restore();
			outbound.mock.restore();
			await pool.dispose();
			await stopMdSparrowResidents();
		}
	});
});
