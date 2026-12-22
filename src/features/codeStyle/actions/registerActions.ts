import { createIssuesActions } from './issuesActions';
import type { ActionRegistry } from './registry';
import { settingsActions } from './settingsActions';

export function registerActions(registry: ActionRegistry, key?: Uint8Array): void {
	for (const action of [...settingsActions, ...createIssuesActions(key)]) { registry.register(action); }
}
