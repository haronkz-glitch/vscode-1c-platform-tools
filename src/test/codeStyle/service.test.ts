import * as assert from 'node:assert';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { WorkspaceProjects } from '../../shared/workspaceProjects';
import { CodeStyleService } from '../../features/codeStyle/service';
import { registerCodeStyleFeature, getCodeStyleService } from '../../features/codeStyle/registerCodeStyleFeature';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import type { RuleRegistry } from '../../features/codeStyle/core/ruleCatalog/ruleRegistry';
import type { ScanPlanner } from '../../features/codeStyle/core/scanPlanner';
import { IssueStore } from '../../features/codeStyle/core/issueStore';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import type { RuleDescriptor } from '../../features/codeStyle/core/types';
import { withFacts, issuedTicket, deferred, environment, rule, type Environment } from './helpers';
suite('Code Style: сервис', () => {
	let e: Environment;
	let service: CodeStyleService;
	const open = (publishToProblems = false, local = false) => {
		const context = createMockExtensionContext(e.root);
		service = new CodeStyleService(context, local ? new WorkerPool(fixturePath('../../../out/codeStyle/worker.js')) : undefined, publishToProblems);
	};
	setup(async () => { e = await environment(); });
	teardown(async () => { await service?.dispose(); await e.cleanup(); });
	const verifyProblemsLifecycle = async (publishToProblems = false) => {
		const issue = e.issue('Замечание Code Style', 'publication-probe');
		const { ruleId, message, severity, location } = issue;
		const uri = vscode.Uri.parse(location.uri);
		const range = new vscode.Range(0, 0, 0, 2);
		const control = new vscode.Diagnostic(range, 'Контрольная диагностика');
		const controlSource = 'Test Syntax Check';
		control.source = controlSource;
		const syntax = vscode.languages.createDiagnosticCollection('test-code-style-isolation');
		await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
		const diagnostics = (source: string) => vscode.languages.getDiagnostics(uri).filter(item => item.source === source);
		const verifyCleared = () => {
			assert.deepStrictEqual(diagnostics('1C Code Style'), []);
			assert.deepStrictEqual(diagnostics(controlSource), [control]);
		};
		try {
			syntax.set(uri, [control]);
			for (const invalidate of [true, false]) {
				open(publishToProblems, true);
				assert.strictEqual(Boolean(service['publisher']), publishToProblems);
				assert.ok(service['editorDecorations']);
				const component = service['editorDecorations'];
				const apply = component['apply'].bind(component);
				let rendered: readonly vscode.DecorationOptions[] = [];
				component['apply'] = (editor, decorations) => {
					rendered = decorations ? Object.values(decorations).flat() : [];
					apply(editor, decorations);
				};
				verifyCleared();
				service.addUserRule(rule(ruleId));
				const store = service['store'];
				assert.ok(store instanceof IssueStore);
				const settingsRevision = service.getSettings(e.root)!.rules[ruleId].revision;
				store.setRuleRevisions(e.project.key, { [ruleId]: settingsRevision });
				const ticket = issuedTicket(store, { ...await e.ticket(1, ruleId), settingsRevision,
					ruleDefinitionRevision: service['rules'].revisionOf(ruleId)! });
				assert.ok(await store.commit(ticket, [issue]));
				assert.equal(rendered.length, 1);
				assert.ok((rendered[0].hoverMessage as vscode.MarkdownString[])[0].value.includes('publication-probe'));
				assert.deepStrictEqual((await service.getIssues({ ruleId })).issues.map(item =>
					[item.ruleId, item.message, item.severity, item.location]), [[ruleId, message, severity, location]]);
				assert.deepStrictEqual(diagnostics('1C Code Style').map(item => [item.code, item.message, item.severity, item.range]),
					publishToProblems ? [[ruleId, message, vscode.DiagnosticSeverity.Warning, range]] : []);
				assert.deepStrictEqual(diagnostics(controlSource), [control]);
				if (invalidate) {
					store.invalidateUri(location.uri);
					assert.deepStrictEqual((await service.getIssues({ ruleId })).issues, []);
					verifyCleared();
				}
				await service.dispose();
				verifyCleared();
			}
		} finally {
			await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
			syntax.dispose();
		}
	};
	test('Сервис по умолчанию хранит замечания без Problems и сохраняет стороннюю диагностику', () => verifyProblemsLifecycle());
	test('Явно включённая публикация передаёт замечания в Problems и очищает их при dispose', () => verifyProblemsLifecycle(true));
	test('0062: Сервис регистрирует правила метаданных, форм и действия настройки', async () => {
		open();
		const composedTypeStandard = {
			title: '№ 728 — Ограничения на использование реквизитов составного типа',
			url: 'https://its.1c.ru/db/content/v8std/src/200/300/i8100728.htm',
		};
		assert.deepStrictEqual(service.listRules().map(({ id, references }) => [id, references]), [
			['common-module-type', [{
				title: '№ 469 — Правила создания общих модулей',
				url: 'https://its.1c.ru/db/content/v8std/src/200/100/i8100469.htm',
				points: ['1.2', '2.1–2.4', '3.2'],
			}]],
			['db-object-anyref-type', [{ ...composedTypeStandard, points: ['2.1', '2.2 (оговорки)'] }]],
			['db-object-ref-non-ref-type', [{ ...composedTypeStandard, points: ['1.1', '1.3 (исключение)'] }]],
			['form-command-handler-binding', undefined],
			['form-context-assignment-conflict', [{
				title: '1С: разрешение имён переменных в управляемой форме',
				url: 'https://1c-dn.com/library/v8update_461169075_changes_that_require_modification_of_configuration_and_administrative_settings/',
			}]],
			['form-data-path-missing-member', [{
				title: '1С EDT: Путь к данным элемента формы',
				url: 'https://github.com/1C-Company/dt-project-checks/blob/master/bundles/com.e1c.dt.check.form/markdown/ru/form-data-path.md',
			}]],
		]);
		assert.deepStrictEqual((await service.getIssues()).issues, []);
		assert.deepStrictEqual(service.listActions().map(({ id }) => id).sort(),
			['getIssueDetails', 'getSettings', 'listIssues', 'setCheckMode', 'setRules', 'setSources']);
		assert.strictEqual((await service.dispatch('missing', {}, e.root)).error?.code, 'unknownAction');
	});
	test('Ссылки пользовательских правил сериализуются и возвращаются независимыми копиями', async () => {
		// Обновление дескриптора не зависит от проектов, найденных в открытом окне.
		const workspace = mock.method(WorkspaceProjects.prototype, 'snapshotNow', () => ({ complete: true, projects: [], candidates: [] }));
		try {
			open();
			const references = [
				{ title: 'Стандарт', url: 'https://example.com/standard', points: ['1', '3.2'] },
				{ title: 'Описание', url: 'http://example.com/guide' },
			];
			service.addUserRules([rule('with-links', { references }), rule('without-links'), rule('empty-links', { references: [] })]);
			const descriptors = service.listRules();
			for (const item of descriptors) {
				assert.strictEqual('documentation' in item || 'changes' in item, false);
			}
			const getDescriptor = (id: string): RuleDescriptor => descriptors.find(descriptor => descriptor.id === id)!;
			const descriptor = getDescriptor('with-links');
			assert.deepStrictEqual(descriptor.references, references);
			assert.strictEqual(Object.hasOwn(getDescriptor('without-links'), 'references'), false);
			assert.deepStrictEqual(getDescriptor('empty-links').references, []);
			assert.deepStrictEqual(JSON.parse(JSON.stringify(descriptors)), descriptors);
			Object.assign(descriptor, { description: 'Изменённое описание' });
			Object.assign(descriptor.references![0], { title: 'Изменённое название' });
			(descriptor.references![0].points as string[]).push('4');
			(descriptor.references as typeof references).pop();
			const current = service.listRules().find(item => item.id === descriptor.id)!;
			assert.strictEqual(current.description, rule().description);
			assert.deepStrictEqual(current.references, references);
			assert.deepStrictEqual(current.references![0], { title: 'Стандарт', url: 'https://example.com/standard', points: ['1', '3.2'] });
			assert.strictEqual(current.references!.length, 2);
			await service.updateUserRule(rule('with-links', { references: [references[1]] }));
			assert.deepStrictEqual(service.listRules().find(item => item.id === descriptor.id)?.references, [references[1]]);
		} finally { workspace.mock.restore(); }
	});
	test('Дескриптор возвращает объявленные параметры по порядку и копирует варианты перечисления', () => {
		open();
		const options = {
			limit: { type: 'number', default: 4, min: 1, max: 4, integer: true, title: 'Максимум', description: 'Число строк' },
			mode: { type: 'enum', default: 'x', choices: ['x', 'y'] }, flag: { type: 'boolean', default: false },
			text: { type: 'string', default: '' },
		} as const;
		service.addUserRule(rule('with-options', { options }));
		const descriptor = service.listRules().find(item => item.id === 'with-options')!;
		assert.deepStrictEqual(descriptor.options, options);
		assert.deepStrictEqual(Object.keys(descriptor.options!), Object.keys(options));
		assert.notStrictEqual(descriptor.options!.limit, options.limit);
		assert.notStrictEqual(descriptor.options!.mode.choices, options.mode.choices);
	});
	test('Ошибки повторной проверки скрывают прежние замечания по умолчанию и сохраняют историю', async () => {
		open(false, true);
		const store = (service as unknown as { store: IssueStore }).store;
		const id = 'common-module-type', revision = service.getSettings(e.root)!.rules[id].revision;
		store.setRuleRevisions(e.project.key, { [id]: revision });
		const ticket = { ...await e.ticket(), ruleId: id, settingsRevision: revision };
		assert.ok(await store.commit(ticket, [e.issue('old', id)], ['flag']));
		assert.ok(store.fail(withFacts({ ...ticket, sequence: 2 }), 'error'));
		assert.deepStrictEqual((await service.getIssues()).issues, []);
		assert.deepStrictEqual((await service.getIssues({}, { includeScans: false })).issues, []);
		assert.deepStrictEqual((await service.getIssues({ status: 'all' })).issues.map(issue => issue.id), ['old']);
		assert.strictEqual((await service.getScanState()).pairStates[0].status, 'error');
	});
	test('012-06-0010: локальные DTO независимы, порядок учитывает начало, конец и id', async () => {
		open(false, true);
		const store = service['store'], ruleId = 'common-module-type';
		assert.ok(store instanceof IssueStore);
		const revision = service.getSettings(e.root)!.rules[ruleId].revision;
		store.setRuleRevisions(e.project.key, { [ruleId]: revision });
		const ticket = { ...await e.ticket(), ruleId, settingsRevision: revision };
		const issue = (id: string, start: number, end: number, character = 0) => ({
			...e.issue(id, ruleId), location: { uri: e.target.uri, range: {
				start: { line: 0, character: start }, end: { line: end, character },
			} },
		});
		const input = [issue('a', 2, 2), issue('b', 0, 2), issue('y', 0, 1, 1), issue('z', 0, 1), issue('c', 0, 1)];
		assert.ok(await store.commit(ticket, input));
		input[0].location.range.start.line++;
		const summary = await service.getIssueTreeSummary('severity');
		const group = summary.groups.find(group => group.count > 0)!;
		const branch = { grouping: 'severity', groupKey: group.key, ruleId } as const;
		const [file] = await service.getIssueTreeFiles(branch);
		const key = { ...file };
		Object.assign(group.rules[0], { count: 0 });
		Object.assign(group, { key: 'error', count: 0 });
		Object.assign(file, { uri: 'changed' });
		Object.assign((await service.getIssueTreeFile(key))!, { count: 0 });
		const issues = await service.getIssueTreeIssues(key);
		assert.deepStrictEqual(issues.map(item => item.id), ['c', 'z', 'y', 'b', 'a']);
		Object.assign(issues[0].location.range.end, { line: 5 });
		const fresh = (await service.getIssueTreeSummary('severity')).groups.find(item => item.key === 'warning')!;
		assert.strictEqual(fresh.count, 5);
		assert.strictEqual(fresh.rules[0].count, 5);
		assert.deepStrictEqual(await service.getIssueTreeFiles(branch), [key]);
		assert.deepStrictEqual(await service.getIssueTreeFile(key), key);
		assert.deepStrictEqual((await service.getIssueTreeIssues(key)).map(item => item.location.range.end.line), [1, 1, 1, 2, 2]);
		assert.strictEqual((await service.getIssueTreeIssues(key))[4].location.range.start.line, 0);
	});
	test('0063: Явный scope, результаты и события фасада', async () => {
		open();
		const states: string[] = [];
		const subscription = service.onDidChangeScanState(state => states.push(state.status));
		try {
			const full = await service.scanProject(e.root, ['test-a']);
			assert.strictEqual(full.requested.mode, 'full');
			const files = await service.scanFiles(e.root, [e.target.uri], ['test-a']);
			assert.deepStrictEqual(files.requested.files, [e.target.uri]);
			const targets = await service.scan({ projectRoot: e.root, mode: 'partial', targetKeys: [e.target.targetKey], ruleIds: ['test-a'] });
			assert.deepStrictEqual(targets.requested.targetKeys, [e.target.targetKey]);
			for (const result of [full, files, targets]) {
				assert.strictEqual(result.status, 'noApplicableRules');
				assert.strictEqual(result.complete, true);
				assert.strictEqual(result.requested.projectRoot, e.root);
			}
			assert.deepStrictEqual(states, Array(3).fill(['queued', 'noApplicableRules']).flat());
			assert.ok((await service.getScanState()).scans.length > 0);
		}
		finally {
			subscription.dispose();
		}
	});
	test('0063: очередь и выполняемые проверки доступны до завершения, dispose отклоняет поздний результат', async () => {
		open(false, true);
		const components = service as unknown as { rules: RuleRegistry; planner: ScanPlanner };
		components.rules.register(rule());
		const finish = deferred<void>();
		const admit: (() => void)[] = [];
		components.planner.scan = async (requested, runId, _sequence, _token, _ruleToken, onStart) => {
			if (onStart) { admit.push(onStart); }
			await finish.promise;
			return { requested, runId, projectKey: e.project.key, status: 'completed', actualTargets: [],
				pairs: [], complete: true, issues: 0, errors: [] };
		};
		const states: string[] = [];
		const queries: Promise<string | undefined>[] = [];
		const subscription = service.onDidChangeScanState(event => {
			states.push(event.status);
			queries.push(service.getScanState({ projectKey: e.project.key }).then(result =>
				result.scans.find(item => item.runId === event.runId)?.status));
		});
		const pending = [service.scanProject(e.root), service.scanFiles(e.root, [e.target.uri]),
			service.scan({ projectRoot: e.root, mode: 'partial', targetKeys: [e.target.targetKey], ruleIds: undefined })];
		try {
			assert.deepStrictEqual(states, ['queued', 'queued', 'queued']);
			admit[0]();
			assert.deepStrictEqual(states, ['queued', 'queued', 'queued', 'running']);
			assert.deepStrictEqual(await Promise.all(queries), states);
			const active = (await service.getScanState({ projectKey: e.project.key })).scans.map(scan => scan.status);
			assert.ok(active.includes('queued') && active.includes('running'));
			const before = states.length;
			service.dispose();
			finish.resolve();
			assert.deepStrictEqual((await Promise.all(pending)).map(item => item.status), ['cancelled', 'cancelled', 'cancelled']);
			assert.strictEqual(states.length, before);
			assert.deepStrictEqual((await service.getScanState()).scans, []);
			assert.deepStrictEqual(await service.getIssues({}, { includeScans: false }), { issues: [], pairStates: [] });
		} finally {
			service.dispose();
			finish.resolve();
			await Promise.all(pending);
			subscription.dispose();
		}
	});
	test('0064: Проверка без выбранных правил не читает источники', async () => {
		const bslEnumerate = BslSourceProvider.prototype.enumerate;
		const bslRead = BslSourceProvider.prototype.read;
		const metadataEnumerate = MetadataSourceProvider.prototype.enumerate;
		const metadataRead = MetadataSourceProvider.prototype.read;
		let sourceCalls = 0;
		const forbidden = async (): Promise<never> => { sourceCalls++; return assert.fail('Пустой реестр обратился к источнику'); };
		const before = await vscode.commands.getCommands(true);
		BslSourceProvider.prototype.enumerate = forbidden;
		BslSourceProvider.prototype.read = forbidden;
		MetadataSourceProvider.prototype.enumerate = forbidden;
		MetadataSourceProvider.prototype.read = forbidden;
		try {
			open();
			assert.strictEqual((await service.scanProject(e.root, [])).status, 'noApplicableRules');
			assert.strictEqual(sourceCalls, 0);
			assert.deepStrictEqual((await vscode.commands.getCommands(true)).filter(id => id.startsWith('1c-platform-tools.')).sort(), before.filter(id => id.startsWith('1c-platform-tools.')).sort());
			assert.deepStrictEqual((await service.getIssues()).issues, []);
		}
		finally {
			BslSourceProvider.prototype.enumerate = bslEnumerate;
			BslSourceProvider.prototype.read = bslRead;
			MetadataSourceProvider.prototype.enumerate = metadataEnumerate;
			MetadataSourceProvider.prototype.read = metadataRead;
		}
	});
	test('0065: Однократная регистрация и освобождение', () => {
		const existing = getCodeStyleService();
		const first = registerCodeStyleFeature(createMockExtensionContext(e.root));
		const active = getCodeStyleService();
		assert.ok(active);
		const second = registerCodeStyleFeature(createMockExtensionContext(e.root));
		assert.strictEqual(getCodeStyleService(), active);
		second.dispose();
		assert.strictEqual(getCodeStyleService(), active);
		first.dispose();
		first.dispose();
		assert.strictEqual(getCodeStyleService(), existing);
	});
});
