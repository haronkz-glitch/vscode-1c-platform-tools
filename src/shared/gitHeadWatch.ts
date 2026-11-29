/**
 * Наблюдатель за `HEAD` репозитория проекта.
 *
 * У обычного каталога `HEAD` лежит в `.git` корня. У worktree `.git` — файл,
 * а `HEAD` — в каталоге git-данных, часто вне проекта. Подпроект вовсе не
 * содержит `.git`: ветка читается у репозитория выше.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { gitHeadFile } from './gitHead';

/** Watching a child directory of .git prevents renaming .git on Windows. */
export function gitMarkerParent(file: string): string | undefined {
	if (process.platform !== 'win32') { return undefined; }
	let parent: string | undefined;
	for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
		if (path.basename(dir).toLowerCase() === '.git') { parent = path.dirname(dir); }
	}
	return parent;
}

export function watchWindowsDirectory(root: string, onChange: (file: string | undefined, event: fs.WatchEventType) => void,
	onError: () => void): vscode.Disposable | undefined {
	if (process.platform !== 'win32') { return undefined; }
	let active = true;
	let watcher: fs.FSWatcher;
	try {
		watcher = fs.watch(root, { recursive: true, persistent: false }, (event, file) => {
			if (active) { onChange(file === null ? undefined : path.resolve(root, file), event); }
		});
	} catch { return undefined; }
	const close = () => {
		if (!active) { return; }
		active = false;
		watcher.close();
	};
	watcher.on('error', () => {
		if (active) { close(); onError(); }
	});
	return new vscode.Disposable(close);
}

export function watchGitMarkerFiles(parent: string, files: readonly string[],
	onChange: (parentChanged: boolean) => void): vscode.Disposable {
	const keys = new Set(files.map(file => path.resolve(file).toLowerCase()));
	const directories = new Set<string>();
	const root = path.resolve(parent).toLowerCase();
	for (const file of keys) {
		for (let dir = path.dirname(file); dir !== root && dir !== path.dirname(dir); dir = path.dirname(dir)) {
			directories.add(dir);
		}
	}
	const changed = (file: string) => {
		const key = path.resolve(parent, file).toLowerCase();
		if (keys.has(key)) { onChange(false); }
		else if (directories.has(key)) { onChange(true); }
	};
	const fallback = () => {
		const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(parent, '{.git,.git/**}'));
		const update = (uri: vscode.Uri) => changed(uri.fsPath);
		return vscode.Disposable.from(watcher, watcher.onDidChange(update), watcher.onDidCreate(update), watcher.onDidDelete(update));
	};
	let backup: vscode.Disposable | undefined;
	const native = watchWindowsDirectory(parent, file => {
		if (file === undefined) { onChange(true); }
		else { changed(file); }
	}, () => {
		backup = fallback();
		onChange(true);
	});
	return native ? new vscode.Disposable(() => {
		native.dispose();
		backup?.dispose();
	}) : fallback();
}

/**
 * Следит за файлом `HEAD`, откуда читается `${gitBranch}`.
 *
 * @param root - Корень проекта
 * @param onChange - Что сделать, когда ветка сменилась
 * @returns Подписка; пустая, если проект вне репозитория
 */
export function watchGitHead(root: string, onChange: () => void): vscode.Disposable {
	const head = gitHeadFile(root);
	if (head === undefined) {
		return new vscode.Disposable(() => undefined);
	}
	const parent = gitMarkerParent(head);
	if (parent) { return watchGitMarkerFiles(parent, [head], onChange); }
	const watcher = vscode.workspace.createFileSystemWatcher(
		new vscode.RelativePattern(path.dirname(head), path.basename(head)));
	return vscode.Disposable.from(
		watcher,
		watcher.onDidChange(onChange),
		watcher.onDidCreate(onChange),
		watcher.onDidDelete(onChange)
	);
}
