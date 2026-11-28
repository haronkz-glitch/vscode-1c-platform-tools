import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { BslSourceProvider } from '../../features/codeStyle/sources/bslSource';
import { ensureOwnedUri, fileUri } from '../../features/codeStyle/sources/projectSource';
import { environment, type Environment, token } from './helpers';
suite('Code Style: BSL-источники', () => {
	let e: Environment;
	const provider = new BslSourceProvider();
	setup(async () => { e = await environment(); });
	teardown(async () => { await e.cleanup(); });
	test('0022: Обход модулей Ext', async () => {
		const extension = path.join(e.root, 'extension');
		const external = path.join(e.root, 'processor');
		for (const dir of [extension, external]) {
			await fs.mkdir(path.join(dir, 'Ext'), { recursive: true });
			await fs.writeFile(path.join(dir, 'Ext', 'Module.bsl'), 'Перем Тест;');
		}
		const project = { ...e.project, layout: { ...e.project.layout,
				extensions: [{ dir: extension, format: 'designer' as const, name: 'Test', isExtension: true }],
				processors: [{ dir: external, format: 'designer' as const, kind: 'processor' as const, name: 'Test', file: 'Test' }] } };
		const inventory = await provider.enumerate(project, {}, token);
		assert.strictEqual(inventory.complete, true);
		assert.strictEqual(inventory.targets.length, 3);
		assert.ok(inventory.targets.some(t => t.uri === e.target.uri));
		assert.strictEqual(new Set(inventory.targets.map(t => t.sourceKey)).size, 3);
	});
	test('0023: Исключения обхода и уникальные ключи', async () => {
		await e.write('build/Module.bsl');
		await e.write('nested/Module.bsl');
		const project = { ...e.project, excludedRoots: [path.join(e.dir, 'nested')] };
		const inventory = await provider.enumerate(project, {}, token);
		assert.strictEqual(inventory.targets.length, 1);
		assert.strictEqual(new Set(inventory.targets.map(t => t.targetKey)).size, 1);
	});
	test('Несколько вариантов URI и ключ цели включают одну версию модуля', async () => {
		const selection = {
			files: [e.target.uri, e.target.uri.replace('Module.bsl', '%4Dodule.bsl')],
			targetKeys: [e.target.targetKey],
		};
		const inventory = await provider.enumerate(e.project, selection, token);
		assert.ok(inventory.complete);
		assert.deepStrictEqual(inventory.targets, [e.target]);
		assert.ok(inventory.targets[0].sourceVersion);
	});
	test('0024: BOM, CRLF, dirty и сохранение', async () => {
		const file = vscode.Uri.parse(e.target.uri).fsPath;
		const text = '\uFEFFПерем Тест;\r\n';
		await fs.writeFile(file, text);
		const originalBytes = await fs.readFile(file);
		const selection = { files: [e.target.uri] };
		const [initial] = (await provider.enumerate(e.project, selection, token)).targets;
		const first = await provider.read(e.project, initial, token);
		const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
		// TextDocument exposes content without the encoding marker; the file must retain it.
		assert.strictEqual(first.text, document.getText());
		assert.strictEqual(first.text, text.slice(1));
		assert.deepStrictEqual(await fs.readFile(file), originalBytes);
		const edit = new vscode.WorkspaceEdit();
		edit.insert(document.uri, new vscode.Position(0, 0), 'Тестовые данные');
		assert.ok(await vscode.workspace.applyEdit(edit));
		try {
			await assert.rejects(() => provider.read(e.project, initial, token));
		}
		finally {
			await document.save();
		}
		const savedBytes = await fs.readFile(file);
		assert.deepStrictEqual([...savedBytes.subarray(0, 3)], [0xEF, 0xBB, 0xBF]);
		const [saved] = (await provider.enumerate(e.project, selection, token)).targets;
		const second = await provider.read(e.project, saved, token);
		assert.notStrictEqual(first.version, second.version);
		assert.strictEqual(second.text, document.getText());
		assert.deepStrictEqual(await fs.readFile(file), savedBytes);
	});
	test('0025: Недоступный файл не создаётся', async () => {
		const file = vscode.Uri.parse(e.target.uri).fsPath;
		await fs.unlink(file);
		await assert.rejects(() => provider.read(e.project, e.target, token));
		const inventory = await provider.enumerate(e.project, { files: [e.target.uri] }, token);
		assert.strictEqual(inventory.complete, false);
		assert.ok(inventory.errors.length);
		await assert.rejects(() => fs.stat(file));
	});
	test('0023: junction не открывает вложенный проект, другой источник или каталог сборки', async function () {
		const nested = path.join(e.dir, 'nested');
		const extension = path.join(e.dir, 'extension');
		const project = { ...e.project, excludedRoots: [nested], layout: { ...e.project.layout,
			extensions: [{ dir: extension, format: 'designer' as const, name: 'Extension', isExtension: true }] } };
		for (const name of ['nested', 'extension', 'build']) {
			await e.write(name + '/Module.bsl');
			const link = path.join(e.dir, 'alias-' + name);
			try { await fs.symlink(path.join(e.dir, name), link, process.platform === 'win32' ? 'junction' : 'dir'); }
			catch (error) {
				if (['EPERM', 'EACCES', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? '')) { this.skip(); }
				throw error;
			}
			const uri = fileUri(path.join(link, 'Module.bsl'));
			const selection = await provider.enumerate(project, { files: [uri] }, token);
			assert.strictEqual(selection.complete, false);
			assert.deepStrictEqual(selection.targets, []);
			await assert.rejects(provider.read(project, { ...e.target, uri }, token));
			await assert.rejects(ensureOwnedUri(project, uri));
		}
		const inventory = await provider.enumerate(project, {}, token);
		assert.strictEqual(inventory.complete, false);
		assert.deepStrictEqual(inventory.targets.map((item) => item.uri).sort(),
			[e.target.uri, fileUri(path.join(extension, 'Module.bsl'))].sort());
	});
	test('0024: новая версия на диске получает новый текст до уведомления открытого редактора', async () => {
		const uri = vscode.Uri.parse(e.target.uri);
		const editor = await vscode.workspace.openTextDocument(uri);
		const nextText = 'Процедура Обновлено()\r\nКонецПроцедуры\r\n';
		assert.notStrictEqual(editor.getText(), nextText);
		await fs.writeFile(uri.fsPath, nextText);
		assert.strictEqual((await provider.read(e.project, e.target, token)).text, nextText);
	});
});
