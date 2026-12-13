import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { mock } from 'node:test';
import type { EngineTargetResult } from '../../features/codeStyle/core/engine';
import { CodeStyleEngine } from '../../features/codeStyle/core/engine';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import type { RuleBinding } from '../../features/codeStyle/core/targetData';
import type { RuleDefinition } from '../../features/codeStyle/core/types';
import { BslSourceProvider } from '../../features/codeStyle/sources/bslSource';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadataSource';
import { fileUri } from '../../features/codeStyle/sources/projectSource';
import { QueryMetadataSource } from '../../features/codeStyle/sources/queryMetadataSource';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { effective, environment, rule, token } from './helpers';
import { configurationWithSecondDocument, issue50Configuration as fixture, issue50Register as register } from './issue50Fixture';
import { metadataFixture } from './metadataObjectsFormats';
import { items, partners, queryModule } from './queryNameFixture';
import { metadataRuntime } from './roleRightsFormats';

const requireFile = createRequire(__filename);

suite('Code Style #50: штатные метаданные', () => {
	test('П4: исходный Recorder без типа и изменение единственной связи у другого документа', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(60_000);
		const e = await environment();
		const configuration = metadataRuntime(e.root, jar);
		const context = createMockExtensionContext(e.root, e.root);
		const revision = () => e.store.inventoryRevision(e.project.key);
		const metadata = new MetadataSourceProvider(context, revision);
		const query = new QueryMetadataSource(context, metadata, revision);
		const source = new BslSourceProvider(metadata, query);
		const writes = mock.method(requireFile('node:fs/promises') as typeof fs, 'writeFile');
		const versionChecks: string[] = [];
		const fileVersion = (uri: string) => { versionChecks.push(uri); return persistedVersion(uri); };
		try {
			const { file: doc, link } = await configurationWithSecondDocument(e.dir);
			const bsl = path.join(e.dir, 'CommonModules', 'ПроверкиЗапросов', 'Ext', 'Module.bsl');
			const { targets: [target] } = await source.enumerate(e.project, { files: [fileUri(bsl)] }, token);
			assert.ok(target);
			let previousIndex: unknown;
			let builds = 0;
			const req = async () => {
				const consumer = {};
				const table = await query.read(e.project, target, register.split('.'), fileVersion, token, consumer);
				assert.ok(table?.owner);
				const field = table.fields.find(({ nameEn }) => nameEn === 'Recorder');
				assert.ok(field);
				assert.equal(field.type, null);
				const restored = await query.fieldType(e.project, target, table, field, fileVersion, token, consumer);
				assert.equal(restored.status, 'ready');
				assert.equal(restored.complete, true);
				assert.deepEqual(restored.type.origins, [{ kind: 'relation', name: 'documentPostingRegisters' }]);
				const composition = await metadata.objects['composition'](e.project, target, fileVersion, token, consumer);
				const relationIndex = await composition?.relations.get('documentPostingRegisters')?.value;
				assert.ok(relationIndex);
				if (relationIndex !== previousIndex) { builds++; }
				previousIndex = relationIndex;
				return restored.type.alternatives.map(alt => alt.object?.name).sort();
			};
			const measure = async (phase: string) => {
				writes.mock.resetCalls();
				versionChecks.length = 0;
				builds = 0;
				const names = await req();
				const reads = writes.mock.calls.filter(({ arguments: [file, body] }) => String(file).includes('md-sparrow-read-json-') &&
					typeof body === 'string' && /"op":"cf-md-object-get".*[\\/]Documents[\\/]/u.test(body)).length;
				const checks = versionChecks.filter(uri => /\/Documents\//iu.test(uri)).length;
				console.log('Issue50 recorder ' + JSON.stringify({ phase, reads, checks, builds, alternatives: names.length }));
				return { names, reads, checks, builds };
			};
			const first = await measure('first');
			const repeat = await measure('repeat');
			assert.deepEqual(first.names, ['Поставка']);
			assert.deepEqual(repeat.names, first.names);
			assert.deepEqual([first.builds, repeat.builds], [1, 0]);
			assert.equal(repeat.reads, 0);
			assert.ok(repeat.checks > 0);
			assert.ok(versionChecks.some(uri => canonicalFileUri(uri) === canonicalFileUri(fileUri(doc))));
			await link(true);
			assert.deepEqual((await measure('add-link')).names, ['Возврат', 'Поставка']);
			await link(false);
			assert.deepEqual((await measure('remove-link')).names, ['Поставка']);
			await link(true);
			assert.deepEqual(await req(), ['Возврат', 'Поставка']);
			const manifestFile = path.join(e.dir, 'Configuration.xml');
			const manifest = await fs.readFile(manifestFile, 'utf8');
			await fs.unlink(doc);
			await fs.writeFile(manifestFile, manifest.replace('<Document>Возврат</Document>', ''));
			e.store.bumpInventory(e.project.key);
			assert.deepEqual((await measure('remove-document')).names, ['Поставка']);
			await link(true);
			await fs.writeFile(manifestFile, manifest);
			e.store.bumpInventory(e.project.key);
			assert.deepEqual((await measure('add-document')).names, ['Возврат', 'Поставка']);
			const table = await query.read(e.project, target, ['Справочник', 'Номенклатура'], fileVersion, token);
			const field = table?.fields.find(({ name }) => name === 'СмешаннаяСсылка');
			assert.ok(table && field);
			versionChecks.length = 0;
			const direct = await query.fieldType(e.project, target, table, field, fileVersion, token);
			assert.equal(direct.status, 'ready');
			assert.equal(direct.complete, true);
			assert.deepEqual(direct.type.alternatives.map(({ object }) => object?.name), ['Номенклатура', 'Контрагенты']);
			assert.ok(!versionChecks.some(uri => /\/Documents\//iu.test(uri)));
		} finally {
			writes.mock.restore();
			configuration.mock.restore();
			await stopMdSparrowResidents();
			await e.cleanup();
		}
	});

	test('П2–П3: владелец, строковые поля с длиной, следующий объект и строка табличной части', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(60_000);
		const e = await environment();
		const configuration = metadataRuntime(e.root, jar);
		const context = createMockExtensionContext(e.root, e.root);
		const metadata = new MetadataSourceProvider(context);
		const source = new BslSourceProvider(metadata);
		try {
			await fs.cp(fixture, e.dir, { recursive: true });
			const module = path.join(e.dir, 'Documents', 'Поставка', 'Ext', 'ObjectModule.bsl');
			const { targets: [target] } = await source.enumerate(e.project, { files: [fileUri(module)] }, token);
			assert.ok(target);
			const consumer = rule('metadata-probe', { requires: ['metadata.owner', 'metadata.members', 'metadata.resolveMember',
				'metadata.resolveType', 'metadata.relations'],
				async check({ metadata }) {
					const owner = await metadata.owner();
					assert.equal(owner.status, 'ready', 'metadata.owner: ' + JSON.stringify(owner));
					assert.equal(owner.object.fullName, 'Document.Поставка');
					const records = await metadata.relations(owner.object, 'documentPostingRegisters', 'outgoing');
					assert.equal(records.status, 'ready');
					assert.deepEqual(records.objects.map(object => object.fullName), ['AccumulationRegister.ОстаткиТоваров']);
					const incoming = await metadata.relations(records.objects[0], 'documentPostingRegisters', 'incoming');
					assert.equal(incoming.status, 'ready');
					assert.deepEqual(incoming.objects, [owner.object]);
					const members = await metadata.members(owner.object);
					assert.equal(members.status, 'ready', 'metadata.members(owner): ' + JSON.stringify(members));
					assert.ok(Object.isFrozen(members.members));
					const strings = members.members.filter(member => member.kind === 'attribute' &&
						member.type.alternatives.some(alternative => alternative.name === 'xs:string'));
					assert.deepEqual(strings.map(member => [member.name, member.type.declaration.stringQualifiers?.length]), [['Организация', 30]]);
					const table = members.members.find(member => member.kind === 'table');
					assert.ok(table);
					const rows = await metadata.members(table.type);
					assert.equal(rows.status, 'ready', 'metadata.members(table): ' + JSON.stringify(rows));
					const item = rows.members.find(member => member.name === 'Номенклатура');
					assert.ok(item);
					const next = await metadata.resolveMember(item.type, 'Code');
					assert.equal(next.status, 'ready', 'metadata.resolveMember: ' + JSON.stringify(next));
					assert.equal(next.member.present[0]?.member?.name, 'Код');
					assert.equal(next.member.presenceComplete, true);
					assert.equal((await metadata.resolveType(item.type)).status, 'ready');
					const referenceId = 'ca937ca8-0a97-4d7f-ad3c-f1a68379e595';
					const objectId = '7146bd7e-050e-405b-a649-a0cdc405ddf4';
					const objectUuid = '1d5f2d0e-dd56-4e7c-aa99-a2b3a75170e2';
					const valueId = '4a298067-3f5a-4cb6-995c-b9d59f605918';
					const resolved = await metadata.resolveType({ types: ['cfg:CatalogRef.Контрагенты', 'v8:UUID'],
						typeIds: [referenceId, objectId, objectUuid, valueId] });
					assert.equal(resolved.status, 'ready');
					assert.deepEqual(resolved.type.alternatives.map(({ kind, name }) => [kind, name]), [
						['reference', 'cfg:CatalogRef.Контрагенты'], ['primitive', 'v8:UUID'],
						['reference', 'cfg:CatalogRef.Номенклатура'], ['object', 'cfg:CatalogObject.Номенклатура'],
					]);
					assert.deepEqual(resolved.type.incomplete.map(({ key }) => key), [`type-id:${objectUuid}`, `type-id:${valueId}`]);
					assert.equal((await metadata.members({ ...owner.object, sourceKey: 'unrelated' })).status, 'skipped');
					assert.equal((await metadata.members('file:///C:\\not-a-ref')).status, 'skipped');
					return [];
				},
			});
			const { pairs: [pair] } = await new CodeStyleEngine().checkTarget(e.project, target, source, [consumer],
				{ [consumer.id]: effective }, token, () => 0);
			assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
		} finally {
			configuration.mock.restore();
			await stopMdSparrowResidents();
			await e.cleanup();
		}
	});

	test('П2–П3: EDT, смешанное поле, канонический псевдоним и раздельные типы результата', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(60_000);
		const e = await environment();
		const configuration = metadataRuntime(e.root, jar);
		const context = createMockExtensionContext(e.root, e.root);
		const metadata = new MetadataSourceProvider(context);
		const source = new BslSourceProvider(metadata);
		try {
			const { object } = await metadataFixture(e, 'edt');
			await object('Catalog', 'Goods', 2, '<attributes uuid="4470a868-819e-43f4-b830-81dc11434a01"><name>Состав</name>' +
				'<type><types>CatalogRef.Goods</types><types>DocumentRef.Sale</types><types>String</types>' +
				'<stringQualifiers><length>18</length></stringQualifiers></type></attributes>', '<codeLength>9</codeLength>');
			const module = await e.write('src/Catalogs/Goods/ObjectModule.bsl', 'Результат = ЭтотОбъект.Состав;');
			const { targets: [target] } = await source.enumerate(e.project, { files: [fileUri(module)] }, token);
			assert.ok(target);
			const check = rule('edt-issue50', { requires: ['metadata.owner', 'metadata.members', 'metadata.resolveMember'],
				async check({ metadata }) {
					const owner = await metadata.owner();
					assert.equal(owner.status, 'ready');
					const result = await metadata.members(owner.object);
					assert.equal(result.status, 'ready');
					const field = result.members.find(member => member.name === 'Состав');
					assert.ok(field);
					assert.equal(field.type.complete, true);
					assert.equal(field.type.mixed, true);
					assert.equal(field.type.declaration.stringQualifiers?.length, 18);
					const code = await metadata.resolveMember(field.type, 'CODE');
					assert.equal(code.status, 'ready');
					assert.equal(code.member.present[0]?.member?.name, 'Код');
					assert.deepEqual(code.member.present.map(entry => entry.alternative.name), ['cfg:CatalogRef.Goods']);
					assert.deepEqual(code.member.absent.map(entry => entry.alternative.name), ['cfg:DocumentRef.Sale']);
					assert.deepEqual(code.member.notApplicable.map(entry => entry.alternative.name), ['xs:string']);
					assert.ok(code.member.presenceComplete);
					return [];
				},
			});
			const { pairs: [pair] } = await new CodeStyleEngine().checkTarget(e.project, target, source, [check],
				{ [check.id]: effective }, token, () => 0);
			assert.equal(pair.status, 'completed', pair.error?.message ?? pair.ruleId);
		} finally {
			configuration.mock.restore();
			await stopMdSparrowResidents();
			await e.cleanup();
		}
	});

	test('П3: TypeId не меняет результат после другого вызова API у того же потребителя', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(60_000);
		const e = await environment();
		const configuration = metadataRuntime(e.root, jar);
		const context = createMockExtensionContext(e.root, e.root);
		const source = new BslSourceProvider(new MetadataSourceProvider(context));
		try {
			await fs.cp(fixture, e.dir, { recursive: true });
			const id = 'ca937ca8-0a97-4d7f-ad3c-f1a68379e595';
			const input = { typeIds: [id] };
			const check = (warm: boolean) => rule(warm ? 'id-warm' : 'id-cold', { requires: ['metadata.resolveType', 'metadata.members'],
				async check(context) {
					if (warm) {
						assert.equal((await context.metadata.members('Catalog.Номенклатура')).status, 'ready');
						assert.equal((await context.metadata.resolveType({ types: ['cfg:CatalogRef.Номенклатура'] })).status, 'ready');
					}
					const initial = await context.metadata.resolveType(input);
					assert.equal(initial.status, 'ready');
					return [{ anchor: 'type', location: { uri: context.target.uri, range: { start: { line: 0, character: 0 },
						end: { line: 0, character: 1 } } }, message: JSON.stringify(initial) }];
				},
			});
			const engine = new CodeStyleEngine();
			const results = [];
			for (const warm of [false, true]) {
				const definition = check(warm);
				const { pairs: [pair] } = await engine.checkTarget(e.project, e.target, source, [definition],
					{ [definition.id]: effective }, token, () => 0);
				assert.equal(pair.status, 'completed', pair.error?.message ?? pair.ruleId);
				results.push(pair.issues[0].message);
			}
			assert.equal(results[0], results[1]);
		} finally {
			configuration.mock.restore();
			await stopMdSparrowResidents();
			await e.cleanup();
		}
	});

	test('М3 #25: собственный и базовый реквизиты заимствованного документа CFE', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(60_000);
		const e = await environment();
		const configuration = metadataRuntime(e.root, jar);
		const context = createMockExtensionContext(e.root, e.root);
		const source = new BslSourceProvider(new MetadataSourceProvider(context));
		try {
			await fs.cp(fixture, e.dir, { recursive: true });
			const extension = path.join(e.root, 'extension');
			const project = { ...e.project, layout: { ...e.project.layout, extensions: [
				{ dir: extension, name: 'Ext', format: 'designer' as const, isExtension: true },
			] } };
			const document = await fs.readFile(path.join(e.dir, 'Documents', 'Поставка.xml'), 'utf8');
			const uuid = /<Document uuid="([^"]+)"/u.exec(document)?.[1];
			assert.ok(uuid);
			const header = '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" ' +
				'xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="2.20">';
			await fs.mkdir(path.join(extension, 'Documents'), { recursive: true });
			await fs.writeFile(path.join(extension, 'Configuration.xml'), header +
				'<Configuration uuid="f05a98ed-7869-40e9-a4fa-84a378be0001"><Properties><ObjectBelonging>Adopted</ObjectBelonging>' +
				'<Name>Ext</Name><ConfigurationExtensionPurpose>Customization</ConfigurationExtensionPurpose></Properties>' +
				'<ChildObjects><Document>Поставка</Document></ChildObjects></Configuration></MetaDataObject>');
			const added = path.join(extension, 'Documents', 'Поставка.xml');
			const layer = (baseUuid: string) => header +
				'<Document uuid="f05a98ed-7869-40e9-a4fa-84a378be0002"><Properties><ObjectBelonging>Adopted</ObjectBelonging>' +
				`<Name>Поставка</Name><ExtendedConfigurationObject>${baseUuid}</ExtendedConfigurationObject></Properties><ChildObjects>` +
				'<Attribute uuid="f05a98ed-7869-40e9-a4fa-84a378be0003"><Properties><ObjectBelonging>Own</ObjectBelonging>' +
				'<Name>Дополнительный</Name><Type><v8:Type>xs:string</v8:Type></Type></Properties></Attribute>' +
				'</ChildObjects></Document></MetaDataObject>';
			await fs.writeFile(added, layer(uuid));
			const module = path.join(extension, 'Documents', 'Поставка', 'Ext', 'ObjectModule.bsl');
			await fs.mkdir(path.dirname(module), { recursive: true });
			await fs.writeFile(module, 'А = Ссылка.Дата;\nБ = Ссылка.Дополнительный;');
			const { targets: [target] } = await source.enumerate(project, { files: [fileUri(module)] }, token);
			assert.ok(target);
			const definition = requireFile(fixturePath('..', '..', '..', 'user-rules', 'read-attributes-by-reference.js')) as RuleDefinition;
			const { pairs: [pair] } = await new CodeStyleEngine().checkTarget(project, target, source, [definition],
				{ [definition.id]: effective }, token, () => 0);
			assert.equal(pair.status, 'completed', pair.error?.message ?? pair.ruleId);
			assert.deepEqual(pair.issues.map(issue => issue.location.range.start.line), [0, 1]);
			await fs.writeFile(added, layer('f05a98ed-7869-40e9-a4fa-84a378be0004'));
			const probe = rule('foreign-cfe-owner', { requires: ['metadata.owner'], async check({ metadata }) {
				const owner = await metadata.owner();
				assert.ok(owner.status === 'skipped' || !owner.complete, JSON.stringify(owner));
				return [];
			} });
			const { pairs } = await new CodeStyleEngine().checkTarget({ ...project }, target, source, [definition, probe],
				{ [definition.id]: effective, [probe.id]: effective }, token, () => 0);
			for (const result of pairs) {
				assert.equal(result.status, 'completed', result.error?.message ?? result.ruleId);
				assert.deepEqual(result.issues, []);
			}
		} finally {
			configuration.mock.restore();
			await stopMdSparrowResidents();
			await e.cleanup();
		}
	});

	test('П6: три независимые JS-пробы публичного API в Host и Worker', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(120_000);
		const e = await environment();
		const configuration = metadataRuntime(e.root, jar);
		const context = createMockExtensionContext(e.root, e.root);
		const revision = () => e.store.inventoryRevision(e.project.key);
		const metadata = new MetadataSourceProvider(context, revision);
		const query = new QueryMetadataSource(context, metadata, revision);
		const reads = mock.method(query, 'read');
		const source = new BslSourceProvider(metadata, query);
		const pool = new WorkerPool(fixturePath('..', '..', '..', 'out', 'codeStyle', 'worker.js'), 1);
		const engine = new CodeStyleEngine();
		const probes = fixturePath('codeStyle', 'issue50-api-consumer.cjs');
		try {
			await fs.cp(fixture, e.dir, { recursive: true });
			const stored = path.join(e.dir, 'Documents', 'Поставка', 'Ext', 'ObjectModule.bsl');
			const projections = await e.write('CommonModules/ПроверкиЗапросов/Ext/Module.bsl', queryModule(
				`ВЫБРАТЬ Н.Ссылка КАК Основание ПОМЕСТИТЬ ВТ ИЗ ${items} КАК Н\n` +
				`ОБЪЕДИНИТЬ ВСЕ ВЫБРАТЬ К.Ссылка ИЗ ${partners} КАК К;\nВЫБРАТЬ ВТ.Основание.Код ИЗ ВТ`));
			const operands = await e.write('Catalogs/Номенклатура/Ext/ObjectModule.bsl', queryModule(
				`ВЫБРАТЬ Н.Код ИЗ ${items} КАК Н ГДЕ Н.СмешаннаяСсылка ССЫЛКА ${partners} ` +
				'И Н.СмешаннаяСсылка = Н.Поставщик'));
			const rules: RuleDefinition[] = [requireFile(probes)];
			const copy = path.join(e.root, 'consumer.cjs');
			const second = 'test-issue50-consumer-2';
			await fs.writeFile(copy, (await fs.readFile(probes, 'utf8')).replace("id: 'test-issue50-consumer'", `id: '${second}'`));
			rules.push(requireFile(copy));
			const bindings = new Map<string, RuleBinding>(rules.map((definition, index) => {
				const file = index ? copy : probes;
				return [definition.id, { id: definition.id, kind: 'module', definitionRevision: 1, path: file, fingerprint: fingerprint(file) }];
			}));
			await pool.start();
			let count = 0;
			for (const [probe, file] of [['stored', stored], ['projections', projections], ['operands', operands]]) {
				const settings = Object.fromEntries(rules.map(({ id }) => [id, { ...effective, options: { probe } }]));
				const { targets: [target] } = await source.enumerate(e.project, { files: [fileUri(file)] }, token);
				assert.ok(target);
				let prior: EngineTargetResult | undefined;
				for (const worker of [false, true]) {
					reads.mock.resetCalls();
					const result = await engine.checkTarget(e.project, target, source, rules, settings, token, () => 0, undefined, undefined,
						worker ? { runId: `issue50-probe-${++count}`, bindings, pool, dispatch: (_token, start) => start() } : undefined);
					for (const pair of result.pairs) { assert.equal(pair.status, 'completed', `${probe}: ${pair.error?.message}`); }
					assert.equal(result.pairs.length, 2);
					assert.deepEqual(result.pairs[0].dependencies, result.pairs[1].dependencies);
					assert.ok(result.pairs[0].dependencies.some(dependency => dependency.inventory));
					assert.ok(reads.mock.callCount() <= 2, probe);
					if (prior) { assert.deepEqual(result, prior); }
					prior = result;
				}
			}
			const xmlFile = path.join(e.dir, 'Catalogs', 'Номенклатура.xml');
			const xml = await fs.readFile(xmlFile, 'utf8');
			await fs.writeFile(xmlFile, xml.replace(/(<Name>СмешаннаяСсылка<\/Name>[\s\S]+?)(<\/Type>)/u,
				'$1<v8:TypeSet>cfg:DefinedType.Первый</v8:TypeSet><v8:TypeSet>cfg:DefinedType.Второй</v8:TypeSet>$2'));
			const config = path.join(e.dir, 'Configuration.xml');
			const manifest = await fs.readFile(config, 'utf8');
			await fs.writeFile(config, manifest.replace('</ChildObjects>',
				'<DefinedType>Первый</DefinedType><DefinedType>Второй</DefinedType></ChildObjects>'));
			await e.write('CommonModules/ПроверкиЗапросов/Ext/Module.bsl', queryModule(
				`ВЫБРАТЬ Н.СмешаннаяСсылка.Код ИЗ ${items} КАК Н`));
			const first = canonicalFileUri(fileUri(path.join(e.dir, 'DefinedTypes', 'Первый.xml')));
			const secondUri = canonicalFileUri(fileUri(path.join(e.dir, 'DefinedTypes', 'Второй.xml')));
			const runMissing = async (worker: boolean, wasCreated: boolean) => {
				const known = ['cfg:CatalogRef.Контрагенты', 'cfg:CatalogRef.Номенклатура'];
				if (wasCreated) { known.push('cfg:DocumentRef.Поставка'); }
				const expected = JSON.stringify([['Код', known, false]]);
				const settings = Object.fromEntries(rules.map(({ id }) => [id, { ...effective, options: { probe: 'missing', expected } }]));
				const { targets: [target] } = await source.enumerate(e.project, { files: [fileUri(projections)] }, token);
				assert.ok(target);
				const result = await engine.checkTarget(e.project, target, source, rules, settings, token, () => 0, undefined, undefined,
					worker ? { runId: `issue50-probe-${++count}`, bindings, pool, dispatch: (_token, start) => start() } : undefined);
				assert.equal(result.pairs.length, 2);
				for (const pair of result.pairs) {
					assert.equal(pair.status, 'completed', pair.error?.message ?? pair.ruleId);
					assert.equal(pair.dependencies.find(dependency => dependency.uri === first)?.version, null);
					const second = pair.dependencies.find(dependency => dependency.uri === secondUri);
					assert.ok(second);
					assert.equal(second.version === null, !wasCreated);
					assert.ok(pair.dependencies.some(dependency => dependency.inventory));
				}
				return { target, result };
			};
			await runMissing(false, false);
			const missing = await runMissing(true, false);
			e.store.setRuleRevisions(e.project.key, Object.fromEntries(rules.map(({ id }) => [id, effective.revision])));
			const tickets = missing.result.pairs.map(pair => ({
				ticket: e.store.ticket({ runId: 'issue50-record', sequence: 1, project: e.project, projectKey: e.project.key,
					ruleId: pair.ruleId, ruleDefinitionRevision: 1, settingsRevision: effective.revision, area: effective.area,
					category: effective.category, severity: effective.severity, target: missing.target, sourceVersion: pair.sourceVersion,
					dependencies: pair.dependencies, cancellation: token }),
				status: 'completed' as const, issues: pair.issues,
			}));
			assert.ok((await e.store.commitTarget(tickets)).every(result => result.applied));
			await e.write('DefinedTypes/Второй.xml', '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" ' +
				'xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20">' +
				'<DefinedType uuid="83cdaab2-c9e2-4a6e-9aa0-59df38e8196f"><Properties><Name>Второй</Name>' +
				'<Type><v8:Type>cfg:DocumentRef.Поставка</v8:Type></Type></Properties></DefinedType></MetaDataObject>');
			e.store.bumpInventory(e.project.key);
			assert.deepEqual(e.store.invalidateUri(secondUri).map(pair => [pair.ruleId, pair.targetKey]).sort(),
				rules.map(rule => [rule.id, missing.target.targetKey]).sort());
			await runMissing(false, true);
			await runMissing(true, true);
		} finally {
			reads.mock.restore();
			configuration.mock.restore();
			await pool.dispose();
			await stopMdSparrowResidents();
			await e.cleanup();
		}
	});
});
