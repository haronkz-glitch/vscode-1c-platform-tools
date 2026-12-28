import { TargetSources, createConfigurationCache } from '../../features/codeStyle/execution/targetSources';
import { sourceRoots, fileUri } from '../../features/codeStyle/sources/project/projectSource';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import { sourceCalls } from './sourceCalls';
import * as path from 'node:path';
import * as assert from 'node:assert/strict';
import { SourceDataError } from '../../features/codeStyle/core/sourceError';
import { fixture } from './composition53Fixture';
import { deferred, environment, token, within, type Environment } from './helpers';

suite('Code Style #57: зависимости членов метаданных', () => {
	let e: Environment;
	setup(async () => { e = await environment(); });
	teardown(async () => e.cleanup());

	async function members() {
		const { provider, add } = await fixture(e);
		const attributes = ['A', 'B', 'C'].map(name =>
			({ name, type: { typeSets: ['cfg:DefinedType.Value'] }, objectBelonging: 'Own' }));
		const owner = await add('Catalog.Goods', { attributes });
		const other = await add('Catalog.Other', { attributes });
		await add('DefinedType.Value', {});
		const reader = (generation = 1) => new TargetSources(e.project, e.target, provider, () => generation, createConfigurationCache())['metadataConsumer']();
		const read = (name: string, metadataTarget: object, fileVersion = reader().fileVersion, ref = owner.fullName) =>
			provider.readMetadataMembers(e.project, e.target, ref, undefined, fileVersion, token,
				{ metadataTarget }, { select: 'types', names: [name] });
		return { provider, read, reader, other };
	}

	test('#71: отсутствующий тип оставляет поиск обоим читателям без проверки путей по корням', async () => {
		e.project.layout.extensions.push({ name: 'Extra', dir: path.join(e.dir, 'Extra'), format: 'designer', isExtension: true });
		await e.write('Extra/Configuration.xml');
		const { provider, add, snapshot } = await fixture(e);
		const roots = sourceRoots(e.project);
		const files = roots.map(root => path.join(root.root, 'DefinedTypes/Absent.xml'));
		snapshot.roots = roots.map((root, i) => ({ ...root, key: i ? 'x' : 'cf' }));
		const owner = await add('Catalog.Goods', { attributes: [
			{ name: 'A', type: { typeSets: ['cfg:DefinedType.Absent'] }, objectBelonging: 'Own' },
		] });
		const metadataTarget = {};
		const calls = sourceCalls();
		try {
			for (let i = 0; i < 2; i++) {
				const host = new TargetSources(e.project, e.target, provider, uri => e.store.fileGeneration(uri), createConfigurationCache());
				const { fileVersion, group } = host['metadataConsumer']();
				calls.reset();
				const result = await provider.readMetadataMembers(e.project, e.target, owner.fullName, undefined,
					fileVersion, token, { metadataTarget }, { select: 'types', names: ['A'] });
				assert.equal(result.status, 'ready');
				assert.equal(calls.roots(), 0);
				assert.deepEqual(files.map(calls.last), [0, 0]);
				assert.deepEqual(files.map(calls.stat), [0, 0]);
				for (const root of roots) {
					const key = canonicalFileUri(fileUri(root.entry));
					assert.ok(group.facts(key)?.usages.some(u => u.reason === 'lookup' && u.name?.toLowerCase() === 'definedtype.absent'));
					if (root.key === roots[0].key) { assert.equal(host['inputs'].files.get(key)?.generation, e.store.fileGeneration(key)); }
				}
			}
		} finally { calls.restore(); }
	});

	for (const kind of ['memberTypes', 'memberTables'] as const) {
		test(kind + ': присоединение, повторная регистрация URI и отсутствие схемы', async () => {
			const { provider, read, reader, other } = await members();
			const target = {}, started = deferred<void>(), joined = deferred<void>(), release = deferred<void>();
			const name = kind === 'memberTypes' ? 'A' : 'B';
			const first = reader(1), second = reader(1); // Distinct readers of one physical observation.
			const uris = await Promise.all(['One.xml', 'Two.xml'].map(async name => canonicalFileUri(fileUri(await e.write(name)))));
			let reads = 0;
			provider.queryMetadata.read = async (_project, _target, _name, capture) => {
				reads++;
				await capture(uris[0]);
				started.resolve();
				await release.promise;
				await capture(uris[1]);
				return undefined;
			};
			const creator = read('A', target, first.fileVersion);
			let neighbor: ReturnType<typeof read> | undefined;
			try {
				await within(started.promise);
				const cache = provider.objects[kind].getOrCompute(target);
				cache.getOrCompute = new Proxy(cache.getOrCompute, {
					apply(get, instance, args) {
						const entry = Reflect.apply(get, instance, args);
						joined.resolve();
						return entry;
					},
				});
				neighbor = read(name, target, second.fileVersion);
				await within(joined.promise);
				assert.equal(reads, 1);
				assert.ok(!second.group.uris.has(uris[0]));
				release.resolve();
				await Promise.all([creator, neighbor]);
				for (const uri of uris) {
					assert.ok(first.group.uris.has(uri) && second.group.uris.has(uri));
					assert.equal(first.group.inputs!.files.get(uri)?.generation, 1);
					assert.equal(second.group.inputs!.files.get(uri)?.generation, 1);
				}
				// A reader from the next generation cannot restamp these shared values.
				const advanced = reader(2);
				await assert.rejects(read(name, target, advanced.fileVersion), { code: 'staleSource' });
				assert.equal(reads, 1);
				const retry = kind === 'memberTypes' ? 'A' : 'C';
				const conflict = reader();
				conflict.group.inputs!.known(uris[0], 'different');
				await assert.rejects(read(retry, target, conflict.fileVersion), { code: 'staleSource' });
				if (kind === 'memberTables') { await assert.rejects(read(retry, target), { code: 'staleSource' }); }
				else { await read(retry, target); }
				assert.equal(reads, 1);
				await read(name, target, reader().fileVersion, other.fullName);
				assert.equal(reads, 2);
				const fresh = reader(2);
				await read(name, {}, fresh.fileVersion);
				assert.deepEqual(uris.map(uri => fresh.group.inputs!.files.get(uri)?.generation), [2, 2]);
				assert.equal(reads, 3);
			} finally { release.resolve(); await Promise.allSettled([creator, neighbor]); }
		});
	}

	test('Повтор после ошибки схемы сохраняет только настоящий staleSource в пределах цели', async () => {
		const { provider, read } = await members();
		for (const error of [new Error('temporary'), new SourceDataError('dirtySource', 'dirty'),
			new SourceDataError('cancelled', 'cancelled'), Object.assign(new Error(), { code: 'staleSource' }),
			new SourceDataError('staleSource', 'stale')]) {
			let reads = 0;
			provider.queryMetadata.read = async () => {
				if (++reads === 1) { throw error; }
				return undefined;
			};
			const target = {};
			await assert.rejects(read('A', target), e => e === error);
			if (error instanceof SourceDataError && error.code === 'staleSource') {
				await assert.rejects(read('A', target), e => e === error);
				await assert.rejects(read('B', target), e => e === error);
				await read('A', {});
			} else {
				await read('A', target);
			}
			assert.equal(reads, 2);
		}
	});
});
