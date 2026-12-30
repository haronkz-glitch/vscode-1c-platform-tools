import { callbackEngine } from './callbackEngine';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { createConfigurationCache } from '../../features/codeStyle/execution/engine';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import type { RuleRegistry } from '../../features/codeStyle/core/ruleCatalog/ruleRegistry';
import type { ScanPlanner } from '../../features/codeStyle/core/scanPlanner';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import type { MetadataPropertiesReadResult } from '../../features/codeStyle/contracts/metadata';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import type { ScanPair } from '../../features/codeStyle/core/types';
import type { TargetDescriptor } from '../../features/codeStyle/contracts/targets';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { fileUri } from '../../features/codeStyle/sources/project/projectSource';
import type { SourceRegistry } from '../../features/codeStyle/sources/sourceRegistry';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { effective, token, type Environment } from './helpers';
import { metadataRuntime, rightsXml, roleFixture } from './roleRightsFormats';

const info = 'InformationRegister.Stock';
const stock = 'AccumulationRegister.Stock';
const registers = [info, stock, 'InformationRegister.Free'];
const relation = 'documentPostingRegisters';

async function checkExtension(e: Environment, provider: MetadataSourceProvider, role: TargetDescriptor) {
	const dir = path.join(e.root, 'extension');
	const project = { ...e.project, layout: { ...e.project.layout, extensions: [{ dir, name: 'Ext', format: 'designer' as const, isExtension: true }] } };
	const adopted = (kind: string, name: string, children = '') =>
		`<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.21"><${kind} uuid="00000000-0000-4000-8000-000000000010">` +
		`<Properties><Name>${name}</Name><ObjectBelonging>Adopted</ObjectBelonging></Properties>` +
		`<ChildObjects>${children}</ChildObjects></${kind}></MetaDataObject>`;
	await fs.mkdir(path.join(dir, 'Documents'), { recursive: true });
	await fs.writeFile(path.join(dir, 'Configuration.xml'), adopted('Configuration', 'Ext', '<Document>Sale</Document>'));
	await fs.writeFile(path.join(dir, 'Documents/Sale.xml'), adopted('Document', 'Sale'));
	const links = await provider.readMetadataRelations(project, role, info, relation, 'incoming', persistedVersion, token);
	assert.ok(links.status === 'ready' && links.complete);
	assert.deepEqual(links.objects.map(object => object.name), ['Sale']);
	const sale = await provider.readMetadataProperties(project, role, 'Document.Sale', persistedVersion, token);
	assert.ok(sale.status === 'ready' && sale.complete && sale.properties?.document?.postInPrivilegedMode);
	const local = await provider.listMetadata(project, role, 'Document', persistedVersion, token);
	assert.ok(local.status === 'ready' && local.complete);
	assert.ok(local.objects.some(object => object.name === 'Sale'));
	assert.ok(local.objects.every(object => object.sourceKey === role.sourceKey));
	const register = await provider.readMetadataProperties(project, role, info, persistedVersion, token);
	assert.ok(register.status === 'ready');
	const localLinks = await provider.readMetadataRelations(project, role, { ...register.object, view: 'local' },
		relation, 'incoming', persistedVersion, token);
	assert.ok(localLinks.status === 'ready' && localLinks.complete);
	assert.deepEqual(localLinks.objects.map(object => [object.name, object.view]), [['Sale', 'local']]);
	const localSale = await provider.readMetadataProperties(project, role, localLinks.objects[0], persistedVersion, token);
	assert.ok(localSale.status === 'ready' && localSale.provenance?.scope === 'local');
	assert.deepEqual(localSale.provenance.sources.map(source => source.sourceKey), [role.sourceKey]);
	const effective = await provider.resolveMetadataType(project, role, { types: ['cfg:DocumentRef.Sale', 'xs:string'] },
		persistedVersion, token);
	assert.ok(effective.status === 'ready' && effective.complete);
	assert.ok(effective.type.alternatives.some(type => type.name === 'xs:string'));
	assert.ok(effective.type.alternatives.some(type => type.name === 'cfg:DocumentRef.Sale' && type.object?.sourceKey === role.sourceKey));
}

