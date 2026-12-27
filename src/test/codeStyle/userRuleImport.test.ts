import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type * as feature from '../../features/codeStyle/registerCodeStyleFeature';
import type * as importCommand from '../../features/codeStyle/presentation/registerUserRuleImport';
import * as service from '../../features/codeStyle/service';
import * as loader from '../../features/codeStyle/userRules/userRuleLoader';
import * as storage from '../../features/codeStyle/userRules/userRuleStorage';
import * as log from '../../shared/logger';
import * as trust from '../../shared/workspaceTrust';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { cleanupTestWorkspace, createTestWorkspace } from '../fixtures/helpers/testWorkspace';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { deferred, within } from './helpers';
import { loadSubject } from './loadSubject';

const commandId = '1c-platform-tools.codeStyle.importScript';
const ruleId = 'test-imported-script';

suite('Code Style: команда импорта скрипта', () => {
	let subject: typeof feature;
	let temp: string;
	let context: vscode.ExtensionContext;
	let registration: vscode.Disposable | undefined;
	let grant: vscode.EventEmitter<void>;
	let trusted: boolean;
	let source: vscode.Uri;
	let marker: vscode.Uri;
	let installed: vscode.Uri;
	let command: (() => Promise<void>) | undefined;
	let select: () => Promise<vscode.Uri[] | undefined>;
	let confirm: (action: string) => Promise<string | undefined>;
	let replace: (choices: readonly vscode.MessageItem[]) => vscode.MessageItem | undefined;
	let replacePrompt: { message: string; options: vscode.MessageOptions; choices: readonly vscode.MessageItem[] } | undefined;
	let dialogs: vscode.OpenDialogOptions[];
	let confirmation: ReturnType<typeof deferred<{ message: string; options: vscode.MessageOptions; action: string }>>;
	let warning: ReturnType<typeof deferred<string>>;
	let warnings: string[];
	let notifications: string[];
	let errors: string[];

	const start = () => { registration = subject.registerCodeStyleFeature(context); };
	const run = () => {
		assert.ok(command, 'Команда импорта зарегистрирована');
		return command();
	};
	const loaded = () => subject.getCodeStyleService()!.listRules().filter(rule => rule.id === ruleId);
	const assertNotExecuted = () => assert.rejects(fs.access(marker.fsPath), { code: 'ENOENT' });

	suiteSetup(async () => {
		const api = {
			...vscode,
			workspace: {
				get isTrusted() { return trusted; },
				onDidGrantWorkspaceTrust: (listener: () => void) => grant.event(listener),
			},
			window: {
				showOpenDialog: (options: vscode.OpenDialogOptions) => { dialogs.push(options); return select(); },
				showWarningMessage: async (message: string, options?: vscode.MessageOptions,
					...items: (string | vscode.MessageItem)[]) => {
					const [action] = items;
					if (options?.modal && typeof action === 'string') {
						confirmation.resolve({ message, options, action });
						return confirm(action);
					}
					if (options?.modal && action) {
						const choices = items as vscode.MessageItem[];
						replacePrompt = { message, options, choices };
						return replace(choices);
					}
					warnings.push(message);
					warning.resolve(message);
					return undefined;
				},
				showInformationMessage: async (message: string) => { notifications.push(message); },
				showErrorMessage: async (message: string) => { errors.push(message); },
			},
			commands: {
				registerCommand: (id: string, handler: () => Promise<void>) => {
					assert.equal(id, commandId);
					command = handler;
					return new vscode.Disposable(() => { command = undefined; });
				},
			},
		};
		const workspaceTrust = await loadSubject<typeof trust>('../../shared/workspaceTrust.ts', { vscode: api, './logger': log });
		const userRuleImport = await loadSubject<typeof importCommand>('presentation/registerUserRuleImport.ts', {
			vscode: api, 'node:path': path, '../../../shared/workspaceTrust': workspaceTrust,
		});
		subject = await loadSubject<typeof feature>('registerCodeStyleFeature.ts', {
			vscode: api, '../../shared/logger': log, '../../shared/workspaceTrust': workspaceTrust, './service': service,
			'./userRules/userRuleLoader': loader, './userRules/userRuleStorage': storage,
			'./actions/registerCodeStyleCommands': { registerCodeStyleCommands: () => new vscode.Disposable(() => {}) },
			'./presentation/registerUserRuleImport': userRuleImport,
		});
	});

	setup(async () => {
		trusted = true;
		trust.setWorkspaceTrustProbe(() => trusted);
		grant = new vscode.EventEmitter<void>();
		temp = await createTestWorkspace({ template: 'empty-project' });
		const root = vscode.Uri.file(temp);
		const globalStorageUri = vscode.Uri.joinPath(root, 'globalStorage');
		context = { ...createMockExtensionContext(temp), globalStorageUri, globalStoragePath: globalStorageUri.fsPath };
		source = vscode.Uri.joinPath(root, 'Выбранное правило.JS');
		marker = vscode.Uri.joinPath(root, 'executions');
		installed = vscode.Uri.joinPath(context.globalStorageUri, 'code-style', 'user-rules', 'current');
		const script = await fs.readFile(fixturePath('codeStyle', 'user-rule.cjs'), 'utf8');
		await fs.writeFile(source.fsPath, `require('node:fs').appendFileSync(${JSON.stringify(marker.fsPath)}, 'x');\n${script}`);
		select = async () => undefined;
		confirm = async () => undefined;
		replace = () => undefined;
		replacePrompt = undefined;
		dialogs = [];
		confirmation = deferred();
		warning = deferred();
		warnings = [];
		notifications = [];
		errors = [];
	});

	teardown(async () => {
		registration?.dispose();
		registration = undefined;
		grant.dispose();
		trust.setWorkspaceTrustProbe();
		await cleanupTestWorkspace(temp);
	});

	test('отмена выбора и подтверждения не запускает файл, повторный вызов не открывает диалог', async () => {
		start();
		const choice = deferred<vscode.Uri[] | undefined>();
		select = () => choice.promise;
		const choosing = run();
		const repeated = run();
		try {
			assert.deepEqual(dialogs, [{
				title: 'Загрузить скрипт Code Style', openLabel: 'Загрузить', filters: { JavaScript: ['js', 'cjs'] },
				canSelectFiles: true, canSelectFolders: false, canSelectMany: false,
			}]);
		} finally {
			choice.resolve(undefined);
			await Promise.all([choosing, repeated]);
		}
		await assertNotExecuted();
		select = async () => [source];
		const answer = deferred<string | undefined>();
		confirm = () => answer.promise;
		const pending = run();
		try {
			const prompt = await confirmation.promise;
			assert.match(prompt.message, /Выбранное правило\.JS/);
			assert.equal(prompt.action, 'Загрузить и разрешить выполнение');
			assert.equal(prompt.options.modal, true);
			assert.match(prompt.options.detail ?? '', /правами расширения.*только доверенные.*автоматически.*доверенных сеансах/);
			assert.match(prompt.options.detail ?? '', /верхнего уровня.*до проверки/);
			await assertNotExecuted();
			assert.equal(dialogs.length, 2);
		} finally {
			answer.resolve(undefined);
			await pending;
		}
		await assertNotExecuted();
		assert.deepEqual(loaded(), []);
		assert.deepEqual(notifications, []);
		assert.deepEqual(errors, []);
		await assert.rejects(fs.access(installed.fsPath), { code: 'ENOENT' });
	});

	test('подтверждённая команда импортирует один раз, активация после неё загружает копию без оригинала', async () => {
		start();
		select = async () => [source];
		confirm = async action => action;
		await run();
		assert.deepEqual(loaded().map(rule => [rule.origin, rule.title]), [['user', 'Проверка из скрипта']]);
		assert.deepEqual(notifications, ['Правило загружено: Проверка из скрипта']);
		assert.deepEqual(errors, []);
		assert.equal(await fs.readFile(marker.fsPath, 'utf8'), 'x');
		assert.equal((await fs.readdir(installed.fsPath)).length, 1);
		await fs.unlink(source.fsPath);
		registration!.dispose();
		assert.equal(command, undefined);
		start();
		const restored = deferred<void>();
		subject.getCodeStyleService()!.onDidChangeRules(() => { restored.resolve(); });
		await restored.promise;
		assert.equal(loaded().length, 1);
		assert.equal(await fs.readFile(marker.fsPath, 'utf8'), 'xx');
		assert.equal(dialogs.length, 1);
		assert.deepEqual(notifications, ['Правило загружено: Проверка из скрипта']);
	});

	test('#124: уведомление о v2 и отмена подтверждения API 3', async () => {
		await fs.mkdir(installed.fsPath, { recursive: true });
		const old = path.join(installed.fsPath, 'old.cjs');
		const legacy = (await fs.readFile(source.fsPath, 'utf8')) + 'module.exports.apiVersion = 2; module.exports.version = "0.9.0";';
		await fs.writeFile(old, legacy);
		start();
		assert.match(await within(warning.promise), /неактивных копий.*API 3.*ID/);
		assert.deepEqual(loaded(), []);
		select = async () => [source];
		confirm = async action => action;
		replace = choices => choices.find(item => item.isCloseAffordance);
		await run();
		assert.match(replacePrompt?.message ?? '', /неактивную копию.*API 3.*ID/);
		assert.ok(replacePrompt?.options.detail?.includes(ruleId));
		assert.match(replacePrompt?.options.detail ?? '', /0\.9\.0[\s\S]*1\.0\.0[\s\S]*копия.*на диске.*настройки/);
		assert.deepEqual(loaded(), []);
		assert.deepEqual(await fs.readdir(installed.fsPath), ['old.cjs']);
		assert.equal(await fs.readFile(old, 'utf8'), legacy);
		assert.deepEqual([notifications, errors], [[], []]);
	});

	test('ID-020-08-0002 ID-020-08-0003: да заменяет скрипт под другим именем, нет, отмена и Esc сохраняют старую копию', async () => {
		start();
		select = async () => [source];
		confirm = async action => action;
		await run();
		const [oldFile] = await fs.readdir(installed.fsPath);
		const beforeSettings = subject.getCodeStyleService()!.getSettings(temp);
		const next = vscode.Uri.joinPath(vscode.Uri.file(temp), 'Другая версия.js');
		await fs.writeFile(next.fsPath, (await fs.readFile(source.fsPath, 'utf8'))
			.replace('Проверка из скрипта', 'Обновлённое правило') + "\nmodule.exports.version = '2.1.0';");
		select = async () => [next];
		for (const title of ['Нет', 'Отмена', undefined]) {
			replace = choices => choices.find(item => item.title === title);
			await run();
			assert.equal(replacePrompt?.message, 'Вы уверены, что хотите перезаписать правило?');
			assert.match(replacePrompt?.options.detail ?? '', new RegExp(ruleId));
			assert.match(replacePrompt?.options.detail ?? '', /1\.0\.0[\s\S]*2\.1\.0/);
			assert.deepEqual(replacePrompt?.choices, [{ title: 'Да' }, { title: 'Нет' }, { title: 'Отмена', isCloseAffordance: true }]);
			assert.deepEqual(await fs.readdir(installed.fsPath), [oldFile]);
			assert.deepEqual(subject.getCodeStyleService()!.getSettings(temp), beforeSettings);
			assert.deepEqual(loaded().map(rule => rule.title), ['Проверка из скрипта']);
			assert.deepEqual(notifications, ['Правило загружено: Проверка из скрипта']);
		}
		replace = choices => choices[0];
		await run();
		const [current, ...other] = await fs.readdir(installed.fsPath);
		assert.notEqual(current, oldFile);
		assert.deepEqual(other, []);
		assert.deepEqual(loaded().map(rule => rule.title), ['Обновлённое правило']);
		assert.deepEqual(notifications, ['Правило загружено: Проверка из скрипта', 'Правило обновлено: Обновлённое правило']);
		assert.deepEqual(errors, []);
	});

	test('ID-020-08-0003: в Restricted Mode команда и восстановление блокируются до выдачи доверия', async () => {
		await fs.mkdir(installed.fsPath, { recursive: true });
		const legacyPath = vscode.Uri.joinPath(installed, '..', 'legacy.cjs').fsPath;
		const legacy = `require('node:fs').appendFileSync(${JSON.stringify(marker.fsPath)}, 'legacy'); module.exports = { apiVersion: 1, rule: {} };`;
		await fs.writeFile(legacyPath, legacy);
		await fs.copyFile(source.fsPath, vscode.Uri.joinPath(installed, '02-valid.cjs').fsPath);
		await fs.writeFile(vscode.Uri.joinPath(installed, '01-invalid.cjs').fsPath, 'module.exports = 42;');
		await fs.writeFile(vscode.Uri.joinPath(installed, '03-invalid.cjs').fsPath, 'module.exports = {};');
		trusted = false;
		start();
		assert.ok(subject.getCodeStyleService()!.listRules().some(rule => rule.origin === 'builtin'));
		await run();
		assert.equal(await warning.promise, trust.WORKSPACE_TRUST_REQUIRED);
		assert.deepEqual(dialogs, []);
		assert.deepEqual(loaded(), []);
		await assertNotExecuted();
		warning = deferred();
		trusted = true;
		grant.fire();
		assert.match(await warning.promise, /скрипты Code Style \(2\)/);
		assert.equal(warnings.length, 2);
		assert.equal(loaded().length, 1);
		assert.equal(await fs.readFile(marker.fsPath, 'utf8'), 'x');
		assert.equal(await fs.readFile(legacyPath, 'utf8'), legacy);
		assert.equal((await fs.readdir(installed.fsPath)).length, 3);
		assert.deepEqual(notifications, []);
		assert.deepEqual(errors, []);
	});
});
