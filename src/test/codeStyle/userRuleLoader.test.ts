import * as assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as syncFs from 'node:fs';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CodeStyleService } from '../../features/codeStyle/service';
import { PLATFORM_TOOLS_VERSION } from '../../features/codeStyle/core/ruleCatalog/ruleVersions';
import { runTarget } from '../../features/codeStyle/execution/targetRunner';
import type { TargetData } from '../../features/codeStyle/core/requests/targetData';
import { WorkerRules } from '../../features/codeStyle/workers/workerRules';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { UserRuleLoader } from '../../features/codeStyle/userRules/userRuleLoader';
import { UserRuleStorage } from '../../features/codeStyle/userRules/userRuleStorage';
import { setWorkspaceTrustProbe } from '../../shared/workspaceTrust';
import { cleanupTestWorkspace, createTestWorkspace } from '../fixtures/helpers/testWorkspace';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { deferred, effective, environment, finishCleanups, rule, token } from './helpers';
import { globalSettings } from './workspaceFixture';
import { projectKeyOf } from '../../features/codeStyle/core/identity';
import { loadSubject } from './loadSubject';

const nativeRequire = createRequire(__filename);
const script = (id = 'test-script', title = 'Тест загрузчика') =>
	`module.exports = { ...${JSON.stringify(rule(id, { title }))},
		origin: 'builtin', check() { throw new Error('Проверка вызвана при импорте'); } };`;

