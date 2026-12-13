import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { mock } from 'node:test';
import { serialize } from 'node:v8';
import type { Worker } from 'node:worker_threads';
import type { HostMessage, WorkerMessage } from '../../features/codeStyle/workers/workerProtocol';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CodeStyleEngine } from '../../features/codeStyle/execution/engine';
import { TargetSources } from '../../features/codeStyle/execution/targetSources';
import { TargetMetadata } from '../../features/codeStyle/ruleApi/metadataApi';
import { canonicalFileUri, targetKeyOf } from '../../features/codeStyle/core/identity';
import { roleRightsResult } from '../../features/codeStyle/ruleApi/roleRightsResult';
import { selectRoleRights, type RoleRightsData } from '../../features/codeStyle/core/metadata/roleRights';
import { SourceDataError } from '../../features/codeStyle/core/sourceError';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import type { SourceProvider } from '../../features/codeStyle/contracts/sourceProvider';
import { fileUri, sourceRoots } from '../../features/codeStyle/sources/project/projectSource';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { shared, type Entry } from '../../features/codeStyle/sources/metadata/sharedMetadataRead';
import { deferred, within, effective, environment, rule, token, type Environment } from './helpers';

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

async function prepareRole(e: Environment) {
	const objectFile = await e.write('Roles/Test.xml');
	const configurationFile = path.join(e.dir, 'Configuration.xml');
	const rightsUri = fileUri(await e.write('Roles/Test/Ext/Rights.xml'));
	const target = { ...e.target, uri: fileUri(objectFile), sourceKind: 'metadata' as const, objectType: 'Role', name: 'Test',
		targetKey: targetKeyOf(sourceRoots(e.project)[0], 'metadata', objectFile), metadata: { objectFile, configurationFile,
			targetVersion: await persistedVersion(fileUri(objectFile)), configurationVersion: await persistedVersion(fileUri(configurationFile)) } };
	return { rightsUri, target };
}

