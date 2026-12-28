import * as assert from 'node:assert/strict';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type * as commandModule from '../../features/codeStyle/actions/registerCodeStyleCommands';
import { ActionDispatcher } from '../../features/codeStyle/actions/dispatcher';
import * as issuesResponse from '../../features/codeStyle/actions/issuesResponse';
import * as json from '../../features/codeStyle/actions/json';
import { ActionRegistry } from '../../features/codeStyle/actions/registry';
import { registerActions } from '../../features/codeStyle/actions/registerActions';
import type { ActionTool } from '../../features/codeStyle/actions/types';
import type { IssueReadResult } from '../../features/codeStyle/core/resultsReadiness';
import { agentCommandDescription } from '../../shared/agentCommandDescriptions';
import type { CommandExecutionOptions, StructuredCommandResult } from '../../shared/commandExecutionTypes';
import { handleExecuteCommand, type ChannelWindow } from '../../shared/channelServer';
import { commandSupportsWait, isCommandExposedToMcp } from '../../shared/mcpCommandPolicy';
import { workspaceProjectsSource } from '../../features/projects/workspaceProjectsSource';
import { normalizeProjectRoot, projectOverride, runWithProject } from '../../shared/workspaceProjects';
import * as trust from '../../shared/workspaceTrust';
import { effective, environment, rule } from './helpers';
import { loadSubject } from './loadSubject';

const idFor = (name: string) => '1c-platform-tools.codeStyle.' + name;
const actions = {
	getIssueDetails: 'codeStyle_getIssues', getSettings: 'codeStyle_manage', listIssues: 'codeStyle_getIssues',
	setCheckMode: 'codeStyle_manage', setRules: 'codeStyle_manage', setSources: 'codeStyle_manage',
} as const;
type Handler = (options?: CommandExecutionOptions) => StructuredCommandResult | Promise<StructuredCommandResult>;