suite('Code Style: загрузчик пользовательских скриптов', () => {
	let root: string;
	let service: CodeStyleService;
	let storage: UserRuleStorage;
	let loader: UserRuleLoader;
	let saved: ReturnType<typeof globalSettings> | undefined;
	const start = () => {
		const context = createMockExtensionContext(root, root);
		service = new CodeStyleService(context, new WorkerPool(fixturePath('../../../out/codeStyle/worker.js')));
		storage = new UserRuleStorage(context.globalStorageUri);
		loader = new UserRuleLoader(storage, service);
	};
	const write = async (source: string, name = 'выбранный.JS') => {
		const uri = vscode.Uri.file(path.join(root, name));
		await fs.writeFile(uri.fsPath, source);
		return uri;
	};
	setup(async () => {
		root = await createTestWorkspace({ template: 'empty-project' });
		saved = undefined;
		start();
	});
	teardown(async function () {
		await finishCleanups([], [() => loader.dispose(), () => service.dispose(),
			() => saved?.restore(), () => setWorkspaceTrustProbe(), () => cleanupTestWorkspace(root)], this.currentTest?.err);
	});

	const oldScript = (id: string) => script(id) + 'module.exports.apiVersion = 2;';

	for (const mode of ['cancel', 'candidate', 'old-changed', 'pending-changed', 'publish', 'register', 'busy-backup']) {
		test('#124: отмена замены v2 и повторный импорт, ' + mode, async () => {
			const dir = storage.directory.fsPath, id = 'obsolete';
			const old = path.join(dir, 'old.cjs'), legacy = oldScript(id), backup = old + '.replacing';
			const keys = ['codeStyle.rules', 'codeStyle.projectRules'];
			const inherited = { [id]: { enabled: false, severity: 'error' } };
			const projects = { [projectKeyOf(root)]: { [id]: { severity: 'hint' } } };
			saved = globalSettings(keys);
			await saved.write(keys[0], inherited);
			await saved.write(keys[1], projects);
			const persisted = () => keys.map(key => vscode.workspace.getConfiguration('1c-platform-tools').inspect(key)?.globalValue);
			assert.deepEqual(persisted(), [inherited, projects]);
			await fs.mkdir(dir, { recursive: true });
			await fs.writeFile(old, legacy);
			const restored = await loader.restore();
			assert.equal(restored.loaded, 0);
			assert.equal(restored.needsMigration, true);
			assert.equal(restored.errors.length, 1);
			assert.match(restored.errors[0], /old\.cjs.*obsolete.*apiVersion.*3.*2.*API 3.*ID/);
			assert.equal(nativeRequire.cache[nativeRequire.resolve(old)], undefined);
			const next = script(id) + 'module.exports.version = "2.1.0";';
			const source = await write(next);
			const add = service.addUserRule.bind(service);
			let occupied: string | undefined;
			if (mode === 'register') { service.addUserRule = () => { throw new Error('register failed'); }; }
			if (mode === 'busy-backup') { await fs.writeFile(backup, 'occupied'); }
			try {
				if (mode === 'candidate') {
					await assert.rejects(loader.importScript(await write(oldScript(id), 'bad.js'),
						async () => assert.fail('Невалидный кандидат дошёл до подтверждения')), /apiVersion.*3.*2/);
				} else {
					const result = loader.importScript(source, async info => {
						assert.deepEqual(info, { ruleId: id, title: 'Тест загрузчика', previousVersion: '1.0.0',
							version: '2.1.0', inactive: true });
						if (mode === 'old-changed') { await fs.appendFile(old, '//changed'); }
						if (mode === 'pending-changed' || mode === 'publish') {
							const pending = (await fs.readdir(dir)).filter(name => name.endsWith('.pending.cjs'));
							assert.equal(pending.length, 1);
							const file = vscode.Uri.file(path.join(dir, pending[0]));
							if (mode === 'pending-changed') { await fs.appendFile(file.fsPath, '//changed'); }
							else {
								occupied = storage.activeUri(file).fsPath;
								await fs.writeFile(occupied, 'concurrent', { flag: 'wx' });
							}
						}
						return mode !== 'cancel';
					});
					if (mode === 'cancel') { assert.deepEqual(await result, { status: 'cancelled' }); }
					else {
						await assert.rejects(result, mode === 'register' ? /register failed/ :
							mode === 'busy-backup' || mode === 'publish' ? /EEXIST/ : mode === 'old-changed' ? /уже изменилось/ : /изменился во время импорта/);
					}
				}
			} finally { service.addUserRule = add; }
			assert.equal(await fs.readFile(old, 'utf8'), legacy + (mode === 'old-changed' ? '//changed' : ''));
			assert.equal(await fs.readFile(source.fsPath, 'utf8'), next);
			assert.equal(service['rules'].get(id), undefined);
			assert.deepEqual(persisted(), [inherited, projects]);
			if (mode === 'publish') {
				assert.ok(occupied);
				assert.equal(await fs.readFile(occupied, 'utf8'), 'concurrent');
				await fs.unlink(occupied);
			}
			if (mode === 'busy-backup') {
				assert.equal(await fs.readFile(backup, 'utf8'), 'occupied');
				await fs.unlink(backup);
			}
			assert.deepEqual(await fs.readdir(dir), ['old.cjs']);
			if (mode === 'old-changed') { await fs.writeFile(old, legacy); }
			assert.equal((await loader.importScript(source, async () => true)).status, 'updated');
			assert.equal(service['rules'].get(id)?.version, '2.1.0');
			const settings = service.getSettings(root)?.rules[id];
			assert.deepEqual([settings?.configuredEnabled, settings?.severity], [false, 'hint']);
			assert.equal(await fs.readFile(backup, 'utf8'), legacy);
			const files = await storage.list();
			assert.equal(files.length, 1);
			assert.equal(await fs.readFile(files[0].fsPath, 'utf8'), next);
		});
	}

	test('#124: конкурирующая установка v3 не перезаписывается после подтверждения', async () => {
		const id = 'obsolete', dir = storage.directory.fsPath;
		await fs.mkdir(dir, { recursive: true });
		await fs.writeFile(path.join(dir, 'old.cjs'), oldScript(id));
		const candidate = await write(script(id)), other = script(id, 'Concurrent');
		await assert.rejects(loader.importScript(candidate, async () => {
			assert.equal((await loader.importScript(await write(other, 'other.js'), async () => true)).status, 'updated');
			return true;
		}), /уже изменилось/);
		const files = await storage.list();
		assert.equal(files.length, 1);
		assert.equal((await fs.readdir(dir)).length, 2);
		assert.equal(await fs.readFile(files[0].fsPath, 'utf8'), other);
		assert.equal(service['rules'].get(id)?.title, 'Concurrent');
	});

	test('#124: старый встроенный ID, повреждённые экспорты и свежий импорт v2 не создают замену', async () => {
		const builtin = service.listRules().find(item => item.origin === 'builtin')!.id;
		const dir = storage.directory.fsPath;
		await fs.mkdir(dir, { recursive: true });
		const cases = [oldScript(builtin), oldScript('wrapped') + 'module.exports.rule = {};',
			oldScript('invalid') + 'delete module.exports.check;', oldScript('unknown') + 'module.exports.apiVersion = 4;'];
		for (const [i, body] of cases.entries()) { await fs.writeFile(path.join(dir, i + '.cjs'), body); }
		const result = await loader.restore();
		assert.equal(result.loaded, 0);
		assert.equal(result.needsMigration, undefined);
		assert.equal(result.errors.length, cases.length);
		assert.equal(result.errors.filter(reason => reason.includes(builtin) && reason.includes('встроенное')).length, 1);
		await assert.rejects(loader.importScript(await write(script(builtin))), /встроенное/);
		await assert.rejects(loader.importScript(await write(oldScript('fresh'))), /apiVersion.*3.*2/);
		assert.equal((await fs.readdir(dir)).length, cases.length);
		for (const id of ['fresh', 'invalid', 'unknown', 'wrapped']) {
			const loaded = await loader.importScript(await write(script(id)), async () => assert.fail('Unexpected replacement of ' + id));
			assert.equal(loaded.status, 'added');
		}
		for (const [i, body] of cases.entries()) { assert.equal(await fs.readFile(path.join(dir, i + '.cjs'), 'utf8'), body); }
	});

	test('ID-047: отклоняет старую копию и восстанавливает пять правил без дублирования и сброса настроек', async () => {
		const id = 'right-delete';
		const source = (name: string) => vscode.Uri.file(fixturePath('..', '..', '..', 'user-rules', name + '.js'));
		const legacy = script(id) + "module.exports.requires = ['readRoleRights'];";
		await fs.mkdir(storage.directory.fsPath, { recursive: true });
		const old = path.join(storage.directory.fsPath, 'legacy.cjs');
		await fs.writeFile(old, legacy);
		await fs.writeFile(path.join(storage.directory.fsPath, 'valid.cjs'), script('valid'));
		const original = vscode.workspace.getConfiguration;
		const options = { excludeRoleNamePattern: 'Saved' };
		vscode.workspace.getConfiguration = (section, scope) => {
			const config = original(section, scope);
			return section === '1c-platform-tools' ? { ...config, get: (key: string, fallback?: unknown) =>
				key === 'codeStyle.rules' ? { [id]: { options } } : config.get(key, fallback) } as vscode.WorkspaceConfiguration : config;
		};
		try {
			const restored = await loader.restore();
			assert.equal(restored.loaded, 1);
			assert.equal(restored.errors.length, 1);
			assert.match(restored.errors[0], /requires.*readRoleRights/);
			assert.ok(service['rules'].get('valid'));
			assert.equal(service['rules'].get(id), undefined);
			const names = [id, 'right-interactive-delete', 'right-predefined-data-deletion',
				'right-subordinate-register-update', 'right-related-role-consistency'];
			for (const name of names) { assert.equal((await loader.importScript(source(name))).status, 'added'); }
			assert.equal(service.getSettings(root)?.rules[id].options.excludeRoleNamePattern, 'Saved');
			loader.dispose();
			await service.dispose();
			start();
			const again = await loader.restore();
			assert.equal(again.loaded, names.length + 1);
			assert.equal(again.errors.length, 1);
			assert.equal(await fs.readFile(old, 'utf8'), legacy);
			assert.equal(service.getSettings(root)?.rules[id].options.excludeRoleNamePattern, 'Saved');
			for (const name of names) { assert.equal(service.listRules().filter(item => item.id === name).length, 1); }
		} finally { vscode.workspace.getConfiguration = original; }
	});

	test('Импорт регистрирует сохранённый CommonJS-файл один раз и восстанавливает его после удаления оригинала', async () => {
		const source = await write(script());
		assert.deepEqual(await loader.restore(), { loaded: 0, errors: [] });
		const events: string[] = [];
		service.onDidChangeRules(e => events.push(e.kind));
		assert.deepEqual(await loader.importScript(source), { status: 'added', ruleId: 'test-script', title: 'Тест загрузчика' });
		assert.deepEqual(events, ['added']);
		assert.equal(service.listRules().find(item => item.id === 'test-script')?.origin, 'user');
		assert.deepEqual((await service.getScanState()).scans, []);
		const files = await storage.list();
		assert.equal(files.length, 1);
		const copy = files[0];
		assert.notEqual(copy.fsPath, source.fsPath);
		assert.match(path.basename(copy.fsPath), /^[a-f0-9-]+\.cjs$/);
		assert.equal(await fs.readFile(copy.fsPath, 'utf8'), script());
		const binding = service['rules'].bindingOf('test-script');
		assert.ok(binding?.kind === 'module');
		assert.equal(binding.path, copy.fsPath);
		assert.equal(binding.fingerprint, crypto.createHash('sha256').update(script()).digest('hex'));
		const moduleId = nativeRequire.resolve(copy.fsPath).replace(/\.cjs$/, '.pending.cjs');
		assert.strictEqual(nativeRequire.cache[moduleId]?.exports, service['rules'].get('test-script'));
		assert.equal(nativeRequire.cache[nativeRequire.resolve(copy.fsPath)], undefined);
		await fs.unlink(source.fsPath);
		loader.dispose();
		await service.dispose();
		assert.equal(nativeRequire.cache[moduleId], undefined);
		start();
		assert.deepEqual(await loader.restore(), { loaded: 1, errors: [] });
		assert.equal(service.listRules().find(item => item.id === 'test-script')?.title, 'Тест загрузчика');
		assert.strictEqual(nativeRequire.cache[nativeRequire.resolve(copy.fsPath)]?.exports, service['rules'].get('test-script'));
	});

	test('ID-020-08-0004: ошибочные файлы и встроенный ID сохраняют установленные правила, настройки и файлы', async () => {
		await loader.importScript(await write(script()));
		const previous = service.listRules();
		const settings = service.getSettings(root);
		const files = await storage.list();
		const names = (await fs.readdir(storage.directory.fsPath)).sort();
		const builtin = previous.find(item => item.origin === 'builtin')!.id;
		const cases: [string, RegExp][] = [
			['const =', /SyntaxError/], ['throw new Error("test-error")', /test-error/],
			['throw Symbol("script-error")', /Symbol\(script-error\)/],
			['module.exports = []', /apiVersion/], ['module.exports = { apiVersion: 3 }', /\bid\b/],
			[script('promise-export') + 'module.exports = Object.assign(Promise.resolve(), module.exports);', /apiVersion/],
			['module.exports = { apiVersion: 1, rule: [] }', /apiVersion.*3.*1/],
			[script() + 'module.exports = { apiVersion: 1, rule: module.exports };', /apiVersion.*3.*1/],
			[script() + 'module.exports.requires = ["read", "read"];', /requires.*read/],
			[script() + 'module.exports.requires = [, "read"];', /requires/],
			[script() + 'module.exports.requires = ["unknown", "constructor", "toString", "__proto__"];',
				/requires.*unknown.*constructor.*toString.*__proto__/],
			[script('invalid') + 'module.exports.execution = "other";', /execution/],
			[script('invalid id'), /Некорректное определение/],
			[script(builtin, 'Дубликат'), new RegExp(`Нельзя заменить встроенное правило Code Style: ${builtin}`)],
		];
		for (const [source, reason] of cases) {
			await assert.rejects(loader.importScript(await write(source)), reason);
			assert.deepEqual(await storage.list(), files);
			assert.deepEqual((await fs.readdir(storage.directory.fsPath)).sort(), names);
			assert.deepEqual(service.listRules(), previous);
			assert.deepEqual(service.getSettings(root), settings);
		}
		await assert.rejects(loader.importScript(await write(script('wrong-extension'), 'правило.txt')), /расширением/);
		assert.deepEqual(await storage.list(), files);
		assert.deepEqual((await fs.readdir(storage.directory.fsPath)).sort(), names);
		assert.deepEqual(service.listRules(), previous);
		assert.deepEqual(service.getSettings(root), settings);
	});

	test('ID-039-02-0001: допуск зависит от выпуска расширения, справочная версия 1С не ограничивает импорт', async () => {
		const candidate = script() + 'module.exports.platformVersion = "1С 99.0 и новее";';
		const required = '9999.0.0';
		await assert.rejects(loader.importScript(await write(candidate + `module.exports.minPlatformToolsVersion = "${required}";`)),
			(error: Error) => {
				for (const field of ['test-script', 'minPlatformToolsVersion', PLATFORM_TOOLS_VERSION, required]) {
					assert.ok(error.message.includes(field), error.message);
				}
				return true;
			});
		assert.equal(service['rules'].get('test-script'), undefined);
		const accepted = await write(candidate + `module.exports.minPlatformToolsVersion = "${PLATFORM_TOOLS_VERSION}";`, 'rule.cjs');
		assert.equal((await loader.importScript(accepted)).status, 'added');
		assert.equal(service['rules'].get('test-script')?.platformVersion, '1С 99.0 и новее');
	});

	test('Неверную кодировку отклоняем до исполнения верхнего уровня', async () => {
		const source = await write('throw new Error("executed"); //');
		await fs.appendFile(source.fsPath, Buffer.from([0xff]));
		await assert.rejects(loader.importScript(source), /UTF-8/);
		assert.deepEqual(await storage.list(), []);
	});

	test('ID-042-11-0001: файловая ревизия выдерживает отказ замены и позднюю инвалидацию', async () => {
		const marker = path.join(root, 'executed.txt');
		const count = `require('node:fs').appendFileSync(${JSON.stringify(marker)}, 'x');`;
		const uri = await write(count + script('cached', 'Первая версия'), 'revision.cjs');
		const moduleId = nativeRequire.resolve(uri.fsPath);
		const cache = new WorkerRules();
		const first = { kind: 'module', id: 'cached', path: uri.fsPath,
			fingerprint: fingerprint(uri.fsPath), definitionRevision: 1 } as const;
		const definition = cache.load(first);
		assert.equal(definition.title, 'Первая версия');
		assert.strictEqual(cache.load(first), definition);
		const previous = nativeRequire.cache[moduleId];
		assert.strictEqual(previous?.exports, definition);
		for (const broken of ['throw Error("broken");', script('other')]) {
			await fs.writeFile(uri.fsPath, count + broken);
			assert.throws(() => cache.load({ ...first, definitionRevision: 2, fingerprint: fingerprint(uri.fsPath) }),
				/broken|Поле id/);
			assert.strictEqual(nativeRequire.cache[moduleId], previous);
			assert.strictEqual(cache.load(first), definition);
		}
		await fs.writeFile(uri.fsPath, count + script('cached', 'Вторая версия'));
		assert.throws(() => cache.load({ ...first, definitionRevision: 2 }), { code: 'userRuleVersionMismatch' });
		const second = { ...first, fingerprint: fingerprint(uri.fsPath), definitionRevision: 2 };
		const updated = cache.load(second);
		assert.equal(updated.title, 'Вторая версия');
		cache.invalidate(first.id, first.definitionRevision);
		assert.strictEqual(cache.load(second), updated);
		assert.strictEqual(nativeRequire.cache[moduleId]?.exports, updated);
		assert.equal(await fs.readFile(marker, 'utf8'), 'xxxx');
		cache.invalidate(second.id, second.definitionRevision);
		assert.equal(nativeRequire.cache[moduleId], undefined);
	});

	test('Кеш модуля разделяет определение между проектами и применяет настройки текущей цели', async () => {
		const file = await write(script('project-options') + `
			module.exports.check = ctx => [{message: ctx.settings.options.name, location: {uri: ctx.target.uri,
				range: {start: {line: 0, character: 0}, end: {line: 0, character: 0}}}}];`, 'options.cjs');
		const e = await environment(), cache = new WorkerRules();
		const ref = { kind: 'module', id: 'project-options', definitionRevision: 1, path: file.fsPath,
			fingerprint: fingerprint(file.fsPath) } as const;
		try {
			let firstDefinition: ReturnType<typeof cache.load> | undefined;
			for (const name of ['first', 'second']) {
				const binding = { ...ref, settings: { ...effective, options: { name } } };
				const data: TargetData = { project: { ...e.project, key: name }, target: { ...e.target, projectKey: name },
					sourceVersion: '1', targetUri: e.target.uri, prefetched: {} };
				let definition: ReturnType<typeof cache.load> | undefined;
				const result = await runTarget(data, [binding], item => definition = cache.load(item), token, () => token, () => assert.fail());
				assert.equal(result.length, 1, name);
				assert.equal(result[0].status, 'completed', name);
				assert.deepEqual(result[0].issues.map(issue => issue.message), [name]);
				assert.ok(definition, name);
				if (name === 'first') { firstDefinition = definition; }
				else { assert.strictEqual(definition, firstDefinition); }
				binding.path += '.changed';
				assert.strictEqual(cache.load(ref), definition);
			}
		} finally { cache.invalidate(ref.id, ref.definitionRevision); await e.cleanup(); }
	});

	test('Импорт отклоняет host до замены, программное обновление снимает привязку', async () => {
		await loader.importScript(await write(script('module-rule')));
		const original = service['rules'].bindingOf('module-rule');
		assert.equal(original?.kind, 'module');
		const candidate = await write(script('module-rule') + "module.exports.execution = 'host';");
		await assert.rejects(loader.importScript(candidate, async () => assert.fail('Не запрашивать подтверждение')), /execution.*worker/);
		assert.strictEqual(service['rules'].bindingOf('module-rule'), original);
		await service.updateUserRule(rule('module-rule'));
		assert.equal(service['rules'].bindingOf('module-rule')?.kind, 'unbound');
	});

	test('Ошибка чтения или записи завершает импорт до регистрации', async () => {
		const previous = service.listRules();
		await assert.rejects(loader.importScript(vscode.Uri.file(path.join(root, 'missing.js'))));
		// Заменяем каталог обычным файлом для воспроизводимого отказа записи на всех ОС.
		await fs.mkdir(path.dirname(storage.directory.fsPath), { recursive: true });
		await fs.writeFile(storage.directory.fsPath, 'занято');
		await assert.rejects(loader.importScript(await write(script())));
		assert.deepEqual(service.listRules(), previous);
		assert.equal(await fs.readFile(storage.directory.fsPath, 'utf8'), 'занято');
		loader.dispose();
		loader = new UserRuleLoader(storage, service);
		await assert.rejects(loader.restore());
	});

	test('Схема профиля vscode-userdata указывает на его дисковый каталог, виртуальная схема отклоняется', async () => {
		const profileStorage = vscode.Uri.file(path.join(root, 'User', 'globalStorage', 'extension'));
		const source = await write(script());
		loader.dispose();
		storage = new UserRuleStorage(profileStorage.with({ scheme: 'vscode-userdata' }));
		loader = new UserRuleLoader(storage, service);
		await loader.importScript(source);
		const diskDirectory = path.join(profileStorage.fsPath, 'code-style', 'user-rules', 'current');
		const [name] = await fs.readdir(diskDirectory);
		assert.equal(await fs.readFile(path.join(diskDirectory, name), 'utf8'), script());
		assert.equal(service.listRules().find(item => item.id === 'test-script')?.origin, 'user');
		const virtual = new UserRuleStorage(profileStorage.with({ scheme: 'memfs' }));
		await assert.rejects(virtual.list(), /дисковое хранилище.*memfs/);
		await assert.rejects(virtual.save(source), /дисковое хранилище.*memfs/);
	});

	test('Ошибка удаления новой копии дополняет исходную причину отказа', async () => {
		const { UserRuleStorage: FaultyStorage } = await loadSubject<typeof import('../../features/codeStyle/userRules/userRuleStorage')>(
			'userRules/userRuleStorage.ts', {
				vscode, 'node:crypto': crypto, 'node:fs': syncFs,
				'node:fs/promises': { ...fs, unlink: async () => { throw new Error('test-unlink'); } },
			});
		loader.dispose();
		storage = new FaultyStorage(vscode.Uri.file(root));
		loader = new UserRuleLoader(storage, service);
		await assert.rejects(loader.importScript(await write('throw new Error("test-load")')), /test-load.*test-unlink/);
		assert.deepEqual(await storage.list(), []);
		const files = await fs.readdir(storage.directory.fsPath);
		assert.equal(files.length, 1);
		assert.match(files[0], /\.pending\.cjs$/);
		assert.equal(service.listRules().some(item => item.origin === 'user'), false);
	});

	test('Восстановление в порядке имён пропускает каталоги и продолжает после ошибки файла; импорт дожидается его', async () => {
		const dir = storage.directory.fsPath;
		await fs.mkdir(path.join(dir, 'nested.cjs'), { recursive: true });
		for (const [name, body] of [
			['b.cjs', "throw new Error('test-restore')"], ['c.cjs', script('last')], ['a.cjs', script('first')],
			['ignore.js', script('ignored')], ['nested.cjs/rule.cjs', script('nested')],
			['d.pending.cjs', "throw new Error('pending')"], ['e.cjs.replacing', "throw new Error('retired')"],
		]) {
			await fs.writeFile(path.join(dir, name), body);
		}
		const gate = deferred<void>();
		const list = storage.list.bind(storage);
		storage.list = async () => { await gate.promise; return list(); };
		const events: string[] = [];
		service.onDidChangeRules(e => events.push(...e.ruleIds));
		const restore = loader.restore();
		assert.equal(loader.restore(), restore);
		const duplicate = loader.importScript(await write(script('first')));
		assert.deepEqual(events, []);
		gate.resolve();
		const result = await restore;
		assert.deepEqual(await duplicate, { status: 'cancelled' });
		assert.equal(result.loaded, 2);
		assert.equal(result.errors.length, 1);
		assert.match(result.errors[0], /b\.cjs.*test-restore/);
		assert.deepEqual(events, ['first', 'last']);
		assert.equal((await storage.list()).length, 3);
	});

	for (const versions of [[3, 3], [2, 3], [2, 2]]) {
		test('ID-039-02-0002: при восстановлении дубликатов ID имя файла и версия не определяют победителя, ' + versions, async () => {
			const dir = storage.directory.fsPath;
			await fs.mkdir(dir, { recursive: true });
			const sources = versions.map((version, i) => script('duplicate') +
				`module.exports.apiVersion = ${version}; module.exports.version = "${i + 1}.0.0";`);
			for (const [i, name] of ['a.cjs', 'b.cjs'].entries()) { await fs.writeFile(path.join(dir, name), sources[i]); }
			await fs.writeFile(path.join(dir, 'c.cjs'), script('neighbor'));
			const result = await loader.restore();
			assert.equal(result.loaded, 1);
			assert.equal(result.errors.length, 2);
			for (const error of result.errors) { assert.match(error, /duplicate.*Оставьте одну.*a\.cjs.*b\.cjs/); }
			assert.equal(service['rules'].get('duplicate'), undefined);
			assert.ok(service['rules'].get('neighbor'));
			for (const name of ['a.cjs', 'b.cjs']) {
				assert.equal(nativeRequire.cache[nativeRequire.resolve(path.join(dir, name))], undefined);
			}
			const before = await fs.readdir(dir);
			await assert.rejects(loader.importScript(await write(script('duplicate'))), /Найдено несколько копий/);
			assert.equal(service['rules'].get('duplicate'), undefined);
			assert.deepEqual(await fs.readdir(dir), before);
			for (const [i, name] of ['a.cjs', 'b.cjs'].entries()) {
				assert.equal(await fs.readFile(path.join(dir, name), 'utf8'), sources[i]);
			}
		});
	}

	test('В Restricted Mode сохранённый и выбранный модули не выполняются до выдачи доверия', async () => {
		const dir = storage.directory.fsPath;
		const marker = path.join(root, 'loaded.txt');
		const source = await write(`require('node:fs').appendFileSync(${JSON.stringify(marker)}, 'x');\n${script()}`);
		await fs.mkdir(dir, { recursive: true });
		await fs.copyFile(source.fsPath, path.join(dir, 'saved.cjs'));
		setWorkspaceTrustProbe(() => false);
		assert.deepEqual(await loader.restore(), { loaded: 0, errors: [] });
		await assert.rejects(loader.importScript(source), /довер/);
		await assert.rejects(fs.stat(marker), { code: 'ENOENT' });
		setWorkspaceTrustProbe(() => true);
		assert.deepEqual(await loader.restore(), { loaded: 1, errors: [] });
		assert.equal(await fs.readFile(marker, 'utf8'), 'x');
	});

	test('Закрытие во время записи предотвращает исполнение копии и позднюю регистрацию', async () => {
		const saved = deferred<void>(), resume = deferred<void>();
		const save = storage.save.bind(storage);
		storage.save = async uri => {
			const copy = await save(uri);
			saved.resolve();
			await resume.promise;
			return copy;
		};
		const pending = loader.importScript(await write('throw new Error("unexpected execution")'));
		await saved.promise;
		loader.dispose();
		resume.resolve();
		await assert.rejects(pending, /закрыт/);
		assert.deepEqual(await storage.list(), []);
		assert.equal(service.listRules().some(item => item.origin === 'user'), false);
	});
});
