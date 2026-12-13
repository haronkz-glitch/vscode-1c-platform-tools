import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import * as paths from '../../shared/objectPaths';
import * as adoption from '../../features/metadata/isAdopted';
import * as profiles from '../../features/metadata/metadataObjectSectionProfiles';
import * as objectPaths from '../../features/metadata/metadataObjectPaths';
import * as kinds from '../../features/metadata/queryObjectKinds';
import * as cache from '../../features/codeStyle/core/cache';
import * as versions from '../../features/codeStyle/core/sourceVersion';
import * as identity from '../../features/codeStyle/core/stableIdentity';
import { targetKeyOf } from '../../features/codeStyle/core/identity';
import * as projects from '../../features/codeStyle/sources/project/projectSource';
import * as ownership from '../../features/codeStyle/sources/project/sourceOwnership';
import * as inventory from '../../features/codeStyle/sources/metadata/metadataInventory';
import * as shared from '../../features/codeStyle/sources/metadata/sharedMetadataRead';
import * as projection from '../../features/codeStyle/sources/metadata/composition/metadataMemberProjection';
import * as layers from '../../features/codeStyle/sources/metadata/composition/metadataLayers';
import * as rights from '../../features/codeStyle/sources/metadata/rights/roleRightsDto';
import type * as composition from '../../features/codeStyle/sources/metadata/composition/metadataComposition';
import type * as roles from '../../features/codeStyle/sources/metadata/rights/roleRightsSource';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { deferred, environment, type Environment, token, within } from './helpers';
import { loadSubject } from './loadSubject';

const runtimeSalt = async () => 'salt';
const dependencies = {
	'node:path': path, '../../../../../shared/objectPaths': paths, '../../../../metadata/isAdopted': adoption,
	'../../../../metadata/mdSparrowBootstrap': { ensureMdSparrowRuntime: async () => ({ jarPath: 'test.jar' }) },
	'../../../../metadata/mdSparrowCache': { runtimeSalt }, '../../../core/cache': cache,
	'../../../core/sourceVersion': versions, '../../project/sourceOwnership': ownership,
	'../../project/projectSource': projects, '../metadataInventory': inventory, '../sharedMetadataRead': shared,
};

function observeShared(joined: (key: string) => void) {
	return { ...shared, shared: (...args: Parameters<typeof shared.shared>) => {
		const result = shared.shared(...args);
		joined(args[1]);
		return result;
	} };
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

async function compositionSource(e: Environment, observe: typeof shared | ReturnType<typeof observeShared> = shared) {
	const { context, metadata, item, byKey } = await fixture(e);
	const { MetadataComposition } = await loadSubject<typeof composition>('sources/metadata/composition/metadataComposition.ts', {
		...dependencies, '../sharedMetadataRead': observe, '../../../../metadata/metadataObjectSectionProfiles': profiles,
		'../../../../metadata/queryObjectKinds': kinds, '../../../../metadata/metadataObjectPaths': objectPaths,
		'./metadataMemberProjection': projection, './metadataLayers': layers,
	});
	let revision = 1, reads = 0;
	const source = new MetadataComposition(context, metadata, () => revision);
	metadata.read = async () => ({ kind: 'metadata', uri: item.object.uri, version: String(++reads),
		dto: { kind: 'Role', internalName: 'Test' } });
	const snapshot = async () => {
		const result = await source.snapshot(e.project, e.target, versions.persistedVersion, token, {});
		assert.ok(result);
		return result;
	};
	const group = (value: composition.Composition, cancel = token) =>
		source.readGroup(e.project, value, item, versions.persistedVersion, cancel);
	return { metadata, byKey, snapshot, group, next: () => revision++, reads: () => reads };
}

suite('Code Style: #57 смена ревизии метаданных', () => {
	let e: Environment;
	setup(async () => { e = await environment(); });
	teardown(async () => { await e.cleanup(); });

	test('S2: новая ревизия не ждёт прежнее перечисление', async () => {
		const started = deferred<void>(), release = deferred<void>(), joined = deferred<void>();
		let calls = 0, requests = 0;
		const h = await compositionSource(e, observeShared(() => { if (++requests === 2) { joined.resolve(); } }));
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
			if (change === 'состав') { await e.write('Configuration.xml', '<updated/>'); }
			if (change === 'версия объекта') { await e.write('Roles/Test.xml', '<updated/>'); }
			if (change === 'удаление') { h.byKey.clear(); }
			const current = await h.snapshot();
			assert.equal(current.groups.size, 0);
			if (change === 'удаление') {
				assert.equal(current.properties.size, 0);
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

	for (const change of ['revision', 'configurationVersion', 'нет']) {
		test('S8: чтение прав, изменение — ' + change, async () => {
			const { context, metadata, target } = await fixture(e);
			await e.write('Roles/Test/Ext/Rights.xml');
			const started = deferred<void>(), second = deferred<void>(), joined = deferred<void>();
			const release = [deferred<void>(), deferred<void>()];
			const calls: unknown[] = [];
			let revision = 1, reads = 0, requests = 0;
			const { RoleRightsSource } = await loadSubject<typeof roles>('sources/metadata/rights/roleRightsSource.ts', {
				...dependencies, './roleRightsDto': rights, '../../../core/stableIdentity': identity,
				'../../../../metadata/mdSparrowSchemaVersion': {},
				'../sharedMetadataRead': observeShared(key => {
					if (key.startsWith('code-style-role-rights-dto|') && ++requests === (change === 'нет' ? 2 : 3)) {
						joined.resolve();
					}
				}),
				'../../../../metadata/mdSparrowCache': { runtimeSalt,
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
				const old = change === 'нет' ? undefined : assert.rejects(first, { code: 'staleSource' });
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
					key: 'code-style-role-rights-dto|' + target.targetKey, files: [target.metadata.objectFile, rightsFile],
					salt: [JSON.stringify(['test.jar', 'salt']), target.metadata.schemaVersion,
						await versions.persistedVersion(projects.fileUri(rightsFile)), target.metadata.targetVersion],
				};
				assert.equal(reads, change === 'нет' ? 1 : 2);
				assert.deepEqual(calls, change === 'нет' ? [expected] : [expected, expected]);
			} finally { for (const gate of release) { gate.resolve(); } }
		});
	}
});
