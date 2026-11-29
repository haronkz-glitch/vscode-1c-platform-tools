import * as assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import { assertSaved, persistedVersion } from '../../features/codeStyle/core/sourceVersion';

suite('Code Style: проверка несохранённых документов', () => {
	test('015-05-0014: URI преобразуются только у dirty file-документов, внешний ключ валидируется', () => {
		const target = vscode.Uri.file(path.join(os.tmpdir(), 'Проверяемый #%.bsl')).toString();
		const parsed: string[] = [];
		let cleanUriAccesses = 0;
		const document = (isDirty: boolean, scheme: string, uri: string) => ({ isDirty,
			get uri() {
				if (!isDirty) { cleanUriAccesses++; }
				return { scheme, toString: () => { parsed.push(uri); return uri; } };
			},
		});
		const neighbor = vscode.Uri.file(path.join(os.tmpdir(), 'Соседний.bsl')).toString();
		let documents = [...Array.from({ length: 300 }, () => document(false, 'file', target)),
			document(true, 'untitled', 'untitled:dirty'), document(true, 'file', neighbor), document(true, 'file', target)];
		const workspace = mock.getter(vscode.workspace, 'textDocuments', () => documents as vscode.TextDocument[]);
		const parse = mock.method(vscode.Uri, 'parse');
		try {
			assert.throws(() => assertSaved(target), { code: 'dirtySource' });
			assert.deepEqual(parsed, [neighbor, target]);
			assert.equal(cleanUriAccesses, 0);
			assert.deepEqual(parse.mock.calls.filter(call => call.arguments[1] === true).map(call => call.arguments[0]),
				[target, neighbor, target]);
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
			assert.deepEqual(parse.mock.calls.filter(call => call.arguments[1] === true).map(call => call.arguments[0]), [uri, uri]);
		} finally {
			stat.mock.restore();
			parse.mock.restore();
			workspace.mock.restore();
			await fs.rm(directory, { recursive: true, force: true });
		}
	});
});
