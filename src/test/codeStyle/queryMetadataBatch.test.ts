import * as assert from 'node:assert/strict';
import { createWriteStream } from 'node:fs';
import * as path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { ZipFile } from 'yazl';
import { createCache } from '../../features/codeStyle/cache/cache';
import { keyOfPath } from '../../features/codeStyle/core/identity';
import { TargetSources, createConfigurationCache } from '../../features/codeStyle/execution/targetSources';
import { diskVersion, sourceInputs } from '../../features/codeStyle/sources/freshness/inputs';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataProvider';
import type { Item } from '../../features/codeStyle/sources/metadata/metadataInventory';
import { fileUri } from '../../features/codeStyle/sources/project/sourcePaths';
import { deferred, environment, token, within, type Environment } from './helpers';
import { schemaTransport } from './readLanesFixture';

const names = ['A', 'B', 'C', 'D', 'E'];
const basename = (file: string) => path.basename(file, '.xml');
const object = (name: string) => 'Справочник.' + name;
const dto = (name: string) => ({ object: object(name), kind: 'Catalog',
	tables: [{ name: object(name), kind: 'main', params: [], fields: [{ name: 'Поле' + name, kind: 'attribute' }] }] });
const request = (name: string) => ({ kind: 'readQueryTable' as const, name: ['Catalog', name] });

async function projectFixture(e: Environment, f: Awaited<ReturnType<typeof schemaTransport>>) {
	// Real dictionary reader; only the release JAR's dictionary and the project inventory are fixtures.
	const zip = new ZipFile();
	zip.addBuffer(Buffer.from(JSON.stringify({ objects: { Catalog: 'Справочник' } })), 'io/github/yellowhammer/designerxml/cf/query-names.json');
	const written = pipeline(zip.outputStream, createWriteStream(f.runtime.jarPath));
	zip.end();
	await written;
	f.reads.set(e.project.key, { runtime: f.runtime, storage: f.dir, stamp: 1, support: false });
	const sources = sourceInputs(e.project);
	const root = sources.paths.roots.find(r => r.key === e.target.sourceKey)!;
	const files = new Map([[keyOfPath(root.entry), await diskVersion(root.entry)]]);
	const catalog = new Map<string, Item>();
	for (const name of names) {
		const file = await e.write('Catalogs/' + name + '.xml', name);
		const target = { ...e.target, sourceKind: 'metadata' as const, targetKey: 'catalog:' + name, name, objectType: 'Catalog',
			uri: fileUri(file), metadata: { objectFile: file, configurationFile: root.entry, schemaVersion: 'V2_20' } };
		files.set(keyOfPath(file), await diskVersion(file));
		catalog.set('Catalog.' + name, { target, object: { ...target, kind: 'Catalog', fullName: 'Catalog.' + name, displayName: object(name) } });
	}
	const survey = { id: sources.nextSurvey(), revision: 0, versions: files, excluded: new Set<string>(), includes: () => true };
	sources.revision = () => 0;
	sources.surveys.set(root.key, survey);
	const metadata = new MetadataSourceProvider(f.reads, async () => assert.fail('Unexpected inventory load'));
	const neighbors = new Map([[root.key, { survey, siblings: createCache((_kind: string): { stamp: string; files: string[] } | undefined =>
		({ stamp: '[]', files: [] })) }]]);
	metadata.consumers.queryObjects = async (_, __, fullName) => {
		const item = catalog.get(fullName);
		return item && { item, roots: [root], complete: true, layers: new Map(), neighbors };
	};
	const provider = Object.assign(metadata, { readQueryTable: metadata.queryMetadata.read.bind(metadata.queryMetadata) });
	// A new TargetSources for every caller, but the same Data cache, QueryMetadataSource and runtime.
	return async (selected: string[]) => {
		const host = new TargetSources(e.project, e.target, provider, uri => e.store.fileGeneration(uri), createConfigurationCache());
		const value = await host.request({ kind: 'readKnownBatch', items: selected.map(request) }, token, token, 'test-98');
		assert.ok(value && 'kind' in value && value.kind === 'knownBatchResult');
		assert.deepEqual([...value.settledOrder].sort((a, b) => a - b), selected.map((_, i) => i));
		return value.items.map((item, i) => {
			if (!item.ok) { return item.code; }
			assert.ok('schema' in item.value && item.value.schema?.complete);
			assert.equal(item.value.schema.name, object(selected[i]));
			assert.equal(item.value.schema.fields[0].name, 'Поле' + selected[i]);
			return 'ok';
		});
	};
}

