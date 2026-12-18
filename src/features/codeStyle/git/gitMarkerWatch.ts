import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { projectKeyOf } from '../core/identity';

/** Watching a child directory of .git prevents renaming .git on Windows. */
export function gitMarkerParent(file: string): string | undefined {
	if (process.platform !== 'win32') { return undefined; }
	let parent: string | undefined;
	for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
		if (path.basename(dir).toLowerCase() === '.git') { parent = path.dirname(dir); }
	}
	return parent;
}

function watchWindowsDirectory(root: string, onChange: (file: string | undefined, event: fs.WatchEventType) => void,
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
	onChange: (parentChanged: boolean, file?: string) => void): vscode.Disposable {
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
		if (keys.has(key)) { onChange(false, key); }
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

export function watchGitTopology(root: string, included: (file: string) => boolean,
	onTopology: () => void, onIgnore: (file: string) => void): vscode.Disposable {
	const watches: vscode.Disposable[] = [];
	const native = watchWindowsDirectory(root, (file, event) => {
		if (event !== 'rename') { return; }
		if (!file || path.basename(projectKeyOf(file)) === '.git' && included(file)) { onTopology(); }
	}, onTopology);
	if (native) { watches.push(native); }
	const signal = (uri: vscode.Uri) => {
		if (path.basename(projectKeyOf(uri.fsPath)) === '.git') { onTopology(); }
		else { onIgnore(uri.fsPath); }
	};
	for (let directory = root; ; directory = path.dirname(directory)) {
		const pattern = directory === root ? '{.git,**/.git,.gitignore,**/.gitignore}' : '{.git,.gitignore}';
		const watch = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(directory), pattern));
		watches.push(watch, watch.onDidCreate(signal), watch.onDidChange(signal), watch.onDidDelete(signal));
		if (directory === path.dirname(directory)) { return vscode.Disposable.from(...watches); }
	}
}
