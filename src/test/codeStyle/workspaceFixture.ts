import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { deferred, finishCleanups } from './helpers';

type Folder = { uri: vscode.Uri };
export async function changeTestFolders(index: number, remove: number, folders: Folder[],
	wait: (promise: Promise<void>) => Promise<void> = promise => promise): Promise<void> {
	const changed = deferred<void>();
	const subscription = vscode.workspace.onDidChangeWorkspaceFolders(() => changed.resolve());
	try {
		assert.ok(vscode.workspace.updateWorkspaceFolders(index, remove, ...folders));
		await wait(changed.promise);
	} finally { subscription.dispose(); }
}
export const setTestFolders = (index: number, remove: number, ...folders: Folder[]) =>
	changeTestFolders(index, remove, folders);

export function globalSettings(keys: readonly string[]) {
	const config = vscode.workspace.getConfiguration('1c-platform-tools');
	const previous = keys.map(key => [key, config.inspect(key)?.globalValue] as const);
	const write = (key: string, value: unknown) => {
		assert.ok(keys.includes(key), key);
		return config.update(key, value, vscode.ConfigurationTarget.Global);
	};
	const restore = () => finishCleanups([], previous.map(([key, value]) => async () => {
		await write(key, value);
		assert.deepEqual(config.inspect(key)?.globalValue, value, key);
	}));
	return { write, restore };
}
