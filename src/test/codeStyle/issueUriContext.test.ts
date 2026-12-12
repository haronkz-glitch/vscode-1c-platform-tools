import * as assert from 'node:assert/strict';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import { fileUri } from '../../features/codeStyle/sources/projectSource';
import type { Issue, StoreChange } from '../../features/codeStyle/core/types';
import { environment, type Environment } from './helpers';

suite('Code Style: URI-контекст хранилища', () => {
	let e: Environment;
	setup(async () => { e = await environment(); });
	teardown(async () => { await e.cleanup(); });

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
});
