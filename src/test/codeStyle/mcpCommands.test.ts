import * as assert from 'node:assert/strict';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type * as commandModule from '../../features/codeStyle/actions/registerCodeStyleCommands';
import * as json from '../../features/codeStyle/actions/json';
import { ActionRegistry } from '../../features/codeStyle/actions/registry';
import { registerActions } from '../../features/codeStyle/actions/registerActions';
import { agentCommandDescription } from '../../shared/agentCommandDescriptions';
import type { CommandExecutionOptions, StructuredCommandResult } from '../../shared/commandExecutionTypes';
import { handleExecuteCommand, type ChannelWindow } from '../../shared/channelServer';
import { commandSupportsWait, isCommandExposedToMcp } from '../../shared/mcpCommandPolicy';
import { workspaceProjectsSource } from '../../features/projects/workspaceProjectsSource';
import { normalizeProjectRoot, projectOverride, runWithProject } from '../../shared/workspaceProjects';
import * as trust from '../../shared/workspaceTrust';
import { loadSubject } from './loadSubject';

const idFor = (name: string) => '1c-platform-tools.codeStyle.' + name;
const actions = ['getSettings', 'setCheckMode', 'setRules', 'setSources'];
type Handler = (options?: CommandExecutionOptions) => StructuredCommandResult | Promise<StructuredCommandResult>;

suite('Code Style MCP: команды и канал', () => {
	let subject: typeof commandModule;
	let registration: vscode.Disposable;
	let selected: string | undefined;
	let handlers: Map<string, Handler>;
	let dispatched: unknown[];
	let window: ChannelWindow;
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
		});
	});

	setup(() => {
		selected = undefined;
		handlers = new Map();
		dispatched = [];
		const registry = new ActionRegistry();
		registerActions(registry);
		registration = subject.registerCodeStyleCommands({
			listActions: () => registry.list(),
			dispatch: async (action, params, root) => {
				dispatched.push({ action, params, root });
				return registry.get(action)
					? { success: true, incomplete: true, data: { projectKey: root } }
					: { success: false, incomplete: false, error: { code: 'unknownAction', message: 'Неизвестное действие' } };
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

	test('ID-022-03-0002: каталог доступен без выбранного проекта и подробная схема раскрывается только по запросу', async () => {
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
		const { actions: returned } = catalog.data as { actions: { id: string; title: string; description: string }[] };
		assert.deepEqual(returned.map(action => action.id).sort(), actions);
		for (const item of returned) {
			assert.deepEqual(Object.keys(item).sort(), ['description', 'id', 'title']);
			assert.ok(item.title && item.description);
			const details = await invoke('describe', { params: { action: item.id } });
			assert.equal(details.success, true);
			assert.deepEqual(Object.keys(details.data as object), ['action']);
			const { action } = details.data as { action: {
				id: string; description: string; inputSchema: { type: string; required: string[]; properties: object }; examples: object[];
			} };
			assert.equal(action.id, item.id);
			assert.ok(action.description && action.examples.length > 0);
			assert.equal(action.inputSchema.type, 'object');
			assert.ok(action.inputSchema.required.includes('action'));
			assert.ok(Object.hasOwn(action.inputSchema.properties, 'action'));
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
		assert.deepEqual(missing, { success: false, exitCode: 1, stdout: '', stderr: 'Неизвестное действие',
			data: { error: { code: 'unknownAction', message: 'Неизвестное действие' } } });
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

	test('ID-022-03-0009: getIssues возвращает явную заглушку без вызова сервиса', async () => {
		const message = 'Получение нарушений Code Style пока не реализовано';
		assert.deepEqual(await invoke('getIssues', { wait: true }), {
			success: false, exitCode: 1, stdout: '', stderr: message, data: { error: { code: 'notImplemented', message } },
		});
		assert.deepEqual(dispatched, []);
	});
});
