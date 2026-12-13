import * as vscode from 'vscode';
import type { CommandExecutionOptions, StructuredCommandResult } from '../../../shared/commandExecutionTypes';
import { currentRoot } from '../../../shared/workspaceProjects';
import { isWorkspaceTrusted, WORKSPACE_TRUST_REQUIRED } from '../../../shared/workspaceTrust';
import type { CodeStyleError } from '../contracts/targets';
import type { CodeStyleService } from '../service';
import { actionData, ISSUE_DATA_LIMIT, issueFailure } from './issuesResponse';
import { copyJson, isJsonObject } from './json';
import type { ActionTool, JsonObject, JsonValue } from './types';

type ActionService = Pick<CodeStyleService, 'listActions' | 'dispatch' | 'getIssueProjectContext'>;
type CommandHandler = (params: unknown) => StructuredCommandResult | Promise<StructuredCommandResult>;

function success(data: JsonObject): StructuredCommandResult {
	return { success: true, exitCode: 0, stdout: '', stderr: '', data };
}

function failure(error: CodeStyleError): StructuredCommandResult {
	return { success: false, exitCode: 1, stdout: '', stderr: error.message, data: { error } };
}

function actionIdOf(params: unknown): string | undefined {
	if (isJsonObject(params) && Object.hasOwn(params, 'action') && typeof params.action === 'string') {
		return params.action || undefined;
	}
}

function describe(service: ActionService, params: unknown): StructuredCommandResult {
	if (params === undefined) { params = {}; }
	if (!isJsonObject(params) || Object.keys(params).some(key => key !== 'action')) {
		return failure({ code: 'invalidParams', message: 'Для справки передайте пустой объект params или укажите только action.' });
	}
	const actions = service.listActions();
	if (!Object.hasOwn(params, 'action')) {
		return success({ actions: actions.map(({ id, title, description, tool }) => ({ id, title, description, tool })) });
	}
	const actionId = params.action;
	if (typeof actionId !== 'string' || !actionId) {
		return failure({ code: 'invalidParams', message: 'Поле params.action должно содержать строковый идентификатор действия.' });
	}
	const action = actions.find(({ id }) => id === actionId);
	if (!action) {
		return failure({ code: 'unknownAction', message: `Действие не зарегистрировано: ${actionId}` });
	}
	const { id, title, description, tool, effect, inputSchema, examples } = action;
	return success({ action: copyJson({ id, title, description, tool, effect, inputSchema, examples }) });
}

async function execute(service: ActionService, tool: ActionTool, params: unknown): Promise<StructuredCommandResult> {
	const issues = tool === 'codeStyle_getIssues';
	const action = actionIdOf(params);
	const projectRoot = action || issues ? currentRoot() : undefined;
	const reject = (error: CodeStyleError, result?: JsonValue) => {
		if (!issues) { return failure(error); }
		const details = isJsonObject(result) ? result : undefined;
		const project = projectRoot && (details?.projectKey === undefined || details.checkMode === undefined)
			? service.getIssueProjectContext(projectRoot) : undefined;
		return issueFailure(error, action, { ...project, ...details });
	};
	if (!action) {
		const help = issues ? ' См. codeStyle_describe.' : '';
		return reject({ code: 'invalidParams', message: 'Передайте JSON-объект params со строковым идентификатором action.' + help });
	}
	if (!projectRoot) {
		return reject({ code: 'projectNotFound', message: 'Текущий проект не определён.' });
	}
	const answer = await service.dispatch(action, params, projectRoot, tool);
	if (!answer.success) {
		return reject(answer.error ?? { code: 'actionFailed', message: 'Действие Code Style не выполнено.' }, answer.data);
	}
	const data = actionData(action, answer.incomplete, answer.data ?? null);
	if (issues && JSON.stringify(data).length > ISSUE_DATA_LIMIT) {
		return reject({ code: 'actionFailed', message: 'Ответ Code Style превышает допустимый размер.' }, answer.data);
	}
	return success(data);
}

export function registerCodeStyleCommands(service: ActionService): vscode.Disposable {
	const resources: vscode.Disposable[] = [];
	const registerCommand = (id: string, handle: CommandHandler,
		reject: (error: CodeStyleError, options?: CommandExecutionOptions) => StructuredCommandResult = failure) => {
		resources.push(vscode.commands.registerCommand(id, (options?: CommandExecutionOptions) => {
			if (!isWorkspaceTrusted()) {
				return reject({ code: 'workspaceNotTrusted', message: WORKSPACE_TRUST_REQUIRED });
			}
			if (options?.wait === false) {
				return reject({ code: 'waitRequired', message: 'Команды Code Style требуют wait: true.' }, options);
			}
			return handle(options?.params);
		}));
	};
	try {
		registerCommand('1c-platform-tools.codeStyle.describe', params => describe(service, params));
		registerCommand('1c-platform-tools.codeStyle.manage', params => execute(service, 'codeStyle_manage', params));
		registerCommand('1c-platform-tools.codeStyle.getIssues', params => execute(service, 'codeStyle_getIssues', params), (error, options) => {
			const projectRoot = options && currentRoot();
			return issueFailure(error, actionIdOf(options?.params), projectRoot ? service.getIssueProjectContext(projectRoot) : undefined);
		});
	} catch (error) {
		vscode.Disposable.from(...resources).dispose();
		throw error;
	}
	return vscode.Disposable.from(...resources);
}