suite('Code Style: сквозное пакетирование схем #98', () => {
	for (const variant of ['success', 'item error', 'stale'] as const) {
		test('A2/A4: реальные KnownReads и Data, независимость объектов: ' + variant, async function () {
			this.timeout(15000);
			const e = await environment(), f = await schemaTransport();
			try {
				const read = await projectFixture(e, f);
				const warm = read(['E']);
				const warmCommand = await f.next(0);
				assert.equal(warmCommand.payload.op, 'cf-md-query-tables');
				assert.equal(basename(warmCommand.payload.objectXml!), 'E');
				warmCommand.reply(JSON.stringify(dto('E')));
				assert.deepEqual(await warm, ['ok']);

				// Observe calls only; neither queueing, deduplication nor transport are replaced.
				const arrived: string[] = [], four = deferred<void>(), joined = deferred<void>();
				const real = f.reads.readQueryTables.bind(f.reads);
				f.reads.readQueryTables = (...args) => {
					const result = real(...args);
					arrived.push(args[2].objectXml);
					if (arrived.length === 4) { four.resolve(); }
					return result;
				};
				const cached = f.reads.cached.bind(f.reads);
				let duplicateOf = '';
				f.reads.cached = (...args) => {
					const result = cached(...args);
					if (duplicateOf && args[0][0] === 'query-tables' && args[0][4] === duplicateOf) { joined.resolve(); }
					return result;
				};
				const first = read(names);
				const [one, two] = await Promise.all([f.next(1), f.next(2)]);
				await within(four.promise);
				const singles = [one, two].map(c => { assert.equal(c.payload.op, 'cf-md-query-tables'); return c.payload.objectXml!; });
				assert.deepEqual(new Set(singles), new Set(arrived.slice(0, 2)));
				assert.deepEqual(arrived.map(basename).sort(), names.slice(0, 4));
				const queued = arrived.slice(2), [bad, good] = queued.map(basename);
				duplicateOf = queued[0];
				const duplicate = read([bad]);
				await within(joined.promise);
				one.reply(JSON.stringify(dto(basename(singles[0]))));
				const batch = await f.next(3);
				assert.deepEqual(batch.payload, { op: 'cf-md-query-tables-batch', objectXmls: queued, schemaVersion: 'V2_20', lang: 'ru', ignoreSupport: true });
				if (variant === 'stale') {
					await e.write('Catalogs/' + bad + '.xml', 'edited ' + bad);
					f.reads.fileChanged(queued[0], false);
				}
				batch.reply(JSON.stringify({ results: [
					variant === 'item error' ? { ok: false, error: 'Ошибка только ' + bad } : { ok: true, result: dto(bad) },
					{ ok: true, result: dto(good) },
				] }));
				two.reply(JSON.stringify(dto(basename(singles[1]))));
				const status = variant === 'stale' ? 'staleSource' : variant === 'item error' ? 'sourceReadFailed' : 'ok';
				assert.deepEqual(await first, names.map(n => n === bad ? status : 'ok'));
				assert.deepEqual(await duplicate, [status]);
				assert.equal(f.commands.length, 4); // E warm-up + two singleton + one batch, not five or six.
				assert.deepEqual(await within(read([good, 'E'])), ['ok', 'ok']);
				const retry = read([bad]);
				if (status !== 'ok') {
					const cmd = await f.next(4);
					assert.equal(cmd.payload.op, 'cf-md-query-tables');
					assert.equal(cmd.payload.objectXml, queued[0]);
					cmd.reply(JSON.stringify(dto(bad)));
				}
				assert.deepEqual(await within(retry), ['ok']);
				assert.equal(f.commands.length, status === 'ok' ? 4 : 5);
			} finally { await f.clean(); await e.cleanup(); }
		});
	}
});
