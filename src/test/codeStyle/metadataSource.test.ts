import { callbackEngine } from './callbackEngine';
import * as inputs from '../../features/codeStyle/sources/freshness/inputs';
import { TargetSources } from '../../features/codeStyle/execution/targetSources';
import { sourceCalls } from './sourceCalls';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import * as os from 'node:os';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import { readTreeDisk } from '../../features/codeStyle/sources/metadata/treeDisk';
import type { Reply, Slice } from '../../features/codeStyle/workers/dataProtocol';
import { DataClient } from '../../features/codeStyle/workers/dataClient';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { loadSubject } from './loadSubject';
import * as assert from 'node:assert';
import * as targets from '../../features/codeStyle/sources/metadata/metadataTargets';
import { mock } from 'node:test';
import fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import * as layout from '../../shared/projectLayout';
import * as objectPaths from '../../shared/objectPaths';
import { metadataReadsFixture } from './metadataReadsFixture';
import * as identity from '../../features/codeStyle/core/identity';
import { ChangedTargets } from '../../features/codeStyle/core/checkScope';
import { sourcePlatform } from '../../features/codeStyle/core/sourcePlatform';
import * as versions from '../../features/codeStyle/core/sourceVersion';
import * as metadataPropertySelection from '../../features/codeStyle/core/metadata/metadataPropertySelection';
import * as projects from '../../features/codeStyle/sources/project/projectSource';
import * as scopes from '../../features/codeStyle/sources/metadata/metadataTreeScope';
import * as treeInventory from '../../features/codeStyle/sources/metadata/metadataTreeInventory';
import * as treeErrors from '../../features/metadata/mdSparrowErrors';
import type * as erGraph from '../../features/metadata/er/erGraphService';
import * as sourcePaths from '../../shared/sourcePaths';
import { fileStatVersion } from '../../shared/fileVersion';
import * as schema from '../../features/metadata/mdSparrowSchemaVersion';
import * as treeService from '../../features/metadata/metadataTreeService';
import * as cache from '../../features/metadata/mdSparrowCache';
import type * as sparrowParams from '../../features/metadata/mdSparrowParams';
import type { MdSparrowParams } from '../../features/metadata/mdSparrowParams';
import { logger } from '../../shared/logger';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import * as metadataInventory from '../../features/codeStyle/sources/metadata/metadataInventory';
import * as metadataConsumers from '../../features/codeStyle/sources/metadata/composition/metadataConsumers';
import * as metadataComposition from '../../features/codeStyle/sources/metadata/composition/metadataComposition';
import * as metadataLayers from '../../features/codeStyle/sources/metadata/composition/metadataLayers';
import * as metadataObjectSource from '../../features/codeStyle/sources/metadata/metadataObjectSource';
import * as sourceOwnership from '../../features/codeStyle/sources/project/sourceOwnership';
import { QueryMetadataSource } from '../../features/codeStyle/sources/metadata/queries/queryMetadataSource';
import * as roleRightsSource from '../../features/codeStyle/sources/metadata/rights/roleRightsSource';
import { CodeStyleEngine, createConfigurationCache } from '../../features/codeStyle/execution/engine';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { withFacts, environment, type Environment, rule, effective, token, deferred, within, finishCleanups } from './helpers';
import type { ConfigurationProperties, MetadataProperties } from '../../features/codeStyle/contracts/targets';
import type { MetadataSourceDto, ProjectMetadataTreeDto } from '../../features/metadata/metadataTreeService';
async function isolatedProvider(e: Environment, inventory?: typeof treeInventory) {
	const tree: ProjectMetadataTreeDto = JSON.parse(await fs.readFile(fixturePath('codeStyle', 'tree.json'), 'utf8'));
	let runtimeCalls = 0, revision = 0;
	const schemaReads: string[] = [];
	const calls: {
		params: MdSparrowParams;
		options: {
			cwd: string;
			token: vscode.CancellationToken;
		};
	}[] = [];
	let load = async (_token: vscode.CancellationToken, _scope: scopes.MetadataTreeScope) => tree;
	const dto = await fs.readFile(fixturePath('codeStyle', 'dto.json'), 'utf8');
	let read = async (op: unknown) => ({ exitCode: 0, stdout: op === 'cf-md-object-get' ? dto : '{"name":"Test","version":"1.0"}', stderr: '' });
	const readTree: typeof treeInventory.readMetadataTreeInventory = async (_context, _project, scope, cancellation) => {
		const captured = new Map<string, string>();
		for (const source of tree.sources) {
			const entries = [source.configurationXmlRelativePath, ...source.groups.flatMap((group) => group.items.map((item) => item.relativePath))];
			for (const entry of entries) {
				const file = path.resolve(scope.projectRoot, entry);
				try { captured.set(identity.keyOfPath(file), await versions.persistedVersion(projects.fileUri(file))); }
				catch { /* An absent file is absent from the fingerprint walk. */ }
			}
		}
		return { tree: await load(cancellation, scope), versions: captured };
	};
	const dependencies: Record<string, unknown> = {
		'./metadataObjectSource': metadataObjectSource, '../freshness/inputs': inputs,
		'./metadataTargets': targets,
		'./composition/metadataComposition': metadataComposition,
		'./composition/metadataLayers': metadataLayers,
		'./composition/metadataConsumers': metadataConsumers,
		'../project/sourceOwnership': sourceOwnership,
		'./metadataInventory': metadataInventory,
		'./queries/queryMetadataSource': { QueryMetadataSource },
		'./rights/roleRightsSource': roleRightsSource,
		'../../core/metadata/metadataPropertySelection': metadataPropertySelection,
		'node:path': path, vscode, '../../../../shared/projectLayout': layout,
		'../../../../shared/objectPaths': objectPaths,
		'./treeDisk': { MetadataTreeChangedError: treeInventory.MetadataTreeChangedError },
		'../../core/sourceVersion': versions, '../../../metadata/mdSparrowSchemaVersion': { ...schema,
			mdSparrowSchemaFlagFromConfigurationXml: async (file: string) => {
				schemaReads.push(file);
				return schema.mdSparrowSchemaFlagFromConfigurationXml(file);
			} },
		'../../core/identity': identity, '../project/sourcePaths': projects, './metadataTreeScope': scopes,
	};
	const MetadataReads = await metadataReadsFixture(async (params, options) => {
		calls.push({ params, options });
		return read(params.op);
	}, async () => { runtimeCalls++; return { jarPath: 'test.jar' }; });
	const shared = await loadSubject<typeof import('../../features/codeStyle/sources/metadata/metadataProvider')>(
		'sources/metadata/metadataProvider.ts', dependencies);
	const exports = await loadSubject<{ MetadataSourceProvider: typeof MetadataSourceProvider }>('sources/metadata/metadataSource.ts', {
		'./metadataReads': { MetadataReads }, './metadataProvider': shared,
		'./metadataTreeInventory': inventory ?? { readMetadataTreeInventory: readTree },
	});
	const provider = new exports.MetadataSourceProvider(createMockExtensionContext(e.root), () => revision);
	return { provider, tree, dto, calls, schemaReads, next: () => ++revision, runtimeCalls: () => runtimeCalls, setLoad: (fn: typeof load) => { load = fn; }, setRead: (fn: typeof read) => { read = fn; } };
}
suite('Code Style: метаданные', () => {
	let e: Environment;
	let h: Awaited<ReturnType<typeof isolatedProvider>>;
	setup(async () => { e = await environment(); h = await isolatedProvider(e); await e.write('CommonModules/Test.xml', '<object/>'); });
	teardown(async () => { h?.provider.reads.dispose(); await e.cleanup(); });
	test('API 3: Локальный стенд и Worker подтверждают отсутствие и общий список только фактическим читателям', async function () {
		this.timeout(15000);
		const pool = new WorkerPool(fixturePath('..', '..', '..', 'out/codeStyle/worker.js'), 1);
		const uri = identity.canonicalFileUri(projects.fileUri(path.join(e.dir, 'Catalogs', 'Cars.xml')));
		const definitions = [
			['alone', 'return [];'], ['before', 'await list(); return [];'],
			['mixed', "await list(); await optional(); return { status: 'skipped' };"],
			['after', 'await optional(); return [];'], ['second', 'await list(); return [];'],
			['another', "await metadata.list('Document'); return [];"],
		];
		const scripts = await Promise.all(definitions.map(async ([id, body]) => {
			const definition = rule(id, { requires: ['metadata.list', 'readRelated'] });
			const file = await e.write(id + '.cjs', `module.exports = { ...${JSON.stringify(definition)},
				async check({ metadata, readRelated }) {
					const list = async () => {
						const answer = await metadata.list('Catalog');
						if (!answer.complete || answer.objects.length) throw Error('unexpected list');
					};
					const optional = async () => {
						if (await readRelated(${JSON.stringify(uri)}, { optional: true }) !== undefined) throw Error('unexpected file');
					};
					${body}
				}
			};`);
			return { id, file, script: createRequire(__filename)(file) as RuleDefinition };
		}));
		const bindings = new Map(scripts.map(({ id, file }) => [id,
			{ id, kind: 'module' as const, definitionRevision: 1, path: file, fingerprint: fingerprint(file) }]));
		const settings = Object.fromEntries(scripts.map(({ id }) => [id, effective]));
		e.store.setRuleRevisions(e.project.key, Object.fromEntries(scripts.map(({ id }) => [id, 'r1'])));
		const engine = callbackEngine();
		try {
			await pool.start();
			for (const worker of [false, true]) {
				for (const selected of [[scripts[1]], scripts.slice().reverse()]) {
					const provider = new BslSourceProvider(h.provider);
					let lists = 0, reads = 0;
					const list = provider.listMetadata!, read = h.provider['readInventory'].bind(h.provider);
					Object.assign(provider, { listMetadata: (...args: Parameters<typeof list>) => { lists++; return list(...args); } });
					h.provider['readInventory'] = (...args) => { reads++; return read(...args); };
					h.next();
					const { pairs } = await engine.checkTarget(e.project, e.target, provider, selected.map(s => s.script), settings,
						token, () => 0, undefined, undefined, worker ? { runId: 'inputs-' + selected.length, pool, bindings,
							dispatch: (_token, start) => start() } : undefined);
					h.provider['readInventory'] = read;
					assert.deepStrictEqual(pairs.map(p => p.error), selected.map(() => undefined));
					assert.deepStrictEqual([reads, lists], [1, selected.length === 1 ? 1 : 2]);
					const projection = pairs.find(p => p.ruleId === 'before')!.projections![0];
					assert.ok(Object.isFrozen(projection.objects));
					for (const pair of pairs) {
						const { ruleId, dependencies, projections, status } = pair;
						const optional = ruleId === 'after' || ruleId === 'mixed';
						const listed = ['before', 'second', 'mixed', 'another'].includes(ruleId);
						assert.strictEqual(status, ruleId === 'mixed' ? 'skipped' : 'completed');
						assert.deepStrictEqual(dependencies.filter(dep => dep.uri === uri), optional ? [{ uri, version: null, generation: 0 }] : []);
						assert.strictEqual(dependencies.length, Number(optional) + Number(listed));
						assert.strictEqual(projections?.[0]?.kind, listed ? ruleId === 'another' ? 'Document' : 'Catalog' : undefined);
						if (listed && ruleId !== 'another') { assert.strictEqual(projections?.[0], projection); }
						if (worker && selected.length > 1) {
							const ticket = withFacts({ ...await e.ticket(1, ruleId), dependencies, projections });
							assert.ok(status === 'skipped' ? await e.store.deactivatePair(ticket) : await e.store.commit(ticket, []));
						}
					}
				}
			}
			await e.write('Catalogs/Cars.xml');
			assert.deepStrictEqual(e.store.invalidateUri(uri).map(p => p.ruleId).sort(), ['after', 'mixed']);
		} finally { await pool.dispose(); }
	});

	test('#89 A01/A04: Data подтверждает только неизменные локальные списки после изменения Configuration.xml', async function () {
		this.timeout(15000);
		const { project, store, target } = e;
		const { paths } = inputs.sourceInputs(project);
		const source = paths.roots[0];
		const root = identity.canonicalFileUri(projects.fileUri(source.entry));
		const scope = await scopes.treeScope(project, { anchor: source, roots: [source] }, paths);
		const runtime = { java: 'unused', jarPath: 'unused.jar', javaVersion: 25, releaseTag: 'fixture' };
		const seed = () => readTreeDisk({ storage: e.root, support: true, check() {}, runtime: async () => runtime,
			read: async () => ({ tree: h.tree, runtime }) }, project, scope, token);
		const entry = fixturePath('..', '..', '..', 'out/codeStyle/worker.js');
		const pool = new WorkerPool(entry, 1, undefined, path.join(path.dirname(entry), 'dispatcher.js'));
		const data = pool.data = new DataClient(createMockExtensionContext(e.root), entry, pool.dispatcher!, store);
		const requests = new Map<number, readonly string[]>(), replies: Slice[] = [];
		const receive = (msg: Reply) => {
			if (msg.type === 'reply' && requests.has(msg.id) && msg.value && 'lists' in msg.value) { replies.push(msg.value); }
		};
		const send = data.send.bind(data);
		data.send = message => {
			if (message.type === 'call' && message.command.type === 'slice') { requests.set(message.id, message.command.kinds); }
			send(message);
		};
		const rules = ['mixed', 'modules', 'empty', 'copy'].map(id => rule(id, {
			requires: ['metadata.list', 'readRelated'],
		}));
		const bindings = new Map<string, import('../../features/codeStyle/core/requests/targetData').RuleBinding>();
		for (const definition of rules) {
			const { id } = definition;
			const file = await e.write(id + '.cjs', `module.exports = { ...${JSON.stringify(definition)},
				async check(ctx) {
					const id = ${JSON.stringify(id)};
					const modules = id === 'mixed' || id === 'modules';
					const list = await ctx.metadata.list(modules ? 'CommonModule' : 'Document');
					if (list.status !== 'ready' || !list.complete || list.objects.length !== Number(modules)) {
						throw Error('Unexpected metadata list');
					}
					if (id === 'mixed') { await ctx.readRelated(${JSON.stringify(root)}); }
					return [{ message: id, location: ${JSON.stringify(e.issue().location)} }];
				}
			};`);
			bindings.set(id, { id, kind: 'module', definitionRevision: 1, path: file, fingerprint: fingerprint(file) });
		}
		const settings = Object.fromEntries(rules.map(r => [r.id, effective]));
		store.setRuleRevisions(project.key, Object.fromEntries(rules.map(r => [r.id, 'r1'])));
		store.publishInputChanges(change => data.changed(change));
		const check = (operationId: number, generation = 0) => new CodeStyleEngine().checkTarget(project, target,
			new BslSourceProvider(), rules, settings, token, uri => uri === root ? generation : 0, undefined, undefined,
			{ runId: 'root', operationId, pool, bindings, dispatch: (_, run) => run() });
		try {
			await seed();
			data.project(project);
			data['worker']!.on('message', receive);
			data.send({ type: 'environment', key: project.key, value: { runtime, stamp: 1, support: true, storage: e.root } });
			const { pairs } = await check(1);
			assert.deepStrictEqual(pairs.map(p => [p.ruleId, p.status, p.error]),
				rules.map(r => r.id).sort().map(id => [id, 'completed', undefined]));
			for (const { ruleId, dependencies, projections, issues } of pairs) {
				assert.strictEqual(dependencies.length, 1);
				assert.strictEqual(dependencies[0].usages?.some(u => u.reason === 'direct'), ruleId === 'mixed');
				assert.ok(await store.commit(withFacts({ ...await e.ticket(1, ruleId), dependencies, projections }), issues));
			}
			const conflict = (await check(2, 1)).pairs.find(p => p.ruleId === 'mixed')!;
			assert.deepStrictEqual([conflict.status, conflict.issues], ['stale', []]);
			const confirm = store.rootConfirmation(root, project.key)!;
			await e.write('Configuration.xml', '<configuration compatibility="new"/>');
			await seed();
			store.bumpInventory(project.key);
			const slice = await data.slice(project, source, store.inventoryRevision(project.key), token,
				await versions.persistedVersion(root), confirm.kinds);
			assert.deepStrictEqual([...requests.values()].map(kinds => kinds.slice().sort()), [['CommonModule', 'Document']]);
			assert.deepStrictEqual(slice.list('Document')?.objects, []);
			assert.deepStrictEqual(replies.map(r => [[...r.lists.keys()].sort(), [...r.names], [...r.keys]]), [
				[['CommonModule', 'Document'], [], []],
			]);
			const member = slice.list('CommonModule')!.objects[0], name = 'commonmodule.absent';
			const selected = await data.slice(project, source, store.inventoryRevision(project.key), token, undefined,
				['CommonModule'], { name, key: member.targetKey });
			assert.deepStrictEqual([...requests.values()].map(kinds => kinds.slice().sort()), [['CommonModule', 'Document'], ['CommonModule']]);
			assert.equal(replies.length, 2);
			const narrow = replies[1];
			assert.deepStrictEqual([[...narrow.lists.keys()], [...narrow.names], [...narrow.keys.keys()]], [
				['CommonModule'], [[name, []]], [member.targetKey],
			]);
			const candidates = selected.lookup(undefined, member.targetKey);
			assert.equal(candidates.length, 1);
			assert.deepStrictEqual(JSON.parse(candidates[0]).slice(0, 3), [source.key, member.targetKey, 'CommonModule.Test']);
			assert.deepStrictEqual(selected.lookup(name, member.targetKey), []);
			assert.strictEqual(selected.coversLookup?.(name), true);
			assert.strictEqual(selected.coversLookup?.('commonmodule.other', member.targetKey), false);
			assert.deepStrictEqual(confirm({ ...slice, complete: false }).map(p => p.ruleId), ['mixed']);
			assert.deepStrictEqual(store.getIssues().map(i => i.ruleId).sort(), ['copy', 'empty', 'modules']);
			const next = store.rootConfirmation(root, project.key)!;
			const document = slice.list('Document')!;
			const changed = next({ ...slice, list: kind => kind === 'Document'
				? { ...document, objects: [{ ...slice.list('CommonModule')!.objects[0], kind }] } : undefined });
			// The mixed rule is still stale from the previous change and remains indexed.
			assert.deepStrictEqual(changed.map(p => p.ruleId).sort(), ['copy', 'empty', 'mixed', 'modules']);
		} finally { data['worker']?.off('message', receive); await data.dispose(); await pool.dispose(); }
	});

	async function fiveSources() {
		for (const name of ['e1', 'e2', 'e3', 'e4']) {
			const dir = path.join(e.root, name);
			await fs.mkdir(dir);
			await fs.writeFile(path.join(dir, 'Configuration.xml'), '<configuration/>');
			e.project.layout.extensions.push({ dir, name, format: 'designer', isExtension: true });
			h.tree.sources.push({ ...h.tree.sources[0], id: name, label: name, kind: 'extension',
				metadataRootRelativePath: name, configurationXmlRelativePath: name + '/Configuration.xml', groups: [] });
		}
		const roots = projects.sourceRoots(e.project);
		const reads: (readonly string[] | undefined)[] = [];
		const read = h.provider['readInventory'].bind(h.provider);
		h.provider['readInventory'] = (...args) => { reads.push(args[1].sourceKeys); return read(...args); };
		const get = async (index: number, revision = 0) => h.provider.inventory.get(e.project, roots[index],
			await versions.persistedVersion(projects.fileUri(roots[index].entry)), revision, token);
		return { roots, reads, get };
	}

	for (const selected of [[0, 2, 4], [0, 1, 2]]) {
		test('S1 сохраняет общее перечисление при дозагрузке двух расширений, выбор ' + selected, async () => {
			const { roots, reads, get } = await fiveSources();
			const sourceKeys = selected.map(index => roots[index].key);
			const initial = await h.provider.enumerate(e.project, { sourceKeys }, token);
			assert.deepStrictEqual(initial.targets.filter(t => t.isSourceRoot).map(t => t.sourceKey), sourceKeys);
			for (let i = 0; i < roots.length; i++) {
				const local = await get(i);
				assert.ok(local.complete && local.objectsComplete);
				assert.strictEqual(local.root?.object.sourceKey, roots[i].key);
				assert.strictEqual(await get(i), local);
			}
			assert.deepStrictEqual(reads, [sourceKeys, ...roots.filter(root => !sourceKeys.includes(root.key)).map(root => [root.key])]);
			assert.deepStrictEqual((await h.provider.fullInventoryCovering(e.project, sourceKeys, 0))?.targets, initial.targets);
		});
	}

	test('S1 сохраняет остальные корни при смене версии, ошибке и неполной дозагрузке', async () => {
		const { roots, reads, get } = await fiveSources();
		const sourceKeys = roots.slice(0, 3).map(root => root.key);
		await h.provider.enumerate(e.project, { sourceKeys }, token);
		await fs.writeFile(roots[1].entry, '<configuration changed="true"/>');
		assert.ok((await get(1)).complete);
		h.setLoad(async () => { throw new Error('failure'); });
		await assert.rejects(get(3), { code: 'sourceReadFailed' });
		h.setLoad(async () => ({ ...h.tree, sources: [] }));
		assert.strictEqual((await get(4)).complete, false);
		assert.ok((await get(0)).complete && (await get(2)).complete);
		assert.deepStrictEqual(reads, [sourceKeys, [roots[1].key], [roots[3].key], [roots[4].key]]);
		h.setLoad(async () => h.tree);
		assert.ok((await get(0, h.next())).complete);
		assert.strictEqual(reads.length, 5);
		await assert.rejects(get(0), { code: 'staleSource' });
	});

	test('#71: запоздалый S1 не объединяет прежний список с обследованием другой версии', async () => {
		const [root] = projects.sourceRoots(e.project);
		const definition = await e.write('DefinedTypes/X.xml', 'xs:string');
		h.tree.sources[0].groups[0].items.push({ objectType: 'DefinedType', name: 'X', relativePath: 'configuration/DefinedTypes/X.xml' });
		const initial = await h.provider.enumerate(e.project, {}, token);
		const previous = initial.targets.find(target => target.objectType === 'DefinedType')!;
		const entered = deferred<void>(), release = deferred<void>();
		const read = h.provider.sourceInventory.bind(h.provider);
		h.provider.sourceInventory = async (...args) => {
			const result = await read(...args);
			entered.resolve();
			await release.promise;
			return result;
		};
		const pending = h.provider.inventory.get(e.project, root, undefined, 0, token);
		try {
			await within(entered.promise);
			await e.write('DefinedTypes/X.xml', 'xs:decimal');
			const current = await h.provider.enumerate(e.project, {}, token);
			const updated = current.targets.find(target => target.objectType === 'DefinedType')!;
			assert.notStrictEqual(updated.metadata!.targetVersion, previous.metadata!.targetVersion);
			release.resolve();
			await assert.rejects(pending, { code: 'staleSource' });
			const local = await h.provider.inventory.get(e.project, root, undefined, 0, token);
			assert.ok(updated.metadata?.targetVersion);
			assert.strictEqual(local.byKey.get(updated.targetKey)?.target.metadata?.targetVersion, updated.metadata.targetVersion);
			assert.strictEqual(local.survey?.versions.get(identity.keyOfPath(definition)), updated.metadata.targetVersion);
		} finally { release.resolve(); }
	});

	for (const known of [true, false]) {
		test('#71: общий модуль использует код схемы Designer, известен из дерева ' + known, async () => {
			const file = await e.write('Configuration.xml', '<MetaDataObject version="2.17"/>');
			const [source] = projects.sourceRoots(e.project);
			if (known) { assert.ok((await h.provider.enumerate(e.project, {}, token)).complete); }
			const host = new TargetSources(e.project, e.target, new BslSourceProvider(h.provider), () => 0, createConfigurationCache());
			const read = () => h.provider.readCommonModuleFlags(e.project, e.target, 'Test',
				projects.fileUri(path.join(e.dir, 'CommonModules/Test.xml')), host['metadataConsumer']().fileVersion, token);
			const configurationVersion = await versions.persistedVersion(projects.fileUri(file));
			const target = { ...e.target, metadata: { objectFile: file, configurationFile: file, configurationVersion } };
			const [a, b, schema] = await Promise.all([read(), read(), h.provider.schemaVersion(e.project, source, target)]);
			assert.ok(a?.server && b?.server);
			assert.strictEqual(schema, 'V2_17');
			assert.deepStrictEqual(h.calls.map(call => call.params.schemaVersion), ['V2_17']);
			assert.deepStrictEqual(h.schemaReads, known ? [] : [file]);
		});
	}

	test('S1 не восстанавливает старое перечисление поверх нового во время дозагрузки', async () => {
		const { roots, reads, get } = await fiveSources();
		await h.provider.enumerate(e.project, { sourceKeys: [roots[0].key, roots[1].key] }, token);
		const entered = deferred<void>(), release = deferred<void>();
		h.setLoad(async () => { entered.resolve(); await release.promise; return h.tree; });
		const pending = get(2);
		await entered.promise;
		h.setLoad(async () => h.tree);
		const sourceKeys = [roots[3].key, roots[4].key];
		try { await h.provider.enumerate(e.project, { sourceKeys }, token); } finally { release.resolve(); }
		assert.ok((await pending).complete && (await get(3)).complete && (await get(4)).complete);
		assert.strictEqual(reads.length, 3);
		assert.ok(await h.provider.fullInventoryCovering(e.project, sourceKeys, 0));
	});

	for (const mode of ['повтор', 'другой проект', 'новая ревизия']) {
		test('F2: перечисление после отмены последнего читателя, ' + mode, async () => {
			const { provider, tree } = h;
			const [source] = projects.sourceRoots(e.project);
			const version = await versions.persistedVersion(projects.fileUri(source.entry));
			const cancel = new vscode.CancellationTokenSource();
			const first = deferred<vscode.CancellationToken>(), second = deferred<void>(), release = deferred<void>();
			let loads = 0;
			h.setLoad(async active => {
				if (++loads === 1) { first.resolve(active); await release.promise; }
				else { second.resolve(); }
				return tree;
			});
			try {
				const original = provider.inventory.get(e.project, source, version, 0, cancel.token);
				const shared = await within(first.promise);
				const joined = provider.fullInventoryCovering(e.project, [source.key], 0);
				const cancelled = assert.rejects(original, { code: 'cancelled' });
				cancel.cancel();
				await within(cancelled);
				assert.ok(shared.isCancellationRequested);
				const project = mode === 'другой проект' ? { ...e.project } : e.project;
				const revision = mode === 'новая ревизия' ? h.next() : 0;
				const retry = () => provider.inventory.get(project, source, version, revision, token);
				const next = retry();
				await within(second.promise);
				const result = await within(next);
				release.resolve();
				assert.equal(await joined, undefined);
				assert.ok(result.complete && result.byKey.size);
				assert.strictEqual(await retry(), result);
				assert.ok((await provider.fullInventoryCovering(project, [source.key], revision))?.complete);
				assert.equal(loads, 2);
			} finally { release.resolve(); cancel.dispose(); }
		});
	}

	test('F2: активное перечисление и готовый снимок сохраняются для второго читателя', async () => {
		const { provider, tree } = h;
		const [source] = projects.sourceRoots(e.project);
		const version = await versions.persistedVersion(projects.fileUri(source.entry));
		const cancel = new vscode.CancellationTokenSource();
		const started = deferred<void>(), joined = deferred<void>(), release = deferred<void>();
		let loads = 0;
		h.setLoad(async () => { loads++; started.resolve(); await release.promise; return tree; });
		const cover = provider.fullInventoryCovering.bind(provider);
		provider.fullInventoryCovering = (...args) => {
			const result = cover(...args);
			joined.resolve();
			return result;
		};
		try {
			const original = provider.enumerate(e.project, {}, cancel.token);
			await within(started.promise);
			const next = provider.inventory.get(e.project, source, version, 0, token);
			await within(joined.promise);
			assert.equal(await within(cover({ ...e.project }, [source.key], 0)), undefined);
			assert.equal(await within(cover(e.project, [source.key], 1)), undefined);
			release.resolve();
			assert.ok((await original).complete);
			assert.ok((await next).complete);
			cancel.cancel();
			assert.ok(!(await provider.enumerate(e.project, {}, cancel.token)).complete);
			assert.ok((await cover(e.project, [source.key], 0))?.complete);
			assert.deepStrictEqual((await provider.enumerate(e.project, { sourceKeys: [] }, token)).targets, []);
			assert.ok((await cover(e.project, [source.key], 0))?.complete);
			assert.equal(loads, 1);
		} finally { release.resolve(); cancel.dispose(); }
	});

	test('F2: поздняя отмена прежнего перечисления не снимает замену', async () => {
		const { provider, tree } = h;
		const cancel = new vscode.CancellationTokenSource();
		const started = deferred<void>(), release = deferred<void>();
		let loads = 0;
		h.setLoad(async () => {
			if (++loads === 1) { started.resolve(); await release.promise; }
			return tree;
		});
		try {
			const old = provider.enumerate(e.project, {}, cancel.token);
			await within(started.promise);
			const current = await provider.enumerate(e.project, {}, token);
			assert.ok(current.complete);
			cancel.cancel();
			release.resolve();
			assert.ok(!(await old).complete);
			assert.deepStrictEqual(await provider.fullInventoryCovering(e.project, [e.target.sourceKey], 0), current);
			assert.equal(loads, 2);
		} finally { release.resolve(); cancel.dispose(); }
	});

	test('F2: подписка снимается при успешном перечислении и исключении', async () => {
		let subscriptions = 0, disposed = 0;
		const tracked: vscode.CancellationToken = {
			isCancellationRequested: false,
			onCancellationRequested() {
				subscriptions++;
				return { dispose() { disposed++; } };
			},
		};
		await h.provider.enumerate(e.project, { sourceKeys: [] }, tracked);
		assert.deepEqual([subscriptions, disposed], [0, 0]);
		await h.provider.enumerate(e.project, {}, tracked);
		assert.deepEqual([subscriptions, disposed], [1, 1]);
		h.provider['readInventory'] = async () => { throw new Error('read'); };
		await assert.rejects(h.provider.enumerate(e.project, {}, tracked), /read/u);
		assert.deepEqual([subscriptions, disposed], [2, 2]);
	});

	test('#71: готовые дескрипторы объекта и конфигурации не требуют перепроверки', async () => {
		let layouts = 0;
		const project = { ...e.project, get layout() { layouts++; return e.project.layout; } };
		const inventory = await h.provider.enumerate(project, {}, token);
		for (const root of [false, true]) {
			layouts = 0;
			const target = inventory.targets.find(item => !!item.isSourceRoot === root)!;
			const { objectFile, configurationFile } = target.metadata!;
			const calls = sourceCalls();
			const before: number[][] = [];
			h.setRead(async () => {
				before.push([calls.stat(objectFile), calls.stat(configurationFile)]);
				return { exitCode: 0, stdout: root ? '{"name":"Test","version":"1.0","usePurposes":[]}' : h.dto, stderr: '' };
			});
			try {
				if (root) { await h.provider.readConfiguration(project, target, token); }
				else { await h.provider.read(project, target, token); }
				assert.strictEqual(layouts, 0);
				assert.deepStrictEqual(before, [[0, 0]]);
				assert.deepStrictEqual([calls.stat(objectFile), calls.stat(configurationFile)], [0, 0]);
			} finally { calls.restore(); }
		}
	});
	test('#71: версии общей конфигурации и объектов получены из дерева', async () => {
		const items = h.tree.sources[0].groups[0].items;
		const second = await e.write('CommonModules/Second.xml');
		items.push({ ...items[0], name: 'Second', relativePath: 'configuration/CommonModules/Second.xml' });
		const config = path.join(e.dir, 'Configuration.xml');
		const calls = sourceCalls();
		h.setLoad(async () => { calls.reset(); return h.tree; });
		try {
			const all = await h.provider.enumerate(e.project, {}, token);
			assert.strictEqual(all.targets.length, 3);
			assert.deepStrictEqual(calls.stats(e.root), []);
			assert.ok(all.targets.find(item => item.metadata?.objectFile === second)?.metadata?.targetVersion);
			assert.ok(all.targets.every(item => item.metadata?.configurationFile === config && item.metadata.configurationVersion));
			const reader = rule('reader', { check: async ctx => { await ctx.readRelated(projects.fileUri(second)); return []; } });
			const result = await callbackEngine().checkTarget(e.project, e.target, new BslSourceProvider(h.provider),
				[reader], { reader: effective }, token, () => 0);
			assert.equal(result.pairs[0].status, 'completed', JSON.stringify(result));
			assert.deepStrictEqual(result.pairs[0].dependencies.map(dep => dep.uri), [identity.canonicalFileUri(projects.fileUri(second))]);
			assert.deepStrictEqual(calls.stats(e.root), []);
			await h.provider.enumerate(e.project, { files: [] }, token);
			assert.deepStrictEqual(calls.stats(e.root), []);
		} finally { calls.restore(); }
	});

	async function treeProvider(read: (params: MdSparrowParams, cancellation?: vscode.CancellationToken) => Promise<ProjectMetadataTreeDto> = async () => h.tree) {
		const calls: MdSparrowParams[] = [];
		const options: { cwd: string; token?: vscode.CancellationToken }[] = [];
		const runtimeRoots: string[] = [];
		const walks: string[][] = [];
		const context = createMockExtensionContext(e.root);
		let repairs = 0;
		let releaseTag = 'test', support = false, settings = 'initial';
		const bootstrap = {
			ensureMdSparrowRuntime: async (_context: unknown, root: string) => {
				runtimeRoots.push(root);
				return { java: 'java', jarPath: 'test.jar', javaVersion: 25, releaseTag };
			},
			clearMdSparrowJarCache: async () => { repairs++; },
		};
		const runner = { supportEnabled: () => support,
			runMdSparrowParamsRead: async (_runtime: unknown, params: MdSparrowParams, runOptions: typeof options[number]) => {
				calls.push(params);
				options.push(runOptions);
				try {
					const payload = params.op === 'cf-md-graph' ? { nodes: [], edges: [] } : await read(params, runOptions.token);
					return { exitCode: 0, stdout: JSON.stringify(payload), stderr: '' };
				} catch (error) { return { exitCode: 1, stdout: '', stderr: String(error) }; }
			},
		};
		const service = await loadSubject<typeof treeService>('../metadata/metadataTreeService.ts', {
			'node:path': path, vscode, '../../shared/logger': { logger },
			'./mdSparrowBootstrap': bootstrap, './mdSparrowErrors': treeErrors,
			'../../shared/sourcePaths': sourcePaths, './mdSparrowCache': cache,
			'./mdSparrowParams': runner,
		});
		const diskFs = {
			...fs,
			async readdir(directory: string, options?: { withFileTypes?: boolean }) {
				if (options?.withFileTypes && identity.keyOfPath(directory) === identity.keyOfPath(e.dir)) { walks.push([]); }
				return options?.withFileTypes ? fs.readdir(directory, { withFileTypes: true }) : fs.readdir(directory);
			},
			stat(file: string, options?: { bigint?: boolean }) {
				if (options?.bigint) { walks.at(-1)?.push(identity.keyOfPath(file)); }
				return fs.stat(file, options);
			},
		};
		const disk = await loadSubject<typeof import('../../features/codeStyle/sources/metadata/treeDisk')>('sources/metadata/treeDisk.ts', {
			'node:path': path, 'node:fs': { renameSync }, 'node:crypto': { randomUUID, createHash },
			'node:fs/promises': diskFs,
			'../../../../shared/fileVersion': { fileStatVersion }, '../../core/identity': identity,
		});
		const inventory = await loadSubject<typeof treeInventory>('sources/metadata/metadataTreeInventory.ts', {
			'node:path': path, vscode,
			'../../../metadata/mdSparrowBootstrap': bootstrap, '../../../metadata/metadataTreeService': service,
			'../../../metadata/mdSparrowParams': { supportEnabled: () => support }, '../../core/identity': identity,
			'./metadataReads': { runtimeSettings: () => settings }, './treeDisk': disk,
		});
		const { provider } = await isolatedProvider(e, inventory);
		return { provider, service, inventory, context, options, walks, calls, runtimeRoots, bootstrap, runner, diskFs, repairs: () => repairs,
			setRuntime: (tag: string) => { releaseTag = tag; }, setSupport: (value: boolean) => { support = value; },
			setSettings: (value: string) => { settings = value; } };
	}

	test('#138: отказ stat второго XML завершает инвентаризацию до ответа первого', async () => {
		const first = path.join(e.dir, 'Configuration.xml');
		const second = await e.write('Denied.xml');
		const { provider, context, diskFs } = await treeProvider();
		const { readdir, stat } = diskFs;
		const started = deferred<void>(), resume = deferred<void>();
		let held: ReturnType<typeof stat> | undefined;
		diskFs.readdir = (directory, options) => {
			if (!options?.withFileTypes || directory !== e.dir) { return readdir(directory, options); }
			return fs.readdir(directory, { withFileTypes: true }).then(entries => entries.sort((a, b) => a.name.localeCompare(b.name)));
		};
		diskFs.stat = (file, options) => {
			if (file === first) {
				started.resolve();
				held = stat(file, options).then(async value => { await resume.promise; return value; });
				return held;
			}
			if (file === second) { return Promise.reject(Object.assign(new Error('EACCES Denied.xml'), { code: 'EACCES' })); }
			return stat(file, options);
		};
		let pending: ReturnType<typeof provider.enumerate> | undefined;
		const errors: unknown[] = [];
		try {
			pending = provider.enumerate(e.project, {}, token);
			const [, result] = await within(Promise.all([started.promise, pending]));
			assert.strictEqual(result.complete, false);
			assert.deepStrictEqual(result.targets, []);
			assert.deepStrictEqual(result.errors.map(error => [error.code, error.sourceKey]), [['metadataTreeFailed', e.target.sourceKey]]);
			assert.match(result.errors[0].message, /EACCES Denied\.xml/);
			const cacheDir = path.join(context.storageUri!.fsPath, 'code-style', 'metadata-inventory');
			assert.deepStrictEqual(await fs.readdir(cacheDir), ['empty-source-directory']);
		} catch (error) {
			errors.push(error);
		} finally {
			resume.resolve();
			await finishCleanups(errors, [
				() => Promise.allSettled([pending]),
				() => held,
				() => Object.assign(diskFs, { readdir, stat }),
				() => provider.reads.dispose(),
			]);
		}
	});

	test('#71: повторное перечисление обновляет физический состав в том же проекте', async () => {
		const { provider, walks } = await treeProvider(async () => h.tree);
		const inputsForProject = inputs.sourceInputs(e.project);
		const root = inputsForProject.paths.roots[0];
		const file = path.join(e.dir, 'CommonAttributes/Extra.xml');
		const key = identity.keyOfPath(file);
		for (const present of [false, true, false]) {
			if (present) { await e.write('CommonAttributes/Extra.xml'); }
			else if (walks.length) { await fs.unlink(file); }
			const result = await provider.enumerate(e.project, {}, token);
			assert.ok(result.complete);
			assert.strictEqual(inputsForProject.survey(root)?.versions.has(key), present);
			assert.strictEqual(walks.at(-1)!.includes(key), present);
		}
	});

	test('017: вспомогательный XML выбирает DTO объекта, удалённое описание исключает его даже при изменении дочернего XML', async () => {
		const object = path.join(e.dir, 'CommonModules', 'Test.xml');
		const aux = { path: path.join(e.dir, 'CommonModules', 'Test', 'Forms', 'Form.xml'), exists: false };
		const root = { path: path.join(e.dir, 'Configuration.xml'), exists: true };
		const select = async (...changes: { path: string; exists: boolean }[]) => {
			const changed = new ChangedTargets(e.project, changes);
			const result = await h.provider.enumerate(e.project, { allowsTarget: t => changed.allows(t) }, token);
			assert.equal(result.complete, true);
			return result.targets.map(t => t.uri);
		};
		assert.deepEqual(await select(aux), [projects.fileUri(object)]);
		assert.deepEqual(await select(root), [projects.fileUri(root.path)]);
		assert.deepEqual(await select({ path: path.join(e.dir, 'CommonModules/Test2/Ext/Form.xml'), exists: true }), []);
		assert.deepEqual(await select({ path: projects.filePath(e.target.uri)!, exists: true }), []);
		await fs.unlink(object);
		assert.deepEqual(await select(aux, { path: object, exists: false }), []);
	});
	test('ID-038-04-0001: объединение файлов и ключей сохраняет порядок, пустой отбор и запрет цели', async () => {
		const all = await h.provider.enumerate(e.project, {}, token);
		const [object, root] = all.targets;
		const files = ['untitled:other', object.uri, object.uri];
		const targetKeys = [root.targetKey, root.targetKey];
		const mixed = await h.provider.enumerate(e.project, { files, targetKeys }, token);
		assert.deepStrictEqual(mixed.targets, all.targets);
		assert.deepStrictEqual(mixed.errors, all.errors);
		assert.deepStrictEqual(mixed.unsupportedSourceKeys, all.unsupportedSourceKeys);
		assert.strictEqual(mixed.complete, all.complete);
		assert.strictEqual(mixed.revision, all.revision);
		for (const selection of [{ files: [] }, { targetKeys: [] }, { files: ['untitled:other'] }]) {
			const empty = await h.provider.enumerate(e.project, selection, token);
			assert.strictEqual(empty.complete, true);
			assert.deepStrictEqual(empty.targets, []);
		}
		await fs.unlink(projects.filePath(object.uri)!);
		const filtered = await h.provider.enumerate(e.project, { files, targetKeys, allowsTarget: t => t.isSourceRoot === true }, token);
		assert.strictEqual(filtered.complete, true);
		assert.deepStrictEqual(filtered.targets, [root]);
	});
	test('ID-038-04-0001: число разборов селектора не растёт с деревом метаданных', async () => {
		const group = h.tree.sources[0].groups[0];
		const selector = 'untitled:other';
		for (const size of [1, 64]) {
			while (group.items.length < size) { group.items.push(group.items[0]); }
			const parse = mock.method(vscode.Uri, 'parse');
			try {
				const result = await h.provider.enumerate(e.project, { files: [selector] }, token);
				assert.strictEqual(result.complete, true);
				assert.strictEqual(parse.mock.calls.filter(call => call.arguments[0] === selector).length, 1);
			} finally { parse.mock.restore(); }
		}
	});
	test('ID-038-04-0002: неполный обход различает ошибку маршрута, пропуск корня и неподдерживаемую схему', async () => {
		const configs = ['failed', 'absent', 'unsupported'].map(name => ({
			dir: path.join(e.dir, name), format: 'designer' as const, isExtension: false, name,
		}));
		for (const { name } of configs) { await e.write(name + '/Configuration.xml', '<configuration/>'); }
		const project = { ...e.project, layout: { ...e.project.layout, others: configs } };
		const [failed, absent, unsupported] = configs.map(({ dir }) => projects.sourceForFile(project, path.join(dir, 'Configuration.xml'))!);
		const [original] = h.tree.sources;
		for (const { name } of configs) {
			h.tree.sources.push({ ...original, schemaSupported: false, groups: [], metadataRootRelativePath: 'configuration/' + name,
				configurationXmlRelativePath: 'configuration/' + name + '/Configuration.xml' });
		}
		h.setLoad(async (_, scope) => {
			if (scope?.roots.includes(failed.root)) { throw new Error('Ошибка дерева'); }
			const sources = scope?.roots.includes(absent.root) ? [] : [scope?.roots.includes(unsupported.root) ? h.tree.sources[3] : original];
			return { ...h.tree, sources };
		});
		const result = await h.provider.enumerate(project, {}, token);
		assert.strictEqual(result.complete, false);
		assert.deepStrictEqual(result.errors.map(error => [error.code, error.sourceKey]), [
			['metadataTreeFailed', failed.key], ['metadataSchemaUnsupported', unsupported.key], ['metadataRootNotEnumerated', absent.key],
		]);
		assert.deepStrictEqual(result.unsupportedSourceKeys, [unsupported.key]);
		assert.ok(result.targets.some(t => t.sourceKey === e.target.sourceKey));
		assert.ok(result.targets.some(t => t.sourceKey === absent.key && t.isSourceRoot));
		assert.strictEqual(await h.provider.fullInventoryCovering(project, [e.target.sourceKey], 0), undefined);
	});
	test('ID-038-04-0002: отмена после корня останавливает обход без ошибок', async () => {
		const cancel = new vscode.CancellationTokenSource();
		try {
			const result = await h.provider.enumerate(e.project, { allowsTarget: () => { cancel.cancel(); return false; } }, cancel.token);
			assert.strictEqual(result.complete, false);
			assert.deepStrictEqual(result.errors, []);
			assert.deepStrictEqual(result.targets, []);
		} finally { cancel.dispose(); }
	});
	test('0026: descriptors сохраняют реальные пути, отсутствующая цель не синтезируется', async () => {
		const result = await h.provider.enumerate(e.project, {}, token);
		assert.ok(result.complete);
		assert.strictEqual(result.targets.length, 2);
		assert.ok(result.targets.some(t => t.isSourceRoot));
		assert.ok(result.targets.every(t => t.sourceKey === e.target.sourceKey));
		const extensionDir = path.join(e.root, 'extension');
		const edtDir = path.join(e.root, 'edt');
		await fs.mkdir(extensionDir);
		await fs.writeFile(path.join(extensionDir, 'Configuration.xml'), '<configuration/>');
		await fs.mkdir(path.join(edtDir, 'src', 'Configuration'), { recursive: true });
		await fs.writeFile(path.join(edtDir, 'src', 'Configuration', 'Configuration.mdo'), '<configuration/>');
		await fs.mkdir(path.join(edtDir, 'src', 'CommonModules', 'Test'), { recursive: true });
		await fs.writeFile(path.join(edtDir, 'src', 'CommonModules', 'Test', 'Test.mdo'), '<object/>');
		const original = h.tree.sources[0];
		h.tree.sources.push({ ...original, id: 'extension', kind: 'extension', configurationXmlRelativePath: 'extension/Configuration.xml', metadataRootRelativePath: 'extension', groups: [] }, { ...original, id: 'edt', configurationXmlRelativePath: 'edt/src/Configuration/Configuration.mdo', metadataRootRelativePath: 'edt/src', groups: [{ ...original.groups[0], items: [{ ...original.groups[0].items[0], relativePath: 'edt/src/CommonModules/Test/Test.mdo' }] }] });
		const project = { ...e.project, layout: { ...e.project.layout,
				extensions: [{ dir: extensionDir, format: 'designer' as const, name: 'Test', isExtension: true }],
				others: [{ dir: edtDir, format: 'edt' as const, name: 'Test', isExtension: false }] } };
		h.setLoad(async (_token, scope) => ({ ...h.tree, sources: h.tree.sources.filter(source =>
			scope?.roots.includes(path.resolve(e.root, source.metadataRootRelativePath!))) }));
		const mixed = await h.provider.enumerate(project, {}, token);
		assert.ok(mixed.complete, JSON.stringify(mixed.errors));
		assert.strictEqual(mixed.targets.length, 5);
		assert.ok(mixed.targets.some(t => t.format === 'edt' && t.uri.endsWith('.mdo')));
		const changed = new ChangedTargets(project, [{ path: path.join(edtDir, 'src/CommonModules/Test/Forms/F.xml'), exists: true }]);
		const edt = await h.provider.enumerate(project, { sourceKeys: [...new Set(mixed.targets.filter(t => t.format === 'edt')
			.map(t => t.sourceKey))], allowsTarget: t => changed.allows(t) }, token);
		assert.equal(edt.complete, true);
		assert.deepEqual(edt.targets.map(t => t.name), ['Test']);
		h.tree.sources.splice(1);
		h.setLoad(async () => h.tree);
		await fs.unlink(path.join(e.dir, 'CommonModules/Test.xml'));
		const missing = await h.provider.enumerate(e.project, {}, token);
		assert.strictEqual(missing.complete, false);
		assert.strictEqual(missing.targets.length, 1);
		assert.deepStrictEqual(missing.errors.map(err => [err.code, err.sourceKey]), [['metadataTargetFailed', e.target.sourceKey]]);
	});
	test('Task 14: один список источников на обход metadata, включая вложенный источник', async () => {
		const extensionRoot = path.join(e.dir, 'Extension');
		const extensionConfig = await e.write('Extension/Configuration.xml', '<configuration/>');
		const extensionObject = await e.write('Extension/CommonModules/Nested.xml', '<object/>');
		const [main] = h.tree.sources;
		const [group] = main.groups;
		const nested = { ...group.items[0], name: 'Nested', relativePath: 'configuration/Extension/CommonModules/Nested.xml' };
		h.tree.sources.push({ ...main, id: 'Extension', kind: 'extension', label: 'Extension',
			configurationXmlRelativePath: 'configuration/Extension/Configuration.xml', metadataRootRelativePath: 'configuration/Extension',
			groups: [{ ...group, items: [nested] }] });
		h.setLoad(async (_token, scope) => {
			assert.ok(scope);
			await scope.validate();
			assert.strictEqual(scope.includes(e.dir, extensionObject), false);
			assert.strictEqual(scope.includes(extensionRoot, extensionObject), scope.roots.includes(extensionRoot));
			return h.tree;
		});
		let rootLists = 0;
		const project = { ...e.project, layout: { ...e.project.layout,
			get others() { rootLists++; return e.project.layout.others; },
			extensions: [{ dir: extensionRoot, name: 'Extension', format: 'designer' as const, isExtension: true }] } };
		const parentKey = e.target.sourceKey;
		const extensionKey = identity.sourceKeyOf(project, { kind: 'extension', format: 'designer', root: extensionRoot });
		const all = await h.provider.enumerate(project, {}, token);
		assert.strictEqual(rootLists, 1);
		assert.ok(all.complete);
		const expected = [
			[parentKey, path.join(e.dir, 'CommonModules', 'Test.xml')], [parentKey, path.join(e.dir, 'Configuration.xml')],
			[extensionKey, extensionObject], [extensionKey, extensionConfig],
		].map(([sourceKey, file]) => ({ sourceKey, targetKey: identity.targetKeyOf({ key: sourceKey }, 'metadata', file) }));
		assert.deepStrictEqual(all.targets.map(({ sourceKey, targetKey }) => ({ sourceKey, targetKey })), expected);
		assert.strictEqual(all.revision, identity.stableHash(...expected.map(({ targetKey }) => targetKey)));

		group.items.push(nested);
		const parent = await h.provider.enumerate(project, { sourceKeys: [parentKey] }, token);
		assert.strictEqual(rootLists, 1);
		assert.deepStrictEqual(parent.targets, all.targets.filter(({ sourceKey }) => sourceKey === parentKey));
		assert.strictEqual(parent.complete, false);
		assert.deepStrictEqual(parent.errors.map(({ code }) => code), ['metadataTargetFailed']);
		assert.strictEqual(parent.errors[0].sourceKey, parentKey);
	});
	test('0027: supportsTarget и descriptor-only правило не запускают runtime', async () => {
		const target = (await h.provider.enumerate(e.project, {}, token)).targets[0];
		const rules = [rule('test-a', { sourceKinds: ['metadata'], supportsTarget: () => false, check: () => assert.fail('Неподходящее правило вызвано') }), rule('test-b', { sourceKinds: ['metadata'] })];
		const result = await callbackEngine().checkTarget(e.project, target, h.provider, rules, { 'test-a': effective, 'test-b': effective }, token, () => 0);
		assert.deepStrictEqual(result.pairs.map(p => p.status), ['skipped', 'completed']);
		assert.strictEqual(h.runtimeCalls(), 0);
		assert.deepStrictEqual(h.calls, []);
	});
	test('Запрос общего анализа BSL для метаданных возвращает unsupportedSource без чтения', async () => {
		const [target] = (await h.provider.enumerate(e.project, {}, token)).targets;
		const definition = rule('test-a', { sourceKinds: ['metadata'], check: async ctx => {
			await ctx.sdbl.packages();
			return [];
		} });
		const { pairs } = await callbackEngine().checkTarget(e.project, target, h.provider, [definition],
			{ 'test-a': effective }, token, () => 0);
		assert.strictEqual(pairs[0].status, 'unsupported');
		assert.strictEqual(pairs[0].error?.code, 'unsupportedSource');
		assert.strictEqual(h.runtimeCalls(), 0);
	});
	test('0028: корень и объект используют только read-only операции с путями и отменой', async () => {
		const extensionDir = path.join(e.root, 'extension');
		await fs.mkdir(extensionDir);
		await fs.writeFile(path.join(extensionDir, 'Configuration.xml'), '<configuration/>');
		const extension: MetadataSourceDto = { ...h.tree.sources[0], id: 'extension', label: 'Extension',
			kind: 'extension', schemaVersion: '2.18', configurationXmlRelativePath: 'extension/Configuration.xml',
			metadataRootRelativePath: 'extension', groups: [] };
		h.tree.sources.push(extension);
		const project = { ...e.project, layout: { ...e.project.layout,
			extensions: [{ dir: extensionDir, format: 'designer' as const, name: 'Extension', isExtension: true }] } };
		const targets = (await h.provider.enumerate(project, {}, token)).targets;
		for (const target of targets) {
			await h.provider.read(project, target, token);
		}
		for (const target of [...targets].reverse()) {
			await h.provider.read(project, target, token);
		}
		assert.deepStrictEqual(h.calls.map(c => c.params.op).sort(), ['cf-configuration-properties-get', 'cf-configuration-properties-get', 'cf-md-object-get']);
		assert.ok(h.calls.some(c => typeof c.params.configurationXml === 'string' &&
			identity.keyOfPath(c.params.configurationXml) === identity.keyOfPath(path.join(extensionDir, 'Configuration.xml')) &&
			c.params.schemaVersion === 'V2_18'));
		for (const call of h.calls) {
			assert.strictEqual(call.options.cwd, e.root);
			assert.strictEqual(call.options.token.isCancellationRequested, false);
			assert.ok(call.params.schemaVersion);
		}
		assert.ok(h.calls.some(c => typeof c.params.objectXml === 'string' && identity.keyOfPath(c.params.objectXml) === identity.keyOfPath(path.join(e.dir, 'CommonModules/Test.xml'))));
		assert.ok(h.calls.some(c => typeof c.params.configurationXml === 'string' && identity.keyOfPath(c.params.configurationXml) === identity.keyOfPath(path.join(e.dir, 'Configuration.xml'))));
		const another = await environment();
		try {
			const file = await another.write('CommonModules/Test.xml', '<object/>');
			const { targets } = await h.provider.enumerate(another.project, { sourceKeys: [another.target.sourceKey] }, token);
			const target = targets.find(target => target.objectType === 'CommonModule')!;
			await h.provider.read(another.project, target, token);
			await h.provider.read(another.project, target, token);
			assert.strictEqual(h.calls.length, 4);
			assert.strictEqual(h.calls.at(-1)?.options.cwd, another.root);
			assert.ok(projects.sameFile(h.calls.at(-1)?.params.objectXml ?? '', file));
		} finally { await another.cleanup(); }
	});
	test('#53: заимствование общего модуля подтверждено только актуальным деревом CFE', async () => {
		const dir = path.join(e.dir, 'Ext');
		e.project.layout.extensions.push({ dir, format: 'designer', name: 'Extension', isExtension: true });
		for (const file of ['Configuration.xml', 'Ext/Configuration.xml']) {
			await e.write(file, '<MetaDataObject version="2.17"/>');
		}
		const uri = projects.fileUri(await e.write('Ext/CommonModules/Test.xml', '<object/>'));
		const file = await e.write('Ext/CommonModules/Test/Ext/Module.bsl');
		const source = projects.sourceForFile(e.project, file)!;
		const target = { ...e.target, uri: projects.fileUri(file), sourceKey: source.key, sourceRoot: source.root };
		const [main] = h.tree.sources;
		const item = { ...main.groups[0].items[0], relativePath: 'configuration/Ext/CommonModules/Test.xml', objectBelonging: 'Adopted' };
		h.tree.sources.push({ ...main, id: 'Ext', kind: 'extension', label: 'Extension',
			configurationXmlRelativePath: 'configuration/Ext/Configuration.xml', metadataRootRelativePath: 'configuration/Ext',
			groups: [{ ...main.groups[0], items: [item] }] });
		let loads = 0;
		h.setLoad(async (_token, scope) => {
			loads++;
			assert.deepEqual(scope?.roots, [dir]);
			return h.tree;
		});
		const common = { kind: 'commonModule', internalName: 'Test' };
		const dto = (local: object, base: object = { commonModule: { server: true } }) => {
			h.provider.reads.fileChanged(path.join(dir, 'CommonModules/Test.xml'), false);
			h.provider.reads.fileChanged(path.join(e.dir, 'CommonModules/Test.xml'), false);
			h.setRead(async () => ({ exitCode: 0, stderr: '', stdout: JSON.stringify({ ...common,
				...(projects.sameFile(String(h.calls.at(-1)?.params.objectXml), path.join(dir, 'CommonModules/Test.xml')) ? local : base) }) }));
		};
		const read = () => h.provider.readCommonModuleFlags(e.project, target, 'Test', uri, versions.persistedVersion, token);
		const host = new TargetSources(e.project, target, new BslSourceProvider(h.provider), () => 0, createConfigurationCache());
		const calls = sourceCalls();
		try {
			const before: number[][] = [];
			h.setRead(async () => {
				const object = String(h.calls.at(-1)?.params.objectXml);
				const local = projects.sameFile(object, path.join(dir, 'CommonModules/Test.xml'));
				const config = path.join(local ? dir : e.dir, 'Configuration.xml');
				before.push([calls.stat(object), calls.stat(config)]);
				const commonModule = local ? { objectBelonging: 'Adopted', server: false } : { server: true };
				return { exitCode: 0, stderr: '', stdout: JSON.stringify({ ...common, commonModule }) };
			});
			const result = await host.request({ kind: 'readCommonModuleFlags' }, token, token, 'v');
			assert.ok(result && 'flags' in result && result.flags?.server);
			assert.deepStrictEqual(before, [[1, 1], [1, 1]]);
			for (const root of [dir, e.dir]) {
				for (const file of ['Configuration.xml', 'CommonModules/Test.xml']) {
					assert.equal(calls.real(path.join(root, file)), 0);
					assert.equal(calls.stat(path.join(root, file)), 1);
				}
			}
		} finally { calls.restore(); }
		dto({});
		assert.equal(await read(), undefined);
		assert.equal(loads, 0);
		dto({ commonModule: { server: false } });
		assert.equal((await read())?.server, true);
		assert.equal((await read())?.clientManagedApplication, undefined);
		assert.equal(loads, 1);
		dto({ commonModule: { server: false } }, {});
		assert.equal(await read(), undefined);
		dto({ commonModule: { server: false } });
		await e.write('Ext/CommonModules/Test.xml', '<changed/>');
		assert.equal(await read(), undefined);
	});
	test('ID-051: флаги собственного модуля, неполная база и противоречивые DTO', async () => {
		const dir = path.join(e.root, 'extension');
		e.project.layout.extensions.push({ dir, format: 'designer', name: 'Extension', isExtension: true });
		const file = path.join(dir, 'CommonModules/Test/Ext/Module.bsl');
		const source = projects.sourceForFile(e.project, file)!;
		const target = { ...e.target, uri: projects.fileUri(file), sourceKey: source.key, sourceRoot: source.root };
		const uri = projects.fileUri(path.join(dir, 'CommonModules/Test.xml'));
		const read = () => h.provider.readCommonModuleFlags(e.project, target, 'Test', uri, async () => '1', token);
		const common = { kind: 'commonModule', internalName: 'Test' };
		const uuid = '00000000-0000-4000-8000-000000000001';
		const local = { ...common, commonModule: { objectBelonging: 'ADOPTED', extendedConfigurationObject: uuid, server: true } };
		const base = { ...common, uuid, commonModule: { clientOrdinaryApplication: true } };
		const dto = (extension: MetadataProperties, configuration: MetadataProperties) => {
			h.provider.read = async (_project, descriptor) => ({ kind: 'metadata', uri: descriptor.uri, version: '1',
				dto: descriptor.uri === uri ? extension : configuration });
		};
		dto({ ...common, commonModule: { objectBelonging: 'NATIVE', server: true } }, base);
		assert.equal((await read())?.server, true);
		dto(local, base);
		const inherited = await read();
		assert.equal(inherited?.clientOrdinaryApplication, true);
		assert.equal(inherited?.server, undefined);
		dto({ ...local, objectBelonging: 'NATIVE' }, base);
		assert.equal(await read(), undefined);
		for (const conflict of [{ uuid: '00000000-0000-4000-8000-000000000002' }, { internalName: 'Other' },
			{ kind: 'catalog' }, { objectBelonging: 'ADOPTED' }]) {
			dto(local, { ...base, ...conflict });
			assert.equal(await read(), undefined);
		}
		dto(local, base);
		e.project.layout.others.push({ ...e.project.layout.configuration!, dir: path.join(e.root, 'other') });
		e.project = { ...e.project };
		assert.equal(await read(), undefined);
	});
	test('0029: DTO commonModule не переносится в scalars', async () => {
		const target = (await h.provider.enumerate(e.project, {}, token)).targets.find((item) => item.objectType === 'CommonModule')!;
		const snapshot = await h.provider.read(e.project, target, token);
		assert.deepStrictEqual(snapshot.dto, JSON.parse(await fs.readFile(fixturePath('codeStyle', 'dto.json'), 'utf8')));
		assert.ok(snapshot.version);
	});
	async function configurationTargets() {
		const group = h.tree.sources[0].groups[0];
		group.items.push({ ...group.items[0], name: 'Other', objectBelonging: 'Own',
			relativePath: 'configuration/CommonModules/Other.xml' });
		await e.write('CommonModules/Other.xml');
		const targets = (await h.provider.enumerate(e.project, {}, token)).targets.filter(t => !t.isSourceRoot);
		assert.ok(targets.some(t => t.objectBelonging === 'Own'));
		return targets;
	}
	for (const cancelBoth of [false, true]) {
		test('#84: общее чтение конфигурации, отмена обеих целей=' + cancelBoth, async () => {
			const targets = await configurationTargets();
			const cache = createConfigurationCache(), release = deferred<void>();
			const started = deferred<vscode.CancellationToken>();
			const first = new vscode.CancellationTokenSource(), second = new vscode.CancellationTokenSource();
			const configuration: ConfigurationProperties = { usePurposes: [] };
			let reads = 0;
			const read = async (_project: unknown, _target: unknown, active: vscode.CancellationToken) => {
				reads++;
				started.resolve(active);
				await release.promise;
				if (active.isCancellationRequested) { throw new versions.SourceDataError('cancelled', 'Cancelled'); }
				return configuration;
			};
			const request = (index: number, consumer: vscode.CancellationToken) =>
				new TargetSources(e.project, targets[index], { readConfiguration: read }, () => 0, cache)
					.request({ kind: 'readConfiguration' }, consumer, consumer);
			const a = request(0, first.token), b = request(1, second.token);
			const settled = Promise.allSettled([a, b]);
			try {
				const active = await within(started.promise);
				first.cancel();
				assert.equal(active.isCancellationRequested, false);
				await within(assert.rejects(a, { code: 'cancelled' }));
				if (cancelBoth) {
					second.cancel();
					await within(assert.rejects(b, { code: 'cancelled' }));
					assert.equal(active.isCancellationRequested, true);
				}
				release.resolve();
				if (!cancelBoth) { assert.strictEqual(await b, configuration); }
				assert.strictEqual(await request(0, token), configuration);
				assert.equal(reads, cancelBoth ? 2 : 1);
			} finally {
				release.resolve();
				await settled;
				first.dispose();
				second.dispose();
			}
		});
	}
	test('Параллельные проверки читают общий корень один раз и проверяют версию конфигурации', async () => {
		const targets = await configurationTargets();
		const configuration: ConfigurationProperties = { scriptVariant: 'Russian', usePurposes: ['PersonalComputer'] };
		h.setRead(async () => ({ exitCode: 0, stdout: JSON.stringify({ name: 'Test', version: '', ...configuration }), stderr: '' }));
		const engine = callbackEngine(), cache = createConfigurationCache();
		const definition = rule('test-a', { sourceKinds: ['metadata'], check: async context => {
			const properties = await context.readConfiguration();
			assert.deepStrictEqual(properties, configuration);
			assert.ok(Object.isFrozen(properties.usePurposes));
			return { issues: [], checkedPropertyKeys: ['flag'] };
		} });
		let generation = 1;
		const check = (target: typeof targets[number]) => engine.checkTarget(e.project, target, h.provider, [definition],
			{ 'test-a': effective }, token, () => generation, undefined, cache);
		const results = await Promise.all(targets.map(check));
		assert.deepStrictEqual(results.map(r => r.pairs[0].status), ['completed', 'completed']);
		assert.deepStrictEqual(h.calls.map(call => call.params.op), ['cf-configuration-properties-get']);
		assert.ok(results.every(r => r.pairs[0].dependencies[0].version === targets[0].metadata!.configurationVersion));
		generation++;
		assert.strictEqual((await check(targets[1])).pairs[0].dependencies[0].generation, 2);
		assert.strictEqual(h.calls.length, 1);
		await e.write('Configuration.xml', '<changed/>');
		h.next();
		assert.strictEqual((await check(targets[0])).pairs[0].status, 'stale');
		const fresh = (await h.provider.enumerate(e.project, {}, token)).targets.find(t => !t.isSourceRoot)!;
		h.setRead(async () => ({ exitCode: 0, stdout: '{"name":"Test","version":"","usePurposes":null}', stderr: '' }));
		assert.strictEqual((await check(fresh)).pairs[0].status, 'error');
		assert.strictEqual(h.calls.length, 2);
	});
	test('#71: отбор до проверки версии, изменение без события уточняется перечислением', async () => {
		h.setLoad(async (cancellation) => {
			assert.strictEqual(cancellation, token);
			await e.write('CommonModules/Test.xml', '<renamed/>');
			return h.tree;
		});
		const target = (await h.provider.enumerate(e.project, {}, token)).targets.find((item) => !item.isSourceRoot)!;
		let calls = 0;
		const definition = rule('test-a', { sourceKinds: ['metadata'], supportsTarget: () => { calls++; return false; } });
		const engine = callbackEngine();
		const result = await engine.checkTarget(e.project, target, h.provider, [definition], { 'test-a': effective }, token, () => 0);
		assert.strictEqual(result.pairs[0].status, 'skipped');
		assert.strictEqual(calls, 1);
		h.setLoad(async () => h.tree);
		const fresh = (await h.provider.enumerate(e.project, {}, token)).targets.find(item => !item.isSourceRoot)!;
		assert.notStrictEqual(fresh.metadata?.targetVersion, target.metadata?.targetVersion);
	});
	test('Вычисленный пропуск metadata проверяет версию и поколение связанного файла перед удалением замечаний', async () => {
		const target = (await h.provider.enumerate(e.project, {}, token)).targets.find(item => !item.isSourceRoot)!;
		const related = projects.fileUri(await e.write('Related.xml'));
		const ruleId = 'test-a';
		const check = async (skip: boolean) => {
			const definition = rule(ruleId, { sourceKinds: ['metadata'], check: async ctx => {
				if (skip) { await ctx.readRelated(related); return { status: 'skipped' }; }
				return [{ message: 'Прежнее замечание', location: { ...e.issue().location, uri: target.uri } }];
			} });
			return (await callbackEngine().checkTarget(e.project, target, h.provider, [definition],
				{ [ruleId]: effective }, token, uri => e.store.fileGeneration(uri))).pairs[0];
		};
		const previous = await check(false);
		const ticket = withFacts({ ...await e.ticket(), target, sourceVersion: previous.sourceVersion, dependencies: previous.dependencies });
		assert.strictEqual(await e.store.commit(ticket, previous.issues), true);
		const skipped = await check(true);
		assert.strictEqual(skipped.status, 'skipped');
		assert.ok(skipped.dependencies.some(dep => dep.uri === identity.canonicalFileUri(related)));
		const next = withFacts({ ...ticket, sequence: 2, dependencies: skipped.dependencies });
		await e.write('Related.xml', '<changed/>');
		e.store.invalidateUri(related);
		assert.strictEqual(await e.store.deactivatePair(next), false);
		const fresh = await check(true);
		e.store.invalidateUri(related);
		assert.strictEqual(await e.store.deactivatePair(withFacts({ ...next, dependencies: fresh.dependencies })), false);
		assert.strictEqual(e.store.getIssues()[0].message, 'Прежнее замечание');
	});
	test('Несохранённый черновик не мешает пропуску по проверенному описанию на диске', async () => {
		const target = (await h.provider.enumerate(e.project, {}, token)).targets.find(item => !item.isSourceRoot)!;
		const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(target.uri));
		const edit = new vscode.WorkspaceEdit();
		edit.insert(document.uri, new vscode.Position(0, 0), ' ');
		assert.ok(await vscode.workspace.applyEdit(edit));
		try {
			const rules = [rule('test-a', { sourceKinds: ['metadata'], supportsTarget: () => false }),
				rule('test-b', { sourceKinds: ['metadata'], check: () => assert.fail('Нельзя проверять черновик') })];
			const { pairs } = await callbackEngine().checkTarget(e.project, target, h.provider, rules,
				{ 'test-a': effective, 'test-b': effective }, token, () => 0);
			assert.deepStrictEqual(pairs.map(pair => pair.status), ['skipped', 'stale']);
			const base = await e.ticket();
			const entries = pairs.map(pair => ({ ticket: withFacts({ ...base, target, ruleId: pair.ruleId,
				sourceVersion: pair.sourceVersion, dependencies: pair.dependencies }),
				status: pair.status, issues: pair.issues, error: pair.error }));
			const accepted = await e.store.commitMetadata(entries);
			assert.deepEqual(accepted.map(row => row.status), ['skipped', 'stale']);
			assert.ok(accepted[0].applied);
			assert.strictEqual(h.runtimeCalls(), 0);
		} finally { await document.save(); }
	});
	test('0029: отклоняет неправильные DTO обеих операций и защищает разделяемый снимок', async () => {
		const targets = (await h.provider.enumerate(e.project, {}, token)).targets;
		const object = targets.find((item) => !item.isSourceRoot)!;
		const snapshot = await h.provider.read(e.project, object, token);
		assert.ok(Object.isFrozen(snapshot.dto?.commonModule));
		assert.throws(() => { (snapshot.dto?.commonModule as { server: boolean }).server = false; });
		for (const target of targets) {
			h.provider.reads.fileChanged(target.metadata!.objectFile, false);
			for (const stdout of ['null', '[]', '42', '{}', target.isSourceRoot
				? '{"kind":"CommonModule","internalName":"Test"}' : '{"name":"Test","version":"1.0"}']) {
				h.setRead(async () => ({ exitCode: 0, stdout, stderr: '' }));
				await assert.rejects(h.provider.read(e.project, target, token), /структура свойств/);
			}
		}
	});
	for (const change of ['file', 'new XML', 'generation', 'support', 'runtime settings', 'cancel'] as const) {
		test(`#88: позднее дерево не публикуется и не записывается, ${change}`, async () => {
			const started = deferred<void>(), resume = deferred<void>();
			const cancelled = new vscode.CancellationTokenSource();
			const lateTree = { ...h.tree, mainSchemaVersion: 'устаревшее' };
			const adjacent = await environment();
			const fixture = await treeProvider(async (_params, cancellation) => {
				if (cancellation !== cancelled.token) { return h.tree; }
				started.resolve();
				await resume.promise;
				return lateTree;
			});
			const scopeFor = async (project: Environment['project']) => {
				const paths = projects.prepareProjectSources(project);
				return scopes.treeScope(project, scopes.treeRoutes(paths.roots, paths.roots[0])[0], paths);
			};
			const scope = await scopeFor(e.project);
			const neighborScope = await scopeFor(adjacent.project);
			const { inventory, context, calls } = fixture;
			const read = () => inventory.readMetadataTreeInventory(context, e.project, scope, token);
			const readNeighbor = () => inventory.readMetadataTreeInventory(context, adjacent.project, neighborScope, token);
			let current = true;
			let settled: Promise<unknown> | undefined;
			let freshRead: ReturnType<typeof read> | undefined;
			try {
				const neighbor = await readNeighbor();
				const late = inventory.readMetadataTreeInventory(context, e.project, scope, cancelled.token, () => {
					if (!current) { throw new inventory.MetadataTreeChangedError(); }
				});
				settled = Promise.allSettled([late]);
				await within(started.promise);
				if (change === 'file') { await fs.appendFile(path.join(e.dir, 'Configuration.xml'), '\n'); }
				const added = change === 'new XML' ? await e.write('CommonModules/Extra.xml') : undefined;
				if (change === 'generation') { current = false; }
				if (change === 'support') { fixture.setSupport(true); }
				if (change === 'runtime settings') { fixture.setSettings('changed'); }
				if (change === 'cancel') { cancelled.cancel(); }
				freshRead = read();
				const fresh = await within(freshRead);
				assert.deepStrictEqual(fresh.tree, h.tree);
				if (added) {
					assert.strictEqual(fresh.versions.get(identity.keyOfPath(added)), fileStatVersion(await fs.stat(added, { bigint: true })));
				}
				resume.resolve();
				await assert.rejects(late, change === 'cancel' ? vscode.CancellationError : inventory.MetadataTreeChangedError);
				assert.deepStrictEqual((await read()).tree, h.tree);
				fixture.setSupport(false);
				fixture.setSettings('initial');
				assert.deepStrictEqual(await readNeighbor(), neighbor);
				assert.equal(calls.length, 3);
			} finally {
				resume.resolve();
				await Promise.allSettled([settled, freshRead]);
				cancelled.dispose();
				await adjacent.cleanup();
			}
		});
	}

	for (const error of ['NoClassDefFoundError', 'ClassNotFoundException', 'ordinary failure', 'cancel before', 'cancel after', 'repeat failure']) {
		test(`#88: восстановление дерева, ${error}`, async () => {
			let attempts = 0;
			const cancellation = new vscode.CancellationTokenSource();
			const { service, context, options, calls, runtimeRoots, repairs } = await treeProvider(async () => {
				if (++attempts > 1 && error !== 'repeat failure') { return h.tree; }
				if (error === 'cancel after') { cancellation.cancel(); }
				throw new Error(error === 'ordinary failure' ? error : error.startsWith('Class') ? error : 'NoClassDefFoundError');
			});
			const routeRoot = path.join(e.root, 'маршрут');
			const params = { op: 'project-metadata-tree' as const, projectRoot: routeRoot, cfeDirs: ['Расширение'] };
			try {
				if (error === 'cancel before') { cancellation.cancel(); }
				const result = service.readProjectMetadataTree(context, e.root, { java: 'java', jarPath: 'test.jar', javaVersion: 25 }, params, cancellation.token);
				if (error.startsWith('cancel')) { await assert.rejects(result, vscode.CancellationError); }
				else if (error === 'ordinary failure') { await assert.rejects(result, /ordinary failure/); }
				else if (error === 'repeat failure') { await assert.rejects(result, /NoClassDefFoundError/); }
				else { assert.deepStrictEqual((await result).tree, h.tree); }
				const repair = error.startsWith('cancel') || error === 'ordinary failure' ? 0 : 1;
				assert.equal(repairs(), repair);
				assert.deepStrictEqual(runtimeRoots, repair ? [e.root] : []);
				assert.equal(calls.length, error === 'cancel before' ? 0 : repair + 1);
				for (const [index, call] of calls.entries()) {
					assert.deepStrictEqual(call, params);
					assert.deepStrictEqual(options[index], { cwd: e.root, token: cancellation.token });
				}
			} finally { cancellation.dispose(); }
		});
	}

	test('#88: дерево использует UTF-8 read-json без общего кэша ответов и удаляет параметры', async () => {
		const files: string[] = [];
		const routeRoot = path.join(e.root, 'Маршрут');
		const params = { op: 'project-metadata-tree' as const, projectRoot: routeRoot, cfeDirs: ['Расширение'] };
		const runner = await loadSubject<typeof sparrowParams>('../metadata/mdSparrowParams.ts', {
			'node:os': os, 'node:path': path, 'node:fs/promises': fs, vscode, './metadataFileChanges': {},
			'../../shared/objectPaths': objectPaths,
			'./mdSparrowCache': { cachedByFiles: () => assert.fail('Дерево не должно использовать кэш коротких ответов') },
			'./mdSparrowRunner': { runMdSparrow: async (_runtime: unknown, args: string[], options: { cwd?: string }) => {
				assert.deepStrictEqual(args.slice(0, 2), ['read-json', '--params']);
				assert.equal(options.cwd, e.root);
				files.push(args[2]);
				const { ignoreSupport, ...payload } = JSON.parse(await fs.readFile(args[2], 'utf8'));
				assert.ok(ignoreSupport === undefined || ignoreSupport === true);
				assert.deepStrictEqual(payload, params);
				return { exitCode: 0, stdout: JSON.stringify(h.tree), stderr: '' };
			} },
		});
		const runtime = { java: 'java', jarPath: 'test.jar', javaVersion: 25 };
		for (let i = 0; i < 2; i++) {
			assert.equal((await runner.runMdSparrowParamsRead(runtime, params, { cwd: e.root })).exitCode, 0);
			await assert.rejects(fs.stat(files[i]), { code: 'ENOENT' });
		}
		assert.notEqual(files[0], files[1]);
	});

	test('#88: корень маршрута отделён от cwd, scoped кэш отделён от дерева автора и ER', async () => {
		const extension = path.join(e.root, 'extensions', 'Экспорт');
		await fs.mkdir(extension, { recursive: true });
		await fs.writeFile(path.join(extension, 'Configuration.xml'), '<Extension/>');
		await fs.writeFile(path.join(extension, 'Extra.xml'), '<Extra/>');
		await e.write('../OtherEDT/src/Configuration/Configuration.mdo', '<Configuration/>');
		const project = { ...e.project, layout: { ...e.project.layout,
			extensions: [{ dir: extension, name: 'Экспорт', format: 'designer' as const, isExtension: true }] } };
		const paths = projects.prepareProjectSources(project);
		const source = paths.roots.find(root => root.kind === 'extension')!;
		const scopedTree = { ...h.tree, sources: [{ ...h.tree.sources[0], kind: 'extension',
			metadataRootRelativePath: '.', configurationXmlRelativePath: 'Configuration.xml', groups: [] }] };
		const fixture = await treeProvider(async params => params.projectRoot === extension ? scopedTree : h.tree);
		const { provider, inventory, service, context, options, calls, runtimeRoots, bootstrap, runner } = fixture;
		const graph = await loadSubject<typeof erGraph>('../metadata/er/erGraphService.ts', {
			vscode, '../../../shared/logger': { logger }, '../../../shared/sourcePaths': sourcePaths,
			'../mdSparrowBootstrap': bootstrap, '../mdSparrowCache': cache, '../mdSparrowErrors': treeErrors, '../mdSparrowParams': runner,
		});
		const authorParams = await service.projectMetadataTreeParams(e.root);
		const authorFile = cache.cacheFilePath(context, 'project-metadata-tree', e.root, authorParams.cfDir);
		const erFile = cache.cacheFilePath(context, 'er-graph', e.root);
		assert.deepStrictEqual(await service.loadProjectMetadataTree(context, e.root), h.tree);
		assert.equal((await graph.loadErGraph(context, e.root)).fromCache, false);
		const authorBytes = await fs.readFile(authorFile), erBytes = await fs.readFile(erFile);
		const scope = await scopes.treeScope(project, scopes.treeRoutes([source], undefined)[0], paths);
		const scoped = (nextProject = project, nextScope = scope) => inventory.readMetadataTreeInventory(context, nextProject, nextScope, token);
		const first = await scoped();
		assert.deepStrictEqual(first.tree, scopedTree);
		const versions = new Map<string, string>();
		const lines: string[] = [];
		for (const name of ['Extra.xml', 'Configuration.xml']) {
			const descriptor = path.join(extension, name);
			const version = fileStatVersion(await fs.stat(descriptor, { bigint: true }));
			versions.set(identity.keyOfPath(descriptor), version);
			lines.push('extensions/Экспорт/' + name + '|' + version);
		}
		assert.deepStrictEqual(first.versions, versions);
		const route = JSON.stringify([project.key, identity.keyOfPath(project.root), identity.keyOfPath(extension), undefined, [source.key]]);
		const expected = createHash('sha256').update(['v4', route, 'test', 'поддержка:false', JSON.stringify(calls[2]),
			...lines.sort()].join('\n')).digest('hex');
		const file = path.join(context.storageUri!.fsPath, 'code-style', 'metadata-inventory', identity.stableHash(route) + '.json');
		const saved = JSON.parse(await fs.readFile(file, 'utf8'));
		assert.strictEqual(saved.version, 4);
		assert.strictEqual(saved.fingerprint, expected);
		assert.equal(runtimeRoots[2], e.root);
		assert.equal(options[2].cwd, e.root);
		assert.equal(calls[2].projectRoot, extension);
		assert.deepStrictEqual(calls[2].cfeDirs, ['.']);
		assert.deepStrictEqual(await fs.readdir(calls[2].cfDir!), []);
		assert.ok(layout.sameOrUnder(calls[2].cfDir!, path.join(context.storageUri!.fsPath, 'code-style')));
		const targets = await provider.enumerate(project, { sourceKeys: [source.key] }, token);
		assert.ok(targets.complete, JSON.stringify(targets.errors));
		assert.deepStrictEqual(targets.targets.map(target => target.metadata?.objectFile), [source.entry]);
		assert.deepStrictEqual(await scoped(), first);
		assert.equal(calls.length, 3);
		await scoped({ ...project, key: project.key + '-other' });
		await scoped(project, { ...scope, anchorKey: source.key });
		await scoped(project, { ...scope, sourceKeys: [...scope.sourceKeys, 'other-source'] });
		assert.equal(calls.length, 6);
		fixture.setRuntime('новая версия');
		await scoped();
		fixture.setSupport(true);
		await scoped();
		assert.equal(calls.length, 8);
		fixture.setRuntime('test');
		fixture.setSupport(false);
		assert.deepStrictEqual(await service.loadProjectMetadataTree(context, e.root), h.tree);
		assert.equal((await graph.loadErGraph(context, e.root)).fromCache, true);
		assert.deepStrictEqual(await fs.readFile(authorFile), authorBytes);
		assert.deepStrictEqual(await fs.readFile(erFile), erBytes);
		assert.equal(calls.length, 8);
	});
	test('0026: штатные параметры дерева и оба обхода кэша исключают расширение подпроекта', async function () {
		const child = path.join(e.root, 'child');
		const extension = path.join(child, 'src', 'cfe', 'ChildExtension');
		await fs.mkdir(extension, { recursive: true });
		const marker = path.join(extension, 'Configuration.xml');
		await fs.writeFile(marker, '<child/>');
		const project = { ...e.project, excludedRoots: [child], layout: { ...e.project.layout,
			extensions: [{ dir: extension, name: 'ChildExtension', format: 'designer' as const, isExtension: true }] } };
		const { calls, walks, provider } = await treeProvider(async () => h.tree);
		assert.strictEqual((await provider.enumerate(project, {}, token)).complete, true);
		assert.strictEqual(walks.length, 2);
		assert.ok(walks.every((files) => files.includes(identity.keyOfPath(path.join(e.dir, 'Configuration.xml'))) &&
			files.every((file) => !layout.sameOrUnder(file, child))));
		assert.deepStrictEqual(calls[0].cfeDirs, []);
		assert.deepStrictEqual(await fs.readdir(calls[0].cfeDir!), []);
		await fs.writeFile(marker, '<changed/>');
		assert.strictEqual((await provider.enumerate(project, {}, token)).complete, true);
		assert.strictEqual(calls.length, 1);
	});
	test('#125: инвентаризация совпадает с полной проверкой путей при перестроении и чтении кэша', async () => {
		const nested = path.join(e.dir, 'Nested');
		const excludedRoot = path.join(e.dir, 'Subproject');
		const project = { ...e.project, excludedRoots: [excludedRoot], layout: { ...e.project.layout,
			extensions: [{ dir: nested, name: 'Nested', format: 'designer' as const, isExtension: true }] } };
		const fileNames = ['Nested/Configuration.xml', 'Nested/Forms/Allowed.FORM', 'Forms/Allowed.XML', 'Forms/Ignore.txt', 'Forms/Blocked.txt',
			'Forms/Named/Hidden.xml', 'Forms/Blocked.Xml', 'Forms/.hidden/Hidden.xml', 'Subproject/Hidden.xml',
			'After/Blocked.txt', 'After/Deep/Extra.xml'];
		for (const name of fileNames) { await e.write(name, '<fixture/>'); }
		const included = ['Configuration.xml', 'CommonModules/Test.xml', 'Nested/Configuration.xml', 'Nested/Forms/Allowed.FORM',
			'Forms/Allowed.XML', 'After/Deep/Extra.xml'];
		const excluded = ['Nested', 'Forms/Named', 'Forms/Blocked.Xml', 'Forms/Blocked.txt', 'Forms/.hidden', 'Subproject', 'After/Blocked.txt'];
		const names = ['Named', 'configuration/Forms/Blocked.Xml', 'configuration/Forms/Blocked.txt', 'configuration/After/Blocked.txt'];
		const order = ['CommonModules', 'Configuration.xml', 'After', 'Forms', 'Nested', 'Subproject'];
		const readdir = mock.method(fs, 'readdir', new Proxy(fs.readdir, { apply(method, receiver, args: [string, { withFileTypes?: boolean }?]) {
			if (args[0] !== e.dir || !args[1]?.withFileTypes) { return Reflect.apply(method, receiver, args); }
			return method(e.dir, { withFileTypes: true }).then(entries =>
				entries.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name)));
		} }));
		const directories = mock.method(sourcePlatform, 'directories', () => new Set(names.map(name => process.platform === 'win32' ? name.toLowerCase() : name)));
		try {
			const { paths } = inputs.sourceInputs(project);
			const [anchor] = paths.roots;
			const route = { anchor, roots: [...paths.roots] };
			const reference = await scopes.treeScope(project, route, paths);
			const owner = mock.method(paths, 'sourceForPathKey');
			const fullPath = mock.method(paths, 'excludedDirectory');
			const expected = new Map<string, string>();
			const key = (name: string) => identity.keyOfPath(path.join(e.dir, name));
			const walk = async (root: string, directory: string) => {
				for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
					const file = path.join(directory, entry.name);
					if (!reference.includes(root, file)) { continue; }
					if (entry.isDirectory()) { await walk(root, file); }
					else if (/\.(xml|form)$/i.test(entry.name)) { expected.set(identity.keyOfPath(file), fileStatVersion(await fs.stat(file, { bigint: true }))); }
				}
			};
			for (const root of reference.roots) { await walk(root, root); }
			assert.deepStrictEqual([...expected.keys()].sort(), included.map(key).sort());
			assert.deepStrictEqual([...reference.excluded].sort(), excluded.map(key).sort());
			const referenceCounts = [owner.mock.callCount(), fullPath.mock.callCount()];
			const runtime = { java: 'unused', jarPath: 'unused.jar', javaVersion: 25, releaseTag: 'fixture' };
			let reads = 0;
			const load = (scope: scopes.MetadataTreeScope) => readTreeDisk({ storage: e.root, support: true, check() {}, runtime: async () => runtime,
				read: async () => { reads++; return { tree: h.tree, runtime }; } }, project, scope, token);
			for (const [pass, traversals] of [['cold', 2], ['cached', 1]] as const) {
				const scope = await scopes.treeScope(project, route, paths);
				owner.mock.resetCalls();
				fullPath.mock.resetCalls();
				const result = await load(scope);
				assert.deepStrictEqual(result.tree, h.tree, pass);
				assert.deepStrictEqual(result.versions, expected, pass);
				assert.deepStrictEqual(scope.excluded, reference.excluded, pass);
				assert.strictEqual(reads, 1, pass);
				assert.strictEqual(owner.mock.callCount(), 2 * traversals, pass);
				assert.strictEqual(fullPath.mock.callCount(), 0, pass);
				assert.ok(owner.mock.callCount() < referenceCounts[0] * traversals && fullPath.mock.callCount() < referenceCounts[1] * traversals);
			}
			const missing = path.join(nested, 'Forms', 'Missing.XML');
			assert.strictEqual(reference.includes(nested, missing), true);
			assert.strictEqual(reference.includes(e.dir, missing), false);
		} finally { directories.mock.restore(); readdir.mock.restore(); }
	});
	test('0030: ошибки дерева, unsupported и поздняя отмена не становятся пустым успехом', async () => {
		await e.write('Test.xml', '<external/>');
		const externalProject = { ...e.project, layout: { ...e.project.layout, configuration: undefined,
				processors: [{ dir: e.dir, format: 'designer' as const, kind: 'processor' as const, name: 'Test', file: 'Test' }] } };
		const external = await h.provider.enumerate(externalProject, {}, token);
		assert.ok(external.complete);
		assert.strictEqual(external.targets[0].objectType, 'ExternalDataProcessor');
		assert.strictEqual(h.runtimeCalls(), 0);
		h.setLoad(async () => { throw new Error('Ошибка JVM'); });
		const failed = await h.provider.enumerate(e.project, {}, token);
		assert.strictEqual(failed.complete, false);
		assert.ok(failed.errors.length);
		h.setLoad(async () => { throw new treeInventory.MetadataTreeChangedError(); });
		assert.strictEqual((await h.provider.enumerate(e.project, {}, token)).errors[0].code, 'sourceInventoryChanged');
		h.setLoad(async () => h.tree);
		h.tree.sources[0] = { ...h.tree.sources[0], schemaSupported: false };
		const unsupported = await h.provider.enumerate(e.project, {}, token);
		assert.strictEqual(unsupported.complete, false);
		assert.deepStrictEqual(unsupported.unsupportedSourceKeys, [e.target.sourceKey]);
		assert.ok(unsupported.errors.some(x => x.code === 'metadataSchemaUnsupported'));
		h.tree.sources[0] = { ...h.tree.sources[0], schemaSupported: true };
		const target = (await h.provider.enumerate(e.project, {}, token)).targets[0];
		const started = deferred<void>();
		const finish = deferred<{
			exitCode: number;
			stdout: string;
			stderr: string;
		}>();
		h.setRead(() => { started.resolve(); return finish.promise; });
		const source = new vscode.CancellationTokenSource();
		try {
			const pending = h.provider.read(e.project, target, source.token);
			await started.promise;
			source.cancel();
			finish.resolve({ exitCode: 0, stdout: '{}', stderr: '' });
			await assert.rejects(pending, (error: unknown) => error instanceof versions.SourceDataError && error.code === 'cancelled');
		}
		finally {
			source.dispose();
		}
	});
});
