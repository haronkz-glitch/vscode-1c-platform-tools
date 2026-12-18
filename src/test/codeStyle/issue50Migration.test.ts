import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { mock } from 'node:test';
import { serialize } from 'node:v8';
import type { Worker } from 'node:worker_threads';
import { CodeStyleEngine } from '../../features/codeStyle/execution/engine';
import type { RuleBinding } from '../../features/codeStyle/core/requests/targetData';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { dbObjectAnyRefTypeRule } from '../../features/codeStyle/rules/metadata/db-object-anyref-type.check';
import { dbObjectRefNonRefTypeRule } from '../../features/codeStyle/rules/metadata/db-object-ref-non-ref-type.check';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { fileUri } from '../../features/codeStyle/sources/project/projectSource';
import { QueryMetadataSource } from '../../features/codeStyle/sources/metadata/queries/queryMetadataSource';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { WorkerPool, type WorkerMeasurement } from '../../features/codeStyle/workers/workerPool';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { environment, token } from './helpers';
import { queryLiteral } from './queryNameFixture';
import { metadataRuntime } from './roleRightsFormats';

const requireFile = createRequire(__filename);
const fixture = fixturePath('codeStyle', 'task35-platform', 'cf');
const ruleNames = ['temp-table-index', 'virtual-table-filters', 'query-ambiguous-field', 'read-attributes-by-reference'];
const register = 'РегистрНакопления.ОстаткиТоваров';

const text = `Процедура Тест()
	Товар = Справочники.Номенклатура.СоздатьЭлемент();
	Поставщик = Товар.Поставщик.Код;
	А = ${queryLiteral('ВЫБРАТЬ Н.Код, Н.Наименование ПОМЕСТИТЬ ВТ ИЗ Справочник.Номенклатура КАК Н;\n' +
		'ВЫБРАТЬ ВТ.Код ИЗ ВТ ГДЕ ВТ.Код = &Код ИЛИ ВТ.Код = &ДругойКод')};
	Б = ${queryLiteral(`ВЫБРАТЬ Ост.Номенклатура ИЗ ${register}.Остатки() КАК Ост ГДЕ Ост.Номенклатура = &Товар`)};
	В = ${queryLiteral('ВЫБРАТЬ Н.Код ИЗ Справочник.Номенклатура КАК Н, Справочник.Номенклатура КАК М ГДЕ Код = &Код')};
	Г = ${queryLiteral(`ВЫБРАТЬ Движения.Регистратор.Дата, Движения.Регистратор.Дата ИЗ ${register} КАК Движения`)};
КонецПроцедуры`;

function settingsFor(rules: readonly RuleDefinition[]) {
	return Object.fromEntries(rules.map(rule => [rule.id, {
		enabled: true, configuredEnabled: true, severity: rule.defaultSeverity,
		area: rule.area, category: rule.category, revision: 'r1',
		options: Object.fromEntries(Object.entries(rule.options ?? {}).map(([id, option]) => [id,
			id === 'minRowsForIndex' ? 0 : option.default])),
	}]));
}

