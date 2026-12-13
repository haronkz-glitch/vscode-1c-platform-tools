import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CodeStyleEngine } from '../../features/codeStyle/core/engine';
import { canonicalFileUri, targetKeyOf } from '../../features/codeStyle/core/identity';
import { roleRightsResult, selectRoleRights, type RoleRightsData } from '../../features/codeStyle/core/roleRights';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import type { RuleDefinition, SourceProvider } from '../../features/codeStyle/core/types';
import { fileUri, sourceRoots } from '../../features/codeStyle/sources/projectSource';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { shared, type Entry } from '../../features/codeStyle/sources/sharedMetadataRead';
import { deferred, effective, environment, token } from './helpers';

const root = fixturePath('..', '..', '..');
const fullName = 'Catalog.Goods';
const data: RoleRightsData = {
	status: 'ready', roleName: 'Test', rightsUri: 'file:///Rights.xml', complete: true,
	setForNewObjects: false, setForAttributesByDefault: true, independentRightsOfChildObjects: false,
	rightsByKind: { Catalog: ['Delete', 'InteractiveDelete'], Role: [] },
	objects: [
		{ name: 'Goods', fullName, displayName: 'Справочник.Goods', kind: 'Catalog' },
		{ name: 'Test', fullName: 'Role.Test', displayName: 'Роль.Test', kind: 'Role' },
	],
	records: [{ fullName: 'catalog.GOODS', name: 'interactiveDelete', value: true, restricted: true }],
};