suite('Code Style: metadata.roleRights', () => {
	test('До готовности полных прав выборка обращается к Host, но разделяет чтение роли', async () => {
		const e = await environment();
		try {
			const { rightsUri, target } = await prepareRole(e);
			const requests: (readonly string[] | undefined)[] = [];
			const used = new Set<string>();
			let reads = 0;
			const sources = new TargetSources(e.project, target, {
				kind: 'metadata', enumerate: async () => assert.fail(), read: async () => assert.fail(),
				resolveRole: async () => target,
				readRoleRights: async () => { reads++; return { ...data, rightsUri }; },
			}, () => 0, new Map());
			const metadata = new TargetMetadata(target, (id, request) => {
				assert.equal(request.kind, 'readRoleRights');
				requests.push(request.selection?.names);
				return sources.request(request, token, token, target.metadata.targetVersion, id);
			}).forRule('test', new Set(), used, () => {}, promise => promise, true);
			const full = metadata.roleRights('Role.Test');
			const narrow = metadata.roleRights('Role.Test', { names: ['Delete'] });
			assert.deepEqual(requests, [undefined, ['delete']]);
			const [all, selected] = await Promise.all([full, narrow]);
			assert.ok(all.status === 'ready' && selected.status === 'ready');
			assert.deepEqual(all.records, data.records);
			assert.deepEqual(selected.records, []);
			const projection = await metadata.roleRights('Role.Test', { names: ['InteractiveDelete'] });
			assert.equal(projection.status, 'ready');
			assert.deepEqual(projection.selectedRights, ['interactivedelete']);
			assert.deepEqual(projection.records, data.records);
			assert.equal(requests.length, 2);
			assert.equal(reads, 1);
			assert.deepEqual(used, new Set([canonicalFileUri(target.uri), canonicalFileUri(rightsUri)]));
		} finally { await e.cleanup(); }
	});

	test('#53: полный и выборочный снимки прав в обоих порядках, Host и Worker', async function () {
		this.timeout(30_000);
		const e = await environment();
		const pool = new WorkerPool(path.join(root, 'out/codeStyle/worker.js'), 1);
		const requireFile = createRequire(__filename);
		const worker = (requireFile('node:worker_threads') as { Worker: typeof Worker }).Worker.prototype;
		const inbound = mock.method(worker, 'emit');
		const outbound = mock.method(worker, 'postMessage');
		try {
			await pool.start();
			const scripts = await Promise.all(['read-a', 'read-b'].map(async id => {
				const definition = rule(id, { sourceKinds: ['metadata'], minPlatformToolsVersion: '0.9.40-rev9' });
				const file = await e.write(id + '.cjs', `module.exports = { ...${JSON.stringify(definition)},
					async check({ metadata, settings }) {
						const assert = require('node:assert/strict');
						const rights = settings.options.full ? await metadata.roleRights() : await metadata.roleRights({ names: ['Delete'] });
						assert.equal(rights.status, 'ready');
						assert.equal(rights.records.length, settings.options.full ? 1 : 0);
						assert.ok(Object.isFrozen(rights.objects) && Object.isFrozen(rights.records));
						const [row] = rights.effectiveRights('Delete');
						assert.equal(row.value, rights.complete ? false : 'unknown');
						return [];
					}
				};`);
				return { definition: requireFile(file) as RuleDefinition,
					binding: { id, kind: 'module' as const, definitionRevision: 1, path: file, fingerprint: fingerprint(file) } };
			}));
			const bindings = new Map(scripts.map(({ binding }) => [binding.id, binding]));
			const { rightsUri, target } = await prepareRole(e);
			const counts = [];
			for (const complete of [true, false]) {
				const provider: SourceProvider = {
					kind: 'metadata', enumerate: async () => assert.fail(), read: async () => assert.fail(),
					readRoleRights: async () => ({ ...data, rightsUri, complete, ...(!complete && {
						incomplete: { key: 'role-rights-source-unverified', reason: 'Нет подтверждения.' } }) }),
				};
				const definitions = scripts.map(script => script.definition);
				for (const fullFirst of [true, false]) {
					inbound.mock.resetCalls();
					outbound.mock.resetCalls();
					const settings = { 'read-a': { ...effective, options: { full: fullFirst } }, 'read-b': { ...effective, options: { full: !fullFirst } } };
					const run = (worker: boolean) => new CodeStyleEngine().checkTarget(e.project, target, provider, definitions,
						settings, token, () => 0, undefined, undefined,
						worker ? { runId: 'rights53', pool, bindings, dispatch: <T>(_token: typeof token, start: () => Promise<T>) => start() } : undefined);
					const host = await run(false);
					assert.deepEqual(await run(true), host);
					const [a, b] = host.pairs;
					assert.deepEqual([a.status, b.status], ['completed', 'completed'], JSON.stringify(host));
					assert.deepEqual(a.dependencies, b.dependencies);
					assert.ok(a.dependencies.some(dep => dep.uri === canonicalFileUri(rightsUri)));
					const requests = inbound.mock.calls.flatMap(({ arguments: [event, payload] }) => {
						const message = payload as WorkerMessage;
						return event === 'message' && message.type === 'sourceRequest' && message.request.kind === 'readRoleRights' ? [message] : [];
					});
					const replies = outbound.mock.calls.flatMap(({ arguments: [payload] }) => {
						const message = payload as HostMessage;
						return message.type === 'sourceResponse' && message.ok && requests.some(req => req.requestId === message.requestId) ? [message] : [];
					});
					const bytes = (items: unknown[]) => items.reduce<number>((sum, item) => sum + serialize(item).length, 0);
					console.log('Issue53 rights ' + JSON.stringify({ complete, fullFirst, count: requests.length,
						request: bytes(requests), requestData: bytes(requests.map(m => m.request)),
						reply: bytes(replies), replyData: bytes(replies.map(m => m.value)) }));
					assert.equal(replies.length, requests.length);
					counts.push(requests.length);
				}
			}
			assert.deepEqual(counts, [1, 2, 1, 2]);
		} finally {
			inbound.mock.restore();
			outbound.mock.restore();
			await pool.dispose();
			await e.cleanup();
		}
	});
	test('Отмена одного подписчика не сбрасывает общее чтение и кэш', async () => {
		for (const first of [true, false]) {
			const cache = new Map<string, Entry<number>>();
			const cancel = new vscode.CancellationTokenSource();
			const gate = deferred<number>();
			let reads = 0, listeners = 0;
			const observe = (source: vscode.CancellationToken): vscode.CancellationToken => ({
				get isCancellationRequested() { return source.isCancellationRequested; },
				onCancellationRequested(listener) {
					const subscription = source.onCancellationRequested(listener);
					listeners++;
					return { dispose() { listeners--; subscription.dispose(); } };
				},
			});
			const start = (consumer: vscode.CancellationToken) => shared(cache, 'role', 'v1', consumer, async active => {
				reads++;
				const value = await gate.promise;
				assert.equal(active.isCancellationRequested, false);
				return value;
			}, () => true);
			try {
				const a = start(observe(first ? cancel.token : token));
				const b = start(observe(first ? token : cancel.token));
				const cancelled = assert.rejects(first ? a : b, { code: 'cancelled' });
				assert.equal(listeners, 2);
				cancel.cancel();
				await within(cancelled);
				assert.equal(listeners, 1);
				gate.resolve(7);
				assert.equal(await (first ? b : a), 7);
				assert.equal(await start(token), 7);
				assert.equal(reads, 1);
				assert.equal(listeners, 0);
			} finally { gate.resolve(7); cancel.dispose(); }
		}
	});

	test('#57: только последний потребитель отменяет чтение, позднее завершение не снимает новую запись', async () => {
		for (const outcome of ['success', 'failure', 'incomplete']) {
			const cache = new Map<string, Entry<number>>();
			const cancel = new vscode.CancellationTokenSource();
			const started = deferred<vscode.CancellationToken>(), release = deferred<void>();
			let reads = 0;
			const start = (consumer: vscode.CancellationToken) => shared(cache, 'role', 'v1', consumer, async active => {
				if (++reads === 1) {
					started.resolve(active);
					await release.promise;
					if (outcome === 'failure') { throw new Error('old'); }
					return 1;
				}
				return 2;
			}, value => value === 2 || outcome !== 'incomplete');
			try {
				const cancelled = assert.rejects(start(cancel.token), { code: 'cancelled' });
				const active = await within(started.promise);
				const old = cache.get('role')!;
				const dispose = mock.method(old.pending!.source, 'dispose');
				cancel.cancel();
				await within(cancelled);
				assert.ok(active.isCancellationRequested);
				await assert.rejects(start(cancel.token), { code: 'cancelled' });
				assert.equal(reads, 1);
				assert.equal(await within(start(token)), 2);
				release.resolve();
				if (outcome === 'failure') { await assert.rejects(old.value, /old/u); }
				else { assert.equal(await old.value, 1); }
				assert.equal(dispose.mock.callCount(), 1);
				assert.equal(await start(token), 2);
				assert.equal(reads, 2);
			} finally { release.resolve(); cancel.dispose(); }
		}
	});

	test('#57: A → B → A в одном слоте, staleSource и непригодный результат допускают повтор', async () => {
		const cache = new Map<string, Entry<number>>();
		const release = deferred<void>();
		let reads = 0;
		const start = (stamp: string) => shared(cache, 'role', stamp, token, async () => {
			const id = ++reads;
			if (id === 1) { await release.promise; }
			if (id === 1 || id === 4) { throw new SourceDataError('staleSource', 'old'); }
			return id;
		}, value => value !== 5);
		const old = assert.rejects(start('A'), { code: 'staleSource' });
		try {
			assert.equal(await start('B'), 2);
			assert.equal(await start('A'), 3);
			release.resolve();
			await old;
			assert.equal(await start('A'), 3);
			await assert.rejects(start('B'), { code: 'staleSource' });
			assert.deepEqual(await Promise.all([start('B'), start('B')]), [5, 5]);
			assert.equal(await start('B'), 6);
		} finally { release.resolve(); await old; }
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

	test('#53: пробел DefinedType влияет только на применимые права, известная строка сохраняет умолчание', () => {
		const incomplete = { key: 'role-rights-definitions', reason: 'Не подтверждён состав определяемых типов.' };
		const partial = { ...data, complete: false, incomplete, rightsByKind: { ...data.rightsByKind, DefinedType: ['Read'] } };
		for (const names of [undefined, ['Delete'], ['Read'], ['Read', 'Delete']]) {
			const result = roleRightsResult(selectRoleRights(partial, names), () => {});
			assert.equal(result.status, 'ready');
			assert.equal(result.complete, names?.length === 1 && names[0] === 'Delete');
			assert.deepEqual(result.incomplete, result.complete ? undefined : incomplete);
			if (!names || names.includes('Delete')) {
				assert.deepEqual([...result.effectiveRights('Delete')].map(row => [row.value, row.origin]), [[false, 'default']]);
			}
		}
		const unknown = selectRoleRights({ ...partial, rightsByKind: data.rightsByKind }, ['Delete']);
		assert.ok(unknown.status === 'ready' && !unknown.complete);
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
