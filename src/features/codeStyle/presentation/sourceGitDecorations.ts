import * as vscode from 'vscode';
import type { SourceLeaf } from './sourceSettingsTree';

const scheme = '1cpt-code-style-source';
const colors = {
	available: 'testing.iconPassed',
	none: 'disabledForeground',
	error: 'errorForeground',
} as const;

export function sourceGitUri(projectKey: string, sourceKey: string): vscode.Uri {
	const identity = Buffer.from(JSON.stringify([projectKey, sourceKey])).toString('base64url');
	return vscode.Uri.from({ scheme, path: '/' + identity });
}

interface SourceDecoration {
	readonly uri: vscode.Uri;
	readonly decoration: vscode.FileDecoration;
}

export class SourceGitDecorations implements vscode.FileDecorationProvider, vscode.Disposable {
	private readonly changed = new vscode.EventEmitter<vscode.Uri[]>();
	readonly onDidChangeFileDecorations = this.changed.event;
	private entries = new Map<string, SourceDecoration>();

	provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
		return uri.scheme === scheme ? this.entries.get(uri.toString())?.decoration : undefined;
	}

	update(leaves: readonly SourceLeaf[]): void {
		const next = new Map<string, SourceDecoration>();
		const changed: vscode.Uri[] = [];
		for (const { projectKey, source, git } of leaves) {
			if (!git || git.state === 'checking') { continue; }
			const uri = sourceGitUri(projectKey, source.sourceKey);
			const key = uri.toString();
			const previous = this.entries.get(key);
			const color = colors[git.state];
			if (previous?.decoration.color?.id === color && previous.decoration.tooltip === git.tooltip) {
				next.set(key, previous);
			} else {
				next.set(key, { uri, decoration: { color: new vscode.ThemeColor(color), tooltip: git.tooltip, propagate: false } });
				changed.push(uri);
			}
		}
		for (const [key, { uri }] of this.entries) {
			if (!next.has(key)) { changed.push(uri); }
		}
		this.entries = next;
		if (changed.length) { this.changed.fire(changed); }
	}

	dispose(): void {
		this.update([]);
		this.changed.dispose();
	}
}
