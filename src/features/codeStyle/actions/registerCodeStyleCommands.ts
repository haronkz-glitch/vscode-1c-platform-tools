import * as vscode from 'vscode';
import type { CommandExecutionOptions, StructuredCommandResult } from '../../../shared/commandExecutionTypes';
import { currentRoot } from '../../../shared/workspaceProjects';
import { isWorkspaceTrusted, WORKSPACE_TRUST_REQUIRED } from '../../../shared/workspaceTrust';
import type { CodeStyleError } from '../core/types';
import type { CodeStyleService } from '../service';
import { copyJson, isJsonObject } from './json';
import type { JsonObject } from './types';

type ActionService = Pick<CodeStyleService, 'listActions' | 'dispatch'>;
type CommandHandler = (params: unknown) => StructuredCommandResult | Promise<StructuredCommandResult>;

function success(data: JsonObject): StructuredCommandResult {
	return { success: true, exitCode: 0, stdout: '', stderr: '', data };
}

function failure(error: CodeStyleError): StructuredCommandResult {
	return { success: false, exitCode: 1, stdout: '', stderr: error.message, data: { error } };
}

function describe(service: ActionService, params: unknown): StructuredCommandResult {
	if (params === undefined) { params = {}; }
	if (!isJsonObject(params) || Object.keys(params).some(key => key !== 'action')) {
		return failure({ code: 'invalidParams', message: 'Для справки передайте пустой объект params или укажите только action.' });
	}
	const actions = service.listActions();
	if (!Object.hasOwn(params, 'action')) {
		return success({ actions: actions.map(({ id, title, description }) => ({ id, title, description })) });
	}
	const actionId = params.action;
	if (typeof actionId !== 'string' || !actionId) {
		return failure({ code: 'invalidParams', message: 'Поле params.action должно содержать строковый идентификатор действия.' });
	}
	const action = actions.find(({ id }) => id === actionId);
	if (!action) {
		return failure({ code: 'unknownAction', message: `Действие не зарегистрировано: ${actionId}` });
	}
	const { id, title, description, effect, inputSchema, examples } = action;
	return success({ action: copyJson({ id, title, description, effect, inputSchema, examples }) });
}

async function manage(service: ActionService, params: unknown): Promise<StructuredCommandResult> {
	if (!isJsonObject(params) || !Object.hasOwn(params, 'action') || typeof params.action !== 'string' || !params.action) {
		return failure({ code: 'invalidParams', message: 'Передайте JSON-объект params со строковым идентификатором action.' });
	}
	const projectRoot = currentRoot();
	if (!projectRoot) {
		return failure({ code: 'projectNotFound', message: 'Текущий проект не определён.' });
	}
	const action = params.action;
	const answer = await service.dispatch(action, params, projectRoot);
	if (!answer.success) {
		return failure(answer.error ?? { code: 'actionFailed', message: 'Действие Code Style не выполнено.' });
	}
	return success({ action, incomplete: answer.incomplete, result: answer.data ?? null });
}

export function registerCodeStyleCommands(service: ActionService): vscode.Disposable {
	const resources: vscode.Disposable[] = [];
	const registerCommand = (id: string, handle: CommandHandler) => {
		resources.push(vscode.commands.registerCommand(id, (options?: CommandExecutionOptions) => {
			if (!isWorkspaceTrusted()) {
				return failure({ code: 'workspaceNotTrusted', message: WORKSPACE_TRUST_REQUIRED });
			}
			if (options?.wait === false) {
				return failure({ code: 'waitRequired', message: 'Команды Code Style требуют wait: true.' });
			}
			return handle(options?.params);
		}));
	};
	try {
		registerCommand('1c-platform-tools.codeStyle.describe', params => describe(service, params));
		registerCommand('1c-platform-tools.codeStyle.manage', params => manage(service, params));
		registerCommand('1c-platform-tools.codeStyle.getIssues', () => failure({
			code: 'notImplemented', message: 'Получение нарушений Code Style пока не реализовано',
		}));
	} catch (error) {
		vscode.Disposable.from(...resources).dispose();
		throw error;
	}
	return vscode.Disposable.from(...resources);
}
