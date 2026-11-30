import { logger } from '../../../shared/logger';
import { copyJson, isJson, isJsonObject } from './json';
import { ActionRegistry } from './registry';
import type { ActionContext, ActionEffect, ActionResult, ActionTool } from './types';

const log = logger.scope('code-style');

function validError(error: unknown): boolean {
	if (error === undefined) { return true; }
	if (!isJsonObject(error) ||
		!Object.hasOwn(error, 'code') || !Object.hasOwn(error, 'message') ||
		typeof error.code !== 'string' || typeof error.message !== 'string') { return false; }
	return Object.entries(error).every(([key, value]) =>
		['code', 'message', 'projectKey', 'sourceKey', 'ruleId', 'targetKey', 'sourceKind'].includes(key) &&
		typeof value === 'string'
	);
}
export class ActionDispatcher {
	constructor(
		private readonly registry: ActionRegistry,
		private readonly runInContext: (
			projectRoot: string, effect: ActionEffect, handle: (context: ActionContext) => Promise<ActionResult>,
		) => Promise<ActionResult>,
		private readonly mayExecute: (effect: ActionEffect) => boolean = (effect) => effect === 'read'
	) {}
	async dispatch(id: string, input: unknown, projectRoot: string, tool?: ActionTool): Promise<ActionResult> {
		const action = this.registry.get(id);
		if (!action) {
			const message = tool === 'codeStyle_getIssues'
				? 'Неизвестное действие Code Style. См. codeStyle_describe.'
				: 'Действие не зарегистрировано: ' + id;
			return { success: false, incomplete: false,
				error: { code: 'unknownAction', message } };
		}
		if (tool && action.tool !== tool) {
			return { success: false, incomplete: false,
				error: { code: 'wrongTool', message: `Для действия ${id} используйте ${action.tool}. См. codeStyle_describe.` } };
		}
		try {
			if (!isJson(input)) { throw new Error('Входные параметры не являются JSON-данными.'); }
			const validated = action.validate(copyJson(input));
			if (!isJson(validated)) { throw new Error('Валидатор вернул некорректные JSON-данные.'); }
			if (!this.mayExecute(action.effect)) {
				return { success: false, incomplete: false,
					error: { code: 'forbidden', message: 'Действие требует отдельного разрешения.' } };
			}
			const answer = await this.runInContext(projectRoot, action.effect,
				async context => action.handle(context, copyJson(validated)));
			if (!answer || typeof answer.success !== 'boolean' || typeof answer.incomplete !== 'boolean' ||
				(answer.data !== undefined && !isJson(answer.data)) || !validError(answer.error)) {
				throw new Error('Некорректный ответ действия.');
			}
			return { success: answer.success, incomplete: answer.incomplete,
				data: answer.data === undefined ? undefined : copyJson(answer.data),
				error: answer.error ? { ...answer.error } : undefined };
		} catch (error) {
			log.error('Действие ' + id + ': ' + (error instanceof Error ? error.stack ?? error.message : error));
			return { success: false, incomplete: false,
				error: { code: 'actionFailed', message: error instanceof Error ? error.message : String(error) } };
		}
	}
}
