import * as assert from 'node:assert';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import * as path from 'node:path';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { keyOfPath, stableHash, stableHashParts, targetCompare, targetKeyOf } from '../../features/codeStyle/core/identity';
import { sourcePlatform } from '../../features/codeStyle/core/sourcePlatform';
import { BslSourceProvider, fileFingerprint } from '../../features/codeStyle/sources/bsl/bslSource';
import { fileUri, PreparedProjectSources, sourceRoots } from '../../features/codeStyle/sources/project/projectSource';
import { TargetInputs } from '../../features/codeStyle/sources/freshness/inputs';
import { environment, type Environment, token } from './helpers';
suite('Code Style: BSL-источники', () => {
	let e: Environment;
	const provider = new BslSourceProvider();
	setup(async () => { e = await environment(); });
	teardown(async () => { await e.cleanup(); });
	async function collect(iterator: ReturnType<BslSourceProvider['enumerateBatches']>) {
		const batches = [];
		for (;;) {
			const step = await iterator.next();
			if (step.done) { return { batches, inventory: step.value }; }
			batches.push(step.value);
		}
	}
	test('full BSL enumeration emits batches of 16 and a final remainder', async () => {
		await fs.unlink(vscode.Uri.parse(e.target.uri).fsPath);
		e.project.layout.extensions.push({ ...e.project.layout.configuration!, dir: path.join(e.dir, 'Nested'), isExtension: true });
		await fs.mkdir(path.join(e.dir, 'Nested'));
		let count = 0;
		for (const [size, expected] of [[0, []], [1, [1]], [15, [15]], [16, [16]], [17, [16, 1]],
			[32, [16, 16]], [35, [16, 16, 3]]] as const) {
			while (count < size) {
				const dir = count < 5 ? 'A' : count < 10 ? 'B' : 'Nested';
				await e.write(dir + '/' + count++ + '.bsl');
			}
			const ordinary = await provider.enumerate(e.project, {}, token);
			const reads = mock.method(fs, 'readdir');
			try {
				const { batches, inventory } = await collect(provider.enumerateBatches(e.project, {}, token));
				assert.deepStrictEqual(batches.map(batch => batch.length), expected);
				assert.deepStrictEqual(batches.flat().sort(targetCompare), ordinary.targets);
				assert.deepStrictEqual(inventory, ordinary);
				if (size >= 16) { assert.equal(new Set(batches[0].map(t => t.sourceKey)).size, 2); }
				const dirs = reads.mock.calls.map(call => keyOfPath(String(call.arguments[0]))).filter(dir => dir.startsWith(keyOfPath(e.dir)));
				assert.ok(dirs.length && new Set(dirs).size === dirs.length);
			} finally { reads.mock.restore(); }
		}
	});
	test('#138: порядок каталогов и равных при сравнении имён на границе порций BSL', async () => {
		await fs.unlink(vscode.Uri.parse(e.target.uri).fsPath);
		const project = { ...e.project, root: e.dir, key: keyOfPath(e.dir) };
		const first = '03é.bsl', last = '03e\u0301.bsl';
		assert.notStrictEqual(first, last);
		assert.strictEqual(first.localeCompare(last), 0);
		const children = Array.from({ length: 14 }, (_, i) => '02.bsl/' + String(i).padStart(2, '0') + '.bsl');
		const names = ['01.BSL', ...children, first];
		for (const name of [...names, last, '02.bsl/skip.bsl', '02.bsl/' + first]) { await e.write(name); }
		const order = ['02.bsl', 'A.txt', 'B.xml', first, 'Configuration.xml', 'C.txt', last, '01.BSL'];
		const entries = order.map(name => ({ name, isDirectory: () => name === '02.bsl', isFile: () => name !== '02.bsl' }));
		const reads = mock.method(fs, 'readdir', new Proxy(fs.readdir, { apply(method, receiver, args: [string, unknown]) {
			return keyOfPath(args[0]) === project.key ? Promise.resolve(entries) : Reflect.apply(method, receiver, args);
		} }));
		const directories = mock.method(sourcePlatform, 'directories', () => new Set([
			process.platform === 'win32' ? '/01.bsl' : '/01.BSL', 'skip.bsl', '02.bsl/' + first, '02.bsl/../' + first,
		]));
		try {
			const { batches, inventory } = await collect(provider.enumerateBatches(project, {}, token));
			assert.strictEqual(inventory.complete, true, JSON.stringify(inventory.errors));
			const uri = (name: string) => fileUri(path.join(e.dir, name));
			assert.deepStrictEqual(batches.map(batch => batch.map(t => t.uri)), [names.map(uri), [uri(last)]]);
		} finally { directories.mock.restore(); reads.mock.restore(); }
	});
	test('full BSL batches preserve exclusions and inventory failures', async () => {
		const nested = path.join(e.dir, 'Nested');
		e.project.layout.extensions.push({ ...e.project.layout.configuration!, dir: nested, isExtension: true });
		await e.write('Nested/Module.bsl');
		const blocked = path.dirname(await e.write('Zblocked/Module.bsl'));
		await e.write('Other/Module.bsl');
		const selection = { sourceKeys: [e.target.sourceKey] };
		const cancel = new vscode.CancellationTokenSource();
		let stop = false;
		const stats = mock.method(fs, 'stat');
		const reads = mock.method(fs, 'readdir', new Proxy(fs.readdir, { apply(method, receiver, args: [string, unknown]) {
			if (keyOfPath(args[0]) === keyOfPath(blocked)) {
				if (stop) { cancel.cancel(); }
				throw Object.assign(new Error('denied'), { code: 'EACCES' });
			}
			return Reflect.apply(method, receiver, args);
		} }));
		try {
			const empty = await collect(provider.enumerateBatches(e.project, { sourceKeys: [] }, token));
			assert.deepEqual(empty.batches, []);
			assert.deepStrictEqual(empty.inventory, { targets: [], errors: [], revision: stableHash(), complete: true });
			assert.equal(reads.mock.callCount(), 0);
			assert.equal(stats.mock.callCount(), 0);
			const failed = await collect(provider.enumerateBatches(e.project, selection, token));
			assert.equal(failed.inventory.complete, false);
			assert.deepEqual(failed.inventory.errors.map(error => error.code), ['bslEnumerate']);
			assert.deepEqual(failed.batches.map(batch => batch.length), [2]);
			stop = true;
			const cancelled = await collect(provider.enumerateBatches(e.project, selection, cancel.token));
			assert.equal(cancelled.inventory.complete, false);
			assert.deepStrictEqual(cancelled.inventory.errors.map(error => [error.code, error.sourceKey]), [['bslEnumerate', e.target.sourceKey]]);
			assert.match(cancelled.inventory.errors[0].message, /denied/);
			assert.equal(cancelled.inventory.targets.length, 2);
			assert.deepEqual(cancelled.batches, []);
			for (const spy of [reads, stats]) {
				assert.ok(spy.mock.calls.every(call => !keyOfPath(String(call.arguments[0])).startsWith(keyOfPath(nested))));
			}
		} finally { reads.mock.restore(); stats.mock.restore(); cancel.dispose(); }
	});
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
		const project = e.project;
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
	test('Отбор BSL определяет владельцев корней один раз без realpath', async () => {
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
			assert.deepStrictEqual(lookups.sort(), [e.dir, extra].map(keyOfPath).sort());
			assert.deepStrictEqual(realpaths, []);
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
			assert.ok(resolve.mock.calls.every(call => !String(call.arguments[0]).endsWith('.bsl')));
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
			await assert.rejects(new TargetInputs(e.project, initial, () => 0).initialVersion(), { code: 'dirtySource' });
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
		await assert.rejects(() => provider.read(e.project, e.target, token), { code: 'ENOENT' });
		const inventory = await provider.enumerate(e.project, { files: [e.target.uri] }, token);
		assert.strictEqual(inventory.complete, false);
		assert.deepStrictEqual(inventory.errors.map(err => [err.code, err.sourceKey]), [['bslFileUnavailable', e.target.sourceKey]]);
		await assert.rejects(() => fs.stat(file), { code: 'ENOENT' });
	});
	test('Скрытый файл и скрытый каталог исключены из отбора', async () => {
		const hiddenFile = await e.write('.Module.bsl');
		const hiddenDirectoryFile = await e.write('.hidden/Module.bsl');
		const inventory = await provider.enumerate(e.project, { files: [fileUri(hiddenFile), fileUri(hiddenDirectoryFile)] }, token);
		assert.strictEqual(inventory.complete, true);
		assert.deepStrictEqual(inventory.targets, []);
		assert.deepStrictEqual(inventory.errors, []);
		assert.throws(() => new TargetInputs(e.project, e.target, () => 0).resolve(fileUri(hiddenFile)), /Путь вне разрешённой области источника/);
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
	test('0024: новая версия на диске получает новый текст до уведомления открытого редактора', async () => {
		const uri = vscode.Uri.parse(e.target.uri);
		const editor = await vscode.workspace.openTextDocument(uri);
		const nextText = 'Процедура Обновлено()\r\nКонецПроцедуры\r\n';
		assert.notStrictEqual(editor.getText(), nextText);
		await fs.writeFile(uri.fsPath, nextText);
		assert.strictEqual((await provider.read(e.project, e.target, token)).text, nextText);
	});
});
