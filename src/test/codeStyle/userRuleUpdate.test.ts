import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { inspect } from 'node:util';
import * as vscode from 'vscode';
import { CodeStyleService } from '../../features/codeStyle/service';
import { UserRuleLoader } from '../../features/codeStyle/userRules/userRuleLoader';
import { UserRuleStorage } from '../../features/codeStyle/userRules/userRuleStorage';
import * as ruleModule from '../../features/codeStyle/userRules/ruleModule';
import * as trust from '../../shared/workspaceTrust';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { environment, rule, type Environment } from './helpers';
import { loadSubject } from './loadSubject';

const id = 'task20-replace';
const nativeRequire = createRequire(__filename);
const yes = async () => true;

suite('Code Style: замена скрипта', () => {
	let e: Environment;
	let service: CodeStyleService;
	let storage: UserRuleStorage;
	let loader: UserRuleLoader;
	const start = () => {
		const context = createMockExtensionContext(e.root, e.root);
		service = new CodeStyleService(context);
		storage = new UserRuleStorage(context.globalStorageUri);
		loader = new UserRuleLoader(storage, service);
	};
	setup(async () => {
		e = await environment();
		start();
	});
	teardown(async () => {
		loader.dispose();
		await service.dispose();
		await e.cleanup();
	});

	const write = async (name: string, check: string) => {
		const uri = vscode.Uri.file(path.join(e.root, name + '.js'));
		await fsp.writeFile(uri.fsPath, `module.exports = { apiVersion: 1, execution: 'host',
			rule: { ...${JSON.stringify(rule(id, { title: name }))}, check() { ${check} } } };`);
		return uri;
	};
	const install = async () => {
		assert.equal((await loader.importScript(await write('Старое', 'return [];'))).status, 'added');
		const [current] = await storage.list();
		const candidate = await write('Новое', 'throw new Error("test check failure");');
		return { current, candidate, oldBinding: service['rules'].bindingOf(id) };
	};

	test('ID-020-08-0003: отмена удаляет копию и кеш модуля, не трогая установленные настройки и binding', async () => {
		const { current, candidate, oldBinding } = await install();
		const previous = service.getSettings(e.root);
		let moduleId: string | undefined;
		assert.deepEqual(await loader.importScript(candidate, async () => {
			const copy = (await storage.list()).find(item => item.fsPath !== current.fsPath);
			assert.ok(copy);
			moduleId = nativeRequire.resolve(copy.fsPath);
			assert.ok(nativeRequire.cache[moduleId]);
			return false;
		}), { status: 'cancelled' });
		assert.ok(moduleId);
		assert.equal(nativeRequire.cache[moduleId], undefined);
		assert.strictEqual(service['rules'].bindingOf(id), oldBinding);
		assert.deepEqual(service.getSettings(e.root), previous);
		assert.deepEqual((await storage.list()).map(file => file.fsPath), [current.fsPath]);
	});

	test('ID-038-08-0001: при отказе удаления после отмены кандидат исчезает из кеша без повторной попытки', async () => {
		const { current, candidate, oldBinding } = await install();
		const previous = service.getSettings(e.root);
		const failure = new Error('unlink failed');
		const attempts: string[] = [];
		storage.removeCopy = async file => {
			attempts.push(file.fsPath);
			throw failure;
		};
		await assert.rejects(loader.importScript(candidate, async () => false), (error: Error) => {
			assert.strictEqual(error.cause, failure);
			assert.match(error.message, /unlink failed/);
			assert.equal(attempts.length, 1);
			assert.ok(error.message.includes(attempts[0]));
			return true;
		});
		const copy = (await storage.list()).find(file => file.fsPath !== current.fsPath);
		assert.ok(copy);
		assert.equal(attempts[0], copy.fsPath);
		assert.equal(nativeRequire.cache[nativeRequire.resolve(copy.fsPath)], undefined);
		assert.strictEqual(service['rules'].bindingOf(id), oldBinding);
		assert.deepEqual(service.getSettings(e.root), previous);
	});

	test('ID-020-08-0005: сбои настроек и переименования, а также сбой перед commit восстанавливают рабочую копию', async () => {
		const { current, candidate, oldBinding } = await install();
		const oldSettings = service.getSettings(e.root), before = await fsp.readFile(current.fsPath);
		const provider = service['settings'], registry = service['rules'];
		const save = provider.replaceRuleSettings, retire = storage.retire, update = registry.updateUserRule;
		const resumes: [string, typeof oldBinding][] = [];
		service['recheckUserRule'] = (ruleId, binding) => { resumes.push([ruleId, binding]); };
		const stillInstalled = async () => {
			assert.strictEqual(registry.bindingOf(id), oldBinding);
			assert.equal(registry.get(id)?.title, 'Старое');
			assert.deepEqual(service.getSettings(e.root), oldSettings);
			assert.deepEqual(await fsp.readFile(current.fsPath), before);
			assert.deepEqual(await fsp.readdir(storage.directory.fsPath), [path.basename(current.fsPath)]);
		};
		provider.replaceRuleSettings = async () => { throw new Error('test settings write failure'); };
		try { await assert.rejects(loader.importScript(candidate, yes), /test settings write failure/); }
		finally { provider.replaceRuleSettings = save; }
		await stillInstalled();
		assert.deepEqual(resumes, []);
		storage.retire = () => { throw new Error('test rename failure'); };
		try { await assert.rejects(loader.importScript(candidate, yes), /test rename failure/); }
		finally { storage.retire = retire; }
		await stillInstalled();
		assert.deepEqual(resumes, [[id, oldBinding]]);
		registry.updateUserRule = () => {
			assert.equal(fs.existsSync(current.fsPath), false);
			assert.equal(fs.existsSync(current.fsPath + '.replacing'), true);
			assert.strictEqual(registry.bindingOf(id), oldBinding);
			throw new Error('test abort before commit');
		};
		try { await assert.rejects(loader.importScript(candidate, yes), /test abort before commit/); }
		finally { registry.updateUserRule = update; }
		await stillInstalled();
		assert.deepEqual(resumes, [[id, oldBinding], [id, oldBinding]]);
	});

	test('ID-020-08-0005 ID-020-08-0006: commit переживает ошибки уведомления, check и очистки, восстановление загружает только новую версию', async () => {
		const logged: string[] = [];
		const { UserRuleLoader: LoggedLoader } = await loadSubject<{ UserRuleLoader: typeof UserRuleLoader }>('userRules/userRuleLoader.ts', {
			'node:path': path, 'node:module': { createRequire }, 'node:util': { inspect }, './ruleModule': ruleModule,
			'../../../shared/workspaceTrust': trust, '../../../shared/logger': { logger: { scope: () => ({
				error: (line: string) => logged.push(line),
			}) } },
		}, { __filename });
		loader.dispose();
		loader = new LoggedLoader(storage, service);
		const { current, candidate, oldBinding } = await install();
		const registry = service['rules'], event = service['rulesEmitter'];
		const oldModule = nativeRequire.resolve(current.fsPath);
		const remove = storage.removeCopy.bind(storage);
		storage.removeCopy = async file => {
			if (file.fsPath.endsWith('.replacing')) { throw new Error('test cleanup failure'); }
			await remove(file);
		};
		const fire = event.fire;
		event.fire = () => { throw new Error('test notification failure'); };
		const retire = storage.retire.bind(storage);
		let bindingAfterRename: typeof oldBinding;
		storage.retire = file => {
			const retired = retire(file);
			queueMicrotask(() => { bindingAfterRename = registry.bindingOf(id); });
			return retired;
		};
		try { assert.deepEqual(await loader.importScript(candidate, yes), { status: 'updated', ruleId: id, title: 'Новое' }); }
		finally { event.fire = fire; }
		assert.notStrictEqual(registry.bindingOf(id), oldBinding);
		assert.strictEqual(bindingAfterRename, registry.bindingOf(id));
		assert.equal(nativeRequire.cache[oldModule], undefined);
		assert.throws(() => registry.get(id)!.check({} as never), /test check failure/);
		assert.equal((await storage.list()).length, 1);
		assert.equal(fs.existsSync(current.fsPath + '.replacing'), true);
		assert.match(logged.join('\n'), /Очистка заменённого скрипта.*\.replacing.*test cleanup failure/);
		loader.dispose();
		await service.dispose();
		start();
		assert.deepEqual(await loader.restore(), { loaded: 1, errors: [] });
		assert.deepEqual(service.listRules().filter(item => item.id === id).map(item => item.title), ['Новое']);
	});
});
