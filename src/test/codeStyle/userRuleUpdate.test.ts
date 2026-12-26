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

	const write = async (name: string, check: string, version = '1.0.0') => {
		const uri = vscode.Uri.file(path.join(e.root, name + '.js'));
		const definition = rule(id, { title: name, version, execution: 'host' });
		await fsp.writeFile(uri.fsPath, `module.exports = { ...${JSON.stringify(definition)}, check() { ${check} } };`);
		return uri;
	};
	const install = async () => {
		assert.equal((await loader.importScript(await write('Старое', 'return [];'))).status, 'added');
		const [current] = await storage.list();
		const candidate = await write('Новое', 'throw new Error("test check failure");');
		return { current, candidate, oldBinding: service['rules'].bindingOf(id) };
	};
	const pendingPath = async () => {
		const pending = (await fsp.readdir(storage.directory.fsPath)).filter(name => name.endsWith('.pending.cjs'));
		assert.equal(pending.length, 1);
		return path.join(storage.directory.fsPath, pending[0]);
	};

	test('ID-039-02-0002: повтор, обновление и возврат версии требуют отдельного подтверждения', async () => {
		await install();
		for (const [previous, version] of [['1.0.0', '1.0.0'], ['1.0.0', '2.0.0'], ['2.0.0', '0.9.0']]) {
			const before = service['rules'].revisionOf(id)!;
			const candidate = await write('Кандидат', 'return [];', version);
			const confirmations: string[][] = [];
			const result = await loader.importScript(candidate, async prompt => {
				confirmations.push([prompt.previousVersion, prompt.version]);
				return true;
			});
			assert.deepEqual(confirmations, [[previous, version]]);
			assert.equal(result.status, 'updated');
			assert.equal(service['rules'].get(id)?.version, version);
			assert.ok(service['rules'].revisionOf(id)! > before);
			assert.equal((await storage.list()).length, 1);
		}
	});

	test('ID-039-02-0004: подтверждение устарело при одновременной замене той же версии', async () => {
		const { candidate } = await install();
		const concurrent = await write('Параллельное', 'return [];');
		await assert.rejects(loader.importScript(candidate, async () => {
			assert.equal((await loader.importScript(concurrent, yes)).status, 'updated');
			return true;
		}), /уже изменилось/);
		assert.equal(service['rules'].get(id)?.title, 'Параллельное');
		assert.equal((await storage.list()).length, 1);
	});

	test('ID-039-02-0004: подмена байтов до подтверждения не меняет рабочую копию и привязку', async () => {
		const { current, candidate, oldBinding } = await install();
		const bytes = await fsp.readFile(current.fsPath);
		for (const execution of ['host', 'worker']) {
			await fsp.appendFile(candidate.fsPath, `\nmodule.exports.execution = '${execution}';`);
			await assert.rejects(loader.importScript(candidate, async () => {
				await fsp.appendFile(await pendingPath(), '\n// изменено после загрузки');
				return true;
			}), /Скрипт изменился/);
			assert.strictEqual(service['rules'].bindingOf(id), oldBinding);
			assert.deepEqual(await fsp.readdir(storage.directory.fsPath), [path.basename(current.fsPath)]);
			assert.deepEqual(await fsp.readFile(current.fsPath), bytes);
		}
	});

	test('ID-020-08-0003: отмена удаляет копию и кеш модуля, не трогая установленные настройки и binding', async () => {
		const { current, candidate, oldBinding } = await install();
		const previous = service.getSettings(e.root);
		const bytes = await fsp.readFile(current.fsPath);
		for (const revokeTrust of [false, true]) {
			let moduleId: string | undefined;
			trust.setWorkspaceTrustProbe(() => true);
			try {
				const result = loader.importScript(candidate, async () => {
					assert.deepEqual((await storage.list()).map(file => file.fsPath), [current.fsPath]);
					moduleId = nativeRequire.resolve(await pendingPath());
					assert.ok(nativeRequire.cache[moduleId]);
					if (revokeTrust) { trust.setWorkspaceTrustProbe(() => false); }
					return revokeTrust;
				});
				if (revokeTrust) { await assert.rejects(result, /довер/); }
				else { assert.deepEqual(await result, { status: 'cancelled' }); }
				assert.ok(moduleId, String(revokeTrust));
				assert.equal(nativeRequire.cache[moduleId], undefined);
				assert.equal(fs.existsSync(moduleId), false);
				assert.strictEqual(service['rules'].bindingOf(id), oldBinding);
				assert.equal(service['rules'].get(id)?.title, 'Старое');
				assert.deepEqual(service.getSettings(e.root), previous);
				assert.deepEqual(await fsp.readFile(current.fsPath), bytes);
				assert.deepEqual(await fsp.readdir(storage.directory.fsPath), [path.basename(current.fsPath)]);
				assert.deepEqual((await storage.list()).map(file => file.fsPath), [current.fsPath]);
			} finally { trust.setWorkspaceTrustProbe(); }
		}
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
		assert.deepEqual((await storage.list()).map(file => file.fsPath), [current.fsPath]);
		assert.match(attempts[0], /\.pending\.cjs$/);
		assert.equal(nativeRequire.cache[nativeRequire.resolve(attempts[0])], undefined);
		assert.strictEqual(service['rules'].bindingOf(id), oldBinding);
		assert.deepEqual(service.getSettings(e.root), previous);
		loader.dispose();
		await service.dispose();
		start();
		assert.deepEqual(await loader.restore(), { loaded: 1, errors: [] });
		assert.equal(service['rules'].get(id)?.title, 'Старое');
	});

	test('ID-039-02-0004: отказ регистрации и удаления не оставляет новую копию активной', async () => {
		const { current, candidate, oldBinding } = await install();
		const registry = service['rules'];
		const update = registry.updateUserRule;
		registry.updateUserRule = () => {
			const files = fs.readdirSync(storage.directory.fsPath);
			assert.ok(files.includes(path.basename(current.fsPath) + '.replacing'));
			assert.ok(files.some(name => /^[a-f0-9-]+\.cjs$/.test(name)));
			throw new Error('test-register');
		};
		storage.removeCopy = async () => { throw new Error('test-unlink'); };
		try { await assert.rejects(loader.importScript(candidate, yes), /test-register.*test-unlink/); }
		finally { registry.updateUserRule = update; }
		assert.deepEqual((await storage.list()).map(file => file.fsPath), [current.fsPath]);
		assert.equal(nativeRequire.cache[nativeRequire.resolve(await pendingPath())], undefined);
		assert.strictEqual(registry.bindingOf(id), oldBinding);
		loader.dispose();
		await service.dispose();
		start();
		assert.deepEqual(await loader.restore(), { loaded: 1, errors: [] });
		assert.equal(service['rules'].get(id)?.title, 'Старое');
	});

	test('ID-020-08-0005: сбои настроек и переименования, а также сбой перед commit восстанавливают рабочую копию', async () => {
		const { current, candidate, oldBinding } = await install();
		const oldSettings = service.getSettings(e.root), before = await fsp.readFile(current.fsPath);
		const provider = service['settings'], registry = service['rules'];
		const save = provider.replaceRuleSettings, retire = storage.retire, update = registry.updateUserRule, move = storage.move;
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
		let moduleId: string | undefined;
		storage.move = (from, to) => {
			if (from.fsPath.endsWith('.pending.cjs') && to.fsPath === storage.activeUri(from).fsPath) {
				assert.equal(fs.existsSync(current.fsPath), false);
				assert.equal(fs.existsSync(current.fsPath + '.replacing'), true);
				moduleId = nativeRequire.resolve(from.fsPath);
				assert.ok(nativeRequire.cache[moduleId]);
				throw new Error('test publish failure');
			}
			move.call(storage, from, to);
		};
		try { await assert.rejects(loader.importScript(candidate, yes), /test publish failure/); }
		finally { storage.move = move; }
		assert.ok(moduleId);
		assert.equal(nativeRequire.cache[moduleId], undefined);
		await stillInstalled();
		assert.deepEqual(resumes, [[id, oldBinding], [id, oldBinding]]);
		registry.updateUserRule = () => {
			assert.equal(fs.existsSync(current.fsPath), false);
			assert.equal(fs.existsSync(current.fsPath + '.replacing'), true);
			assert.strictEqual(registry.bindingOf(id), oldBinding);
			throw new Error('test abort before commit');
		};
		try { await assert.rejects(loader.importScript(candidate, yes), /test abort before commit/); }
		finally { registry.updateUserRule = update; }
		await stillInstalled();
		assert.deepEqual(resumes, [[id, oldBinding], [id, oldBinding], [id, oldBinding]]);
		loader.dispose();
		await service.dispose();
		start();
		assert.deepEqual(await loader.restore(), { loaded: 1, errors: [] });
		assert.deepEqual(service.listRules().filter(item => item.id === id).map(item => item.title), ['Старое']);
	});

	test('ID-020-08-0005 ID-020-08-0006: commit переживает ошибки уведомления, check и очистки, восстановление загружает только новую версию', async () => {
		const logged: string[] = [];
		let loads = 0;
		const { UserRuleLoader: LoggedLoader } = await loadSubject<{ UserRuleLoader: typeof UserRuleLoader }>('userRules/userRuleLoader.ts', {
			'node:path': path, 'node:module': { createRequire(file: string) { loads++; return createRequire(file); } },
			'node:util': { inspect }, './ruleModule': ruleModule,
			'../../../shared/workspaceTrust': trust, '../../../shared/logger': { logger: { scope: () => ({
				error: (line: string) => logged.push(line),
			}) } },
		}, { __filename });
		loader.dispose();
		loader = new LoggedLoader(storage, service);
		assert.equal(loads, 0);
		const { current, candidate, oldBinding } = await install();
		assert.equal(loads, 1);
		const registry = service['rules'], event = service['rulesEmitter'];
		const oldModule = nativeRequire.resolve(current.fsPath).replace(/\.cjs$/, '.pending.cjs');
		assert.strictEqual(nativeRequire.cache[oldModule]?.exports, registry.get(id));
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
		assert.equal(loads, 2);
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
