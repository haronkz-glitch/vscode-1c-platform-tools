import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import * as channelCommands from '../../features/codeStyle/actions/registerCodeStyleCommands';
import * as issuesResponse from '../../features/codeStyle/actions/issuesResponse';
import * as json from '../../features/codeStyle/actions/json';
import { projectKeyOf } from '../../features/codeStyle/core/identity';
import type { ScanResult } from '../../features/codeStyle/core/types';
import { IssuesTreeProvider } from '../../features/codeStyle/presentation/issuesTreeProvider';
import { builtinRules } from '../../features/codeStyle/rules/registerRules';
import { CodeStyleService } from '../../features/codeStyle/service';
import { UserRuleLoader } from '../../features/codeStyle/userRules/userRuleLoader';
import { UserRuleStorage } from '../../features/codeStyle/userRules/userRuleStorage';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { workspaceProjectsSource } from '../../features/projects/workspaceProjectsSource';
import { handleExecuteCommand } from '../../shared/channelServer';
import type { CommandExecutionOptions, StructuredCommandResult } from '../../shared/commandExecutionTypes';
import { refreshProjects } from '../../shared/workspaceProjects';
import * as trust from '../../shared/workspaceTrust';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { deferred, environment } from './helpers';
import { setTestFolders } from './workspaceFixture';
import { configurationWithSecondDocument, issue50Register } from './issue50Fixture';
import { childrenOfKind } from './issuesTreeHarness';
import { loadSubject } from './loadSubject';
import { queryModule, rangeText } from './queryNameFixture';
import { metadataRuntime } from './roleRightsFormats';

/** Invoke the real MCP command, including project selection and the wait:true envelope. */
export async function issueChannel(service: CodeStyleService, root: string) {
	const handlers = new Map<string, (options: CommandExecutionOptions) => Promise<StructuredCommandResult>>();
	const registration = await loadSubject<typeof channelCommands>('actions/registerCodeStyleCommands.ts', {
		vscode: { ...vscode, commands: { registerCommand(id: string, callback: typeof handlers extends Map<string, infer F> ? F : never) {
			handlers.set(id, callback);
			return new vscode.Disposable(() => { handlers.delete(id); });
		} } },
		'../../../shared/workspaceProjects': { currentRoot: () => root }, '../../../shared/workspaceTrust': trust,
		'./issuesResponse': issuesResponse, './json': json,
	});
	const commands = registration.registerCodeStyleCommands(service);
	return {dispose: () => commands.dispose(), async list(params: Record<string, unknown>) {
		const response = await handleExecuteCommand({ id: 'code-style-issues', method: 'executeCommand' }, {
			commandId: '1c-platform-tools.codeStyle.getIssues', projectPath: root,
			args: [{ wait: true, params: { action: 'listIssues', ...params } }],
		}, { projects: workspaceProjectsSource(), executeCommand: async (command, options) => handlers.get(command)!(options as CommandExecutionOptions) });
		assert.equal(response.error, undefined);
		const channel = response.result as { ok: boolean; commandResult: StructuredCommandResult };
		assert.equal(channel.ok, true);
		return channel.commandResult;
	}};
}

