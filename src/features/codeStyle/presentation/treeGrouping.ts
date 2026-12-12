import * as vscode from 'vscode';
import type { Grouping } from './issuesTreeModel';

export function restoreGrouping(state: vscode.Memento, key: string): Grouping {
	const stored = state.get<unknown>(key);
	return stored === 'area' || stored === 'category' ? stored : 'severity';
}

export async function selectGrouping(state: vscode.Memento, key: string,
	provider: { setGrouping(mode: Grouping): void }, mode: Grouping): Promise<void> {
	provider.setGrouping(mode);
	await Promise.all([
		vscode.commands.executeCommand('setContext', key, mode),
		state.update(key, mode),
	]);
}
