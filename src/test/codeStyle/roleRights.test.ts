import { callbackEngine } from './callbackEngine';
import { sourceCalls } from './sourceCalls';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { mock } from 'node:test';
import { serialize } from 'node:v8';
import type { Worker } from 'node:worker_threads';
import type { HostMessage, WorkerMessage } from '../../features/codeStyle/workers/workerProtocol';
import { validRequest } from '../../features/codeStyle/workers/workerProtocol';
import type { RoleRightsResponse, SourceRequest } from '../../features/codeStyle/core/requests/targetData';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { createConfigurationCache } from '../../features/codeStyle/execution/engine';
import { TargetSources } from '../../features/codeStyle/execution/targetSources';
import { TargetMetadata } from '../../features/codeStyle/ruleApi/metadataApi';
import { canonicalFileUri, targetKeyOf } from '../../features/codeStyle/core/identity';
import { roleRightsResult } from '../../features/codeStyle/ruleApi/roleRightsResult';
import { selectRoleRights, type RoleRightsData } from '../../features/codeStyle/core/metadata/roleRights';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import type { SourceProvider } from '../../features/codeStyle/contracts/sourceProvider';
import { fileUri, sourceRoots } from '../../features/codeStyle/sources/project/projectSource';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { loadSubject } from './loadSubject';
import * as objectPaths from '../../shared/objectPaths';
import * as rightsPath from '../../features/codeStyle/sources/metadata/rights/roleRightsPath';
import { metadataReadsFixture } from './metadataReadsFixture';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import * as cache from '../../features/codeStyle/cache/cache';
import * as hostCache from '../../features/codeStyle/cache/hostCache';
import * as sourceError from '../../features/codeStyle/core/sourceError';
import * as stableIdentity from '../../features/codeStyle/core/stableIdentity';
import * as inputs from '../../features/codeStyle/sources/freshness/inputs';
import * as roleRightsDto from '../../features/codeStyle/sources/metadata/rights/roleRightsDto';
import { lookup } from '../../features/codeStyle/sources/metadata/composition/metadataComposition';
import { sameFile } from '../../features/codeStyle/sources/project/projectSource';
import type { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import type { FileVersion } from '../../features/codeStyle/contracts/inputs';
import { effective, environment, rule, token, type Environment } from './helpers';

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

async function prepareRole(e: Environment, name = 'Test') {
	const objectFile = await e.write('Roles/' + name + '.xml');
	const configurationFile = path.join(e.dir, 'Configuration.xml');
	const rightsUri = fileUri(await e.write('Roles/' + name + '/Ext/Rights.xml'));
	const target = { ...e.target, uri: fileUri(objectFile), sourceKind: 'metadata' as const, objectType: 'Role', name,
		targetKey: targetKeyOf(sourceRoots(e.project)[0], 'metadata', objectFile), metadata: { objectFile, configurationFile,
			targetVersion: await persistedVersion(fileUri(objectFile)), configurationVersion: await persistedVersion(fileUri(configurationFile)) } };
	return { rightsUri, target };
}

function right(fullName: string, name = 'Read') {
	return { fullName, name, value: true, restricted: false };
}

async function rightsSource(e: Environment, roles: Record<string, ReturnType<typeof right>[]>, extension = false) {
	const source = { ...sourceRoots(e.project)[0], kind: extension ? 'extension' : 'configuration' };
	const { RoleRightsSource } = await loadSubject<typeof import('../../features/codeStyle/sources/metadata/rights/roleRightsSource')>(
		'sources/metadata/rights/roleRightsSource.ts', {
			'node:path': path, '../../../../../shared/objectPaths': objectPaths,
			'../isAdopted': {}, './roleRightsPath': rightsPath,
			'../../freshness/inputs': inputs, '../../../cache/cache': cache, '../../../cache/hostCache': hostCache,
			'../../../core/sourceVersion': sourceError, '../../../core/stableIdentity': stableIdentity,
			'../../project/sourcePaths': { fileUri, sameFile, filePath: (uri: string) => vscode.Uri.parse(uri).fsPath }, '../composition/metadataComposition': { lookup },
			'../metadataInventory': { metadataSource: () => source }, '../../project/sourceOwnership': {},
			'./roleRightsDto': roleRightsDto, '../../../core/sourceError': sourceError,
		});
	const state = { revision: 0, objectsComplete: true, names: ['Document.Sale', 'Catalog.Goods'],
		catalog: { rightsByKind: data.rightsByKind } as unknown };
	const item = (fullName: string, sourceKey = source.key) => {
		const [kind, name] = fullName.split('.');
		return { object: { kind, name, fullName, sourceKey, uri: fileUri(path.join(e.dir, fullName)) } };
	};
	const base = ['Catalog.A', 'Document.B'].map(name => item(name, 'base'));
	const provider = {
		inventory: { get: async () => {
			const items = state.names.map(name => item(name));
			return { root: item('Configuration.Test'), complete: state.objectsComplete, objectsComplete: state.objectsComplete,
				byName: new Map(items.map(i => [i.object.fullName.toLowerCase(), i])), byKey: new Map(items.entries()) };
		} },
		read: async () => ({ dto: { defaultRoles: Object.keys(roles) } }),
		composition: {
			snapshot: async () => ({ roots: [{ key: 'base', kind: 'configuration' }], layers: new Map(),
				byName: new Map(base.map(i => [i.object.fullName.toLowerCase(), i])) }),
			readGroup: async (_project: unknown, _snapshot: unknown, item: typeof base[number]) => item,
		},
	};
	const Reads = await metadataReadsFixture(async params => {
		const dto = params.op === 'cf-enum-labels' ? state.catalog : {
			...data, objects: roles[path.basename((params as { objectXml: string }).objectXml, '.xml')].map(({ fullName, ...record }) =>
				({ name: fullName, rights: [record] })),
		};
		return { exitCode: 0, stdout: JSON.stringify(dto) };
	});
	const reads = new Reads(createMockExtensionContext(e.root));
	readers.push(reads);
	const reader = new RoleRightsSource(reads, provider as unknown as MetadataSourceProvider, () => state.revision);
	const compose = reader['compose'].bind(reader);
	const maps: (Map<string, unknown> | undefined)[] = [];
	const searches: string[][] = [];
	reader['compose'] = async (...args) => {
		const result = await compose(...args);
		const owners = result.owners;
		assert.equal('owners' in result, !extension);
		if (owners instanceof Map) {
			const keys: string[] = [];
			searches.push(keys);
			const has = owners.has.bind(owners);
			owners.has = key => { keys.push(key); return has(key); };
			maps.push(owners);
		} else { maps.push(undefined); }
		return result;
	};
	const read = async (name: string) => {
		const objectFile = path.join(e.dir, 'Roles', name + '.xml');
		const calls: Parameters<FileVersion>[] = [];
		const result = await reader.read(e.project, { ...e.target, name, objectType: 'Role', objectBelonging: 'Own',
			uri: fileUri(objectFile), sourceKind: 'metadata', metadata: { objectFile, configurationFile: source.entry } },
		async (...args) => { calls.push(args); return '1'; }, token);
		assert.equal(result.status, 'ready');
		assert.deepEqual(calls, [[fileUri(path.join(e.dir, 'Roles', name, 'Ext', 'Rights.xml'))], [fileUri(source.entry), { reason: 'all' }]]);
		assert.ok(!('owners' in result));
		return result;
	};
	return { read, state, maps, searches };
}

const readers: vscode.Disposable[] = [];

suite('Code Style: metadata.roleRights', () => {
	teardown(() => { for (const reader of readers.splice(0)) { reader.dispose(); } });
	test('#82: проверка формы запроса прав на границе Worker', () => {
		const valid = (fields: object) => validRequest({ kind: 'readRoleRights', ...fields } as SourceRequest);
		const object = 'Role.Other', reuseCurrentRoleComposition = true;
		for (const selection of [{ names: [] }, { objectKinds: [] }, { names: ['Read'], objectKinds: ['NewKind'] }]) {
			assert.ok(valid({ selection }));
			assert.ok(!valid({ selection, object, reuseCurrentRoleComposition }));
		}
		for (const selection of [{}, { names: [], extra: 1 }, { objectKinds: ['Bad.Name'] }, { objectKinds: [3] }, { names: null }]) {
			assert.ok(!valid({ selection }));
		}
		assert.ok(valid({ object, reuseCurrentRoleComposition }));
		assert.ok(!valid({ reuseCurrentRoleComposition }));
		assert.ok(!valid({ object, reuseCurrentRoleComposition: false }));
	});

	test('#82: Host и локальный отбор совпадают, ключ учитывает обе оси', async () => {
		const e = await environment();
		try {
			const { target, rightsUri } = await prepareRole(e);
			const nested = { ...data.records[0], fullName: 'Catalog.Absent.Attribute.Code' };
			const unknown = { ...data.objects[0], kind: 'Other', fullName: 'Other.Goods' };
			const snapshot = { ...data, rightsUri, complete: false, incomplete: { key: 'role-rights-definitions', reason: 'Gap' },
				objects: [...data.objects, unknown], rightsByKind: { ...data.rightsByKind, DefinedType: ['InteractiveDelete'] },
				records: [nested, { ...nested, fullName: 'Document.Test' }, nested],
				extension: { nativeDefaultRole: true, adopted: [fullName, 'Document.Test', fullName] } };
			const sources = new TargetSources(e.project, target, {
				kind: 'metadata', enumerate: async () => assert.fail(), read: async () => assert.fail(),
				readRoleRights: async () => snapshot,
			}, () => 0, createConfigurationCache());
			const replies: RoleRightsResponse[] = [];
			const api = () => new TargetMetadata(target, async (id, request) => {
				assert.ok(validRequest(request));
				const dto = structuredClone(await sources.request(request, token, token, id)) as RoleRightsResponse;
				replies.push(dto);
				return dto;
			}).forRule('test', new Set(), new Set(), () => {}, promise => promise);
			const host = api(), local = api();
			assert.equal(host.supportsRoleRightsObjectKinds, true);
			const full = await local.roleRights();
			assert.ok(full.status === 'ready');
			assert.deepEqual(full.objects, snapshot.objects);
			const names = ['InteractiveDelete'], objectKinds = ['Catalog'];
			const selections = [{ names }, { objectKinds }, { names, objectKinds }, { objectKinds: [] }, { names: [] },
				{ names, objectKinds: ['Other'] }, { names: ['Delete'], objectKinds }];
			for (const selection of selections) {
				const remote = await host.roleRights(selection), cached = await local.roleRights(selection);
				assert.ok(remote.status === 'ready' && cached.status === 'ready');
				assert.deepEqual({ ...remote, effectiveRights: null, effectiveRight: null },
					{ ...cached, effectiveRights: null, effectiveRight: null });
			}
			await host.roleRights({ objectKinds: ['CATALOG', 'catalog'], names: ['InteractiveDelete', 'interactivedelete'] });
			assert.equal(replies.length, 1 + selections.length);
			const [, byName, byKind, both, emptyKinds, emptyNames, other, independent] = replies.map(reply => {
				assert.ok(!('sameAsCurrent' in reply) && reply.snapshot.status === 'ready');
				return reply.snapshot;
			});
			assert.equal(byName.objects.length, 2);
			assert.equal(byKind.selectedRights, undefined);
			assert.deepEqual(byKind.rightsByKind, { Catalog: data.rightsByKind.Catalog });
			assert.deepEqual(both.objects, [data.objects[0]]);
			assert.deepEqual(both.records, [nested, nested]);
			assert.deepEqual(both.extension?.adopted, [fullName, fullName]);
			assert.deepEqual(both.selectedRights, ['interactivedelete']);
			assert.equal(both.complete, false);
			assert.deepEqual(both.incomplete, snapshot.incomplete);
			assert.equal(independent.complete, true);
			for (const empty of [emptyKinds, emptyNames]) { assert.deepEqual([empty.objects, empty.records], [[], []]); }
			assert.deepEqual(other.objects, [unknown]);
			const result = roleRightsResult(other, () => {});
			assert.ok(result.status === 'ready');
			assert.equal(result.effectiveRight(unknown.fullName, names[0])?.value, 'unknown');
			const unfiltered = await host.roleRights();
			assert.ok(unfiltered.status === 'ready');
			assert.deepEqual(unfiltered.objects, snapshot.objects);
		} finally { await e.cleanup(); }
	});

	test('#82: две роли передают состав один раз и сохраняют собственные входы', async () => {
		const e = await environment();
		try {
			const { target, rightsUri } = await prepareRole(e);
			const junior = await prepareRole(e, 'Junior');
			const senior = { ...data, rightsUri };
			const other = { ...data, rightsUri: junior.rightsUri, roleName: 'Junior', complete: false,
				incomplete: { key: 'role-rights-source-unverified', reason: 'Unknown' }, setForNewObjects: true,
				records: [{ ...data.records[0], value: false }] };
			for (const mode of ['shared', 'objects', 'catalog', 'extension', 'noBase', 'skipped']) {
				const extension = mode === 'extension' ? { nativeDefaultRole: false, adopted: [fullName] } : undefined;
				const second = { ...other, ...(extension && { extension }),
					...(mode === 'objects' && { objects: [...data.objects] }),
					...(mode === 'catalog' && { rightsByKind: { ...data.rightsByKind } }) };
				let reads = 0;
				const sources = new TargetSources(e.project, target, {
					kind: 'metadata', enumerate: async () => assert.fail(), read: async () => assert.fail(),
					resolveRole: async () => junior.target,
					readRoleRights: async (_project, role) => {
						reads++;
						if (role.name === 'Junior') { return second; }
						return mode === 'skipped' ? { status: 'skipped', reason: 'No role' } : senior;
					},
				}, () => 0, createConfigurationCache());
				const replies: RoleRightsResponse[] = [], used = new Set<string>();
				const metadata = new TargetMetadata(target, async (id, request) => {
					assert.ok(request.kind === 'readRoleRights' && validRequest(request));
					assert.equal(request.reuseCurrentRoleComposition, replies.length && mode !== 'skipped' ? true : undefined);
					const response = structuredClone(await sources.request(request, token, token, id)) as RoleRightsResponse;
					replies.push(response);
					return response;
				}).forRule('test', new Set(), used, () => {}, promise => promise);
				if (mode !== 'noBase') { await metadata.roleRights(); }
				const result = await metadata.roleRights('Role.Junior');
				await metadata.roleRights('Role.Junior');
				assert.equal(reads, mode === 'noBase' ? 1 : 2);
				assert.equal(replies.length, reads);
				const reply = replies[replies.length - 1];
				assert.equal('sameAsCurrent' in reply, mode === 'shared');
				for (const key of ['objects', 'rightsByKind']) {
					assert.equal(key in reply.snapshot, mode !== 'shared');
					if (mode === 'shared') { assert.ok(key in replies[0].snapshot); }
				}
				assert.deepEqual(reply.uris, [canonicalFileUri(junior.rightsUri)]);
				assert.ok(used.has(canonicalFileUri(junior.rightsUri)));
				const expected = roleRightsResult(second, () => {});
				assert.ok(result.status === 'ready' && expected.status === 'ready');
				assert.deepEqual({ ...result, effectiveRights: null, effectiveRight: null }, { ...other, effectiveRights: null, effectiveRight: null });
				for (const right of ['InteractiveDelete', 'Delete']) {
					assert.deepEqual(result.effectiveRight(fullName, right), expected.effectiveRight(fullName, right));
				}
				assert.equal(result.effectiveRight(fullName, 'Delete')?.value, 'unknown');
				if (mode === 'shared') {
					const fresh = new TargetMetadata(target, async () => reply)
						.forRule('test', new Set(), new Set(), () => {}, promise => promise);
					await assert.rejects(fresh.roleRights('Role.Junior'), { code: 'workerFailed' });
				}
			}
		} finally { await e.cleanup(); }
	});

	for (const [variant, overrides, expected] of [
		['пропуск', {}, 'empty'],
		['право поставщика', { Language: ['Read'] }, 'explicit'],
		['повреждённый каталог', { Catalog: 'Delete' }, 'invalid'],
		['конфликт при пропуске', {}, 'conflict'],
		['конфликт при пустом списке', { Language: [] }, 'conflict'],
	] as const) {
		test('#153: Language в каталоге прав — ' + variant, async () => {
			const e = await environment();
			try {
				const catalog = JSON.parse(await fs.readFile(fixturePath('codeStyle', 'role-rights-catalog.json'), 'utf8'));
				const language = 'Language.Goods', second = 'Language.Қазақша', other = 'LanguageExtra.Goods';
				const allowed = right(fullName, 'Delete');
				const denied = { ...right('lAnGuAgE.GOODS'), value: false, restricted: true };
				const { read, state } = await rightsSource(e, {
					Ordinary: [allowed, right(other), right('Language.Missing')],
					Restricted: [denied, allowed],
				});
				state.names = [language, second, fullName, other];
				Object.assign(catalog.rightsByKind, overrides);
				state.catalog = catalog;
				if (expected === 'explicit') {
					const result = roleRightsResult(await read('Restricted'), () => {});
					assert.equal(result.status, 'ready');
					const row = result.effectiveRight(language, 'Read');
					assert.deepEqual(result.rightsByKind.Language, ['Read']);
					assert.deepEqual([row?.origin, row?.value, row?.restricted], ['explicit', false, true]);
					return;
				}
				const ordinary = await read('Ordinary');
				if (expected === 'invalid') {
					const result = roleRightsResult(ordinary, () => {});
					assert.equal(result.status, 'ready');
					assert.equal(result.complete, false);
					assert.equal(result.incomplete?.key, 'role-rights-source-unverified');
					assert.equal(result.rightsByKind.Language, undefined);
					assert.equal(result.effectiveRight(language, 'Read')?.value, 'unknown');
					return;
				}
				assert.equal(ordinary.complete, true);
				assert.deepEqual(ordinary.rightsByKind.Language, []);
				assert.deepEqual(ordinary.records, [allowed, right(other)]);
				if (expected === 'empty') {
					assert.deepEqual(ordinary.objects.map(o => o.fullName), [fullName, 'Configuration.Test', language, second, other]);
					const selected = selectRoleRights(ordinary, ['Delete']);
					assert.equal(selected.status, 'ready');
					assert.deepEqual(selected.objects.map(o => o.fullName), [fullName, other]);
					assert.deepEqual(selected.records, [allowed]);
					const result = roleRightsResult(ordinary, () => {});
					assert.equal(result.status, 'ready');
					for (const options of [undefined, { includeDenied: false }]) {
						const rows = [...result.effectiveRights('Delete', options)];
						assert.deepEqual(rows.map(r => [r.fullName, r.value, r.origin]),
							[[fullName, true, 'explicit'], [other, 'unknown', 'unknown']]);
					}
					for (const name of [language, second]) { assert.equal(result.effectiveRight(name, 'Delete'), undefined); }
					return;
				}
				const before = JSON.stringify(ordinary);
				const conflict = await read('Restricted');
				assert.equal(JSON.stringify(ordinary), before);
				assert.deepEqual(conflict.records, [denied, allowed]);
				assert.equal(conflict.complete, true);
				assert.ok(!Object.hasOwn(conflict.rightsByKind, 'Language'));
				const result = roleRightsResult(conflict, () => {});
				assert.equal(result.status, 'ready');
				assert.equal(result.effectiveRight(language, 'Read')?.value, 'unknown');
				const filtered = roleRightsResult(selectRoleRights(conflict, ['Delete']), () => {});
				assert.equal(filtered.status, 'ready');
				assert.deepEqual(filtered.records, [allowed]);
				assert.deepEqual([...filtered.effectiveRights('Delete')].map(r => [r.fullName, r.value]),
					[[fullName, true], [language, 'unknown'], [second, 'unknown'], [other, 'unknown']]);
			} finally { await e.cleanup(); }
		});
	}

	test('#74: две роли проверяют права по одной карте владельцев конфигурации', async () => {
		const e = await environment();
		try {
			const root = right('Configuration.Test', 'Administration');
			const nested = right('document.SALE.Attribute.Note');
			const other = right('CATALOG.goods', 'Delete');
			const { read, maps, searches } = await rightsSource(e, { Manager: [nested, right('Catalog.Missing'), root], Accountant: [other] });
			const manager = await read('Manager');
			assert.deepEqual(manager.records, [nested, root]);
			assert.deepEqual(searches, [['document.sale.attribute.note', 'document.sale', 'catalog.missing', 'catalog.missing', 'configuration.test']]);
			const accountant = await read('Accountant');
			assert.equal(manager.rightsByKind, accountant.rightsByKind);
			assert.deepEqual(accountant.records, [other]);
			assert.equal(maps.length, 1);
			assert.equal(searches[0].at(-1), 'catalog.goods');
			for (const role of [manager, accountant]) {
				assert.deepEqual(role.objects.map(o => o.fullName), ['Catalog.Goods', 'Configuration.Test', 'Document.Sale']);
				assert.equal(role.complete, true);
				assert.equal(role.incomplete, undefined);
			}
		} finally { await e.cleanup(); }
	});

	test('#74: смена ревизии заменяет карту, неполный состав не переиспользуется', async () => {
		const e = await environment();
		try {
			const old = right('Catalog.Goods');
			const added = right('Catalog.New');
			const { read, maps, state } = await rightsSource(e, { Manager: [old, added] });
			assert.deepEqual((await read('Manager')).records, [old]);
			state.revision++;
			state.names = ['Catalog.New'];
			assert.deepEqual((await read('Manager')).records, [added]);
			assert.notEqual(maps[0], maps[1]);
			state.revision++;
			state.objectsComplete = false;
			for (let i = 0; i < 2; i++) {
				const partial = await read('Manager');
				assert.deepEqual(partial.records, [added]);
				assert.equal(partial.complete, false);
				assert.equal(partial.incomplete?.key, 'role-rights-source-unverified');
			}
			assert.equal(maps.length, 4);
			assert.notEqual(maps[2], maps[3]);
		} finally { await e.cleanup(); }
	});

	test('#74: объекты основной конфигурации добавляются отдельно для каждой роли расширения', async () => {
		const e = await environment();
		try {
			const roles = { Manager: [right('Catalog.A')], Accountant: [right('Document.B')] };
			const { read, maps } = await rightsSource(e, roles, true);
			const manager = await read('Manager');
			const accountant = await read('Accountant');
			assert.deepEqual(maps, [undefined]);
			assert.deepEqual(manager.records, roles.Manager);
			assert.deepEqual(accountant.records, roles.Accountant);
			assert.deepEqual(manager.objects.map(o => o.fullName), ['Catalog.A', 'Catalog.Goods', 'Document.Sale']);
			assert.deepEqual(accountant.objects.map(o => o.fullName), ['Catalog.Goods', 'Document.B', 'Document.Sale']);
			for (const role of [manager, accountant]) {
				assert.equal(role.complete, true);
				assert.equal(role.incomplete, undefined);
				assert.deepEqual(role.extension, { nativeDefaultRole: true, adopted: [] });
			}
		} finally { await e.cleanup(); }
	});

	test('#71: явные права читаются один раз без обращения к XML роли', async () => {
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
			}, () => 0, createConfigurationCache());
			const metadata = new TargetMetadata(target, (id, request) => {
				assert.equal(request.kind, 'readRoleRights');
				requests.push(request.selection?.names);
				return sources.request(request, token, token, id);
			}).forRule('test', new Set(), used, () => {}, promise => promise);
			const calls = sourceCalls();
			const full = metadata.roleRights('Role.Test');
			const narrow = metadata.roleRights('Role.Test', { names: ['Delete'] });
			assert.deepEqual(requests, [undefined, ['delete']]);
			const [all, selected] = await Promise.all([full, narrow]).finally(calls.restore);
			assert.equal(calls.stat(target.metadata.objectFile), 0);
			assert.equal(calls.stat(vscode.Uri.parse(rightsUri).fsPath), 1);
			assert.ok(all.status === 'ready' && selected.status === 'ready');
			assert.deepEqual(all.records, data.records);
			assert.deepEqual(selected.records, []);
			const projection = await metadata.roleRights('Role.Test', { names: ['InteractiveDelete'] });
			assert.equal(projection.status, 'ready');
			assert.deepEqual(projection.selectedRights, ['interactivedelete']);
			assert.deepEqual(projection.records, data.records);
			assert.equal(requests.length, 2);
			assert.equal(reads, 1);
			assert.deepEqual(used, new Set([canonicalFileUri(rightsUri)]));
		} finally { await e.cleanup(); }
	});

	test('#53: полный и выборочный снимки прав в обоих порядках, локальный стенд и Worker', async function () {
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
				const definition = rule(id, { sourceKinds: ['metadata'] });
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
					const run = (worker: boolean) => callbackEngine().checkTarget(e.project, target, provider, definitions,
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

	test('#78: перечисление и точечное чтение сохраняют строки 382fa95b и последнюю выданную коллизию', () => {
		const start = { line: 0, character: 0 };
		const location = { uri: data.rightsUri, range: { start, end: start } };
		const snapshot = { ...data, objects: [data.objects[0]], records: [], rightsByKind: { Catalog: ['Read'], Role: [] } };
		const row = { ...data.objects[0], location, key: 'catalog.goods:read' };
		const fallback = { ...row, value: false, origin: 'default' };
		const records = [{ ...data.records[0], name: 'read' }];
		const unknown = { value: 'unknown', origin: 'unknown', reason: 'Неизвестна применимость права к виду объекта.' };
		const extension = { nativeDefaultRole: true, adopted: [fullName] };
		const incomplete = { key: 'role-rights-source-unverified', reason: 'Нет доказательства полноты ответа.' };
		const upper = { kind: 'Catalog', name: 'AΣ', fullName: 'Catalog.AΣ', displayName: 'Справочник.AΣ' };
		const lower = { kind: 'Catalog', name: 'Aσ', fullName: 'Catalog.Aσ', displayName: 'Справочник.Aσ' };
		const first = { ...upper, location, key: 'catalog.aσ:read', value: false, origin: 'default' };
		const last = { ...first, ...lower };
		function verify(input: Parameters<typeof roleRightsResult>[0], expected: unknown[], name = fullName) {
			const result = roleRightsResult(input, () => {});
			assert.equal(result.status, 'ready');
			const rows = [...result.effectiveRights('Read')];
			assert.deepEqual(rows, expected);
			assert.deepEqual([...result.effectiveRights('Read', undefined)], rows);
			assert.deepEqual([...result.effectiveRights('Read', { includeDenied: true })], rows);
			assert.deepEqual([...result.effectiveRights('Read', { includeDenied: false })], rows.filter(row => row.value !== false));
			assert.deepEqual(result.effectiveRight(name, 'rEad'), expected.at(-1));
		}
		verify(snapshot, [fallback]);
		verify({ ...snapshot, records }, [{ ...row, value: true, origin: 'explicit', restricted: true }]);
		verify({ ...snapshot, records: [...records, { ...records[0], value: false, restricted: false }] },
			[{ ...row, value: false, origin: 'explicit', restricted: false }]);
		verify({ ...snapshot, setForNewObjects: true }, [{ ...row, value: true, origin: 'default' }]);
		verify({ ...snapshot, setForNewObjects: undefined }, [
			{ ...row, value: 'unknown', origin: 'unknown', reason: 'Не подтверждено наследование права в расширении.' },
		]);
		verify({ ...snapshot, records, rightsByKind: {} }, [{ ...row, ...unknown }]);
		verify({ ...snapshot, rightsByKind: { Catalog: [] } }, []);
		verify({ ...snapshot, extension, setForNewObjects: true }, [fallback]);
		verify({ ...snapshot, extension: { ...extension, adopted: [] } }, [
			{ ...row, value: 'unknown', origin: 'unknown', reason: 'Не подтверждено наследование права в расширении.' },
		]);
		verify({ ...snapshot, extension: { ...extension, nativeDefaultRole: false } }, [
			{ ...row, value: 'unknown', origin: 'unknown', reason: 'Не подтверждено наследование права в расширении.' },
		]);
		verify(selectRoleRights({ ...snapshot, incomplete, complete: false }, ['Read']), [
			{ ...row, value: 'unknown', origin: 'unknown', code: incomplete.key, reason: incomplete.reason },
		]);
		verify({ ...snapshot, objects: [upper] }, [first], lower.fullName);
		verify({ ...snapshot, objects: [upper], records: [{ ...records[0], fullName: lower.fullName }] },
			[{ ...first, value: true, origin: 'explicit', restricted: true }], lower.fullName);
		verify({ ...snapshot, objects: [upper, lower] }, [first, last], upper.fullName);
		verify({ ...snapshot, objects: [upper, { ...lower, kind: 'Role' }] }, [first], lower.fullName);
		verify({ ...snapshot, objects: [upper, { ...lower, kind: 'Other' }] }, [
			first, { ...lower, kind: 'Other', location, key: 'catalog.aσ:read', ...unknown },
		], lower.fullName);
		const skipped = { status: 'skipped', reason: 'Нет прав роли.' } as const;
		assert.equal(roleRightsResult(skipped, () => assert.fail('Пропуск не требует обхода прав')), skipped);
	});

	test('#93: подтверждённый запрет отсекается до сборки строки, обход остаётся отменяемым', () => {
		let keys = 0, rows = 0, checksUntilCancel = Infinity;
		const objects = Array.from({ length: 32 }, (_, i) => ({
			kind: 'Catalog', name: String(i),
			get fullName() { keys++; return 'Catalog.' + i; },
			get displayName() { rows++; return String(i); },
		}));
		const snapshot = { ...data, records: [], selectedRights: ['read'], rightsByKind: { Catalog: ['Read'] }, objects };
		const read = (input: RoleRightsData) => {
			const result = roleRightsResult(input, () => { if (--checksUntilCancel === 0) { throw Error('Отмена'); } });
			assert.equal(result.status, 'ready');
			return result;
		};
		const options = { includeDenied: false };
		const result = read(snapshot);
		assert.throws(() => [...result.effectiveRights('Post', options)], /не было запрошено/u);
		assert.deepEqual([...result.effectiveRights('Read', options)], []);
		assert.deepEqual([keys, rows], [0, 0]);
		const explicit = read({ ...snapshot, records: [{ fullName: 'Catalog.0', name: 'Read', value: false, restricted: false }] });
		assert.deepEqual([...explicit.effectiveRights('Read', options)], []);
		assert.equal(rows, 0);
		keys = 0;
		const ordinary = [...result.effectiveRights('Read')];
		assert.equal(ordinary.length, objects.length);
		assert.deepEqual([ordinary[0].fullName, ordinary[0].displayName, ordinary[0].value], ['Catalog.0', '0', false]);
		assert.ok(keys > 0);
		assert.equal(rows, objects.length);
		checksUntilCancel = 1;
		assert.throws(() => [...result.effectiveRights('Read', options)], /Отмена/u);
	});

	test('#125: индекс разрешений делится на снимке, сохраняя порядок, повтор и неизвестные виды', () => {
		let visits = 0, recordVisits = 0;
		const counted = <T>(items: T[], visit: () => void) => new Proxy(items, {
			get(target, key) {
				if (typeof key === 'string' && /^\d+$/u.test(key)) { visit(); }
				return Reflect.get(target, key);
			},
		});
		const object = (kind: string, name: string) => ({ kind, name, fullName: `${kind}.${name}`, displayName: name });
		const goods = object('Catalog', 'Goods'), other = object('Catalog', 'Other');
		const language = object('Language', 'Русский'), intf = object('Interface', 'Default');
		const objects = [language, goods, ...Array.from({ length: 32 }, (_, i) => object('Catalog', String(i))),
			other, intf, goods];
		const names = ['Read', 'Delete', 'Update'];
		const records = [
			{ fullName: goods.fullName, name: 'Read', value: true, restricted: false },
			{ fullName: goods.fullName.toUpperCase(), name: 'read', value: false, restricted: false },
			{ fullName: goods.fullName, name: 'Delete', value: true, restricted: true },
			{ fullName: other.fullName, name: 'Update', value: true, restricted: false },
		];
		const snapshot: RoleRightsData = { ...data, rightsByKind: { Catalog: names },
			objects: counted(objects, () => { visits++; }), records: counted(records, () => { recordVisits++; }) };
		const indexes = new WeakMap();
		let checksUntilCancel = Infinity;
		const first = roleRightsResult(snapshot, () => { if (--checksUntilCancel === 0) { throw Error('Отмена'); } }, indexes);
		assert.equal(first.status, 'ready');
		checksUntilCancel = 16;
		assert.throws(() => [...first.effectiveRights('Read', { includeDenied: false })], /Отмена/u);
		assert.ok(visits > 0 && visits < objects.length);
		visits = 0;
		const second = roleRightsResult(snapshot, () => {}, indexes);
		assert.equal(second.status, 'ready');
		const reduced = names.map(name => [...second.effectiveRights(name, { includeDenied: false })]);
		assert.deepEqual(reduced.map(rows => rows.map(row => [row.name, row.value])), [
			[[language.name, 'unknown'], [intf.name, 'unknown']],
			[[language.name, 'unknown'], [goods.name, true], [intf.name, 'unknown'], [goods.name, true]],
			[[language.name, 'unknown'], [other.name, true], [intf.name, 'unknown']],
		]);
		const candidates = reduced.reduce((sum, rows) => sum + rows.length, 0);
		assert.deepEqual([visits, recordVisits], [objects.length + candidates, records.length]);
		visits = 0;
		for (const [i, name] of names.entries()) {
			assert.deepEqual(reduced[i], [...second.effectiveRights(name)].filter(row => row.value !== false));
		}
		assert.equal(visits, names.length * objects.length);
	});

	test('#78: один индекс старшей роли на снимок, одна строка на проверку, отмена и отбор', () => {
		let visits = 0, rows = 0, cancelled = false;
		const names = ['Read', 'Delete', 'Update'];
		const objects = Array.from({ length: 32 }, (_, i) => ({
			kind: 'Catalog', name: String(i), fullName: 'Catalog.' + i,
			get displayName() { rows++; return String(i); },
		}));
		const snapshot = { ...data, records: [], selectedRights: names.map(name => name.toLowerCase()),
			rightsByKind: { Catalog: names }, objects: new Proxy(objects, {
				get(target, key) {
					if (typeof key === 'string' && /^\d+$/u.test(key)) { visits++; }
					return Reflect.get(target, key);
				},
			}) };
		const result = roleRightsResult(snapshot, () => { if (cancelled) { throw Error('Отмена'); } });
		assert.equal(result.status, 'ready');
		const error = { message: 'Право Post не было запрошено.' };
		assert.throws(() => [...result.effectiveRights('Post')], error);
		assert.throws(() => result.effectiveRight(fullName, 'Post'), error);
		assert.equal(visits, 0);
		const actual = names.map(name => result.effectiveRight('Catalog.5', name));
		assert.equal(result.effectiveRight(fullName, 'Read'), undefined);
		assert.deepEqual([visits, rows], [objects.length, names.length]);
		visits = rows = 0;
		assert.deepEqual(names.map(name => [...result.effectiveRights(name)][5]), actual);
		assert.deepEqual([visits, rows], [objects.length * names.length, objects.length * names.length]);
		cancelled = true;
		assert.throws(() => result.effectiveRight('Catalog.5', 'Read'), /Отмена/u);
		assert.throws(() => [...result.effectiveRights('Read')], /Отмена/u);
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
				assert.deepEqual([...result.effectiveRights('Delete', { includeDenied: false })], []);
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

	test('Локальный стенд и Worker делят снимок, зависимости, отмену и ошибки двух потребителей', async function () {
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
				const { pairs } = await callbackEngine().checkTarget(e.project, { ...target, name }, provider,
					[interactiveRule, deleteRule], settings, token, () => 7, () => token, createConfigurationCache(), execution(worker));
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
					const result = await callbackEngine().checkTarget(e.project, mode === 'other' ? { ...target, objectType: 'Catalog' } : target,
						provider, rules, Object.fromEntries(rules.map(rule => [rule.id, settings])), token, () => 7,
						id => id === interactiveRule.id ? cancel.token : token, createConfigurationCache(), execution(worker));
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
