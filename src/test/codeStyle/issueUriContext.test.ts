import * as assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import * as path from 'node:path';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import { IssueStore } from '../../features/codeStyle/core/issueStore';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import { fileUri } from '../../features/codeStyle/sources/project/projectSource';
import type { Issue } from '../../features/codeStyle/contracts/diagnostics';
import type { StoreChange } from '../../features/codeStyle/core/types';
import { environment, type Environment } from './helpers';

suite('Code Style: URI-контекст хранилища', () => {
	let e: Environment;
	setup(async () => { e = await environment(); });
	teardown(async () => { await e.cleanup(); });

	test('#53: отсутствие каталога описаний допустимо только при подтверждённом корне', async () => {
		const dir = path.join(e.dir, 'Ext');
		e.project.layout.extensions.push({ dir, name: 'Ext', format: 'designer', isExtension: true });
		const uri = fileUri(path.join(dir, 'DefinedTypes', 'Missing.xml'));
		const verify = async (expected: boolean) => {
			const ticket = { ...await e.ticket(), dependencies: [{ uri, version: null, generation: 0 }] };
			assert.equal(await e.store.commit(ticket, []), expected);
			const [pair] = await e.store.commitTarget([{ ticket, status: 'completed', issues: [] }]);
			assert.equal(pair.applied, expected);
		};
		await fs.mkdir(dir);
		await verify(true);
		await fs.rmdir(dir);
		await verify(false);
	});

	test('#53: оба пути публикации отклоняют отсутствие за границей источника и за ссылкой наружу', async function () {
		const outside = path.join(e.root, 'outside');
		await fs.mkdir(outside);
		const check = async (dir: string) => {
			const uri = fileUri(path.join(dir, 'DefinedTypes/Missing.xml'));
			const ticket = { ...await e.ticket(), dependencies: [{ uri, version: null, generation: 0 }] };
			assert.equal(await e.store.commit(ticket, []), false);
			const [pair] = await e.store.commitTarget([{ ticket, status: 'completed', issues: [] }]);
			assert.equal(pair.applied, false);
		};
		await check(outside);
		const link = path.join(e.dir, 'link');
		try { await fs.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir'); }
		catch (error) {
			if (['EPERM', 'EACCES', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? '')) { this.skip(); }
			throw error;
		}
		await check(link);
	});

	test('042-09-0005: отсутствие зависимости отличается от отказа доступа и появления файла', async () => {
		const file = vscode.Uri.joinPath(vscode.Uri.file(e.dir), 'Missing.xml');
		const ticket = { ...await e.ticket(), dependencies: [{ uri: file.toString(), version: null, generation: 0 }] };
		assert.ok(await e.store.commit(ticket, [e.issue()]));
		const realpath = mock.method(fs, 'realpath', new Proxy(fs.realpath, { apply(method, receiver, args) {
			if (args[0] === file.fsPath) { return Promise.reject(Object.assign(new Error('Access denied'), { code: 'EACCES' })); }
			return Reflect.apply(method, receiver, args);
		} }));
		try {
			assert.equal(await e.store.deactivatePair(ticket), false);
		} finally { realpath.mock.restore(); }
		await e.write('Missing.xml');
		assert.equal(await e.store.commit(ticket, []), false);
		assert.equal(e.store.getIssues().length, 1);
	});

	test('042-09-0005: commit и пропуск по описанию канонизируют каждый URI один раз помимо persistedVersion', async () => {
		const configurationFile = vscode.Uri.joinPath(vscode.Uri.file(e.dir), 'Configuration.xml').fsPath;
		const objectFile = await e.write('CommonModules/Test.xml');
		const uri = fileUri(objectFile), config = fileUri(configurationFile);
		const configurationVersion = await persistedVersion(config), targetVersion = await persistedVersion(uri);
		const target = { ...e.target, uri, sourceKind: 'metadata' as const,
			metadata: { configurationFile, objectFile, configurationVersion, targetVersion } };
		const ticket = e.store.ticket({ ...await e.ticket(), target, sourceVersion: targetVersion,
			dependencies: [{ uri: config, version: configurationVersion, generation: 0 }] });
		const parse = mock.method(vscode.Uri, 'parse');
		const count = (key: string) => parse.mock.calls.filter(call => call.arguments[1] === true && call.arguments[0] === key).length;
		try {
			assert.ok(await e.store.commit(ticket, []));
			assert.deepEqual([count(uri), count(config)], [2, 2]);
			e.store.invalidateUri(config);
			const descriptor = { ...ticket, sequence: 2, dependencies: [], sourceVersion: '' };
			parse.mock.resetCalls();
			assert.ok(await e.store.deactivatePair(descriptor));
			assert.deepEqual([count(uri), count(config)], [2, 2]);
			const pending = e.store.deactivatePair({ ...descriptor, sequence: 3 });
			e.store.removeUri(config);
			assert.equal(await pending, false);
			await e.write('Configuration.xml', '<changed/>');
			assert.equal(await e.store.deactivatePair(descriptor), false);
		} finally { parse.mock.restore(); }
	});

	test('015-05-0013: канонизации зависят от числа URI, а не числа замечаний', async () => {
		const primary = fileUri(await e.write('Основное место.bsl'));
		const related = fileUri(await e.write('Связанное место.bsl'));
		const template = e.issue();
		const location = { ...template.location, uri: primary };
		const relatedLocations = [{ ...location, uri: related }];
		const observed = new Set([primary, related]);
		const parse = mock.method(vscode.Uri, 'parse');
		const canonicalizations = () => parse.mock.calls.filter(call => call.arguments[1] === true && observed.has(call.arguments[0]))
			.map(call => call.arguments[0]);
		try {
			for (const count of [1, 1_000]) {
				const ticket = await e.ticket(count);
				const issues = Array.from({ length: count }, (_, i) => ({ ...template, id: String(i), location, relatedLocations }));
				parse.mock.resetCalls();
				const [result] = await e.store.commitTarget([{ ticket, status: 'completed', issues }]);
				assert.ok(result.applied);
				assert.deepEqual(canonicalizations(), [primary, related]);
				const context = e.store['pairs'].values().next().value!.uris;
				assert.deepEqual([context.keys.size, context.indexed.size, context.presentation.size], [3, 3, 2]);
				parse.mock.resetCalls();
				assert.equal(e.store.getIssues({ uri: primary }).length, count);
				assert.equal(e.store.getPairStates({ uri: related }).length, 1);
				assert.deepEqual(canonicalizations(), [primary, related]);
				parse.mock.resetCalls();
				const query = e.store.query({ uri: primary });
				assert.equal(query.issues.length, count);
				assert.equal(query.pairStates.length, 1);
				assert.deepEqual(canonicalizations(), [primary]);
			}
			parse.mock.resetCalls();
			assert.ok(await e.store.commit(await e.ticket(1_001), []));
			assert.deepEqual(canonicalizations(), []);
			assert.equal(e.store.tracksUri(primary), false);
			assert.equal(e.store.tracksUri(related), false);
			const context = e.store['pairs'].values().next().value!.uris;
			assert.deepEqual([context.keys.size, context.indexed.size, context.presentation.size], [1, 1, 1]);
		} finally { parse.mock.restore(); }
	});

	test('015-08-0012: разные написания, регистр и UNC в индексах и событиях', async () => {
		const uri = fileUri(await e.write('Case Модуль #100%.bsl'));
		const alias = uri.replace('Case', '%43ase');
		const caseVariant = uri.replace('Case', 'case');
		const unc = 'file://Server/Share/Related%20%23%25.bsl';
		const uncAlias = unc.replace('Related', '%52elated');
		const targetKey = canonicalFileUri(e.target.uri), fileKey = canonicalFileUri(uri);
		const template = e.issue();
		const relatedLocations = [unc, e.target.uri].map(uri => ({ ...template.location, uri }));
		const issues = [uri, alias, caseVariant].map((uri, i) => ({ ...template, id: String(i),
			location: { ...template.location, uri }, relatedLocations }));
		const events: StoreChange[] = [];
		e.store.onDidChange(change => events.push(change));
		const ticket = await e.ticket();
		assert.ok(await e.store.commit(ticket, issues));
		const matching = process.platform === 'win32' ? 3 : 2;
		assert.equal(e.store.getIssues({ uri: alias }).length, matching);
		assert.equal(e.store.getIssues({ uri: caseVariant }).length, process.platform === 'win32' ? 3 : 1);
		assert.equal(e.store.getPairStates({ uri: uncAlias }).length, 1);
		assert.deepEqual(e.store.getIssues({ uri: uncAlias }), []);
		assert.equal(e.store.knownSourceVersion(e.target.uri), ticket.sourceVersion);
		assert.equal(e.store.knownSourceVersion(uncAlias), undefined);
		const files = e.store.getIssueTreeFiles({ grouping: 'severity', groupKey: 'warning', ruleId: 'test-a' });
		assert.equal(files.find(file => file.uri === fileKey)?.count, matching);
		assert.equal(files.some(file => file.uri === canonicalFileUri(unc)), false);
		assert.deepEqual(events[0].uris, [...new Set([targetKey, fileKey, canonicalFileUri(caseVariant)])]);
		assert.equal(e.store.invalidateUri(uncAlias).length, 1);
		assert.equal(e.store.getIssueTreeSummary('severity').total, 0);
	});

	test('015-08-0013: замена удаляет старые ключи пары и сохраняет соседние вклады', async () => {
		const oldUri = fileUri(await e.write('Старая локация.bsl'));
		const newUri = fileUri(await e.write('Новая локация.bsl'));
		const oldDependency = fileUri(await e.write('Старая зависимость.bsl'));
		const newDependency = fileUri(await e.write('Новая зависимость.bsl'));
		const withDependency = async (sequence: number, uri: string) => ({ ...await e.ticket(sequence),
			dependencies: [{ uri, version: await persistedVersion(uri), generation: e.store.fileGeneration(uri) }] });
		const located = (id: string, uri: string): Issue => ({ ...e.issue(id), location: { ...e.issue().location, uri } });
		const changes: StoreChange[] = [];
		e.store.onDidChange(change => changes.push(change));
		const first = await withDependency(1, oldDependency);
		assert.ok(await e.store.commit(first, [located('first', oldUri)]));
		assert.ok(await e.store.commit(await e.ticket(1, 'test-b'), [e.issue('neighbor', 'test-b')]));
		const order = [...e.store['pairs'].keys()];
		assert.ok(await e.store.commit(await withDependency(2, newDependency), [located('second', newUri)]));
		assert.deepEqual([...e.store['pairs'].keys()], order);
		assert.deepEqual(changes.at(-1)?.uris, [e.target.uri, oldUri, newUri].map(canonicalFileUri));
		assert.equal(e.store.tracksUri(oldUri), false);
		assert.equal(e.store.tracksUri(oldDependency), false);
		assert.equal(e.store.knownSourceVersion(newDependency), await persistedVersion(newDependency));
		assert.equal(e.store.getIssueTreeSummary('severity').total, 2);
		const exposed = e.store.getIssues({ uri: newUri })[0];
		(exposed.location as { uri: string }).uri = oldUri;
		assert.equal(e.store.getIssues({ uri: newUri })[0].location.uri, newUri);
		assert.ok(e.store.fail(await e.ticket(3), 'error'));
		assert.ok(await e.store.deactivatePair(await e.ticket(4)));
		for (let i = 0; i < 2; i++) {
			assert.equal(e.store.invalidateUri(newDependency).length, 1);
			assert.equal(e.store.getIssueTreeSummary('severity').total, 1);
		}
		e.store.removeRule('test-a', true);
		assert.equal(e.store.tracksUri(newUri), false);
		assert.equal(e.store.tracksUri(newDependency), false);
		assert.deepEqual(e.store.getIssues().map(issue => issue.id), ['neighbor']);
		e.store.setRuleRevisions(e.project.key, { 'test-a': 'r1' });
		assert.ok(e.store.fail(await withDependency(5, newDependency), 'error'));
		assert.deepEqual(e.store.getPairStates({ uri: newDependency }).map(pair => pair.status), ['error']);
		assert.equal(e.store.invalidateUri(newDependency).length, 1);
		e.store.dispose();
		assert.equal(e.store.tracksUri(e.target.uri), false);
	});

	test('ID-042-10-0003: все причины публикации передают канонические URI, включая обновление индикатора', async () => {
		const store = new IssueStore(() => true);
		const events: StoreChange[] = [];
		store.onDidChange(event => events.push(event));
		try {
			const { key } = e.project;
			store.setRuleRevisions(key, { 'test-a': 'r1', 'test-b': 'r1' });
			const uri = fileUri(await e.write('Roles/Test.xml', '<Role/>')).replace('Test.xml', '%54est.xml');
			const target = { ...e.target, sourceKind: 'metadata' as const, uri };
			const ticket = store.ticket({ ...await e.ticket(), target, sourceVersion: await persistedVersion(uri) });
			const unc = 'file://Server/Share/%52elated%20File.xml';
			const issue = { ...e.issue(), sourceKind: target.sourceKind, location: { ...e.issue().location, uri: unc } };
			assert.ok(await store.commit(ticket, [issue]));
			store.setRuleRevisions(key, { 'test-b': 'r2' });
			store.removeProject(key);
			const files = [target.uri, unc].map(canonicalFileUri);
			assert.deepEqual(events.map(({ reason, uris }) => [reason, uris]), [
				['commit', files], ['settings', [files[0]]], ['invalidate', files], ['remove', files],
			]);
			assert.deepEqual(events[1].issueBuckets, []);
		} finally { store.dispose(); }
	});
});