export async function metadataFixture(e: Environment, format: 'designer' | 'edt') {
	const designer = format === 'designer';
	const entries = [...registers, 'Document.Sale', 'Document.Other'].map(name => name.split('.'));
	const { object, file, configure } = await roleFixture(e, format, entries);
	const field = (key: string, value: string | boolean) => {
		const name = designer ? key : key[0].toLowerCase() + key.slice(1);
		return '<' + name + '>' + value + '</' + name + '>';
	};
	const writeMode = (mode: string) => object('InformationRegister', 'Stock', 5, '', field('WriteMode', mode));
	await writeMode('RecorderSubordinate');
	await object('AccumulationRegister', 'Stock', 6);
	await object('InformationRegister', 'Free', 7, '', field('WriteMode', 'Independent'));
	const document = (name: string, records: string[], post = true, unpost = true, posting = 'Allow') => {
		const movements = designer ? field('RegisterRecords', records.map(register =>
			'<xr:Item xsi:type="xr:MDObjectRef">' + register + '</xr:Item>').join('')) :
			records.map(register => field('RegisterRecords', register)).join('');
		return object('Document', name, name === 'Sale' ? 8 : name === 'Other' ? 9 : 10, '', field('Posting', posting) + movements +
			field('PostInPrivilegedMode', post) + field('UnpostInPrivilegedMode', unpost) +
			field('DefaultChoiceForm','Document.'+name+'.Form.Choose')+field('DefaultListForm','')+field('AuxiliaryListForm','')+field('AuxiliaryChoiceForm',''));
	};
	const sale = await document('Sale', [info, stock]);
	const other = await document('Other', [], false);
	const xml = rightsXml(false, {
		'Catalog.Goods': { Delete: true },
		...Object.fromEntries(registers.map(name => [name, { Read: true, View: true, Update: true, Edit: true }])),
	});
	await fs.writeFile(file, xml);
	await e.write(designer ? 'Roles/Other/Ext/Rights.xml' : 'src/Roles/Other/Rights.rights', xml);
	return { sale, other, document, writeMode, configure, entries, object, file };
}