suite('Code Style MCP: команды и канал', () => {
	let subject: typeof commandModule;
	let registration: vscode.Disposable;
	let selected: string | undefined;
	let handlers: Map<string, Handler>;
	let dispatched: unknown[];
	let window: ChannelWindow;
	let registry: ActionRegistry;
	let read: IssueReadResult;
	let reads: number;
	const requested = normalizeProjectRoot(path.resolve('requested-project'));

	suiteSetup(async () => {
		subject = await loadSubject<typeof commandModule>('actions/registerCodeStyleCommands.ts', {
			vscode: { ...vscode, commands: {
				registerCommand(id: string, handler: Handler) {
					assert.ok(!handlers.has(id));
					handlers.set(id, handler);
					return new vscode.Disposable(() => { handlers.delete(id); });
				},
			} },
			'../../../shared/workspaceProjects': { currentRoot: () => projectOverride() ?? selected },
			'../../../shared/workspaceTrust': trust,
			'./json': json,
			'./issuesResponse': issuesResponse,
		});
	});

	setup(() => {
		selected = undefined;
		handlers = new Map();
		dispatched = [];
		reads = 0;
		read = { status: 'pending', checkMode: 'all', code: 'working', message: 'Проверка выполняется' };
		registry = new ActionRegistry();
		registerActions(registry);
		const forbidden = (): never => assert.fail('Операция вызвала чтение настроек или запись');
		const dispatcher = new ActionDispatcher(registry, (projectRoot, _effect, handle) => handle({
			projectRoot, projectKey: projectRoot,
			listRules: forbidden, getSettingsState: forbidden, getCheckModeState: forbidden, getSourceSettingsState: forbidden,
			updateCheckMode: forbidden, updateRuleSettings: forbidden, updateSourceSettings: forbidden,
			readIssueSnapshot: async () => { reads++; return read; },
		}));
		registration = subject.registerCodeStyleCommands({
			listActions: () => registry.list(),
			getIssueProjectContext: (root: string) => ({ projectKey: root, checkMode: 'all' }),
			dispatch: async (action: string, params: unknown, root: string, tool?: ActionTool) => {
				dispatched.push({ action, params, root });
				const definition = registry.get(action);
				if (!definition || tool !== definition.tool || tool === 'codeStyle_getIssues') {
					return dispatcher.dispatch(action, params, root, tool);
				}
				return { success: true, incomplete: true, data: { projectKey: root } };
			},
		});
		window = {
			projects: {
				...workspaceProjectsSource(), selectedRoot: () => selected, listProjects: async () => [],
				folders: () => [{ name: 'Целевой проект', root: requested }],
			},
			executeCommand: async (id, options) => invoke(id.slice(idFor('').length), options as CommandExecutionOptions),
		};
	});

	teardown(() => {
		trust.setWorkspaceTrustProbe();
		registration.dispose();
		assert.equal(handlers.size, 0);
	});

	async function invoke(name: string, options?: CommandExecutionOptions) {
		const handler = handlers.get(idFor(name));
		assert.ok(handler);
		return handler(options);
	}

	function channel(name: string, options: CommandExecutionOptions, projectPath?: string) {
		return handleExecuteCommand({ id: 'code-style-test', method: 'executeCommand' },
			{ commandId: idFor(name), args: [options], projectPath }, window);
	}

	test('ID-022-03-0002 / ID-023-04-0014: шесть действий с инструментами и подробная схема только по запросу', async () => {
		assert.deepEqual([...handlers.keys()].sort(), ['describe', 'getIssues', 'manage'].map(idFor));
		for (const id of handlers.keys()) {
			assert.ok(commandSupportsWait(id) && isCommandExposedToMcp(id));
			assert.ok(agentCommandDescription(id)?.title);
		}
		const response = await channel('describe', { wait: true });
		assert.equal(response.error, undefined);
		const result = response.result as { ok: boolean; commandResult: StructuredCommandResult };
		assert.equal(result.ok, true);
		const catalog = result.commandResult;
		assert.equal(catalog.success, true);
		assert.deepEqual(catalog.data, (await invoke('describe', { wait: true, params: {} })).data);
		assert.deepEqual(Object.keys(catalog.data as object), ['actions']);
		const { actions: returned } = catalog.data as { actions: { id: keyof typeof actions; title: string; description: string; tool: ActionTool }[] };
		assert.deepEqual(returned.map(action => action.id).sort(), Object.keys(actions));
		for (const item of returned) {
			assert.deepEqual(Object.keys(item).sort(), ['description', 'id', 'title', 'tool']);
			assert.ok(item.title && item.description);
			assert.equal(item.tool, actions[item.id]);
			const details = await invoke('describe', { params: { action: item.id } });
			assert.equal(details.success, true);
			assert.deepEqual(Object.keys(details.data as object), ['action']);
			const definition = registry.get(item.id)!;
			const { action } = details.data as { action: typeof definition };
			assert.equal(action.id, item.id);
			assert.equal(action.tool, item.tool);
			assert.ok(action.description && action.examples.length > 0);
			assert.equal(action.inputSchema.type, 'object');
			assert.ok(Array.isArray(action.inputSchema.required) && action.inputSchema.required.includes('action'));
			const properties = action.inputSchema.properties;
			assert.ok(properties && typeof properties === 'object' && Object.hasOwn(properties, 'action'));
			if (item.tool === 'codeStyle_getIssues') {
				for (const example of action.examples) { assert.doesNotThrow(() => definition.validate(example)); }
				const contract = JSON.stringify(action);
				for (const field of ['status', 'pending', 'total', 'rules', 'items', 'hasMore', 'nextCursor']) {
					assert.ok(contract.includes(field), field);
				}
				if (item.id === 'getIssueDetails') { assert.match(contract, /notFoundIds/); }
			}
		}
		for (const params of [{ action: 'unknown' }, { action: [] }, { unused: true }, 'serialized']) {
			const failed = await invoke('describe', { params });
			assert.equal(failed.success, false);
			assert.equal(failed.exitCode, 1);
			assert.ok(failed.stderr);
		}
		assert.deepEqual(dispatched, []);
	});

	test('ID-022-03-0003/0004: manage передаёт структурированный JSON и отклоняет невалидную оболочку и wait:false', async () => {
		selected = normalizeProjectRoot(path.resolve('selected-project'));
		const invokeWithProject = (options: CommandExecutionOptions) => runWithProject(selected, () => invoke('manage', options));
		const params = { action: 'setCheckMode', checkMode: 'changes' };
		for (const invalid of [undefined, 'serialized', {}, [params], { action: ['setCheckMode', 'setRules'] }]) {
			const failed = await invokeWithProject({ params: invalid });
			assert.equal(failed.success, false);
			assert.equal(failed.exitCode, 1);
			assert.ok(failed.stderr);
		}
		const refused = await channel('manage', { params, wait: false });
		assert.equal((refused.result as { commandResult: StructuredCommandResult }).commandResult.success, false);
		assert.deepEqual(dispatched, []);

		const answer = await invokeWithProject({ params, wait: true, projectPath: 'untrusted-input' });
		assert.deepEqual(answer, { success: true, exitCode: 0, stdout: '', stderr: '',
			data: { action: params.action, incomplete: true, result: { projectKey: selected } } });
		assert.deepEqual(dispatched, [{ action: params.action, params, root: selected }]);
		const missing = await invokeWithProject({ params: { action: 'missing' } });
		const message = 'Действие не зарегистрировано: missing';
		assert.deepEqual(missing, { success: false, exitCode: 1, stdout: '', stderr: message,
			data: { error: { code: 'unknownAction', message } } });
	});

	test('ID-022-03-0004: недоверенная область и недоступный проект отклоняются до выполнения', async () => {
		const options = { wait: true, params: { action: 'getSettings' } };
		assert.equal((await channel('manage', options)).error?.code, 'PROJECT_NOT_FOUND');
		assert.equal((await channel('manage', options, path.parse(os.tmpdir()).root)).error?.code, 'WORKSPACE_MISMATCH');
		trust.setWorkspaceTrustProbe(() => false);
		assert.equal((await channel('manage', options)).error?.code, 'WORKSPACE_NOT_TRUSTED');
		for (const name of ['describe', 'manage', 'getIssues']) {
			const failed = await invoke(name, options);
			assert.equal(failed.success, false);
			assert.equal(failed.exitCode, 1);
			assert.match(failed.stderr, /довер/);
		}
		assert.deepEqual(dispatched, []);
	});

	test('явный projectPath маршрутизируется без выбранного проекта и не меняет выбор окна', async () => {
		const params = { action: 'getSettings' };
		const response = await channel('manage', { params, wait: true }, requested);
		assert.equal(response.error, undefined);
		const result = response.result as { commandResult: StructuredCommandResult };
		assert.equal(result.commandResult.success, true);
		assert.deepEqual(dispatched, [{ action: params.action, params, root: requested }]);
		assert.equal((await channel('manage', { params, wait: true })).error?.code, 'PROJECT_NOT_FOUND');
	});

	test('ID-023-04-0014: новый инструмент отклоняет неправильный action или маршрут до чтения', async () => {
		selected = normalizeProjectRoot(path.resolve('selected-project'));
		for (const [tool, params, code, message] of [
			['getIssues', undefined, 'invalidParams', /codeStyle_describe/],
			['getIssues', { action: 'missing' }, 'unknownAction', /codeStyle_describe/],
			['getIssues', { action: 'getSettings' }, 'wrongTool', /codeStyle_manage/],
			['getIssues', { action: 'setRules' }, 'wrongTool', /codeStyle_manage/],
			['manage', { action: 'listIssues' }, 'wrongTool', /codeStyle_getIssues/],
		] as const) {
			const answer = await invoke(tool, { params });
			assert.equal(answer.success, false);
			assert.equal((answer.data as { error: { code: string } }).error.code, code);
			assert.match(answer.stderr, message);
		}
		const refused = await channel('getIssues', { wait: false, params: { action: 'listIssues' } }, requested);
		assert.equal((refused.result as { commandResult: StructuredCommandResult }).commandResult.success, false);
		assert.equal(reads, 0);
	});

	test('#51/#127: курсор разделяет найденные ID, отсутствующие ID и причины с учётом пар без замечаний', async () => {
		const e = await environment();
		try {
			const projectKey = selected = e.project.key;
			const reason = { code: 'partial', reason: 'Не подтверждена полнота.', propertyKeys: ['catalog.goods:read'] };
			const extra = { code: 'unavailable', reason: 'Нет входа' };
			assert.ok(await e.store.commit(await e.ticket(), [e.issue()], undefined, undefined, [reason, extra]));
			assert.ok(await e.store.commit(await e.ticket(1, 'test-b'), [], undefined, undefined, [extra]));
			const state = e.store.query({ projectKey });
			read = { status: 'ready', snapshot: {
				project: e.project, revision: 'unchecked-v1', checkMode: 'all', targets: new Map(), sourceKeys: [e.target.sourceKey],
				rules: ['test-a', 'test-b'].map(id => ({ ...rule(id), origin: 'builtin' })), issues: state.issues, unchecked: state.pairStates,
				settings: { projectKey, enabled: true, scanOnSave: true, maxConcurrency: 1, rules: { 'test-a': effective, 'test-b': effective },
					categories: { style: true, metadata: true, performance: true, security: true, reliability: true, compatibility: true } },
			} };
			const identity = { targetKey: e.target.targetKey, sourceKey: e.target.sourceKey };
			const reasons = [{ ruleId: 'test-a', ...identity, ...reason }, { ruleId: 'test-a', ...identity, ...extra },
				{ ruleId: 'test-b', ...identity, ...extra }];
			for (const details of [false, true]) {
				const params = details ? { action: 'getIssueDetails', issueIds: ['one', 'absent'] } : { action: 'listIssues' };
				const expected = details ? ['one', 'absent', ...reasons.slice(0, 2)] : ['one', ...reasons];
				let cursor: string | undefined;
				for (const [i, wanted] of expected.entries()) {
					const response = await invoke('getIssues', { params: { ...params, limit: 1, ...(cursor && { cursor }) } });
					assert.equal(response.success, true, JSON.stringify(response.data));
					const { incomplete, result } = response.data as { incomplete: boolean; result: {
						items: { issueId: string }[]; notFoundIds?: string[]; unchecked: unknown[]; uncheckedTotal: number; nextCursor?: string } };
					assert.equal(incomplete, true);
					assert.equal(result.uncheckedTotal, details ? 2 : 3);
					assert.deepEqual([...result.items.map(x => x.issueId), ...(result.notFoundIds ?? []), ...result.unchecked], [wanted]);
					cursor = result.nextCursor;
					assert.equal(!!cursor, i + 1 < expected.length);
				}
			}
			const { snapshot } = read;
			read = { status: 'ready', snapshot: { ...snapshot, issues: [], unchecked: [{...identity, ruleId: 'test-b',
				unchecked: [{ code: 'large', reason: 'x'.repeat(95_000) }] }] } };
			const oversized = await invoke('getIssues', { params: { action: 'listIssues', limit: 1 } });
			assert.equal(oversized.success, false);
			assert.equal((oversized.data as { error: { code: string } }).error.code, 'uncheckedTooLarge');
		} finally { await e.cleanup(); }
	});

	test('038-12-0001: команда принимает ready ровно в 95000 символов JSON и отклоняет лишний символ', async () => {
		const e = await environment();
		try {
			const projectKey = selected = e.project.key;
			const item = { issueId: 'one', ruleId: 'test-a', sourceKey: e.target.sourceKey, message: 'ё😀"\n',
				file: 'configuration/CommonModules/Test/Ext/Module.bsl',
				range: { start: { line: 1, column: 1 }, end: { line: 1, column: 3 } } };
			const expected = { action: 'listIssues', incomplete: false, result: {
				status: 'ready', projectKey, checkMode: 'all', total: 1, items: [item], hasMore: false,
				rules: { 'test-a': { title: 'Правило', area: 'bsl', category: 'style', severity: 'warning' } },
			} };
			item.message += 'я'.repeat(95_000 - JSON.stringify(expected).length);
			const command = (message: string) => {
				read = { status: 'ready', snapshot: {
					project: e.project, revision: 'v1', checkMode: 'all', targets: new Map(), sourceKeys: [e.target.sourceKey],
					rules: [{ ...rule('test-a', { title: 'Правило' }), origin: 'builtin' }], issues: [{ ...e.issue(), message }],
					settings: { projectKey, enabled: true, scanOnSave: true, maxConcurrency: 1, rules: { 'test-a': effective },
						categories: { style: true, metadata: true, performance: true, security: true, reliability: true, compatibility: true } },
				} };
				return invoke('getIssues', { params: { action: 'listIssues' } });
			};
			const ready = await command(item.message);
			assert.equal(ready.success, true);
			assert.equal(JSON.stringify(ready.data).length, 95_000);
			assert.deepEqual(ready.data, expected);
			const over = await command(item.message + '!');
			assert.equal(over.success, false);
			assert.equal((over.data as { error: { code: string } }).error.code, 'issueTooLarge');
		} finally { await e.cleanup(); }
	});

	test('ID-023-04-0015: реальный диспетчер и канал сохраняют pending, причины Git и ограничение data', async () => {
		const command = async () => {
			const response = await channel('getIssues', { params: { action: 'listIssues' } }, requested);
			assert.equal(response.error, undefined);
			return (response.result as { commandResult: StructuredCommandResult }).commandResult;
		};
		assert.deepEqual(await command(), { success: true, exitCode: 0, stdout: '', stderr: '', data: {
			action: 'listIssues', incomplete: true,
			result: { status: 'pending', projectKey: requested, checkMode: 'all', message: 'Проверка выполняется' },
		} });
		const git = { code: 'gitUnavailable', message: 'Git недоступен', repositoryKey: 'repo',
			repositoryRoot: requested, path: path.join(requested, '.git') };
		read = { status: 'error', checkMode: 'changes', code: git.code, message: git.message,
			errors: [git, { ...git, message: 'Другая ошибка', repositoryKey: 'nested' }] };
		const failed = await command();
		assert.deepEqual(failed, { success: false, exitCode: 1, stdout: '', stderr: git.message, data: {
			action: 'listIssues', error: { code: git.code, message: git.message },
			result: { status: 'error', checkMode: 'changes', projectKey: requested, errors: read.errors },
		} });
		read = { ...read, errors: [git, ...Array.from({ length: 100_001 }, (_, index) => ({
			code: 'gitUnavailable', message: 'Вторичная причина ' + index,
		}))] };
		const many = await command();
		assert.ok(JSON.stringify(many.data).length <= 95_000);
		const causes = (many.data as { error: { code: string }; result: { errors: object[] } });
		assert.equal(causes.error.code, git.code);
		assert.deepEqual(causes.result.errors[0], git);
		assert.ok(causes.result.errors.length < read.errors!.length);
		read = { ...read, message: 'Причина: ' + '"\n'.repeat(50_000) };
		const long = await command();
		const serialized = JSON.stringify(long.data);
		assert.ok(serialized.length <= 95_000);
		assert.deepEqual(JSON.parse(serialized), long.data);
		assert.equal((long.data as { error: { code: string } }).error.code, git.code);
		assert.match(long.stderr, /сокращ/);
		assert.equal(reads, 4);
	});
});
