import * as assert from 'node:assert';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { CodeStyleProblemsPublisher } from '../../features/codeStyle/presentation/problemsPublisher';
import { withFacts, environment, type Environment } from './helpers';
suite('Code Style: Problems', () => {
	let e: Environment;
	let publisher: CodeStyleProblemsPublisher;
	setup(async () => { e = await environment(); publisher = new CodeStyleProblemsPublisher(e.store); });
	teardown(async () => { publisher.dispose(); await e.cleanup(); });
	const diagnostics = () => vscode.languages.getDiagnostics(vscode.Uri.parse(e.target.uri)).filter(d => d.source === '1C Code Style');
	test('0059: Преобразование Issue в Diagnostic', async () => {
		const issue = { ...e.issue(), relatedLocations: [e.issue().location] };
		await e.store.commit(await e.ticket(), [issue]);
		const found = diagnostics();
		assert.strictEqual(found.length, 1);
		assert.strictEqual(found[0].source, '1C Code Style');
		assert.strictEqual(found[0].code, 'test-a');
		assert.strictEqual(found[0].severity, vscode.DiagnosticSeverity.Warning);
		assert.ok(found[0].range.isEqual(new vscode.Range(0, 0, 0, 2)));
		assert.strictEqual(found[0].relatedInformation?.[0].location.uri.toString(), e.target.uri);
		e.store.fail(await e.ticket(2, 'test-b'), 'error', { code: 'runtime', message: 'Тестовые данные' });
		assert.strictEqual(diagnostics().length, 1);
		e.store.fail(await e.ticket(3), 'error', { code: 'runtime', message: 'Ошибка чтения' });
		assert.strictEqual(diagnostics().length, 0);
		assert.strictEqual(e.store.getIssues({ status: 'all' }).length, 1);
	});
	test('0060: Объединение результатов и очистка stale', async () => {
		await e.store.commit(await e.ticket(), [e.issue()]);
		await e.store.commit(await e.ticket(2, 'test-b'), [e.issue('neighbor', 'test-b')]);
		assert.strictEqual(diagnostics().length, 2);
		await e.store.commit(await e.ticket(3), []);
		assert.deepStrictEqual(diagnostics().map(d => d.code), ['test-b']);
		e.store.invalidateUri(e.target.uri);
		assert.deepStrictEqual(diagnostics(), []);
	});
	test('066 K3/R3: на общем URI публикуются только изменённые диагностики', async () => {
		const { store } = e;
		const collection = publisher['collection'];
		const base = await e.ticket();
		const shared = e.issue('A'), other = e.issue('B', 'test-b');
		const second = { ...shared, id: 'second', location: { ...shared.location,
			uri: vscode.Uri.file(await e.write('Other.bsl')).toString() } };
		const neighbors = Array.from({ length: 100 }, (_, i) => e.issue('B' + i, 'test-b'));
		assert.ok(await store.commit(base, [shared, second], ['a']));
		assert.ok(await store.commit(await e.ticket(1, 'test-b'), neighbors));
		const set = mock.method(collection, 'set'), get = mock.method(collection, 'get');
		const read = mock.method(store, 'getIssues');
		const build = mock.method(publisher as unknown as { diagnostic: () => vscode.Diagnostic }, 'diagnostic');
		const events: number[] = [];
		store.onDidChange(change => events.push(change.issueBuckets.length));
		try {
			const changed = withFacts({ ...base, target: { ...base.target, name: 'Second' } });
			assert.ok(await store.commit(withFacts({ ...base, sequence: 2 }), [shared, second], ['a']));
			assert.deepStrictEqual(events, []);
			assert.ok(await store.commit(withFacts({ ...base, sequence: 3 }), [shared, second], ['b']));
			assert.deepStrictEqual(events, [0]);
			assert.ok(await store.commit(withFacts({ ...changed, sequence: 4 }), [shared, second], ['b']));
			for (const spy of [get, set, read, build]) { assert.strictEqual(spy.mock.callCount(), 0); }
			const related = { ...shared, relatedLocations: [second.location] };
			assert.ok(await store.commit(withFacts({ ...changed, sequence: 5 }), [related, second], ['b']));
			assert.strictEqual(set.mock.callCount(), 1);
			assert.strictEqual(build.mock.callCount(), 101);
			assert.strictEqual(diagnostics().find(item => item.message === 'A')?.relatedInformation?.[0].location.uri.toString(), second.location.uri);
			assert.ok(await store.commit(await e.ticket(2, 'test-b'), [other]));
			assert.deepStrictEqual(diagnostics().map(item => item.message).sort(), ['A', 'B']);
			set.mock.resetCalls();
			assert.ok(await store.commit(withFacts({ ...changed, sequence: 6 }), [second], ['b']));
			assert.deepStrictEqual(diagnostics().map(item => item.message), ['B']);
			assert.ok(await store.commit(await e.ticket(3, 'test-b'), []));
			assert.deepStrictEqual(diagnostics(), []);
			assert.ok(await store.commit(await e.ticket(4, 'test-b'), [other]));
			assert.deepStrictEqual(diagnostics().map(item => item.message), ['B']);
			assert.strictEqual(set.mock.callCount(), 3);
		} finally { for (const spy of [get, set, read, build]) { spy.mock.restore(); } }
	});
	for (const separate of [false, true]) {
		test('066 R3: смена ID меняет порядок диагностик одной позиции, разные цели=' + separate, async () => {
			const first = { ...e.issue('a'), message: 'A' }, second = { ...e.issue('b'), message: 'B' };
			const ticket = await e.ticket();
			if (separate) {
				const target = { ...e.target, targetKey: 'other' };
				assert.ok(await e.store.commit(withFacts({ ...ticket, target }), [{ ...second, targetKey: target.targetKey }]));
			}
			const rest = separate ? [] : [second];
			assert.ok(await e.store.commit(ticket, [first, ...rest]));
			assert.deepStrictEqual(diagnostics().map(row => row.message), ['A', 'B']);
			assert.ok(await e.store.commit(await e.ticket(2), [{ ...first, id: 'c' }, ...rest]));
			assert.deepStrictEqual(e.store.getIssues().map(row => row.message), ['B', 'A']);
			assert.deepStrictEqual(diagnostics().map(row => row.message), ['B', 'A']);
		});
	}
	test('0061: Изоляция от syntax-check и dispose', async () => {
		const syntax = vscode.languages.createDiagnosticCollection('1c-syntax-check');
		const uri = vscode.Uri.parse(e.target.uri);
		const diagnostic = new vscode.Diagnostic(new vscode.Range(0, 0, 0, 1), 'Тестовые данные');
		syntax.set(uri, [diagnostic]);
		try {
			await e.store.commit(await e.ticket(), [e.issue()]);
			e.store.setRuleRevisions(e.project.key, { 'test-a': 'r2' });
			assert.deepStrictEqual(diagnostics(), []);
			e.store.setRuleRevisions(e.project.key, { 'test-a': 'r1' });
			await e.store.commit(await e.ticket(2), [e.issue()]);
			e.store.removeUri(e.target.uri);
			assert.deepStrictEqual(diagnostics(), []);
			publisher.dispose();
			await e.store.commit(await e.ticket(3), [e.issue()]);
			assert.deepStrictEqual(diagnostics(), []);
			assert.strictEqual(syntax.get(uri)?.[0].message, 'Тестовые данные');
		}
		finally {
			syntax.dispose();
		}
	});
});
