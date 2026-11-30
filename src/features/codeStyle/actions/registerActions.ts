import type { ActionRegistry } from './registry';
import { settingsActions } from './settingsActions';

export function registerActions(registry: ActionRegistry): void {
	for (const action of settingsActions) { registry.register(action); }
}
