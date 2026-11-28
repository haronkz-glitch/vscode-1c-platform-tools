import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import { CodeStyleService } from '../../features/codeStyle/service';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { CodeStyleEngine } from '../../features/codeStyle/core/engine';
import { IssueStore } from '../../features/codeStyle/core/issueStore';
import { RuleRegistry } from '../../features/codeStyle/core/ruleRegistry';
import { ScanPlanner } from '../../features/codeStyle/core/scanPlanner';
import { ScanScheduler } from '../../features/codeStyle/core/scheduler';
import { SettingsProvider } from '../../features/codeStyle/core/settings';
import { CodeStyleProblemsPublisher } from '../../features/codeStyle/presentation/problemsPublisher';
import { IssuesTreeProvider } from '../../features/codeStyle/presentation/registerCodeStyleViews';
import { BslSourceProvider } from '../../features/codeStyle/sources/bslSource';
import { SourceRegistry } from '../../features/codeStyle/sources/sourceRegistry';
import { UserRuleLoader } from '../../features/codeStyle/userRules/userRuleLoader';
import { UserRuleStorage } from '../../features/codeStyle/userRules/userRuleStorage';
import { projectKeyOf } from '../../features/codeStyle/core/identity';
import { listCandidates } from '../../shared/workspaceProjects';
import type { RuleSettingsPatch } from '../../features/codeStyle/core/types';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { cleanupTestWorkspace, createTestWorkspace } from '../fixtures/helpers/testWorkspace';
import { deferred, rule } from './helpers';

function folderUri(name: string): vscode.Uri {
	const folder = vscode.workspace.workspaceFolders?.find(item => item.name === name);
	assert.ok(folder, 'В тестовой рабочей области отсутствует папка ' + name);
	return folder.uri;
}

