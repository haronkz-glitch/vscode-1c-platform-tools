import { TargetInputs } from '../../features/codeStyle/sources/freshness/inputs';
import { environment, deferred } from './helpers';
import { prepareProjectSources, fileUri } from '../../features/codeStyle/sources/project/projectSource';
import * as assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import { assertSaved, persistedVersion } from '../../features/codeStyle/core/sourceVersion';

suite('Code Style: проверка несохранённых документов', () => {
	test('#71: первый доступ к связанному файлу учитывает открытую правку, повтор использует факт цели', async () => {
		const e = await environment();
		const uri = vscode.Uri.file(await e.write('Related.xml'));
		const inputs = new TargetInputs(e.project, e.target, () => 3);
		const path = inputs.resolve(uri.toString());
		let dirty = true;
		const docs = mock.getter(vscode.workspace, 'textDocuments', () => dirty ? [{ isDirty: true, uri } as vscode.TextDocument] : []);
		const stat = mock.method(fs, 'stat');
		try {
			assert.throws(() => inputs.file(path), { code: 'dirtySource' });
			assert.equal(stat.mock.callCount(), 0);
			dirty = false;
			const first = inputs.file(path);
			assert.ok(await first.version);
			assert.equal(inputs.file(path), first);
			assert.equal(stat.mock.callCount(), 1);
			assert.equal(docs.mock.callCount(), 2);
		} finally { stat.mock.restore(); docs.mock.restore(); await e.cleanup(); }
	});

	test('Store: saved обнаруживает dirty до и после ожидания, в том числе при отсутствии', async () => {
		const e = await environment();
		const paths = prepareProjectSources(e.project);
		const uri = vscode.Uri.file(await e.write('A.xml'));
		let dirty = true;
		const docs = mock.getter(vscode.workspace, 'textDocuments', () => dirty ? [{ isDirty: true, uri } as vscode.TextDocument] : []);
		const raw = fileUri(uri.fsPath).replace('A.xml', '%41.xml');
		const original = paths.trustedRoots.bind(paths);
		try {
			await assert.rejects(paths.ownedUris().saved(raw), { code: 'dirtySource' });
			assert.ok(await paths.ownedUris().ensure(raw));
			for (const missing of [false, true]) {
				if (missing) { await fs.unlink(uri.fsPath); }
				dirty = false;
				const release = deferred<void>();
				const wait = mock.method(paths, 'trustedRoots', async () => { await release.promise; return original(); });
				const check = paths.ownedUris().saved(raw);
				assert.equal(wait.mock.callCount(), 1);
				dirty = true;
				release.resolve();
				await assert.rejects(check, { code: 'dirtySource' });
				wait.mock.restore();
			}
		} finally { docs.mock.restore(); await e.cleanup(); }
	});

	test('015-05-0014: URI преобразуются только у dirty file-документов, внешний ключ валидируется', () => {
		const target = vscode.Uri.file(path.join(os.tmpdir(), 'Проверяемый #%.bsl')).toString();
		const accessed: string[] = [];
		let cleanUriAccesses = 0;
		const document = (isDirty: boolean, scheme: string, uri: string) => {
			const fsPath = vscode.Uri.parse(uri).fsPath;
			return { isDirty,
				get uri() {
					if (!isDirty) { cleanUriAccesses++; }
					return { scheme, get fsPath() { accessed.push(uri); return fsPath; } };
				},
			};
		};
		const neighbor = vscode.Uri.file(path.join(os.tmpdir(), 'Соседний.bsl')).toString();
		let documents = [...Array.from({ length: 300 }, () => document(false, 'file', target)),
			document(true, 'untitled', 'untitled:dirty'), document(true, 'file', neighbor), document(true, 'file', target)];
		const workspace = mock.getter(vscode.workspace, 'textDocuments', () => documents as vscode.TextDocument[]);
		const parse = mock.method(vscode.Uri, 'parse');
		try {
			assert.throws(() => assertSaved(target), { code: 'dirtySource' });
			assert.deepEqual(accessed, [neighbor, target]);
			assert.equal(cleanUriAccesses, 0);
			assert.deepEqual(parse.mock.calls.filter(call => call.arguments[1] === true).map(call => call.arguments[0]),
				[target]);
			documents = [];
			assert.doesNotThrow(() => assertSaved(target));
			assert.throws(() => assertSaved('untitled:dirty'));
			assert.throws(() => assertSaved('no URI scheme'));
		} finally {
			parse.mock.restore();
			workspace.mock.restore();
		}
	});

	test('015-05-0011/0012: persistedVersion использует готовый ключ, повторно проверяя живые документы после stat', async () => {
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'code-style-dirty-'));
		const file = path.join(directory, 'Проверка.bsl');
		const uri = vscode.Uri.file(file).toString();
		const key = canonicalFileUri(uri);
		const canonicalPath = vscode.Uri.parse(key).fsPath;
		await fs.writeFile(file, 'Процедура Проверка()\nКонецПроцедуры\n');
		let dirty = false;
		const workspace = mock.getter(vscode.workspace, 'textDocuments', () => dirty ?
			[{ isDirty: true, uri: vscode.Uri.parse(uri) } as vscode.TextDocument] : []);
		const parse = mock.method(vscode.Uri, 'parse');
		const stat = mock.method(fs, 'stat', new Proxy(fs.stat, { apply(method, receiver, args) {
			if (args[0] === canonicalPath) { dirty = true; }
			return Reflect.apply(method, receiver, args);
		} }));
		try {
			await assert.rejects(persistedVersion(uri), { code: 'dirtySource' });
			assert.equal(workspace.mock.callCount(), 2);
			assert.equal(stat.mock.calls.filter(call => call.arguments[0] === canonicalPath).length, 1);
			assert.deepEqual(parse.mock.calls.filter(call => call.arguments[1] === true && call.arguments[0] === uri).map(call => call.arguments[0]), [uri]);
		} finally {
			stat.mock.restore();
			parse.mock.restore();
			workspace.mock.restore();
			await fs.rm(directory, { recursive: true, force: true });
		}
	});
});
