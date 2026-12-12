import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { mock } from 'node:test';
import { serialize } from 'node:v8';
import type * as vscode from 'vscode';
import { CodeStyleEngine } from '../../features/codeStyle/core/engine';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import type { RuleDefinition, TargetDescriptor } from '../../features/codeStyle/core/types';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadataSource';
import { fileUri } from '../../features/codeStyle/sources/projectSource';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { effective, environment, token } from './helpers';
import { metadataFixture } from './metadataObjectsFormats';
import { metadataRuntime } from './roleRightsFormats';

const requireFile = createRequire(__filename);
const path = fixturePath('codeStyle', 'metadata-api.cjs');
const script = requireFile(path) as RuleDefinition;
const bindings = new Map([[script.id, { id: script.id, kind: 'module' as const, definitionRevision: 1, path, fingerprint: fingerprint(path) }]]);

suite('Code Style: metadata API', () => {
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
					{ [script.id]: { ...effective, options: { probe } } }, token, () => 0, () => token, new Map(),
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
				String(file).includes('md-sparrow-read-json-') && typeof text === 'string' && text.includes('"cf-role-rights-get"')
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
				assert.deepEqual(byName.dependencies, byList.dependencies);
				assert.ok(byName.dependencies.some(dep => dep.uri === canonicalFileUri(other.uri)));
				assert.ok(!byName.dependencies.some(dep => dep.uri === canonicalFileUri(role.uri)));
				await run(role);
				assert.deepEqual(physical().sort(), [role.metadata!.objectFile, other.metadata!.objectFile].sort());
				const results = await Promise.all(lists.mock.calls.filter(call => call.arguments[2] === 'Role').map(call => call.result));
				assert.equal(new Set(results).size, 1);
				assert.equal(results.length, 6);
				console.log(format, 'Role: 1 список, 3 передачи Worker по', serialize(results[0]).byteLength, 'байт, API списка',
					results.length, 'чтений поставщика', rights.mock.callCount(), 'cf-role-rights-get', physical().length);
				e.store.bumpInventory(e.project.key);
				const partial = mock.method(provider, 'fullInventoryCovering', async () => ({ ...inventory, complete: false }));
				try {
					const list = await provider.listMetadata(e.project, catalog, 'Role', persistedVersion, token);
					assert.ok(list.status === 'ready' && !list.complete && list.incomplete.key && list.incomplete.reason);
					assert.deepEqual(list.objects.map(item => item.name), ['Other', 'Test']);
				} finally { partial.mock.restore(); }
				const second = file.replace(/([\\/])Test([\\/])/, '$1Other$2');
				const files = [file, second];
				const contents = await Promise.all(files.map(f => fs.readFile(f)));
				for (const f of files) { await fs.unlink(f); }
				const probes: RuleDefinition[] = ['current', 'named'].map(id => ({ ...script, id, requires: ['metadata.roleRights'],
					check: async ({ metadata }) => {
						const result = id === 'current' ? await metadata.roleRights() : await metadata.roleRights('Role.Test');
						assert.equal(result.status, 'skipped');
						return { status: 'skipped' };
					} }));
				for (const ordered of [probes, [...probes].reverse()]) {
					const { pairs } = await engine.checkTarget(e.project, role, provider, ordered,
						{ current: effective, named: effective }, token, () => 0);
					for (const pair of pairs) {
						assert.equal(pair.status, 'skipped');
						assert.ok(pair.dependencies.some(dep => dep.version === null && dep.uri === canonicalFileUri(fileUri(file))));
						assert.equal(pair.dependencies.some(dep => dep.inventory), pair.ruleId === 'named');
					}
				}
				for (let i = 0; i <= files.length; i++) {
					const pair = await run(catalog, 'missing');
					for (const [j, f] of files.entries()) {
						const dep = pair.dependencies.find(item => item.uri === canonicalFileUri(fileUri(f)));
						assert.ok(dep);
						assert.equal(dep.version === null, j >= i);
					}
					if (i < files.length) { await fs.writeFile(files[i], contents[i]); }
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