export async function checkMetadataObjects(e: Environment, format: 'designer' | 'edt', jar: string,
	rules: RuleRegistry, sources: SourceRegistry, planner: ScanPlanner) {
	const { root, project, store } = e;
	const { sale, other, document, writeMode, configure, entries } = await metadataFixture(e, format);
	const base = fixturePath('..', '..', '..');
	const paths = [path.join(base, 'user-rules/right-subordinate-register-update.js'), fixturePath('codeStyle', 'metadata-consumer.cjs')];
	const scripts = paths.map(file => createRequire(__filename)(file) as RuleDefinition);
	const [script, consumer] = scripts;
	rules.addUserRules(scripts);
	const provider = new MetadataSourceProvider(createMockExtensionContext(root, root), key => store.inventoryRevision(key));
	sources.register(provider);
	const reads = mock.method(provider, 'read');
	const documentReads = () => reads.mock.calls.filter(call => call.arguments[1].objectType === 'Document').map(call => call.arguments[1].name);
	const pool = new WorkerPool(path.join(base, 'out/codeStyle/worker.js'), 1);
	const config = metadataRuntime(root, jar);
	let sequence = 0;
	const scan = async (pairs?: readonly ScanPair[], cause?: string) => {
		const result = await planner.scan({ projectRoot: root, ruleIds: scripts.map(rule => rule.id),
			...pairs ? { mode: 'partial', pairs } : { mode: 'full' } }, 'registers-' + ++sequence, sequence, token);
		assert.ok(result.complete === !cause && !result.errors.length, JSON.stringify(result));
		assert.deepEqual(result.pairs.flatMap(pair => pair.unchecked?.map(item => item.code) ?? []), cause ? [cause, cause] : []);
		return store.getIssues({ ruleId: script.id }).map(issue => [issue.targetKey, issue.anchor, issue.id]).sort();
	};
	try {
		const inventory = await provider.enumerate(project, {}, token);
		assert.ok(inventory.complete, JSON.stringify(inventory.errors));
		const role = inventory.targets.find(target => target.objectType === 'Role' && target.name === 'Test');
		const catalog = inventory.targets.find(target => target.objectType === 'Catalog');
		assert.ok(role && catalog, JSON.stringify(inventory.targets));
		const engine = callbackEngine();
		const disabled = await engine.checkTarget(project, role, provider, [script], { [script.id]: { ...effective, enabled: false } }, token, () => 0);
		assert.deepEqual(disabled.pairs, []);
		assert.equal(reads.mock.callCount(), 0);
		const goods = await provider.readMetadataProperties(project, catalog, 'Catalog.Goods', persistedVersion, token);
		assert.ok(goods.status === 'ready' && goods.complete && goods.properties?.internalName === 'Goods');
		assert.deepEqual(documentReads(), []);
		const empty = await provider.readMetadataRelations(project, catalog, 'InformationRegister.Free', relation, 'incoming', persistedVersion, token);
		assert.ok(empty.status === 'ready' && empty.complete && !empty.objects.length);
		const missing = await provider.readMetadataProperties(project, role, { ...goods.object, sourceKey: 'foreign' }, persistedVersion, token);
		assert.equal(missing.status, 'skipped');
		const otherDocument = await provider.readMetadataProperties(project, role, 'Document.Other', persistedVersion, token);
		assert.ok(otherDocument.status === 'ready' && otherDocument.properties?.document?.postInPrivilegedMode === false);
		const saleProperties = await provider.readMetadataProperties(project, catalog, 'Document.Sale', persistedVersion, token);
		assert.ok(saleProperties.status === 'ready');
		const dto = saleProperties.properties?.document;
		assert.deepEqual([dto?.posting, dto?.postInPrivilegedMode, dto?.unpostInPrivilegedMode], ['ALLOW', true, true]);
		const assigned=await provider.readMetadataProperties(project,catalog,saleProperties.object,persistedVersion,token,
			{select:['document.defaultChoiceForm','document.defaultListForm','document.auxiliaryListForm','document.auxiliaryChoiceForm']});
		assert.ok(assigned.status==='ready' && assigned.complete);
		assert.deepEqual(assigned.properties?.document,{defaultChoiceForm:'Document.Sale.Form.Choose',defaultListForm:'',auxiliaryListForm:'',auxiliaryChoiceForm:''});

		for (const [register, mode] of [[info, 'RECORDER_SUBORDINATE'], ['InformationRegister.Free', 'INDEPENDENT']]) {
			const result: MetadataPropertiesReadResult = await provider.readMetadataProperties(project, role, register, persistedVersion, token);
			assert.ok(result.status === 'ready' && result.properties?.register?.writeMode === mode);
		}
		const initial = await scan();
		assert.deepEqual(documentReads().sort(), ['Other', 'Sale']);
		assert.equal(initial.length, 8, JSON.stringify(initial));
		const bindings = new Map(scripts.map(({ id }, index) => [id, {
			id, kind: 'module' as const, definitionRevision: 1, path: paths[index], fingerprint: fingerprint(paths[index]),
		}]));
		await pool.start();
		for (const [index, target] of [role, catalog].entries()) {
			const rule = scripts[index];
			const options = Object.fromEntries(Object.entries(rule.options!).map(([key, option]) => [key, option.default]));
			const run = (worker: boolean) => engine.checkTarget(project, target, provider, [rule], { [rule.id]: { ...effective, options } },
				token, () => 0, () => token, createConfigurationCache(), worker ? { runId: 'test-' + ++sequence, pool, bindings,
					dispatch: <T>(_token: vscode.CancellationToken, start: () => Promise<T>) => start() } : undefined);
			const host = await run(false);
			assert.deepEqual(await run(true), host);
			const [pair] = host.pairs;
			assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
			for (const file of [sale, other]) {
				assert.ok(pair.dependencies.some(dep => dep.uri === canonicalFileUri(fileUri(file))), file);
			}
		}
		assert.equal(documentReads().length, 2);
		const roles = inventory.targets.filter(target => target.objectType === 'Role').map(target => target.targetKey).sort();
		const changed = async (file: string, count: number, cause?: string) => {
			const pairs = store.invalidateUri(fileUri(file));
			assert.deepEqual(pairs.filter(pair => pair.ruleId === script.id && roles.includes(pair.targetKey))
				.map(pair => pair.targetKey).sort(), roles);
			if (file === sale || file === other) {
				assert.ok(pairs.some(pair => pair.ruleId === consumer.id && pair.targetKey === catalog.targetKey));
			}
			const partial = await scan(pairs, cause);
			assert.equal(partial.length, count, JSON.stringify(partial));
			assert.deepEqual(await scan(undefined, cause), partial);
		};
		await changed(await document('Other', [info], false), 4);
		store.bumpInventory(project.key);
		const incoming = await provider.readMetadataRelations(project, role, info, relation, 'incoming', persistedVersion, token);
		assert.ok(incoming.status === 'ready' && incoming.complete);
		assert.deepEqual(incoming.objects.map(item => item.name), ['Other', 'Sale']);
		await changed(await document('Other', [], false), 8);
		const before = documentReads().length;
		store.bumpInventory(project.key);
		await changed(await document('Sale', [info, stock], false), 0);
		assert.deepEqual(documentReads().slice(before), ['Sale']);
		await changed(await document('Sale', [info, stock], true, false), 0);
		await changed(await document('Sale', [info, stock], true, true, 'Deny'), 0, 'recorder-posting');
		await changed(await document('Sale', [stock]), 4, 'register-recorders');
		await changed(await document('Sale', [stock, info]), 8);
		await changed(await writeMode('Independent'), 4);
		await changed(await writeMode('RecorderSubordinate'), 8);
		const extra = await document('Extra', [stock], false);
		entries.push(['Document', 'Extra']);
		store.bumpInventory(project.key);
		await changed(await configure(), 4);
		await fs.unlink(extra);
		store.removeUri(fileUri(extra));
		entries.pop();
		store.bumpInventory(project.key);
		await changed(await configure(), 8);
		const cancelled = new vscode.CancellationTokenSource();
		cancelled.cancel();
		try {
			await assert.rejects(provider.readMetadataProperties(project, catalog, info, persistedVersion, cancelled.token), /отменена/u);
			await assert.rejects(provider.readMetadataRelations(project, role, stock, relation, 'incoming', persistedVersion, cancelled.token), /отменена/u);
		} finally { cancelled.dispose(); }
		const original = await fs.readFile(sale);
		await fs.writeFile(sale, '<invalid>');
		store.bumpInventory(project.key);
		await assert.rejects(provider.readMetadataRelations(project, role, stock, relation, 'incoming', persistedVersion, token));
		await fs.writeFile(sale, original);
		if (format === 'designer') { await checkExtension(e, provider, role); }
	} finally {
		config.mock.restore();
		await pool.dispose();
		await stopMdSparrowResidents();
	}
}
