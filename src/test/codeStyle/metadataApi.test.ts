import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { mock } from 'node:test';
import { serialize } from 'node:v8';
import * as vscode from 'vscode';
import { CodeStyleEngine, createConfigurationCache } from '../../features/codeStyle/execution/engine';
import { TargetSources } from '../../features/codeStyle/execution/targetSources';
import { TargetMetadata } from '../../features/codeStyle/ruleApi/metadataApi';
import { objectType, valueType } from '../../features/codeStyle/analysis/metadata/resolveTypes';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import type { SourceProvider } from '../../features/codeStyle/contracts/sourceProvider';
import type { TargetDescriptor } from '../../features/codeStyle/contracts/targets';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { fileUri } from '../../features/codeStyle/sources/project/projectSource';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { deferred, within, effective, environment, rule, token } from './helpers';
import { metadataFixture } from './metadataObjectsFormats';
import { metadataRuntime } from './roleRightsFormats';

const requireFile = createRequire(__filename);
const path = fixturePath('codeStyle', 'metadata-api.cjs');
const script = requireFile(path) as RuleDefinition;
const bindings = new Map([[script.id, { id: script.id, kind: 'module' as const, definitionRevision: 1, path, fingerprint: fingerprint(path) }]]);

suite('Code Style: metadata API', () => {
	function item(name: string, section?: string) {
		const object = { sourceKey: 'cf', targetKey: name, kind: 'Catalog', name, fullName: 'Catalog.' + name,
			displayName: name, uri: 'file:///' + name };
		return { name: 'Код', type: valueType(undefined, [objectType(section ? 'row' : 'reference', object, section)]) };
	}

	test('#79: локальный ответ, два раздела, повторы и отказ до регистрации зависимостей', async () => {
		const [a, b, c] = [item('A'), item('B', 'Rows'), item('B', 'Other')];
		const gate = deferred<void>();
		const calls: string[] = [];
		const skipped = { status: 'skipped', reason: 'Нет схемы' } as const;
		const target = new TargetMetadata({ sourceKind: 'bsl' }, async (id, req) => {
			assert.equal(id, 'rule');
			calls.push(req.kind);
			if (req.kind === 'readMetadataMembers') { return skipped; }
			assert.equal(req.kind, 'readKnownBatch');
			assert.deepEqual(req.items.map(entry => entry.kind === 'readMetadataMembers' && entry.section), ['Rows', 'Other']);
			await gate.promise;
			return { kind: 'knownBatchResult', items: req.items.map(() => ({ ok: true, value: skipped })), settledOrder: [1, 0] };
		});
		const composite = valueType(undefined, [...a.type.alternatives, ...b.type.alternatives]);
		target.remember([a, b, c, composite]);
		const reads = new Set<string>();
		const api = target.forRule('rule', reads, new Set(), () => {}, p => p, true);
		for (const invalid of [{ ...c, name: '?' }, { ...c, type: { ...c.type } }, { ...c, type: composite }]) {
			assert.equal(api.resolveMembers!([b, invalid]), undefined);
		}
		assert.equal(reads.size, 0);
		assert.deepEqual(calls, []);
		const first = api.resolveMember(a.type, a.name);
		assert.equal(api.resolveMembers!([b, a]), undefined);
		assert.equal(reads.size, 1);
		const cached = await first;
		const results = api.resolveMembers!([a, b, c, b])!;
		assert.deepEqual(calls, ['readMetadataMembers', 'readKnownBatch']);
		assert.deepEqual(await within(results[0]), cached);
		gate.resolve();
		const actual = await Promise.all(results);
		assert.deepEqual(actual[1], actual[3]);
		assert.deepEqual(await Promise.all(api.resolveMembers!([a, b, c, b])!), actual);
		assert.equal(reads.size, 3);
		assert.equal(calls.length, 2);
		const control = new TargetMetadata({ sourceKind: 'bsl' }, async () => skipped);
		control.remember([a, b, c]);
		const prior = new Set<string>();
		const scalar = control.forRule('rule', prior, new Set(), () => {}, p => p, true);
		assert.deepEqual(await Promise.all([a, b, c, b].map(x => scalar.resolveMember(x.type, x.name))), actual);
		assert.deepEqual([...reads], [...prior]);
	});

	test('#79: пять одновременных чтений, две ошибки B → A, сохранены остальные результаты', async () => {
		const e = await environment();
		try {
			const gates = Array.from({ length: 5 }, () => deferred<void>());
			const started: string[] = [];
			const provider = new BslSourceProvider() as SourceProvider;
			provider.readMetadataMembers = async (_, __, object) => {
				assert.ok(typeof object !== 'string');
				started.push(object.targetKey);
				const i = object.targetKey.charCodeAt(0) - 65;
				await gates[i].promise;
				if (i < 2) { throw new Error(object.targetKey); }
				return { status: 'skipped', reason: 'Нет схемы' };
			};
			const host = new TargetSources(e.project, e.target, provider, () => 0, createConfigurationCache());
			let requests = 0;
			const target = new TargetMetadata(e.target, (id, req) => {
				assert.equal(req.kind, 'readKnownBatch');
				requests++;
				return host.request(req, token, token, id);
			});
			const items = [...'ABCDE'].map(name => item(name));
			target.remember(items);
			const api = target.forRule('rule', new Set(), new Set(), () => {}, p => p, true);
			const results = api.resolveMembers!(items)!;
			assert.deepEqual(started, [...'ABCDE']);
			assert.equal(requests, 1);
			const first = assert.rejects(Promise.all(results), { message: 'B' });
			for (const gate of gates.slice(1)) { gate.resolve(); }
			await new Promise<void>(resolve => setImmediate(resolve));
			gates[0].resolve();
			await first;
			assert.deepEqual((await Promise.allSettled(results)).map(entry => entry.status),
				['rejected', 'rejected', 'fulfilled', 'fulfilled', 'fulfilled']);
		} finally { await e.cleanup(); }
	});

	test('#53: уже известный результат и его дети обходятся один раз за цель', () => {
		let visits = 0;
		const types = new TargetMetadata({ sourceKind: 'bsl' }, () => assert.fail('Неожиданное чтение источника'));
		const { known } = types;
		const type = Object.freeze({ declaration: {}, alternatives: [], incomplete: [], composite: false });
		const first = Object.freeze({ get type() { visits++; return type; } });
		const next = Object.freeze({ ...type });
		types.remember(first);
		types.remember(first);
		types.remember(Object.freeze({ first, next }));
		assert.ok(known.has(type) && known.has(next) && !known.has(first) && !known.has({ ...type }));
		assert.equal(visits, 1);
	});
	test('#53: доверие к типу и зависимости разделяются только в пределах цели', async () => {
		const e = await environment();
		const cancelled = new vscode.CancellationTokenSource();
		try {
			const dependency = fileUri(await e.write('DefinedTypes/Test.xml'));
			const provider: SourceProvider = new BslSourceProvider();
			let reads = 0;
			provider.resolveMetadataType = async (_project, _target, _description, version) => {
				reads++;
				await version(dependency);
				return { status: 'ready', complete: true, type: valueType() };
			};
			const rules = ['a', 'b', 'c'].map(id => rule(id, { check: async ({ metadata }) => {
				const result = await metadata.resolveType({ typeSets: ['cfg:DefinedType.Test'] });
				assert.ok(result.status === 'ready');
				assert.equal((await metadata.resolveType(result.type)).status, 'ready');
				assert.equal((await metadata.resolveType({ ...result.type })).status, 'skipped');
				if (id === 'b') { cancelled.cancel(); }
				return [];
			} }));
			const { pairs } = await new CodeStyleEngine().checkTarget(e.project, e.target, provider, rules,
				{ a: effective, b: effective, c: effective }, token, () => 0, id => id === 'b' ? cancelled.token : token);
			assert.equal(reads, 1);
			assert.deepEqual(pairs.map(pair => pair.status), ['completed', 'cancelled', 'completed']);
			assert.deepEqual(pairs[0].dependencies, pairs[2].dependencies);
			assert.deepEqual(pairs[0].dependencies.map(dep => dep.uri), [canonicalFileUri(dependency)]);
		} finally { cancelled.dispose(); await e.cleanup(); }
	});
	for (const format of ['designer', 'edt'] as const) {
		test('ID-047: независимые потребители Host и Worker, ' + format, async function () {
			const jar = process.env.MD_SPARROW_JAR;
			if (!jar) { this.skip(); }
			this.timeout(60_000);
			const e = await environment();
			const config = metadataRuntime(e.root, jar);
			const pool = new WorkerPool(fixturePath('..', '..', '..', 'out/codeStyle/worker.js'), 2);
			const provider = new MetadataSourceProvider(createMockExtensionContext(e.root, e.root), key => e.store.inventoryRevision(key));
			const engine = new CodeStyleEngine();
			let sequence = 0;
			const run = async (target: TargetDescriptor, probe = '') => {
				const check = (worker: boolean) => engine.checkTarget(e.project, target, provider, [script],
					{ [script.id]: { ...effective, options: { probe } } }, token, () => 0, () => token, createConfigurationCache(),
					worker ? { runId: 'api-' + ++sequence, bindings, pool,
						dispatch: <T>(_token: vscode.CancellationToken, start: () => Promise<T>) => start() } : undefined);
				const host = await check(false);
				assert.deepEqual(await check(true), host);
				const [pair] = host.pairs;
				assert.equal(pair.status, probe === 'missing' ? 'skipped' : 'completed', JSON.stringify(pair.error));
				return pair;
			};
			// Считаем только реальные команды md-sparrow после всех уровней кэширования.
			const writes = mock.method(requireFile('node:fs/promises') as typeof fs, 'writeFile');
			const physical = () => writes.mock.calls.flatMap(({ arguments: [file, text] }) =>
				String(file).includes('code-style-read-') && typeof text === 'string' && text.includes('"cf-role-rights-get"')
					? [JSON.parse(text).objectXml as string] : []);
			try {
				const { file } = await metadataFixture(e, format);
				await pool.start();
				const inventory = await provider.enumerate(e.project, {}, token);
				assert.ok(inventory.complete, JSON.stringify(inventory.errors));
				const target = (kind: string, name?: string) => {
					const result = inventory.targets.find(item => (kind ? item.objectType === kind : item.isSourceRoot) && (!name || item.name === name));
					assert.ok(result, kind);
					return result;
				};
				const catalog = target('Catalog'), role = target('Role', 'Test'), other = target('Role', 'Other');
				const reads = mock.method(provider, 'read');
				const lists = mock.method(provider, 'listMetadata');
				const relations = mock.method(provider, 'readMetadataRelations');
				const rights = mock.method(provider, 'readRoleRights');
				const only = await run(catalog, 'list');
				assert.equal(reads.mock.callCount() + relations.mock.callCount() + rights.mock.callCount(), 0);
				assert.deepEqual(physical(), []);
				assert.ok(!only.dependencies.some(dep => /Rights\.(xml|rights)$/i.test(dep.uri)));
				await run(target(''));
				await run(target('Document', 'Sale'));
				const [byName, byList] = await Promise.all([run(catalog, 'direct'), run(catalog)]);
				const filesOf = (pair: typeof byName) => pair.dependencies.map(({ uri, version, generation }) => ({ uri, version, generation }));
				assert.deepEqual(filesOf(byName), filesOf(byList));
				const names = (pair: typeof byName) => pair.dependencies.flatMap(dep => dep.usages?.flatMap(u =>
					u.reason === 'lookup' && u.name ? [u.name] : []) ?? []);
				assert.ok(names(byName).includes('role.other'));
				assert.ok(!names(byName).includes('role.absent'));
				assert.ok(names(byList).includes('role.absent'));
				assert.ok(!byName.dependencies.some(dep => dep.uri === canonicalFileUri(other.uri)));
				assert.ok(byName.dependencies.some(dep => /\/Other\/.*Rights\.(xml|rights)$/i.test(dep.uri)));
				assert.ok(!byName.dependencies.some(dep => dep.uri === canonicalFileUri(role.uri)));
				await run(role);
				assert.deepEqual(physical().sort(), [role.metadata!.objectFile, other.metadata!.objectFile].sort());
				const results = await Promise.all(lists.mock.calls.filter(call => call.arguments[2] === 'Role').map(call => call.result));
				assert.equal(new Set(results).size, 1);
				assert.equal(results.length, 6);
				console.log(format, 'Role: 1 список, 3 передачи Worker по', serialize(results[0]).byteLength, 'байт, API списка',
					results.length, 'чтений поставщика', rights.mock.callCount(), 'cf-role-rights-get', physical().length);
				e.store.bumpInventory(e.project.key);
				const current = await provider.enumerate(e.project, {}, token);
				const partial = mock.method(provider, 'fullInventoryCovering', async () => ({ ...current, complete: false }));
				try {
					const list = await provider.listMetadata(e.project, catalog, 'Role', persistedVersion, token);
					assert.ok(list.status === 'ready' && !list.complete && list.incomplete.key && list.incomplete.reason);
					assert.deepEqual(list.objects.map(item => item.name), ['Other', 'Test']);
				} finally { partial.mock.restore(); }
				await provider.enumerate(e.project, {}, token);
				const rightsBefore = rights.mock.callCount();
				const readers: RuleDefinition[] = ['full', 'selection'].map(id => ({ ...script, id, requires: ['metadata.roleRights'],
					check: async ({ metadata }) => {
						const answer = id === 'full' ? await metadata.roleRights('Role.Other') :
							await metadata.roleRights('Role.Other', { names: ['Read'] });
						assert.equal(answer.status, 'ready');
						return [];
					} }));
				const shared = await engine.checkTarget(e.project, catalog, provider, readers,
					{ full: effective, selection: effective }, token, () => 0);
				assert.deepEqual(shared.pairs.map(pair => pair.status), ['completed', 'completed']);
				assert.deepEqual(shared.pairs[0].dependencies, shared.pairs[1].dependencies);
				assert.equal(rights.mock.callCount() - rightsBefore, 1);
				const misses: RuleDefinition[] = ['left', 'right'].map(id => ({ ...script, id, requires: ['metadata.roleRights'],
					check: async ({ metadata }) => {
						const result = await metadata.roleRights('Role.' + id);
						assert.equal(result.status, 'skipped');
						return { status: 'skipped' };
					} }));
				const missed = await engine.checkTarget(e.project, catalog, provider, misses, { left: effective, right: effective }, token, () => 0);
				for (const pair of missed.pairs) {
					assert.equal(pair.status, 'skipped');
					const usages = pair.dependencies.flatMap(dep => dep.usages ?? []);
					assert.deepEqual(usages.flatMap(u => u.reason === 'lookup' ? [u.name] : []), ['role.' + pair.ruleId]);
					assert.ok(!usages.some(u => u.reason === 'all'));
				}
				const second = file.replace(/([\\/])Test([\\/])/, '$1Other$2');
				const files = [file, second];
				const contents = await Promise.all(files.map(f => fs.readFile(f)));
				for (const f of files) { await fs.unlink(f); }
				await provider.enumerate(e.project, {}, token);
				for (const order of [['current', 'named'], ['named', 'current']] as const) {
					const seen: string[] = [];
					const ids = ['read-a', 'read-b'];
					const probes: RuleDefinition[] = order.map((action, index) => ({ ...script, id: ids[index], requires: ['metadata.roleRights'],
						check: async ({ metadata }) => {
							seen.push(action);
							const result = action === 'current' ? await metadata.roleRights() : await metadata.roleRights('Role.Test');
							assert.equal(result.status, 'skipped');
							return { status: 'skipped' };
						} }));
					const { pairs } = await engine.checkTarget(e.project, role, provider, probes,
						{ 'read-a': effective, 'read-b': effective }, token, () => 0);
					const label = format + ': ' + order.join(' -> ');
					assert.deepEqual(seen, order, label);
					assert.deepEqual(pairs.map(pair => [pair.ruleId, pair.status]), ids.map(id => [id, 'skipped']), label);
					for (const pair of pairs) {
						assert.ok(pair.dependencies.some(dep => dep.version === null && dep.uri === canonicalFileUri(fileUri(file))), label);
						assert.equal(pair.dependencies.some(dep => dep.inventory), pair.ruleId === ids[order.indexOf('named')], label);
					}
				}
				for (let i = 0; i <= files.length; i++) {
					const pair = await run(catalog, 'missing');
					for (const [j, f] of files.entries()) {
						const dep = pair.dependencies.find(item => item.uri === canonicalFileUri(fileUri(f)));
						assert.ok(dep);
						assert.equal(dep.version === null, j >= i);
					}
					if (i < files.length) {
						await fs.writeFile(files[i], contents[i]);
						await provider.enumerate(e.project, {}, token);
					}
				}
			} finally {
				writes.mock.restore();
				config.mock.restore();
				await pool.dispose();
				await stopMdSparrowResidents();
				await e.cleanup();
			}
		});
	}
});
