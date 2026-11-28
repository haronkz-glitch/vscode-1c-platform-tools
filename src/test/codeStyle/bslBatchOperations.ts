import * as assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs/promises';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import type { CodeStyleService } from '../../features/codeStyle/service';
import { fileFingerprint } from '../../features/codeStyle/sources/bslSource';
import { deferred, rule } from './helpers';

/** Deliver this write to the same deduplicating handler used by the native watcher. */
export async function saveAndObserveBsl(service: CodeStyleService, file: vscode.Uri, contents: string, create = false): Promise<void> {
	await fs.writeFile(file.fsPath, contents, { flag: create ? 'wx' : 'w' });
	const saved = await fileFingerprint(file.fsPath);
	const observed = deferred<void>(), uri = canonicalFileUri(file.toString());
	const events = service['events'];
	const check = () => {
		if (events['versions'].get(uri) === saved) { observed.resolve(); }
	};
	const sub = service.onDidChangeIssues(check);
	try {
		await events['changedFile'](file, create);
		check();
		await observed.promise;
		if (create) { assert.ok(events['existence'].get(uri)); }
	} finally { sub.dispose(); }
}

/** Exercise the restored script and two other rules through the workspace service. */
export async function verifyBslBatchOperations(service: CodeStyleService, root: string, file: vscode.Uri) {
	const source = Array.from({ length: 100 }, (_, i) =>
		[`Procedure P${i}()`, '    A();', '    B();', '    C();', '    D();', 'EndProcedure'].join('\n')).join('\n');
	await saveAndObserveBsl(service, file, source);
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
	const scriptId = 'block-blank-lines';
	const uri = canonicalFileUri(file.toString());
	const events: number[] = [];
	const subscription = service.onDidChangeIssues(event => {
		if (event.reason === 'commit') { events.push(service.getIssues({ ruleId: scriptId }).issues.length); }
	});
	const collection = service['publisher']['collection'];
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
	try {
		const result = await scanning.run(true, () => service.scanFiles(root, [file.toString(), file.toString()],
			[scriptId, ...probes.map(probe => probe.id)]));
		assert.equal(result.status, 'completed', JSON.stringify(result.errors));
		assert.equal(result.pairs.length, 3);
		assert.equal(models.size, 1);
		assert.deepEqual(calls, { realpath: 1, stat: 2, readFile: 1 });
		assert.equal(decode.mock.calls.filter(call => call.arguments[1]?.uri?.fsPath && isTarget(call.arguments[1].uri.fsPath)).length, 1);
		assert.deepEqual(events, [200]);
		assert.equal(set.mock.callCount(), 1);
		assert.equal(vscode.languages.getDiagnostics(file).filter(diagnostic => diagnostic.code === scriptId).length, 200);
	} finally {
		for (const spy of [set, ...fsSpies, decode]) { spy.mock.restore(); }
		subscription.dispose();
	}
}
