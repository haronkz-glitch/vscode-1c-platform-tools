import { isJson, isJsonObject } from './json';
import type { ActionDefinition } from './types';
export class ActionRegistry {
	private readonly definitions = new Map<string, ActionDefinition>();
	register(action: ActionDefinition): void {
		if (!action || typeof action.id !== 'string' || !/^[a-z][a-zA-Z0-9]*(?:[.-][a-zA-Z0-9]+)*$/.test(action.id) ||
			typeof action.title !== 'string' || !action.title.trim() ||
			typeof action.description !== 'string' || !action.description.trim() ||
			(action.tool !== 'codeStyle_manage' && action.tool !== 'codeStyle_getIssues') ||
			(action.tool === 'codeStyle_getIssues' && action.effect !== 'read') ||
			!['read', 'settingsWrite', 'sourceWrite'].includes(action.effect) ||
			!isJsonObject(action.inputSchema) || !Array.isArray(action.examples) || !isJson(action.examples) ||
			!action.examples.every(isJsonObject) ||
			typeof action.validate !== 'function' || typeof action.handle !== 'function') {
			throw new Error('Некорректное определение действия Code Style.');
		}
		if (this.definitions.has(action.id)) { throw new Error(`Действие уже зарегистрировано: ${action.id}`); }
		this.definitions.set(action.id, Object.freeze({ ...action }));
	}
	get(id: string): ActionDefinition | undefined { return this.definitions.get(id); }
	list(): readonly ActionDefinition[] {
		return [...this.definitions.values()].sort((a, b) => a.id.localeCompare(b.id));
	}
}
