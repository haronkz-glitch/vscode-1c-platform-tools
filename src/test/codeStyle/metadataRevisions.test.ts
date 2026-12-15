import * as inputs from '../../features/codeStyle/sources/freshness/inputs';
import * as memory from '../../features/metadata/mdSparrowCache';
import { sourceCalls } from './sourceCalls';
import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import * as paths from '../../shared/objectPaths';
import * as adoption from '../../features/metadata/isAdopted';
import * as profiles from '../../features/metadata/metadataObjectSectionProfiles';
import * as objectPaths from '../../features/metadata/metadataObjectPaths';
import * as kinds from '../../features/metadata/queryObjectKinds';
import * as cache from '../../features/codeStyle/cache/cache';
import * as versions from '../../features/codeStyle/core/sourceVersion';
import * as identity from '../../features/codeStyle/core/stableIdentity';
import { targetKeyOf } from '../../features/codeStyle/core/identity';
import * as projects from '../../features/codeStyle/sources/project/projectSource';
import * as ownership from '../../features/codeStyle/sources/project/sourceOwnership';
import * as inventory from '../../features/codeStyle/sources/metadata/metadataInventory';
import * as host from '../../features/codeStyle/cache/hostCache';
import * as errors from '../../features/codeStyle/core/sourceError';
import * as projection from '../../features/codeStyle/sources/metadata/composition/metadataMemberProjection';
import * as layers from '../../features/codeStyle/sources/metadata/composition/metadataLayers';
import * as rights from '../../features/codeStyle/sources/metadata/rights/roleRightsDto';
import * as composition from '../../features/codeStyle/sources/metadata/composition/metadataComposition';
import type * as roles from '../../features/codeStyle/sources/metadata/rights/roleRightsSource';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { deferred, environment, type Environment, token, within } from './helpers';
import { loadSubject } from './loadSubject';

const dependencies = {
	'node:path': path, '../../../../../shared/objectPaths': paths, '../../../../metadata/isAdopted': adoption,
	'../../../../metadata/mdSparrowBootstrap': { ensureMdSparrowRuntime: async () => ({ jarPath: 'test.jar' }) },
	'../../freshness/inputs': inputs, '../../../cache/cache': cache,
	'../../../core/sourceVersion': versions, '../../project/sourceOwnership': ownership,
	'../../project/projectSource': projects, '../metadataInventory': inventory, '../../../core/sourceError': errors,
};

function observeHost(joined: (key: string) => void, afterLabels?: () => Promise<void>) {
	const observe = <A extends [string, ...unknown[]], T extends { readonly getOrCompute: (...args: A) => Promise<unknown> }>(
		instance: T, read: (...args: A) => Promise<unknown>) =>
		Object.assign(instance, { getOrCompute: (...args: A) => {
			const result = read(...args);
			joined(args[0]);
			return args[1] === 'labels' && afterLabels ? result.then(async value => { await afterLabels(); return value; }) : result;
		} });
	return {
		createHostCache() {
			const cache = host.createHostCache<string, unknown>();
			return observe(cache, cache.getOrCompute);
		},
		createPendingHostCache() {
			const cache = host.createPendingHostCache<string, unknown>();
			return observe(cache, cache.getOrCompute);
		},
	};
}

async function fixture(e: Environment) {
	const context = createMockExtensionContext(e.root);
	const metadata = new MetadataSourceProvider(context);
	const objectFile = await e.write('Roles/Test.xml');
	const configurationFile = path.join(e.dir, 'Configuration.xml');
	const target = { ...e.target, sourceKind: 'metadata' as const, name: 'Test', objectType: 'Role', uri: projects.fileUri(objectFile),
		targetKey: targetKeyOf(projects.sourceRoots(e.project)[0], 'metadata', objectFile),
		metadata: { configurationFile, objectFile, schemaVersion: 'V2_17',
			targetVersion: await versions.persistedVersion(projects.fileUri(objectFile)),
			configurationVersion: await versions.persistedVersion(projects.fileUri(configurationFile)) } };
	const item = { target, object: { ...target, kind: 'Role', fullName: 'Role.Test', displayName: 'Роль.Test' } };
	const byKey = new Map([[target.targetKey, item]]);
	metadata.inventory.get = async () => ({ complete: true, objectsComplete: true, lists: new Map(),
		byKey, byName: new Map([['role.test', item]]) });
	return { context, metadata, target, item, byKey };
}