suite('Code Style #50: миграция', () => {
	test('M3: одинаковые цели, правила и настройки на Designer в Host и Worker', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(120_000);
		const e = await environment();
		const configuration = metadataRuntime(e.root, jar);
		const context = createMockExtensionContext(e.root, e.root);
		const bindings = new Map<string, RuleBinding>();
		const rules = ruleNames.map(id => {
			const file = fixturePath('..', '..', '..', 'user-rules', id + '.js');
			bindings.set(id, { id, kind: 'module', definitionRevision: 1, path: file, fingerprint: fingerprint(file) });
			return requireFile(file) as RuleDefinition;
		});
		const [index, filters, names] = rules;
		const measurements: WorkerMeasurement[] = [];
		const pool = new WorkerPool(fixturePath('..', '..', '..', 'out', 'codeStyle', 'worker.js'), 1,
			sample => measurements.push(sample));
		const writes = mock.method(requireFile('node:fs/promises') as typeof fs, 'writeFile');
		const worker = (requireFile('node:worker_threads') as { Worker: typeof Worker }).Worker;
		const messages = mock.method(worker.prototype, 'postMessage');
		const batches = [
			{ mode: 'base', rules: [index] }, { mode: 'metadata', rules: [names] },
			{ mode: 'combined', rules: [index, filters, names] }, { mode: 'all-bsl', rules },
		];
		try {
			await fs.cp(fixture, e.dir, { recursive: true });
			const catalog = 'Catalogs/Номенклатура.xml';
			const xml = await fs.readFile(path.join(e.dir, catalog), 'utf8');
			const field = (n: number, name: string, type: string) =>
				`<Attribute uuid="b3133ee1-ec62-46bc-aa51-7ba98e1f000${n}"><Properties><Name>${name}</Name>` +
				`<Type>${type}</Type></Properties></Attribute>`;
			await e.write(catalog, xml.replace(/<\/ChildObjects>(\s*<\/Catalog>)/u,
				field(1, 'ОбобщеннаяСсылка', '<v8:Type>cfg:CatalogRef</v8:Type>') +
				field(2, 'СсылкаИлиСтрока', '<v8:Type>cfg:CatalogRef.Номенклатура</v8:Type><v8:Type>xs:string</v8:Type>') +
				field(3, 'НеизвестныйТип', '<v8:TypeSet>cfg:DefinedType.Неизвестный</v8:TypeSet>') + '</ChildObjects>$1'));
			const file = await e.write('CommonModules/ПроверкиЗапросов/Ext/Module.bsl', text);
			await pool.start();
			const metaRules = [dbObjectAnyRefTypeRule, dbObjectRefNonRefTypeRule];
			const engine = new CodeStyleEngine();
			let sequence = 0;
			for (const { mode, rules } of batches) {
				let hostPairs: unknown;
				for (const inWorker of [false, true]) {
					const metadata = new MetadataSourceProvider(context);
					const query = new QueryMetadataSource(metadata.reads, metadata);
					const schemaReads = mock.method(query, 'read');
					const properties = mock.method(metadata, 'read');
					const relations = mock.method(metadata, 'readMetadataRelations');
					const source = new BslSourceProvider(metadata, query);
					const inventory = await source.enumerate(e.project, { files: [fileUri(file)] }, token);
					assert.equal(inventory.complete, true, JSON.stringify(inventory.errors));
					const [target] = inventory.targets;
					assert.ok(target);
					const runtime = inWorker ? { runId: 'issue50-' + ++sequence, bindings, pool,
						dispatch: <T>(_token: typeof token, execute: () => Promise<T>) => execute() } : undefined;
					for (const phase of ['first', 'repeat']) {
						writes.mock.resetCalls();
						messages.mock.resetCalls();
						schemaReads.mock.resetCalls();
						properties.mock.resetCalls();
						relations.mock.resetCalls();
						const start = performance.now();
						const run = await engine.checkTarget(e.project, target, source, rules, settingsFor(rules), token,
							() => 0, undefined, undefined, runtime);
						const ms = performance.now() - start;
						assert.equal(run.pairs.length, rules.length);
						for (const pair of run.pairs) {
							assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
						}
						if (inWorker || phase === 'repeat') { assert.deepEqual(run.pairs, hostPairs); }
						else { hostPairs = run.pairs; }
						const physical = writes.mock.calls.flatMap(({ arguments: [file, body] }) =>
							/(?:md-sparrow-read-json|code-style-read)-/u.test(String(file)) && typeof body === 'string'
								? [JSON.parse(body).op as string] : []);
						if (mode === 'base') {
							assert.deepEqual([schemaReads.mock.callCount(), properties.mock.callCount(), relations.mock.callCount(), physical.length],
								[0, 0, 0, 0]);
						}
						const outbound = messages.mock.calls.reduce((bytes, { arguments: [message] }) => {
							if (message?.type === 'sourceResponse') { return bytes + serialize(message).length; }
							if (message?.type !== 'execute') { return bytes; }
							const { flags, ...payload } = message;
							return bytes + serialize(payload).length + flags.byteLength;
						}, 0);
						const pairs = run.pairs.map(pair => ({ rule: pair.ruleId, status: pair.status, settings: settingsFor(rules)[pair.ruleId],
							checkedPropertyKeys: pair.checkedPropertyKeys, unverifiedPropertyKeys: pair.unverifiedPropertyKeys,
							issues: pair.issues.map(issue => ({ ...issue, id: undefined, projectKey: undefined, sourceKey: undefined,
								targetKey: undefined, sourceVersion: undefined, location: { ...issue.location, uri: path.basename(file) } })),
							dependencies: pair.dependencies.map(item => ({ ...item, uri: path.basename(item.uri),
								version: item.version === null ? null : undefined })),
						}));
						console.log('Issue50 migration ' + JSON.stringify({ mode, inWorker, phase, ms, physical, pairs,
							schemaRequests: schemaReads.mock.callCount(), propertyRequests: properties.mock.callCount(),
							relationRequests: relations.mock.callCount(), outboundBytes: outbound,
							heapUsed: process.memoryUsage().heapUsed, workerHeap: inWorker ? measurements.at(-1)?.heapUsed : undefined }));
					}
				}
			}
			const metadata = new MetadataSourceProvider(context);
			const inventory = await metadata.enumerate(e.project, {}, token);
			assert.ok(inventory.complete, JSON.stringify(inventory.errors));
			for (const target of inventory.targets.filter(target => target.objectType === 'Catalog' || target.objectType === 'Document')) {
				const result = await engine.checkTarget(e.project, target, metadata, metaRules, settingsFor(metaRules), token, () => 0);
				assert.equal(result.pairs.length, metaRules.length);
				for (const pair of result.pairs) { assert.equal(pair.status, 'completed', JSON.stringify(pair.error)); }
				if (target.name === 'Номенклатура') {
					assert.deepEqual(result.pairs.map(pair => pair.issues.length), [1, 1]);
					assert.ok(result.pairs.every(pair => pair.unverifiedPropertyKeys?.includes('attributes["неизвестныйтип"].type')));
				}
				console.log('Issue50 metadata ' + JSON.stringify({ target: target.name, pairs: result.pairs.map(pair => ({
					rule: pair.ruleId, status: pair.status, checkedPropertyKeys: pair.checkedPropertyKeys,
					unverifiedPropertyKeys: pair.unverifiedPropertyKeys, findings: pair.issues.flatMap(issue => issue.propertyFindings ?? []),
				})) }));
			}
		} finally {
			messages.mock.restore();
			writes.mock.restore();
			configuration.mock.restore();
			await pool.dispose();
			await stopMdSparrowResidents();
			await e.cleanup();
		}
	});
});
