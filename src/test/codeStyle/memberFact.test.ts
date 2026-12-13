import * as assert from 'node:assert/strict';
import { SourceDataError } from '../../features/codeStyle/core/sourceError';
import { fixture } from './composition53Fixture';
import { deferred, environment, token, within, type Environment } from './helpers';

suite('Code Style #57: зависимости членов метаданных', () => {
	let e: Environment;
	setup(async () => { e = await environment(); });
	teardown(async () => e.cleanup());

	async function members() {
		const { provider, add, version } = await fixture(e);
		const attributes = ['A', 'B', 'C'].map(name =>
			({ name, type: { typeSets: ['cfg:DefinedType.Value'] }, objectBelonging: 'Own' }));
		const owner = await add('Catalog.Goods', { attributes });
		const other = await add('Catalog.Other', { attributes });
		await add('DefinedType.Value', {});
		const read = (name: string, metadataTarget: object, fileVersion = version, ref = owner.fullName) =>
			provider.readMetadataMembers(e.project, e.target, ref, undefined, fileVersion, token,
				{ metadataTarget }, { select: 'types', names: [name] });
		return { provider, read, version, other };
	}

	for (const kind of ['memberTypes', 'memberTables'] as const) {
		test(kind + ': присоединение, повторная регистрация URI и отсутствие схемы', async () => {
			const { provider, read, version, other } = await members();
			const target = {}, started = deferred<void>(), joined = deferred<void>(), release = deferred<void>();
			const name = kind === 'memberTypes' ? 'A' : 'B';
			const first: string[] = [], second: string[] = [];
			const track = (uris: string[], code?: string) => async (uri: string) => {
				if (!uri.startsWith('test:')) { return version(uri); }
				uris.push(uri);
				if (code && uri === 'test:1') { throw Object.assign(new Error(code), { code }); }
				return 'v1';
			};
			let reads = 0;
			provider.queryMetadata.read = async (_project, _target, _name, capture) => {
				reads++;
				await capture('test:1');
				started.resolve();
				await release.promise;
				await capture('test:2');
				return undefined;
			};
			const creator = read('A', target, track(first));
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
				neighbor = read(name, target, track(second, 'ENOENT'));
				await within(joined.promise);
				assert.deepEqual([reads, first, second], [1, ['test:1'], []]);
				release.resolve();
				await Promise.all([creator, neighbor]);
				assert.deepEqual(first, ['test:1', 'test:2']);
				assert.deepEqual(second, first);
				const retry = kind === 'memberTypes' ? 'A' : 'C';
				await assert.rejects(read(retry, target, track([], 'EACCES')), /EACCES/u);
				await read(retry, target, track([]));
				assert.equal(reads, 1);
				await read(name, target, track([]), other.fullName);
				assert.equal(reads, 2);
				await read(name, {}, track([]));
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