async function compositionSource(e: Environment, observe: typeof host | ReturnType<typeof observeHost> = host) {
	const { metadata, item, byKey } = await fixture(e);
	const { MetadataComposition } = await loadSubject<typeof composition>('sources/metadata/composition/metadataComposition.ts', {
		...dependencies, '../../../cache/hostCache': observe, '../../../../metadata/metadataObjectSectionProfiles': profiles,
		'../../../../metadata/queryObjectKinds': kinds, '../../../../metadata/metadataObjectPaths': objectPaths,
		'./metadataMemberProjection': projection, './metadataLayers': layers,
	});
	let revision = 1, reads = 0;
	const source = new MetadataComposition(metadata, () => revision);
	metadata.read = async () => ({ kind: 'metadata', uri: item.object.uri, version: String(++reads),
		dto: { kind: 'Role', internalName: 'Test' } });
	const snapshot = async (cancel = token, fileVersion = versions.persistedVersion) => {
		const result = await source.snapshot(e.project, e.target, fileVersion, cancel, {});
		assert.ok(result);
		return result;
	};
	const group = (value: composition.Composition, cancel = token) =>
		source.readGroup(e.project, value, item, versions.persistedVersion, cancel);
	return { metadata, byKey, item, snapshot, group, next: () => revision++, reads: () => reads };
}

async function rightsSource(e: Environment, observe: ReturnType<typeof observeHost>, catalog: () => unknown = () => ({
	objectKinds: { Role: 'GOOD' }, rightsByKind: { Role: ['Read'] },
})) {
	const { context, metadata, target, item } = await fixture(e);
	await e.write('Roles/Test/Ext/Rights.xml');
	let revision = 1;
	const { RoleRightsSource } = await loadSubject<typeof roles>('sources/metadata/rights/roleRightsSource.ts', {
		...dependencies, '../composition/metadataComposition': composition, './roleRightsDto': rights, '../../../core/stableIdentity': identity,
		'../../../../metadata/mdSparrowSchemaVersion': {}, '../../../cache/hostCache': observe,
		'../../../../metadata/mdSparrowCache': {
			cachedByFiles: (_key: string, _files: string[], _salt: string[], read: () => Promise<unknown>) => read() },
		'../../../../metadata/mdSparrowParams': { runMdSparrowParamsRead: async (_runtime: unknown, { op }: { op: string }) => ({
			exitCode: 0, stdout: JSON.stringify(op === 'cf-enum-labels' ? catalog() : { objects: [], setForNewObjects: false,
				setForAttributesByDefault: false, independentRightsOfChildObjects: false }),
		}) },
	});
	const source = new RoleRightsSource(context, metadata, () => revision);
	const snapshot = async (cancel = token, fileVersion = versions.persistedVersion, project = e.project) => {
		const result = await source.read(project, target, fileVersion, cancel);
		assert.ok(result.status === 'ready');
		return result;
	};
	return { metadata, snapshot, item, target, next: () => revision++ };
}

