import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { CodeStyleEngine } from '../../features/codeStyle/core/engine';
import { IssueStore } from '../../features/codeStyle/core/issueStore';
import { RuleRegistry } from '../../features/codeStyle/core/ruleRegistry';
import { ScanPlanner } from '../../features/codeStyle/core/scanPlanner';
import { ScanScheduler } from '../../features/codeStyle/core/scheduler';
import { SettingsProvider } from '../../features/codeStyle/core/settings';
import { CodeStyleProblemsPublisher } from '../../features/codeStyle/presentation/problemsPublisher';
import { BslSourceProvider } from '../../features/codeStyle/sources/bslSource';
import { SourceRegistry } from '../../features/codeStyle/sources/sourceRegistry';
import { projectKeyOf } from '../../features/codeStyle/core/identity';
import { deferred, rule } from './helpers';

function folderUri(name: string): vscode.Uri {
	const folder = vscode.workspace.workspaceFolders?.find(item => item.name === name);
	assert.ok(folder, 'В тестовой рабочей области отсутствует папка ' + name);
	return folder.uri;
}

suite('Code Style: интеграция в рабочей области VS Code', () => {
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
