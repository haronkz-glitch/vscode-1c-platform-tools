import * as assert from 'node:assert';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import * as path from 'node:path';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { keyOfPath, stableHash, stableHashParts, targetCompare, targetKeyOf } from '../../features/codeStyle/core/identity';
import { BslSourceProvider, fileFingerprint } from '../../features/codeStyle/sources/bsl/bslSource';
import { ensureOwnedUri, fileUri, PreparedProjectSources, sourceRoots } from '../../features/codeStyle/sources/project/projectSource';
import { environment, type Environment, token } from './helpers';
suite('Code Style: BSL-источники', () => {
	let e: Environment;
	const provider = new BslSourceProvider();
	setup(async () => { e = await environment(); });
	teardown(async () => { await e.cleanup(); });
	test('ID-042-04-0003: ревизия списка сохраняет JSON и не зависит от предела числа аргументов', () => {
		for (const keys of [[], ['Ё🚀', '"', 'Ё🚀', ''], Array.from({ length: 200_000 }, (_, i) => String(i))]) {
			const expected = createHash('sha256').update(JSON.stringify(keys)).digest('hex').slice(0, 24);
			assert.strictEqual(stableHashParts(keys), expected);
			if (keys.length < 10) { assert.strictEqual(stableHash(...keys), expected); }
		}
	});
	test('План Worker сохраняет написание пути и проверяет только дескриптор', async () => {
		const file = await e.write('MixedCase # % Модуль.bsl');
		const { targets: [target] } = await provider.enumerate(e.project, { files: [fileUri(file)] }, token);
		const spies = [mock.method(fs, 'readFile'), mock.method(fs, 'realpath'), mock.method(fs, 'stat')];
		const project = { ...e.project, get layout(): Environment['project']['layout'] {
			return assert.fail('Подготовка плана не обращается к корням проекта');
		} };
		try {
			const plan = provider.prepareWorkerBslRead(project, target);
			assert.deepStrictEqual(plan, { kind: 'bsl-file', fsPath: vscode.Uri.parse(target.uri).fsPath });
			assert.strictEqual(path.basename(plan.fsPath), path.basename(file));
			for (const inconsistent of [
				{ ...target, uri: 'untitled:Module.bsl' }, { ...target, targetKey: 'other' },
				{ ...target, projectKey: 'other' }, { ...target, sourceKind: 'metadata' as const },
			]) {
				assert.throws(() => provider.prepareWorkerBslRead(project, inconsistent), { code: 'unsupportedSource' });
				await assert.rejects(provider.read(project, inconsistent, token), { code: 'unsupportedSource' });
			}
			const unversioned = { ...target, sourceVersion: '' };
			assert.throws(() => provider.prepareWorkerBslRead(project, unversioned), { code: 'sourceReadFailed' });
			await assert.rejects(provider.read(project, unversioned, token), { code: 'sourceReadFailed' });
			assert.ok(spies.every(spy => spy.mock.callCount() === 0));
		} finally {
			for (const spy of spies) { spy.mock.restore(); }
		}
	});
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
	test('Список корней строится один раз, логический и физический отбор выполняются отдельно', async () => {
		const extra = path.join(e.root, 'extension');
		const extraDir = path.join(extra, 'Ext');
		const extraFile = path.join(extraDir, 'Module.bsl');
		await fs.mkdir(extraDir, { recursive: true });
		await fs.writeFile(extraFile, '');
		const main = e.project.layout.configuration!;
		let rootBuilds = 0;
		const project = { ...e.project, layout: { ...e.project.layout,
			get others() { rootBuilds++; return []; },
			extensions: [{ ...main, dir: extra, name: 'Extension', isExtension: true }] } };
		const scope = new AsyncLocalStorage<boolean>();
		const lookups: string[] = [];
		const realpaths: string[] = [];
		const owner = mock.method(PreparedProjectSources.prototype, 'sourceForPathKey',
			new Proxy(PreparedProjectSources.prototype.sourceForPathKey, { apply(method, receiver, args: [string]) {
				if (scope.getStore()) { lookups.push(args[0]); }
				return Reflect.apply(method, receiver, args);
			} }));
		const realpath = mock.method(fs, 'realpath', new Proxy(fs.realpath, { apply(method, receiver, args: [string]) {
			if (scope.getStore()) { realpaths.push(keyOfPath(args[0])); }
			return Reflect.apply(method, receiver, args);
		} }));
		try {
			const result = await scope.run(true, () => provider.enumerate(project, {}, token));
			assert.ok(result.complete);
			assert.strictEqual(rootBuilds, 1);
			const mainModule = vscode.Uri.parse(e.target.uri).fsPath;
			const expected = [e.dir, path.join(e.dir, 'CommonModules'), path.join(e.dir, 'CommonModules', 'Test'),
				path.dirname(mainModule), mainModule, extra, extraDir, extraFile].map(keyOfPath).sort();
			assert.deepStrictEqual(lookups.sort(), expected);
			assert.deepStrictEqual(realpaths.filter(file => file.endsWith('.bsl')).sort(), [mainModule, extraFile].map(keyOfPath).sort());
		} finally {
			owner.mock.restore();
			realpath.mock.restore();
		}
	});
	test('Полное и частичное перечисление сохраняют владельцев и дескрипторы', async () => {
		const extension = path.join(e.dir, 'Nested');
		const excluded = path.join(e.dir, 'Candidate');
		const extensionFile = await e.write('Nested/Ext/Module.bsl');
		const parentFile = await e.write('Nested-Neighbor/Ext/Module.bsl');
		const excludedFile = await e.write('Candidate/Ext/Module.bsl');
		const configuration = e.project.layout.configuration!;
		const project = { ...e.project, excludedRoots: [excluded], layout: { ...e.project.layout,
			extensions: [{ ...configuration, dir: extension, name: 'Extension', isExtension: true }] } };
		const roots = sourceRoots(project);
		const parent = roots.find(root => root.kind === 'configuration')!;
		const child = roots.find(root => root.kind === 'extension')!;
		const descriptor = async (file: string, source: typeof parent) => ({
			projectKey: project.key, sourceKey: source.key, targetKey: targetKeyOf(source, 'bsl', file), sourceKind: 'bsl' as const,
			uri: fileUri(file), sourceRoot: source.root, format: source.format, sourceVersion: await fileFingerprint(file),
		});
		const parentTarget = await descriptor(parentFile, parent);
		const childTarget = await descriptor(extensionFile, child);
		const onlyParent = [e.target, parentTarget].sort(targetCompare);
		const expected = [...onlyParent, childTarget].sort(targetCompare);
		const full = await provider.enumerate(project, {}, token);
		assert.deepStrictEqual(full, { complete: true, errors: [], targets: expected,
			revision: stableHash(...expected.map(target => target.targetKey)) });
		assert.deepStrictEqual((await provider.enumerate(project, { sourceKeys: [parent.key] }, token)).targets, onlyParent);
		const partial = await provider.enumerate(project, { sourceKeys: [parent.key],
			files: [childTarget.uri, fileUri(excludedFile), parentTarget.uri, parentTarget.uri.replace('Module.bsl', '%4Dodule.bsl')],
			targetKeys: [e.target.targetKey, childTarget.targetKey],
		}, token);
		assert.strictEqual(partial.complete, true);
		const mainFromKey = { ...e.target, uri: fileUri(keyOfPath(vscode.Uri.parse(e.target.uri).fsPath)) };
		assert.deepStrictEqual(partial.targets, [mainFromKey, parentTarget].sort(targetCompare));
		for (const selection of [{ files: [] }, { targetKeys: [] }, { sourceKeys: [] },
			{ targetKeys: [targetKeyOf(child, 'bsl', parentFile)] },
			{ targetKeys: [targetKeyOf({ key: 'another-project' + parent.key }, 'bsl', parentFile)] }]) {
			const empty = await provider.enumerate(project, selection, token);
			assert.strictEqual(empty.complete, true);
			assert.deepStrictEqual(empty.targets, []);
		}
	});
	test('Отключённый вложенный источник пропускается до перечисления каталогов и stat модулей', async () => {
		const nested = path.join(e.dir, 'Nested');
		const module = await e.write('Nested/Ext/Module.bsl');
		const project = { ...e.project, layout: { ...e.project.layout,
			extensions: [{ ...e.project.layout.configuration!, dir: nested, isExtension: true }] } };
		const selection = { sourceKeys: [e.target.sourceKey] };
		const directories = mock.method(fs, 'readdir'), stats = mock.method(fs, 'stat'), reads = mock.method(fs, 'readFile');
		try {
			assert.deepStrictEqual((await provider.enumerate(project, selection, token)).targets, [e.target]);
			assert.deepStrictEqual((await provider.enumerate(project, { ...selection, files: [fileUri(module)] }, token)).targets, []);
			const excluded = keyOfPath(nested);
			for (const spy of [directories, stats, reads]) {
				assert.ok(spy.mock.calls.every(call => !keyOfPath(String(call.arguments[0])).startsWith(excluded)));
			}
			const unreachable = { ...project, get layout(): typeof project.layout { throw new Error('Пустая область'); } };
			assert.ok((await provider.enumerate(unreachable, { sourceKeys: [] }, token)).complete);
		} finally { directories.mock.restore(); stats.mock.restore(); reads.mock.restore(); }
	});
	test('Перечисления одного projectKey используют собственные раскладки, исключения и выбор', async () => {
		const extension = path.join(e.dir, 'Nested');
		const file = await e.write('Nested/Ext/Module.bsl');
		const uri = fileUri(file);
		const configuration = e.project.layout.configuration!;
		const project = { ...e.project, layout: { ...e.project.layout,
			extensions: [{ ...configuration, dir: extension, name: 'Extension', isExtension: true }] } };
		const first = await provider.enumerate(e.project, { files: [uri] }, token);
		assert.deepStrictEqual(first.targets.map(target => target.sourceKey), [e.target.sourceKey]);
		const childKey = sourceRoots(project).find(source => source.kind === 'extension')!.key;
		const [withLayout, withExclusion, onlyParent] = await Promise.all([
			provider.enumerate(project, { sourceKeys: [childKey], files: [uri] }, token),
			provider.enumerate({ ...project, excludedRoots: [extension] }, { files: [uri] }, token),
			provider.enumerate(project, { sourceKeys: [e.target.sourceKey], files: [e.target.uri, uri] }, token),
		]);
		assert.ok(withLayout.complete && withExclusion.complete && onlyParent.complete);
		assert.deepStrictEqual(withLayout.targets.map(target => target.sourceKey), [childKey]);
		assert.deepStrictEqual(withExclusion.targets, []);
		assert.deepStrictEqual(onlyParent.targets, [e.target]);
	});
	test('Несколько вариантов URI и ключ цели включают одну версию модуля', async () => {
		const selection = {
			files: [e.target.uri + '/', e.target.uri, e.target.uri.replace('Module.bsl', '%4Dodule.bsl')],
			targetKeys: [e.target.targetKey],
		};
		const inventory = await provider.enumerate(e.project, selection, token);
		assert.ok(inventory.complete);
		assert.deepStrictEqual(inventory.targets, [e.target]);
		assert.ok(inventory.targets[0].sourceVersion);
	});
	test('Отменённый частичный обход не подготавливает пути выбранных файлов', async () => {
		const cancellation = new vscode.CancellationTokenSource();
		cancellation.cancel();
		const resolve = mock.method(PreparedProjectSources.prototype, 'resolve');
		try {
			const inventory = await provider.enumerate(e.project, { files: [e.target.uri], targetKeys: [e.target.targetKey] }, cancellation.token);
			assert.strictEqual(inventory.complete, false);
			assert.deepStrictEqual(inventory.targets, []);
			assert.strictEqual(resolve.mock.callCount(), 0);
		} finally {
			resolve.mock.restore();
			cancellation.dispose();
		}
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
		assert.deepStrictEqual(inventory.errors.map(err => [err.code, err.sourceKey]), [['bslFileUnavailable', e.target.sourceKey]]);
		await assert.rejects(() => fs.stat(file));
	});
	test('Скрытый файл даёт ошибку безопасного пути, скрытый каталог штатно пропускается', async () => {
		const hiddenFile = await e.write('.Module.bsl');
		const hiddenDirectoryFile = await e.write('.hidden/Module.bsl');
		const inventory = await provider.enumerate(e.project, { files: [fileUri(hiddenFile), fileUri(hiddenDirectoryFile)] }, token);
		assert.strictEqual(inventory.complete, false);
		assert.deepStrictEqual(inventory.targets, []);
		assert.deepStrictEqual(inventory.errors.map(error => error.code), ['bslFileUnavailable']);
		assert.ok(inventory.errors[0].message.includes(vscode.Uri.parse(fileUri(hiddenFile)).fsPath));
		await assert.rejects(ensureOwnedUri(e.project, fileUri(hiddenFile)), /Путь вне разрешённой области источника/);
	});
	test('Ошибка чтения каталога и отмена помечают обход неполным', async () => {
		const blocked = path.dirname(await e.write('Blocked/Module.bsl'));
		const scope = new AsyncLocalStorage<'fail' | 'cancel'>();
		const cancellation = new vscode.CancellationTokenSource();
		const readdir = mock.method(fs, 'readdir', new Proxy(fs.readdir, { apply(method, receiver, args: [string, unknown]) {
			if (scope.getStore() === 'fail' && keyOfPath(args[0]) === keyOfPath(blocked)) {
				return Promise.reject(Object.assign(new Error('Access denied'), { code: 'EACCES' }));
			}
			if (scope.getStore() === 'cancel' && keyOfPath(args[0]) === keyOfPath(e.dir)) { cancellation.cancel(); }
			return Reflect.apply(method, receiver, args);
		} }));
		try {
			const failed = await scope.run('fail', () => provider.enumerate(e.project, {}, token));
			assert.strictEqual(failed.complete, false);
			assert.deepStrictEqual(failed.targets, [e.target]);
			assert.deepStrictEqual(failed.errors.map(error => error.code), ['bslEnumerate']);
			assert.strictEqual(failed.errors[0].sourceKey, e.target.sourceKey);
			const cancelled = await scope.run('cancel', () => provider.enumerate(e.project, {}, cancellation.token));
			assert.strictEqual(cancelled.complete, false);
			assert.deepStrictEqual(cancelled.targets, []);
		} finally {
			readdir.mock.restore();
			cancellation.dispose();
		}
	});
	test('#69: после классификации ссылки обход читает только проверенный каталог', async function () {
		const link = path.join(e.dir, 'A'), safe = path.join(e.dir, 'Z'), outside = path.join(e.root, 'outside');
		await fs.mkdir(safe);
		await fs.mkdir(outside);
		await fs.writeFile(path.join(outside, 'Forbidden.bsl'), '');
		const connect = (dir: string) => fs.symlink(dir, link, process.platform === 'win32' ? 'junction' : 'dir');
		try { await connect(safe); }
		catch (error) {
			if (['EPERM', 'EACCES', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? '')) { this.skip(); }
			throw error;
		}
		const stat = mock.method(fs, 'stat', new Proxy(fs.stat, { async apply(method, receiver, args) {
			const result = await Reflect.apply(method, receiver, args);
			if (keyOfPath(args[0]) === keyOfPath(safe)) {
				await fs.unlink(link);
				await connect(outside);
			}
			return result;
		} }));
		const read = mock.method(fs, 'readdir');
		try {
			const result = await provider.enumerate(e.project, {}, token);
			assert.deepStrictEqual(result.targets, [e.target]);
			const dirs = read.mock.calls.map(call => keyOfPath(String(call.arguments[0])));
			assert.ok(dirs.includes(keyOfPath(safe)));
			assert.ok(!dirs.includes(keyOfPath(link)) && !dirs.includes(keyOfPath(outside)));
			assert.strictEqual(stat.mock.calls.filter(call => keyOfPath(String(call.arguments[0])) === keyOfPath(safe)).length, 1);
		} finally { read.mock.restore(); stat.mock.restore(); }
		await fs.rm(outside, { recursive: true });
		await assert.rejects(ensureOwnedUri(e.project, fileUri(path.join(link, 'Unknown.bsl'))), /Не подтверждён/);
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
				const code = (error as NodeJS.ErrnoException).code ?? '';
				if (['EPERM', 'EACCES', 'ENOTSUP'].includes(code)) {
					console.warn('Тест junction пропущен: создание символической ссылки вернуло ' + code);
					this.skip();
				}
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
		for (const [name, destination] of [['alias-loop', e.dir], ['alias-outside', path.dirname(e.root)]]) {
			await fs.symlink(destination, path.join(e.dir, name), process.platform === 'win32' ? 'junction' : 'dir');
		}
		const stats = mock.method(fs, 'stat');
		try {
			const unsafe = await provider.enumerate(project, { sourceKeys: [e.target.sourceKey] }, token);
			assert.strictEqual(unsafe.complete, false);
			assert.deepStrictEqual(unsafe.targets, [e.target]);
			assert.ok(unsafe.errors.every(error => error.sourceKey === e.target.sourceKey));
			assert.ok(unsafe.errors.some(error => error.code === 'bslDirectoryUnsafe' && error.message.includes('цикл')));
			assert.ok(unsafe.errors.some(error => error.code === 'bslSymlinkUnavailable' && error.message.includes('alias-outside')));
			const forbidden = [extension, path.join(e.dir, 'alias-extension')].map(keyOfPath);
			assert.ok(stats.mock.calls.every(call => !forbidden.some(file => keyOfPath(String(call.arguments[0])).startsWith(file))));
		} finally { stats.mock.restore(); }
		const ambiguous = { ...project, layout: { ...project.layout, extensions: [...project.layout.extensions,
			{ dir: path.join(e.dir, 'alias-extension'), format: 'designer' as const, name: 'Alias', isExtension: true }] } };
		const module = fileUri(path.join(extension, 'Module.bsl'));
		const aliased = await provider.enumerate(ambiguous, { files: [module] }, token);
		assert.strictEqual(aliased.complete, false);
		assert.deepStrictEqual(aliased.targets, []);
		await assert.rejects(ensureOwnedUri(ambiguous, module), /Символическая ссылка выходит/);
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