suite('Code Style: #57 смена ревизии метаданных', () => {
	let e: Environment;
	setup(async () => { e = await environment(); });
	teardown(async () => { await e.cleanup(); });

	for (const path of ['S2', 'S7']) {
		for (const state of ['в работе', 'готов', 'отмена A']) {
			test('F1: ' + path + ', запоздалый запрос не вытесняет новый, ' + state, async () => {
				const delayed = deferred<void>(), resume = deferred<void>(), started = deferred<void>();
				const release = deferred<void>(), joined = deferred<void>();
				const controller = new vscode.CancellationTokenSource();
				let calls = 0, requests = 0;
				const pause = async () => { delayed.resolve(); await resume.promise; };
				let first = true;
				const observe = observeHost(key => {
					if (key === e.target.sourceKey && ++requests === (path === 'S2' ? 3 : 2)) { joined.resolve(); }
				}, async () => { if (first) { first = false; await pause(); } });
				const h = path === 'S2' ? await compositionSource(e, observe) : await rightsSource(e, observe);
				const get = h.metadata.inventory.get;
				h.metadata.inventory.get = async (...args) => {
					calls++;
					if (path === 'S2' && calls === 1) { await pause(); return get(...args); }
					started.resolve();
					await release.promise;
					return get(...args);
				};
				try {
					const old = assert.rejects(h.snapshot(controller.token), { code: state === 'отмена A' ? 'cancelled' : 'staleSource' });
					await within(delayed.promise);
					h.next();
					const current = h.snapshot();
					await within(started.promise);
					if (state === 'готов') { release.resolve(); await current; }
					if (state === 'отмена A') { controller.cancel(); }
					resume.resolve();
					await within(old);
					const neighbor = h.snapshot();
					await within(joined.promise);
					release.resolve();
					const [b, c] = await Promise.all([current, neighbor]);
					assert.equal('objects' in b ? b.objects : b, 'objects' in c ? c.objects : c);
					assert.equal(calls, path === 'S2' ? 2 : 1);
					assert.equal(requests, path === 'S2' ? 3 : 2);
				} finally { resume.resolve(); release.resolve(); controller.dispose(); }
			});
		}
	}

	for (const valid of [false, true]) {
		test('S7: каталог проекта переиспользуется только после успеха, первый valid = ' + valid, async () => {
			let labels = 0, builds = 0;
			const h = await rightsSource(e, observeHost(() => {}), () => {
				const first = !labels++;
				return { objectKinds: { Role: first ? 'BAD' : 'GOOD' },
					rightsByKind: first && !valid ? {} : { Role: ['Read'] } };
			});
			const started = deferred<void>(), release = deferred<void>();
			const get = h.metadata.inventory.get;
			h.metadata.inventory.get = async (...args) => {
				if (args[0] === e.project && ++builds === 1) { started.resolve(); await release.promise; }
				const local = await get(...args);
				const item = { ...h.item, object: { ...h.item.object, name: 'a', fullName: 'Role.a' } };
				return { ...local, byKey: new Map([[item.target.targetKey, item]]), byName: new Map([['role.a', item]]) };
			};
			try {
				const old = h.snapshot();
				await within(started.promise);
				const next = h.snapshot();
				release.resolve();
				const a = await old, b = await next, c = await h.snapshot();
				const other = await h.snapshot(token, versions.persistedVersion, { ...e.project });
				assert.deepEqual([a.complete, b.complete, c.complete, other.complete], [valid, true, true, true]);
				const expected = valid ? 'BAD.a' : 'GOOD.a';
				assert.deepEqual([a, b, c, other].map(value => value.objects[0].displayName), ['BAD.a', expected, expected, expected]);
				assert.equal(b.objects, c.objects);
				assert.equal(builds, valid ? 1 : 2);
				assert.equal(labels, valid ? 1 : 2);
			} finally { release.resolve(); }
		});
	}

	test('S7: читатели одного каталога независимы при отмене', async () => {
		const started = deferred<void>(), joined = deferred<void>(), release = deferred<void>();
		const cancel = new vscode.CancellationTokenSource();
		let requests = 0, builds = 0;
		const h = await rightsSource(e, observeHost(key => {
			if (key === e.target.sourceKey && ++requests === 2) { joined.resolve(); }
		}));
		const get = h.metadata.inventory.get;
		h.metadata.inventory.get = async (...args) => {
			builds++;
			started.resolve();
			await release.promise;
			assert.equal(args[4].isCancellationRequested, false);
			return get(...args);
		};
		try {
			const first = assert.rejects(h.snapshot(cancel.token), { code: 'cancelled' });
			await within(started.promise);
			const second = h.snapshot();
			await within(joined.promise);
			cancel.cancel();
			await within(first);
			release.resolve();
			assert.equal((await second).objects, (await h.snapshot()).objects);
			assert.equal(builds, 1);
		} finally { release.resolve(); cancel.dispose(); }
	});

	test('S7: смена ревизии не требует повторной загрузки каталога и XML собственной основной роли', async () => {
		e.project = { ...e.project, layout: { ...e.project.layout, configuration: undefined,
			extensions: [{ ...e.project.layout.configuration!, isExtension: true }] } };
		const [root] = projects.sourceRoots(e.project);
		e.target = { ...e.target, sourceKey: root.key };
		let labels = 0;
		const h = await rightsSource(e, observeHost(() => {}), () =>
			({ rightsByKind: { Role: labels++ ? ['Read'] : [] } }));
		Object.assign(h.target, { objectBelonging: 'Own' });
		const get = h.metadata.inventory.get;
		h.metadata.inventory.get = async (...args) => ({ ...await get(...args), root: h.item });
		h.metadata.read = async () => ({ kind: 'metadata', uri: h.target.uri, version: 'v1',
			dto: { kind: 'Configuration', internalName: 'Test', defaultRoles: ['Role.Test'] } });
		h.metadata.composition.snapshot = async () => undefined;
		const files: string[] = [];
		const check = async (uri: string) => { files.push(uri); return versions.persistedVersion(uri); };
		await h.snapshot(token, check);
		assert.ok(!files.includes(h.target.uri));
		h.next();
		await h.snapshot(token, check);
		assert.ok(!files.includes(h.target.uri));
		assert.equal(labels, 1);
	});

	test('S2: новая ревизия не ждёт прежнее перечисление', async () => {
		const started = deferred<void>(), release = deferred<void>(), joined = deferred<void>();
		let calls = 0, requests = 0;
		const h = await compositionSource(e, observeHost(() => { if (++requests === 2) { joined.resolve(); } }));
		const get = h.metadata.inventory.get;
		h.metadata.inventory.get = async (...args) => {
			if (++calls === 1) { started.resolve(); await release.promise; }
			return get(...args);
		};
		try {
			const old = assert.rejects(h.snapshot(), { code: 'staleSource' });
			await within(started.promise);
			const another = assert.rejects(h.snapshot(), { code: 'staleSource' });
			await within(joined.promise);
			h.next();
			const current = await within(h.snapshot());
			assert.equal(current.revision, 2);
			release.resolve();
			await Promise.all([old, another]);
			assert.equal(await h.snapshot(), current);
			assert.equal(calls, 2);
		} finally { release.resolve(); }
	});

	for (const change of ['нет', 'состав', 'версия объекта', 'удаление']) {
		test('S4: перенос готового свойства, изменение — ' + change, async () => {
			const h = await compositionSource(e);
			const first = await h.snapshot();
			await h.group(first);
			h.next();
			if (change === 'состав') {
				await e.write('Configuration.xml', '<updated/>');
				const get = h.metadata.inventory.get;
				h.metadata.inventory.get = async (...args) => {
					const local = await get(...args);
					const configurationVersion = await versions.persistedVersion(projects.fileUri(h.item.target.metadata.configurationFile));
					return { ...local, root: { ...h.item, target: { ...h.item.target, metadata: { ...h.item.target.metadata, configurationVersion } } } };
				};
			}
			if (change === 'версия объекта') { await e.write('Roles/Test.xml', '<updated/>'); }
			if (change === 'удаление') { h.byKey.clear(); }
			const current = await h.snapshot();
			assert.equal(current.groups.peekReady(JSON.stringify([undefined, h.item.object.targetKey])), undefined);
			if (change === 'удаление') {
				assert.equal(current.properties.peekReady(h.item.object.targetKey), undefined);
			} else {
				await h.group(current);
				assert.equal(h.reads(), change === 'нет' ? 1 : 2);
			}
		});
	}

	for (const cancel of [false, true]) {
		test('S4: отказ чтения прежнего свойства, отмена ' + cancel, async () => {
			const h = await compositionSource(e);
			const started = deferred<void>(), release = deferred<void>();
			const controller = new vscode.CancellationTokenSource();
			const read = h.metadata.read;
			let calls = 0;
			h.metadata.read = async (...args) => {
				if (++calls === 1) { started.resolve(); await release.promise; throw new Error('old'); }
				return read(...args);
			};
			try {
				const old = assert.rejects(h.group(await h.snapshot(), controller.token), cancel ? { code: 'cancelled' } : /old/);
				await within(started.promise);
				h.next();
				const current = await within(h.snapshot());
				if (cancel) { controller.cancel(); await within(old); }
				release.resolve();
				await old;
				const group = await h.group(current);
				assert.equal(group.object.fullName, 'Role.Test');
				assert.equal(await h.group(current), group);
				assert.equal(calls, 2);
			} finally { release.resolve(); controller.dispose(); }
		});
	}

	test('#71: общая карта хранит сырые права, состав владельцев меняется без чтения XML', async () => {
		const { context, metadata, target, byKey } = await fixture(e);
		const file = await e.write('Roles/Test/Ext/Rights.xml');
		const uri = projects.fileUri(file);
		const facts = new Map([[uri, await versions.persistedVersion(uri)],
			[projects.fileUri(target.metadata.configurationFile), target.metadata.configurationVersion]]);
		let revision = 0;
		const commands: string[] = [];
		const { RoleRightsSource } = await loadSubject<typeof roles>('sources/metadata/rights/roleRightsSource.ts', {
			...dependencies, '../composition/metadataComposition': composition, './roleRightsDto': rights,
			'../../../core/stableIdentity': identity, '../../../cache/hostCache': host, '../../../../metadata/mdSparrowCache': memory,
			'../../../../metadata/mdSparrowParams': { runMdSparrowParamsRead: async (_runtime: unknown, params: { op: string }) => {
				commands.push(params.op);
				if (params.op === 'cf-enum-labels') { return { exitCode: 0, stdout: '{"rightsByKind":{"Role":["Read"]}}' }; }
				assert.deepEqual(params, { op: 'cf-role-rights-get', objectXml: target.metadata.objectFile });
				return { exitCode: 0, stdout: JSON.stringify({ setForNewObjects: false, setForAttributesByDefault: false,
					independentRightsOfChildObjects: false, objects: [{ name: 'Role.Test', rights: [{ name: 'Read', value: true, restricted: false }] }] }) };
			} },
		});
		const source = new RoleRightsSource(context, metadata, () => revision);
		const read = async () => {
			const result = await source.read({ ...e.project }, target, async file => {
				assert.ok(facts.has(file), file);
				return facts.get(file)!;
			}, token);
			assert.equal(result.status, 'ready');
			return result.records.length;
		};
		const calls = sourceCalls();
		try {
			assert.equal(await read(), 1);
			byKey.clear();
			revision++;
			assert.equal(await read(), 0);
			assert.deepEqual(commands, ['cf-enum-labels', 'cf-role-rights-get']);
			assert.deepEqual(calls.stats(e.root), []);
			assert.equal(calls.roots(), 0);
			facts.set(uri, 'new');
			await read();
			assert.deepEqual(commands, ['cf-enum-labels', 'cf-role-rights-get', 'cf-role-rights-get']);
		} finally { calls.restore(); }
	});

	for (const change of ['revision', 'configurationVersion', 'нет']) {
		test('S8: чтение прав, изменение — ' + change, async () => {
			const { context, metadata, target } = await fixture(e);
			await e.write('Roles/Test/Ext/Rights.xml');
			const started = deferred<void>(), second = deferred<void>(), joined = deferred<void>();
			const release = [deferred<void>(), deferred<void>()];
			const calls: unknown[] = [];
			let revision = 1, reads = 0, requests = 0;
			const { RoleRightsSource } = await loadSubject<typeof roles>('sources/metadata/rights/roleRightsSource.ts', {
				...dependencies, '../composition/metadataComposition': composition, './roleRightsDto': rights, '../../../core/stableIdentity': identity,
				'../../../../metadata/mdSparrowSchemaVersion': {},
				'../../../cache/hostCache': observeHost(key => {
					if (key.includes('code-style-role-rights-dto') && ++requests === (change !== 'revision' ? 2 : 3)) {
						joined.resolve();
					}
				}),
				'../../../../metadata/mdSparrowCache': {
					cachedByFiles: (key: string, files: string[], salt: string[], read: () => Promise<unknown>) => {
						calls.push({ key, files, salt });
						return read();
					},
				},
				'../../../../metadata/mdSparrowParams': { runMdSparrowParamsRead: async (_runtime: unknown, { op }: { op: string }) => {
					if (op === 'cf-enum-labels') { return { exitCode: 0, stdout: '{"rightsByKind":{"Role":[]}}' }; }
					const index = reads++;
					(index ? second : started).resolve();
					await release[index].promise;
					return { exitCode: 0, stdout: JSON.stringify({ objects: [], setForNewObjects: false,
						setForAttributesByDefault: false, independentRightsOfChildObjects: false }) };
				} },
			});
			const source = new RoleRightsSource(context, metadata, () => revision);
			const read = (role: typeof target) => source.read(e.project, role, versions.persistedVersion, token);
			try {
				const first = read(target);
				const old = change !== 'revision' ? undefined : assert.rejects(first, { code: 'staleSource' });
				await within(started.promise);
				if (change === 'revision') { revision++; }
				if (change === 'configurationVersion') { await e.write('Configuration.xml', '<configuration updated="true"/>'); }
				const configurationVersion = await versions.persistedVersion(projects.fileUri(target.metadata.configurationFile));
				const role = { ...target, metadata: { ...target.metadata, configurationVersion } };
				const current = read(role);
				if (old) {
					await within(second.promise);
					release[0].resolve();
					await within(old);
				}
				const neighbor = old ? read(role) : first;
				await within(joined.promise);
				for (const gate of release) { gate.resolve(); }
				assert.equal((await current).status, 'ready');
				assert.deepEqual(await neighbor, await current);
				const rightsFile = path.join(e.dir, 'Roles/Test/Ext/Rights.xml');
				const expected = {
					key: JSON.stringify(['code-style-role-rights-dto', e.project.key, target.sourceKey, projects.fileUri(rightsFile)]),
					files: [], salt: [await versions.persistedVersion(projects.fileUri(rightsFile))],
				};
				assert.equal(reads, change !== 'revision' ? 1 : 2);
				assert.deepEqual(calls, change !== 'revision' ? [expected] : [expected, expected]);
			} finally { for (const gate of release) { gate.resolve(); } }
		});
	}
});
