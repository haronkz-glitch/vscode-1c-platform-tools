import * as assert from 'node:assert/strict';
import { SourceDataError } from '../../features/codeStyle/core/sourceError';
import { runTarget } from '../../features/codeStyle/execution/targetRunner';
import { effective, environment, rule, token } from './helpers';

const rules = ['a', 'b', 'c'].map(id => ({ id, definitionRevision: 1, kind: 'host' as const, settings: effective }));

suite('Code Style #54: повторное чтение на одной цели', () => {
	test('Временный отказ допускает повтор у следующего правила, устаревший снимок остаётся недоступен', async () => {
		const e = await environment();
		try {
			const data = { project: e.project, target: e.target, targetUri: e.target.uri, sourceVersion: '1', prefetched: {} };
			for (const code of ['sourceReadFailed', 'staleSource']) {
				const reads: string[] = [];
				const pairs = await runTarget(data, rules, ({ id }) => rule(id, { check: async ({ metadata }) => {
					await metadata.list('Role');
					return [];
				} }), token, () => token, async id => {
					reads.push(id);
					if (id === 'a') { throw new SourceDataError(code, code); }
					return { status: 'ready', objects: [], complete: true };
				});
				if (code === 'staleSource') {
					assert.deepEqual(reads, ['a']);
					assert.deepEqual(pairs.map(pair => pair.status), ['stale', 'stale', 'stale']);
				} else {
					assert.deepEqual(reads, ['a', 'b']);
					assert.deepEqual(pairs.map(pair => pair.status), ['error', 'completed', 'completed']);
					assert.equal(pairs[1].usedMetadataReads?.length, 1);
					assert.deepEqual(pairs[2].usedMetadataReads, pairs[1].usedMetadataReads);
				}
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
					minPlatformToolsVersion: id === 'c' ? '0.9.40-rev9' : '0.9.40-rev8',
					check: async ({ metadata }) => {
						if (id === 'c') { await metadata.roleRights({ names: ['Delete'] }); }
						else { await metadata.roleRights(); }
						return [];
					},
				}), token, () => token, async id => {
					reads.push(id);
					const uris = [target.uri];
					if (id !== 'c' && mode === 'error') { throw new Error('Отказ чтения прав'); }
					if (mode === 'skipped') { return { uris, snapshot: { status: 'skipped', reason: 'Нет прав' } }; }
					return { uris, snapshot: { status: 'ready', roleName: 'Test', rightsUri: target.uri,
						complete: false, incomplete: { key: 'role-rights-source-unverified', reason: 'Нет подтверждения' },
						records: [], objects: [], rightsByKind: {} } };
				});
				assert.deepEqual(reads, mode === 'incomplete' ? ['a'] : ['a', 'c']);
				const full = mode === 'skipped' ? 'completed' : 'error';
				assert.deepEqual(pairs.map(pair => pair.status), [full, full, 'completed']);
				if (mode === 'incomplete') { assert.equal(pairs[0].error?.code, 'ruleApiMigrationRequired'); }
				assert.deepEqual(pairs[2].usedRoleUris, [target.uri]);
			}
		} finally { await e.cleanup(); }
	});
});
