import * as assert from 'node:assert/strict';
import { omittedKnownMembers } from '../../features/codeStyle/core/requests/metadataMemberTransport';
import { metadataRequestKey } from '../../features/codeStyle/core/requests/metadataRequest';
import { SourceDataError } from '../../features/codeStyle/core/sourceError';
import { runTarget } from '../../features/codeStyle/execution/targetRunner';
import { TargetMetadata } from '../../features/codeStyle/ruleApi/metadataApi';
import { scopedMembers } from '../../features/codeStyle/ruleApi/metadataApiMembers';
import { projectMembers } from '../../features/codeStyle/sources/metadata/composition/metadataMemberProjection';
import { deferred, effective, environment, rule, token } from './helpers';

const rules = ['a', 'b', 'c'].map(id => ({ id, definitionRevision: 1, settings: effective }));

suite('Code Style #54: повторное чтение на одной цели', () => {
	test('Временный отказ допускает повтор у следующего правила, устаревший снимок остаётся недоступен', async () => {
		const e = await environment();
		try {
			const data = { project: e.project, target: e.target, targetUri: e.target.uri, sourceVersion: '1', prefetched: {} };
			for (const code of ['sourceReadFailed', 'staleSource']) {
				const reads: string[] = [];
				const gate = deferred<void>();
				const run = () => runTarget(data, rules, ({ id }) => rule(id, { check: async ({ metadata }) => {
					const first = metadata.list('Role');
					const second = metadata.list('Role');
					gate.resolve();
					await Promise.all([first, second]);
					return [];
				} }), token, () => token, async id => {
					reads.push(id);
					await gate.promise;
					if (id === 'a') { throw new SourceDataError(code, code); }
					return { status: 'ready', objects: [], complete: true };
				});
				const pairs = await run();
				if (code === 'staleSource') {
					assert.deepEqual(reads, ['a']);
					assert.deepEqual(pairs.map(pair => pair.status), ['stale', 'stale', 'stale']);
				} else {
					assert.deepEqual(reads, ['a', 'b']);
					assert.deepEqual(pairs.map(pair => pair.status), ['error', 'completed', 'completed']);
					assert.deepEqual(pairs[1].usedMetadataReads, [metadataRequestKey({ kind: 'listMetadata', objectType: 'Role' })]);
					assert.deepEqual(pairs[2].usedMetadataReads, pairs[1].usedMetadataReads);
				}
				reads.length = 0;
				const next = await run();
				assert.deepEqual(next.map(pair => pair.status), pairs.map(pair => pair.status));
				assert.deepEqual(reads, code === 'staleSource' ? ['a'] : ['a', 'b']);
			}
		} finally { await e.cleanup(); }
	});

	test('Права запоминают отказ по ключу, а узкую выборку даёт только готовый полный ответ', async () => {
		const e = await environment();
		try {
			const target = { ...e.target, sourceKind: 'metadata' as const, objectType: 'Role' };
			const data = { project: e.project, target, targetUri: target.uri, sourceVersion: '1', prefetched: {} };
			for (const mode of ['error', 'skipped', 'incomplete']) {
				const reads: string[] = [];
				const pairs = await runTarget(data, rules, ({ id }) => rule(id, {
					check: async ({ metadata }) => {
						if (id === 'c') {
							const result = await metadata.roleRights({ names: ['Delete'] });
							assert.equal(result.status, mode === 'skipped' ? 'skipped' : 'ready');
							if (result.status === 'ready') {
								assert.equal(result.complete, false);
								assert.equal(result.rightsUri, target.uri);
								assert.deepEqual(result.selectedRights, ['delete']);
							}
						} else {
							const result = await metadata.roleRights();
							assert.equal(result.status, mode === 'skipped' ? 'skipped' : 'ready');
							if (result.status === 'ready') {
								assert.equal(result.complete, false);
								assert.equal(result.incomplete?.key, 'role-rights-source-unverified');
							}
						}
						return [];
					},
				}), token, () => token, async (id, request) => {
					assert.equal(request.kind, 'readRoleRights');
					reads.push(id);
					const uris = [target.uri];
					if (id !== 'c' && mode === 'error') { throw new Error('Отказ чтения прав'); }
					if (mode === 'skipped') { return { uris, snapshot: { status: 'skipped', reason: 'Нет прав' } }; }
					return { uris, snapshot: { status: 'ready', roleName: 'Test', rightsUri: target.uri,
						selectedRights: request.selection?.names,
						complete: false, incomplete: { key: 'role-rights-source-unverified', reason: 'Нет подтверждения' },
						records: [], objects: [], rightsByKind: {} } };
				});
				assert.deepEqual(reads, mode === 'incomplete' ? ['a'] : ['a', 'c']);
				const full = mode === 'error' ? 'error' : 'completed';
				assert.deepEqual(pairs.map(pair => pair.status), [full, full, 'completed']);
				if (mode === 'incomplete') {
					assert.deepEqual(pairs.slice(0, 2).map(pair => pair.usedRoleUris), [[target.uri], [target.uri]]);
				}
				assert.deepEqual(pairs[2].usedRoleUris, [target.uri]);
			}
		} finally { await e.cleanup(); }
	});

	test('Отказ разрешения типа и полной схемы сохраняется только внутри правила', async () => {
		const calls: string[] = [];
		const error = new SourceDataError('sourceReadFailed', 'Недоступно');
		const target = new TargetMetadata({ sourceKind: 'bsl' }, async (id, request) => {
			calls.push(id + ':' + request.kind);
			if (id === 'a') { throw error; }
			return { status: 'skipped', reason: 'Нет объекта' };
		});
		for (const id of ['a', 'b']) {
			const api = target.forRule(id, new Set(), new Set(), () => {}, promise => promise);
			for (const read of [() => api.resolveType({ types: ['xs:string'] }), () => api.members('Catalog.Example')]) {
				if (id === 'a') {
					await assert.rejects(read(), e => e === error);
					await assert.rejects(read(), e => e === error);
				} else { assert.equal((await read()).status, 'skipped'); }
			}
		}
		assert.deepEqual(calls, ['a:resolveMetadataType', 'a:readMetadataMembers', 'b:resolveMetadataType', 'b:readMetadataMembers']);
	});

	test('Пересечения выборок сокращают запрос внутри правила и только ответ между правилами', async () => {
		const calls: unknown[] = [];
		const target = new TargetMetadata({ sourceKind: 'bsl' }, async (id, request) => {
			assert.equal(request.kind, 'readMetadataMembers');
			const result = await projectMembers([], true, request.selection, async () => assert.fail());
			const wire = omittedKnownMembers(request, result);
			assert.ok('fields' in wire);
			calls.push([id, request.selection, wire.fields.length]);
			return wire;
		});
		const object = 'Catalog.Example';
		const first = { select: 'types', names: ['a', 'b'] } as const;
		const second = { select: 'types', names: ['b', 'c'] } as const;
		const reads = new Set<string>();
		const a = target.forRule('a', new Set(), new Set(), () => {}, promise => promise);
		const b = target.forRule('b', reads, new Set(), () => {}, promise => promise);
		const [, overlap] = await Promise.all([a.members(object, first), a.members(object, second)]);
		assert.equal(overlap.status, 'ready');
		assert.deepEqual(overlap.fields.map(field => field.name), second.names);
		assert.deepEqual(await b.members(object, second), overlap);
		assert.deepEqual([...reads], [metadataRequestKey({ kind: 'readMetadataMembers', object, selection: second })]);
		assert.deepEqual(calls, [['a', first, 2], ['a', { select: 'types', names: ['c'] }, 1], ['b', second, 0]]);
	});

	test('Выборки полей разделены по режиму, секции и представлению объекта', async () => {
		const calls: unknown[] = [];
		const api = scopedMembers(async (ref, section, selection) => {
			calls.push([ref, section, selection]);
			return projectMembers([], true, selection, async () => assert.fail());
		});
		const ref = { sourceKey: 's', targetKey: 't' };
		const local = { ...ref, view: 'local' } as const;
		const types = { select: 'types', names: ['a'] } as const;
		const presence = { select: 'presence', names: ['a'] } as const;
		await api.readOwner(ref, undefined, types);
		await api.readOwner(ref, undefined, presence);
		await api.readOwner(ref, 'Items', types);
		await api.readOwner(local, undefined, types);
		assert.deepEqual(calls, [[ref, undefined, types], [ref, undefined, presence], [ref, 'Items', types], [local, undefined, types]]);
	});
});