suite('Code Style: интеграция в рабочей области VS Code', () => {
	test('импортированное правило использует настройки двух проектов и публикует штатную диагностику', async () => {
		const folder = folderUri('standalone');
		const other = folderUri('minimal-1c-project');
		const file = vscode.Uri.joinPath(folder, 'CommonModules', 'Пример', 'Ext', 'Module.bsl');
		const cfg = vscode.workspace.getConfiguration('1c-platform-tools');
		const key = 'codeStyle.projectRules';
		const previous = cfg.inspect(key)?.globalValue;
		const auto = cfg.inspect('codeStyle.scanOnSave')?.globalValue;
		const id = 'test-imported-script';
		const overrides = {
			[projectKeyOf(folder.fsPath)]: { [id]: { severity: 'hint', category: 'reliability' } },
			[projectKeyOf(other.fsPath)]: { [id]: { enabled: false, severity: 'error' } },
		};
		const temp = await createTestWorkspace({ template: 'empty-project' });
		const root = vscode.Uri.file(temp);
		const globalStorageUri = vscode.Uri.joinPath(root, 'globalStorage');
		const context = { ...createMockExtensionContext(folder.fsPath), globalStorageUri, globalStoragePath: globalStorageUri.fsPath };
		let service: CodeStyleService | undefined;
		let loader: UserRuleLoader | undefined;
		try {
			await cfg.update('codeStyle.scanOnSave', false, vscode.ConfigurationTarget.Global);
			await cfg.update(key, overrides, vscode.ConfigurationTarget.Global);
			await listCandidates();
			service = new CodeStyleService(context);
			loader = new UserRuleLoader(new UserRuleStorage(context.globalStorageUri), service);
			const source = vscode.Uri.joinPath(root, 'Внешняя проверка.js');
			await fs.copyFile(fixturePath('codeStyle', 'user-rule.cjs'), source.fsPath);
			const scans: string[] = [];
			service.onDidChangeScanState(event => scans.push(event.runId));
			await loader.importScript(source);
			assert.deepEqual(scans, []);
			assert.deepEqual(service.getIssues({ ruleId: id }).issues, []);
			assert.deepEqual(cfg.inspect(key)?.globalValue, overrides);
			const definitions = service.listRules().filter(rule => rule.id === id);
			assert.deepEqual(definitions.map(rule => [rule.origin, rule.defaultSeverity]), [['user', 'warning']]);
			const enabled = service.getSettings(folder.fsPath)?.rules[id];
			const disabled = service.getSettings(other.fsPath)?.rules[id];
			assert.equal(enabled?.enabled, true);
			assert.equal(enabled?.severity, 'hint');
			assert.equal(enabled?.category, 'reliability');
			assert.equal(disabled?.enabled, false);
			assert.equal(disabled?.severity, 'error');
			const skipped = await service.scan({ projectRoot: other.fsPath, mode: 'full', ruleIds: [id] });
			assert.equal(skipped.status, 'noApplicableRules');
			const scanned = await service.scan({ projectRoot: folder.fsPath, mode: 'partial', files: [file.toString()], ruleIds: [id] });
			assert.equal(scanned.status, 'completed', JSON.stringify(scanned.errors));
			const issues = service.getIssues({ ruleId: id }).issues;
			assert.deepEqual(issues.map(issue => [issue.message, issue.severity, issue.category]), [['hint: 1', 'hint', 'reliability']]);
			const diagnostics = vscode.languages.getDiagnostics(file).filter(diagnostic => diagnostic.code === id);
			assert.deepEqual(diagnostics.map(diagnostic => [diagnostic.message, diagnostic.severity]), [['hint: 1', vscode.DiagnosticSeverity.Hint]]);
		} finally {
			loader?.dispose();
			service?.dispose();
			await cfg.update(key, previous, vscode.ConfigurationTarget.Global);
			await cfg.update('codeStyle.scanOnSave', auto, vscode.ConfigurationTarget.Global);
			await cleanupTestWorkspace(temp);
		}
	});

	test('Сервис сохраняет настройки без панели и обновляет замечания и Problems изменённого правила', async () => {
		const folder = folderUri('standalone'), other = folderUri('minimal-1c-project').fsPath;
		const file = vscode.Uri.joinPath(folder, 'CommonModules', 'Пример', 'Ext', 'Module.bsl');
		const cfg = vscode.workspace.getConfiguration('1c-platform-tools');
		const key = 'codeStyle.projectRules', previous = cfg.inspect(key)?.globalValue;
		const auto = cfg.inspect('codeStyle.scanOnSave')?.globalValue;
		const id = 'workspace-settings-test', neighbor = 'workspace-settings-neighbor';
		const dotted = projectKeyOf(other + '.11');
		const preserved = { tojson: { severity: 'error' } };
		const definition = (ruleId: string) => rule(ruleId, { check: ctx => [{ message: ctx.settings.category,
			location: { uri: ctx.target.uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } } }] });
		let service: CodeStyleService | undefined;
		try {
			await cfg.update('codeStyle.scanOnSave', false, vscode.ConfigurationTarget.Global);
			await cfg.update(key, { [dotted]: preserved, [projectKeyOf(folder.fsPath)]: { tojson: { enabled: false } } }, vscode.ConfigurationTarget.Global);
			await listCandidates();
			const context = createMockExtensionContext(folder.fsPath);
			service = new CodeStyleService(context);
			service.addUserRules([definition(id), definition(neighbor), definition('tojson')]);
			assert.equal(service.getSettings(folder.fsPath)!.rules.tojson?.enabled, false);
			const scan = () => service!.scanFiles(folder.fsPath, [file.toString()], [id, neighbor]);
			assert.equal((await scan()).status, 'completed');
			const states: string[] = [];
			service.onDidChangeScanState(event => states.push(event.runId));
			const update = async (patch: RuleSettingsPatch) => {
				const updated = deferred<void>();
				const sub = service!.onDidChangeSettings(event => { if (event.projectKey === projectKeyOf(folder.fsPath)) { updated.resolve(); } });
				try {
					await service!.updateRuleSettings(folder.fsPath, [{ ruleId: id, patch }]);
					await updated.promise;
				} finally { sub.dispose(); }
			};
			const classification = { area: 'queries', category: 'reliability', severity: 'hint' } as const;
			await update(classification);
			const stored = vscode.workspace.getConfiguration('1c-platform-tools').inspect<Record<string, unknown>>(key)?.globalValue;
			assert.deepEqual(stored?.[dotted], preserved);
			assert.equal(service.getSettings(folder.fsPath)!.rules.tojson?.enabled, false);
			assert.deepEqual(states, []);
			assert.deepEqual(service.getIssues().issues.map(i => i.ruleId), [neighbor]);
			assert.equal(service.getSettings(other)!.rules[id].category, 'style');
			const result = await scan();
			assert.deepEqual(result.selectedRules?.find(r => r.id === id), { id, ...classification, sourceKinds: ['bsl'] });
			const filtered = service.getIssues(classification);
			assert.deepEqual(filtered.pairStates.map(pair => pair.ruleId), [id]);
			assert.deepEqual(filtered.issues.map(issue => issue.message), ['reliability']);
			assert.equal(vscode.languages.getDiagnostics(file).find(d => d.code === id)?.severity, vscode.DiagnosticSeverity.Hint);
			states.length = 0;
			await update({ enabled: false });
			assert.deepEqual(states, []);
			assert.deepEqual(service.getIssues().issues.map(i => i.ruleId), [neighbor]);
			assert.deepEqual(vscode.languages.getDiagnostics(file).filter(d => d.code === id || d.code === neighbor).map(d => d.code), [neighbor]);
			service.dispose();
			service = new CodeStyleService(context);
			service.addUserRule(definition(id));
			assert.equal(service.getSettingsState(folder.fsPath).settings?.rules[id].severity, 'hint');
			assert.equal(service.getSettings(folder.fsPath)!.rules[id].configuredEnabled, false);
			assert.equal(service.getSettings(other)!.rules[id].severity, 'warning');
		} finally {
			service?.dispose();
			await cfg.update(key, previous, vscode.ConfigurationTarget.Global);
			await cfg.update('codeStyle.scanOnSave', auto, vscode.ConfigurationTarget.Global);
		}
	});
	test('0027: полный цикл определения через сервис, Store и Problems', async () => {
		const root = folderUri('standalone').fsPath;
		const file = vscode.Uri.joinPath(folderUri('standalone'), 'CommonModules', 'Пример', 'Ext', 'Module.bsl');
		const bytes = await fs.readFile(file.fsPath);
		const context = createMockExtensionContext(root);
		const service = new CodeStyleService(context);
		const tree = new IssuesTreeProvider(service, context.extensionUri, 'severity');
		const id = 'workspace-dynamic';
		const definition = (message: string) => rule(id, { check: ctx => [{ message, location: { uri: ctx.target.uri,
			range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } } }] });
		const events: unknown[] = [];
		service.onDidChangeRules(event => events.push([event.kind, [...event.ruleIds], service.listRules().some(rule => rule.id === id),
			service.getIssues({ ruleId: id }).pairStates.length, vscode.languages.getDiagnostics(file).filter(d => d.code === id).length]));
		const verify = async (messages: string[]) => {
			assert.deepEqual(service.getIssues({ ruleId: id }).issues.map(i => i.message), messages);
			assert.deepEqual(vscode.languages.getDiagnostics(file).filter(d => d.code === id).map(d => d.message), messages);
			if (tree.total !== messages.length) {
				await new Promise<void>(resolve => {
					const sub = tree.onDidChangeTreeData(() => { sub.dispose(); resolve(); });
				});
			}
			assert.equal(tree.total, messages.length);
			const nodes = tree.getChildren().flatMap(group => tree.getChildren(group));
			assert.deepEqual(nodes.flatMap(node => node.kind === 'rule' ? node.children.map(leaf => leaf.issue.message) : []), messages);
		};
		try {
			service.addUserRule(definition('До замены'));
			const first = await service.scanFiles(root, [file.toString()], [id]);
			assert.equal(first.status, 'completed', JSON.stringify(first.errors));
			await verify(['До замены']);
			service.updateUserRule(definition('После замены'));
			await verify([]);
			assert.equal((await service.scanTargets(root, first.actualTargets, [id])).status, 'completed');
			await verify(['После замены']);
			assert.ok(service.removeUserRule(id));
			await verify([]);
			assert.deepEqual(events, [['added', [id], true, 0, 0], ['updated', [id], true, 0, 0], ['removed', [id], false, 0, 0]]);
			assert.deepEqual(await fs.readFile(file.fsPath), bytes);
		} finally { tree.dispose(); service.dispose(); }
	});
	test('0052: настройка папки перекрывает общую настройку только в этой папке', () => {
		const settings = new SettingsProvider(new RuleRegistry());
		assert.equal(settings.read(folderUri('standalone').fsPath).maxConcurrency, 2);
		assert.equal(settings.read(folderUri('minimal-1c-project').fsPath).maxConcurrency, 3);
	});

	for (const outcome of ['успех', 'ошибка', 'отмена']) {
		test('0041: результат нового запуска остаётся в Problems, когда старый завершился: ' + outcome, async () => {
			const folder = folderUri('standalone');
			const file = vscode.Uri.joinPath(folder, 'CommonModules', 'Пример', 'Ext', 'Module.bsl');
			const projectRoot = folder.fsPath;
			const started = deferred<void>();
			const finishOld = deferred<void>();
			let calls = 0;
			const rules = new RuleRegistry();
			rules.register(rule('race-test', { check: async context => {
				const first = ++calls === 1;
				if (first) {
					started.resolve();
					await finishOld.promise;
					if (outcome === 'ошибка') { throw new Error('Ошибка старого запуска'); }
				}
				return [{
					message: first ? 'Старое замечание' : 'Новое замечание',
					location: { uri: context.target.uri, range: {
						start: { line: 0, character: 0 }, end: { line: 0, character: 1 },
					} },
				}];
			} }));
			const sources = new SourceRegistry();
			sources.register(new BslSourceProvider());
			const store = new IssueStore();
			const settings = new SettingsProvider(rules);
			const planner = new ScanPlanner(rules, sources, settings, new CodeStyleEngine(), store);
			const scheduler = new ScanScheduler(planner, rules, store);
			const publisher = new CodeStyleProblemsPublisher(store);
			const old = scheduler.run({ projectRoot, mode: 'full' });
			try {
				await Promise.race([started.promise, old.then(result => {
					throw new Error('Полный обход не дошёл до правила: ' + JSON.stringify(result));
				})]);
				const fresh = await scheduler.run({ projectRoot, mode: 'partial', files: [file.toString()] });
				assert.equal(fresh.status, 'completed', JSON.stringify(fresh.errors));
				if (outcome === 'отмена') { scheduler.cancelProject(projectKeyOf(projectRoot)); }
				finishOld.resolve();
				await old;
				assert.deepEqual(store.getIssues().map(issue => issue.message), ['Новое замечание']);
				const diagnostics = vscode.languages.getDiagnostics(file).filter(d => d.code === 'race-test');
				assert.deepEqual(diagnostics.map(d => d.message), ['Новое замечание']);
			} finally {
				finishOld.resolve();
				await old;
				scheduler.dispose();
				publisher.dispose();
				store.dispose();
			}
		});
	}
});