suite('Code Style: metadata.roleRights', () => {
	test('Отмена одного подписчика не сбрасывает общее чтение и кэш', async () => {
		for (const first of [true, false]) {
			const cache = new Map<string, Entry<number>>();
			const cancel = new vscode.CancellationTokenSource();
			const gate = deferred<number>();
			let reads = 0;
			const start = (consumer: vscode.CancellationToken) => shared(cache, 'role', 'v1', consumer, async active => {
				reads++;
				const value = await gate.promise;
				assert.equal(active.isCancellationRequested, false);
				return value;
			}, () => true);
			try {
				const a = start(first ? cancel.token : token);
				const b = start(first ? token : cancel.token);
				cancel.cancel();
				await assert.rejects(first ? a : b, { code: 'cancelled' });
				gate.resolve(7);
				assert.equal(await (first ? b : a), 7);
				assert.equal(await start(token), 7);
				assert.equal(reads, 1);
			} finally { cancel.dispose(); }
		}
	});

	test('Различает неприменимость, отсутствие каталога и правила заимствования', () => {
		const read = (snapshot: Parameters<typeof roleRightsResult>[0]) => {
			const result = roleRightsResult(snapshot, () => {});
			assert.equal(result.status, 'ready');
			return [...result.effectiveRights('InteractiveDelete')];
		};
		const extension = { nativeDefaultRole: true, adopted: [fullName] };
		const [explicit] = read({ ...data, extension });
		assert.deepEqual([explicit.value, explicit.origin, explicit.restricted], [true, 'explicit', true]);
		const defaults = { ...data, records: [], setForNewObjects: true };
		assert.deepEqual(read({ ...defaults, extension }).map(row => row.value), [false]);
		assert.deepEqual(read({ ...defaults, extension: { ...extension, nativeDefaultRole: false } }).map(row => row.value), ['unknown']);
		assert.deepEqual(read(defaults).map(row => [row.value, row.key]), [[true, explicit.key]]);
		assert.deepEqual(read({ ...data, rightsByKind: {} }).map(row => row.value), ['unknown', 'unknown']);
	});

	test('Неподтверждённые пустые и частичные DTO сохраняют только явные записи', () => {
		const incomplete = { key: 'role-rights-source-unverified', reason: 'Нет доказательства полноты ответа.' };
		const other = { kind: 'Catalog', name: 'Other', fullName: 'Catalog.Other', displayName: 'Справочник.Other' };
		const records = [...data.records, { fullName, name: 'Delete', value: false, restricted: false }];
		for (const explicit of [[], records]) {
			const snapshot = selectRoleRights({ ...data, records: explicit, complete: false, incomplete,
				objects: [...data.objects, other], setForNewObjects: true,
				extension: { nativeDefaultRole: true, adopted: [other.fullName] },
			}, ['InteractiveDelete', 'interactivedelete']);
			const result = roleRightsResult(snapshot, () => {});
			assert.equal(result.status, 'ready');
			assert.deepEqual(result.selectedRights, ['interactivedelete']);
			assert.deepEqual(result.rightsByKind.Catalog, ['InteractiveDelete']);
			assert.deepEqual(result.records, explicit.slice(0, 1));
			assert.throws(() => [...result.effectiveRights('Delete')], /не было запрошено/u);
			const rows = [...result.effectiveRights('InteractiveDelete')];
			assert.deepEqual(rows.map(row => [row.fullName, row.value, row.origin]), [
				[fullName, explicit.length ? true : 'unknown', explicit.length ? 'explicit' : 'unknown'],
				[other.fullName, 'unknown', 'unknown'],
			]);
			assert.deepEqual(rows.filter(row => row.value === 'unknown').map(row => 'code' in row ? row.code : undefined),
				explicit.length ? [incomplete.key] : [incomplete.key, incomplete.key]);
		}
		const verified = roleRightsResult({ ...data, records: [], complete: true }, () => {});
		assert.equal(verified.status, 'ready');
		assert.deepEqual([...verified.effectiveRights('InteractiveDelete')].map(row => [row.value, row.origin]), [[false, 'default']]);
	});

	test('Host и Worker делят снимок, зависимости, отмену и ошибки двух потребителей', async function () {
		this.timeout(30_000);
		const e = await environment();
		const pool = new WorkerPool(path.join(root, 'out/codeStyle/worker.js'), 1);
		try {
			await pool.start();
			const paths = [path.join(root, 'user-rules/right-interactive-delete.js'), fixturePath('codeStyle', 'role-rights-consumer.cjs'),
				path.join(root, 'user-rules/right-delete.js')];
			const definitions = paths.map(file => createRequire(__filename)(file) as RuleDefinition);
			const bindings = new Map(definitions.map(({ id }, i) => [id, {
				id, kind: 'module' as const, definitionRevision: 1, path: paths[i], fingerprint: fingerprint(paths[i]),
			}]));
			const objectFile = await e.write('Roles/Test.xml');
			const configurationFile = path.join(e.dir, 'Configuration.xml');
			const rights = await e.write('Roles/Test/Ext/Rights.xml');
			const rightsUri = canonicalFileUri(fileUri(rights));
			const source = sourceRoots(e.project)[0];
			const target = { ...e.target, uri: fileUri(objectFile), sourceKind: 'metadata' as const, objectType: 'Role', name: 'Test',
				targetKey: targetKeyOf(source, 'metadata', objectFile), metadata: { objectFile, configurationFile,
					targetVersion: await persistedVersion(fileUri(objectFile)), configurationVersion: await persistedVersion(fileUri(configurationFile)) } };
			let sequence = 0;
			const execution = (worker: boolean) => worker ? { runId: 'test-' + ++sequence, pool, bindings,
				dispatch: <T>(_token: vscode.CancellationToken, start: () => Promise<T>) => start() } : undefined;
			const [interactiveRule, consumer, deleteRule] = definitions;
			const both = async (worker: boolean, name: string, enabled = true, excludeObjectNamePattern = '') => {
				let reads = 0;
				const provider: SourceProvider = {
					kind: 'metadata', enumerate: async () => assert.fail(), read: async () => assert.fail(),
					readRoleRights: async () => {
						reads++;
						return { ...data, roleName: name, rightsUri, records: [...data.records, { fullName, name: 'Delete', value: true, restricted: false }] };
					},
				};
				const settings = {
					[interactiveRule.id]: { ...effective, options: { excludeRoleNamePattern: '', excludeObjectNamePattern: '' } },
					[deleteRule.id]: { ...effective, enabled, options: {
						excludeRoleNamePattern: deleteRule.options!.excludeRoleNamePattern.default, excludeObjectNamePattern,
					} },
				};
				const { pairs } = await new CodeStyleEngine().checkTarget(e.project, { ...target, name }, provider,
					[interactiveRule, deleteRule], settings, token, () => 7, () => token, new Map(), execution(worker));
				assert.equal(reads, 1);
				return pairs;
			};
			for (const [name, enabled, pattern] of [['Test', true, ''], ['ПолныеПрава', true, ''], ['Test', false, ''],
				['Test', true, 'Goods'], ['Test', true, '[']] as const) {
				const pairs = await both(false, name, enabled, pattern);
				assert.deepEqual(await both(true, name, enabled, pattern), pairs);
				const issues = pairs.flatMap(pair => pair.issues);
				assert.deepEqual(issues.map(issue => issue.ruleId).sort(), name === 'Test' && enabled && !pattern
					? ['right-delete', 'right-interactive-delete'] : ['right-interactive-delete']);
				assert.ok(issues.every(issue => canonicalFileUri(issue.location.uri) === rightsUri));
				if (pattern === '[') { assert.equal(pairs.find(pair => pair.ruleId === deleteRule.id)?.status, 'error'); }
			}
			const run = async (worker: boolean, mode: 'ok' | 'error' | 'cancel' | 'missing' | 'excluded' | 'disabled' | 'other' | 'invalid') => {
				const cancel = new vscode.CancellationTokenSource();
				let reads = 0;
				const provider: SourceProvider = {
					kind: 'metadata', enumerate: async () => assert.fail(), read: async () => assert.fail(),
					readRoleRights: async () => {
						reads++;
						if (mode === 'error') { throw new Error('Ошибка чтения прав'); }
						if (mode === 'cancel') { cancel.cancel(); }
						return { ...data, rightsUri };
					},
				};
				const settings = { ...effective, enabled: mode !== 'disabled', options: {
					excludeRoleNamePattern: mode === 'excluded' ? 'Test' : '', excludeObjectNamePattern: mode === 'invalid' ? '[' : '',
				} };
				const rules = mode === 'excluded' ? [interactiveRule] : [interactiveRule, consumer];
				try {
					const result = await new CodeStyleEngine().checkTarget(e.project, mode === 'other' ? { ...target, objectType: 'Catalog' } : target,
						provider, rules, Object.fromEntries(rules.map(rule => [rule.id, settings])), token, () => 7,
						id => id === interactiveRule.id ? cancel.token : token, new Map(), execution(worker));
					assert.equal(reads, ['excluded', 'missing', 'disabled', 'other'].includes(mode) ? 0 : 1, JSON.stringify(result));
					return result.pairs;
				} finally { cancel.dispose(); }
			};
			for (const mode of ['ok', 'cancel', 'error', 'excluded', 'disabled', 'other', 'invalid', 'missing'] as const) {
				if (mode === 'missing') { await fs.unlink(rights); }
				const pairs = await run(false, mode);
				assert.deepEqual(await run(true, mode), pairs, mode);
				if (mode === 'disabled') { assert.equal(pairs.length, 0); continue; }
				if (mode === 'error') { assert.deepEqual(pairs.map(pair => pair.status), ['error', 'error']); continue; }
				if (mode === 'excluded' || mode === 'other') { assert.ok(pairs.every(pair => pair.status === 'skipped')); continue; }
				if (mode === 'missing') {
					assert.equal(pairs.length, 2);
					for (const pair of pairs) {
						const reportsUnchecked = pair.ruleId === interactiveRule.id;
						assert.equal(pair.status, reportsUnchecked ? 'completed' : 'skipped');
						assert.deepEqual(pair.unchecked?.map(reason => reason.code), reportsUnchecked ? ['role-rights-unavailable'] : undefined);
						assert.deepEqual(pair.dependencies.find(dep => dep.uri === rightsUri), { uri: rightsUri, version: null, generation: 7 });
					}
					continue;
				}
				const [interactive, other] = pairs;
				assert.equal(other.status, 'completed', JSON.stringify(other.error));
				const row = JSON.parse(other.issues[0].message);
				assert.deepEqual([row.value, row.origin, row.fullName], [false, 'default', fullName]);
				if (mode === 'ok') {
					assert.equal(interactive.issues.length, 1, JSON.stringify(interactive));
					assert.notEqual(interactive.issues[0].anchor, row.key);
					assert.deepEqual(interactive.issues[0].location, row.location);
					assert.deepEqual(interactive.dependencies, other.dependencies);
					assert.ok(other.dependencies.some(dep => dep.uri === rightsUri && dep.version));
				} else { assert.equal(interactive.status, mode === 'cancel' ? 'cancelled' : 'error'); }
			}
		} finally { await pool.dispose(); await e.cleanup(); }
	});
});
