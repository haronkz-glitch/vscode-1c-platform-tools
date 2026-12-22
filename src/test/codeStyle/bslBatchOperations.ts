import * as assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs/promises';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import type { CodeStyleService } from '../../features/codeStyle/service';
import { fileFingerprint } from '../../features/codeStyle/sources/bsl/bslSource';
import { deferred, rule, within } from './helpers';

/** Deliver this write to the same deduplicating handler used by the native watcher. */
export async function saveAndObserveBsl(service: CodeStyleService, file: vscode.Uri, contents: string, create = false): Promise<void> {
	await fs.writeFile(file.fsPath, contents, { flag: create ? 'wx' : 'w' });
	await observeBsl(service, file, create);
}

export async function observeBsl(service: CodeStyleService, file: vscode.Uri, create = false): Promise<void> {
	const saved = await fileFingerprint(file.fsPath);
	const observed = deferred<void>(), uri = canonicalFileUri(file.toString());
	const events = service['events'];
	const check = () => {
		if (events['versions'].get(uri)?.version === saved) { observed.resolve(); }
	};
	const sub = service.onDidChangeIssues(check);
	let timer: NodeJS.Timeout | undefined;
	try {
		await events['changedFile'](file, create);
		check();
		await Promise.race([observed.promise, new Promise<void>((_, reject) => {
			timer = setTimeout(() => reject(new Error('Не получена сохранённая версия ' + file.fsPath)), 1500);
		})]);
		if (create) { assert.ok(events['existence'].get(uri)); }
	} finally { clearTimeout(timer); sub.dispose(); }
}

/** Exercise the restored script and two other rules through the workspace service. */
export async function verifyBslBatchOperations(service: CodeStyleService, root: string, file: vscode.Uri) {
	const publisher = service['publisher'];
	assert.ok(publisher, 'Проверка пакетной публикации требует включённых Problems.');
	const scriptId = 'block-blank-lines';
	const uri = canonicalFileUri(file.toString());
	const diagnostics = () => vscode.languages.getDiagnostics(file).filter(diagnostic => diagnostic.code === scriptId);
	const source = Array.from({ length: 100 }, (_, i) =>
		[`Procedure P${i}()`, '    A();', '    B();', '    C();', '    D();', 'EndProcedure'].join('\n')).join('\n');
	const cleared = deferred<void>();
	const invalidated = vscode.languages.onDidChangeDiagnostics(event => {
		if (event.uris.some(location => canonicalFileUri(location.toString()) === uri) && !diagnostics().length) { cleared.resolve(); }
	});
	try {
		await saveAndObserveBsl(service, file, '\uFEFF' + source);
		if (diagnostics().length) { await within(cleared.promise); }
	} finally { invalidated.dispose(); }
	const models = new Set<object>();
	const probes = ['model-probe-one', 'model-probe-two'].map(id => rule(id, { check: async context => {
		const snapshot = await context.read();
		assert.equal(await context.read(), snapshot);
		const model = await context.analyzeBsl();
		assert.equal(model.status, 'ready');
		assert.equal(await context.analyzeBsl(), model);
		assert.ok(Object.isFrozen(model));
		models.add(model);
		return [];
	} }));
	service.addUserRules(probes);
	const events: Promise<number>[] = [];
	const subscription = service.onDidChangeIssues(event => {
		if (event.reason === 'commit') {
			events.push(service.getIssues({ ruleId: scriptId }).then(result => result.issues.length));
		}
	});
	const collection = publisher['collection'];
	const set = mock.method(collection, 'set');
	// The extension host also stats the file asynchronously in response to watcher events.
	const scanning = new AsyncLocalStorage<boolean>();
	const calls = { realpath: 0, stat: 0, readFile: 0 };
	const isTarget = (path: unknown) => typeof path === 'string' && canonicalFileUri(vscode.Uri.file(path).toString()) === uri;
	const fsSpies = (['realpath', 'stat', 'readFile'] as const).map(name => mock.method(fs, name,
		new Proxy(fs[name], { apply(method, receiver, args) {
			if (scanning.getStore() && isTarget(args[0])) { calls[name]++; }
			return Reflect.apply(method, receiver, args);
		} })));
	const decode = mock.method(vscode.workspace, 'decode');
	const execute = mock.method(service['pool'], 'execute');
	try {
		for (const [index, direct] of [true, false, false].entries()) {
			models.clear();
			calls.realpath = calls.stat = calls.readFile = events.length = 0;
			decode.mock.resetCalls();
			set.mock.resetCalls();
			const rules = direct ? [scriptId] : [scriptId, ...probes.map(probe => probe.id)];
			const result = await scanning.run(true, () => service.scanFiles(root, [file.toString(), file.toString()], rules));
			assert.equal(result.status, 'completed', JSON.stringify(result.errors));
			assert.equal(result.pairs.length, rules.length);
			const hostReads = direct ? 0 : 1;
			assert.deepEqual(calls, { realpath: 0, stat: 1, readFile: hostReads });
			assert.equal(decode.mock.calls.filter(call => call.arguments[1]?.uri?.fsPath && isTarget(call.arguments[1].uri.fsPath)).length, hostReads);
			assert.deepEqual(await Promise.all(events), index === 2 ? [] : [200]);
			assert.equal(set.mock.callCount(), direct ? 1 : 0);
			assert.equal(models.size, hostReads);
			assert.equal(diagnostics().length, 200);
		}
		assert.equal(execute.mock.callCount(), 1);
		const call = execute.mock.calls[0];
		const task = call.arguments[0];
		assert.deepEqual(task.bslInput, { kind: 'bsl-file', fsPath: file.fsPath, prefetchTarget: true });
		assert.equal(task.prefetched.target, undefined);
		assert.deepEqual(await call.result, { pairs: [] });
	} finally {
		for (const spy of [set, ...fsSpies, decode, execute]) { spy.mock.restore(); }
		subscription.dispose();
	}
}