export async function verifyCompositeRuleWorkspace(jar: string) {
	const e = await environment();
	const root = e.dir;
	const project = projectKeyOf(root);
	// Keep the inventory cache outside the watched configuration.
	const context = createMockExtensionContext(e.root, e.root);
	const cfg = vscode.workspace.getConfiguration('1c-platform-tools');
	const auto = 'codeStyle.scanOnSave', projectRules = 'codeStyle.projectRules';
	const previous = [auto, projectRules].map(key => cfg.inspect(key)?.globalValue);
	const setting = (key: string, value: unknown) => cfg.update(key, value, vscode.ConfigurationTarget.Global);
	const index = vscode.workspace.workspaceFolders!.length;
	const update = async (remove: number, ...added: { uri: vscode.Uri }[]) => {
		await setTestFolders(index, remove, ...added);
		await refreshProjects();
	};
	const id = 'query-composite-reference-field-coverage';
	const rules = [id, 'temp-table-index', 'virtual-table-filters', 'query-ambiguous-field'];
	let service: CodeStyleService | undefined;
	let tree: IssuesTreeProvider | undefined;
	let loader: UserRuleLoader | undefined;
	let commands: vscode.Disposable | undefined;
	let folderAdded = false;
	const runtime = metadataRuntime(root, jar, ...vscode.workspace.workspaceFolders!.map(folder => folder.uri.fsPath));
	try {
		const { file: descriptor, link } = await configurationWithSecondDocument(root);
		const text = queryModule(`ВЫБРАТЬ\nДвижения.Регистратор.Организация КАК Поле\nИЗ ${issue50Register} КАК Движения\nУПОРЯДОЧИТЬ ПО Поле`);
		const file = vscode.Uri.file(await e.write('CommonModules/ПроверкиЗапросов/Ext/Module.bsl', text));
		const disabled = Object.fromEntries(builtinRules.map(rule => [rule.id, { enabled: false }]));
		await setting(auto, true);
		await setting(projectRules, { [project]: disabled });
		await update(0, { uri: vscode.Uri.file(root) });
		folderAdded = true;
		service = new CodeStyleService(context, new WorkerPool(fixturePath('..', '..', '..', 'out', 'codeStyle', 'worker.js')), true);
		loader = new UserRuleLoader(new UserRuleStorage(context.globalStorageUri), service);
		tree = new IssuesTreeProvider(service, context.extensionUri, 'severity');
		const channel = commands = await issueChannel(service, root);
		const mcp = async () => {
			const commandResult = await channel.list({ detail: 'full', filters: { ruleIds: [id] } });
			assert.equal(commandResult.success, true, JSON.stringify(commandResult));
			const { result } = commandResult.data as { result: { status: string;
				items: readonly { message: string; range: { start: { line: number; column: number } } }[] } };
			assert.equal(result.status, 'ready', JSON.stringify(result));
			return result.items;
		};
		for (const rule of rules) {
			assert.equal((await loader.importScript(vscode.Uri.file(fixturePath('..', '..', '..', 'user-rules', rule + '.js')))).status, 'added');
		}
		await service['events']['projects'].ready;
		// Deliver only the descriptor saves below, not delayed creation events from fixture setup.
		service['events'].knownProject(project)!.watchers?.dispose();
		service['scheduler'].cancelProject(project, true);
		const full = async () => {
			const result = await service!.scanProject(root, rules);
			assert.equal(result.status, 'completed', JSON.stringify({ status: result.status, errors: result.errors.slice(0, 3) }));
		};
		const findings = async () => (await service!.getIssues({ ruleId: id, projectKey: project })).issues;
		const assertPublished = async (count: number, severity = vscode.DiagnosticSeverity.Warning) => {
			const issues = await findings();
			assert.equal(issues.length, count);
			const nodes = tree!.getChildren().flatMap(group => tree!.getChildren(group));
			const node = nodes.find(node => node.kind === 'rule' && node.ruleId === id);
			const leaves = node ? tree!.getChildren(node).flatMap(file => childrenOfKind(tree!, 'issue', file)) : [];
			assert.deepEqual(leaves.map(leaf => leaf.issue.id), issues.map(issue => issue.id));
			if (count) {
				const { command } = tree!.getTreeItem(leaves[0]);
				assert.equal(command?.command, 'vscode.open');
				const selection = command.arguments?.[1]?.selection as vscode.Range;
				assert.equal(selection.start.line, 2);
				assert.equal(rangeText(text, selection), 'Организация');
			}
			const diagnostics = vscode.languages.getDiagnostics(file).filter(diagnostic => diagnostic.code === id);
			assert.deepEqual(diagnostics.map(diagnostic => [diagnostic.severity, diagnostic.range.start.line, rangeText(text, diagnostic.range)]),
				count ? [[severity, 2, 'Организация']] : []);
			assert.deepEqual((await mcp()).map(issue => [issue.message, issue.range.start.line, issue.range.start.column]),
				issues.map(issue => [issue.message, issue.location.range.start.line + 1, issue.location.range.start.character + 1]));
			return issues;
		};
		const awaitAddressed = async (posting: boolean) => {
			const matched = deferred<ScanResult>();
			const subscription = service!.onDidChangeScanState(result => {
				if (result.projectKey === project && result.status !== 'queued' && result.status !== 'running' &&
					result.requested.mode === 'partial' && result.pairs.some(pair => pair.ruleId === id)) { matched.resolve(result); }
			});
			try {
				await link(posting);
				await service!['events']['changedFile'](vscode.Uri.file(descriptor), false, true);
				const result = await matched.promise;
				assert.equal(result.status, 'completed', JSON.stringify(result.errors));
				assert.equal(result.actualTargets.length, 1);
			} finally { subscription.dispose(); }
		};
		await full();
		await assertPublished(0);
		await awaitAddressed(true);
		const addressed = await assertPublished(1);
		assert.match(addressed[0].message, /1\s*(?:из|\/)\s*2/u);
		await full();
		assert.deepEqual(await assertPublished(1), addressed);
		await service.updateRuleSettings(root, [{ ruleId: id, patch: { enabled: false } }]);
		assert.equal((await service.scanFiles(root, [file.toString()], [id])).status, 'noApplicableRules');
		await assertPublished(0);
		await service.updateRuleSettings(root, [{ ruleId: id, patch: { enabled: true, severity: 'hint' } }]);
		await full();
		await assertPublished(1, vscode.DiagnosticSeverity.Hint);
		const ruleFile = vscode.Uri.file(fixturePath('..', '..', '..', 'user-rules', id + '.js'));
		const reloaded = await loader.importScript(ruleFile, async ({ ruleId, previousVersion, version }) => {
			assert.deepEqual([ruleId, previousVersion, version], [id, '1.2.1', '1.2.1']);
			return true;
		});
		assert.equal(reloaded.status, 'updated');
		assert.equal(service.getSettings(root)?.rules[id].severity, 'hint');
		await full();
		await awaitAddressed(false);
		await assertPublished(0);
		await full();
		await assertPublished(0);
		assert.equal(await fs.readFile(file.fsPath, 'utf8'), text);
	} finally {
		commands?.dispose();
		tree?.dispose();
		loader?.dispose();
		await service?.dispose();
		if (folderAdded) { await update(1); }
		runtime.mock.restore();
		await Promise.all([setting(auto, previous[0]), setting(projectRules, previous[1])]);
		await stopMdSparrowResidents();
		await e.cleanup();
	}
}
