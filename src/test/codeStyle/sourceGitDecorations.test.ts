import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { SourceGitState, SourceSettingsEntry, SourceSettingsState } from '../../features/codeStyle/core/types';
import { SourceGitDecorations, sourceGitUri } from '../../features/codeStyle/presentation/sourceGitDecorations';
import { buildSourceSection } from '../../features/codeStyle/presentation/sourceSettingsTree';
import { settingsTreeItem } from '../../features/codeStyle/presentation/settingsTreeItem';
import { checkModeGitDetails } from '../../features/codeStyle/presentation/settingsTreeModel';

suite('Code Style: цвет источника Git', () => {
	test('ID-020-08-0029 ID-020-08-0030 ID-020-08-0031: четыре состояния, нативный URI и снятие декораций', () => {
		const root = path.resolve('Весовая с пробелом');
		const good = path.join(root, 'good'), bad = path.join(root, 'broken');
		const keys = ['available', 'none', 'error', 'checking'] as const;
		const sources: SourceSettingsEntry[] = keys.map((state, index) => {
			const dir = path.join(root, state), sourceKey = state + '/|';
			const git: SourceGitState = { sourceKey, state, repositoryKeys: state === 'available' ? [good] :
				state === 'error' ? [good, bad] : [], errors: state === 'error' ?
				[{ code: 'gitStatusFailed', message: 'Тайм-аут', repositoryRoot: bad, repositoryKey: bad, sourceKey }] : [] };
			return { projectKey: root, sourceKey, root: dir, kind: 'configuration', format: 'designer',
				entry: path.join(dir, 'Configuration.xml'), name: 'БСП', primary: false, enabled: index === 1, git };
		});
		const state: SourceSettingsState = { projectKey: root, sources, repositories: [
			{ repositoryKey: good, repositoryRoot: good, sourceKeys: [], state: 'available' },
			{ repositoryKey: bad, repositoryRoot: bad, sourceKeys: [], state: 'error' },
		] };
		const section = buildSourceSection(root, state, 'changes');
		const group = section.children[0];
		assert.equal(group.kind, 'sourceGroup');
		assert.equal(settingsTreeItem(group, vscode.Uri.file(root)).label, 'Другие конфигурации (1/4)');
		const decorations = new SourceGitDecorations(), changes: string[][] = [];
		decorations.onDidChangeFileDecorations(uris => changes.push(uris.map(uri => uri.toString()).sort()));
		try {
			const colors = ['testing.iconPassed', 'disabledForeground', 'errorForeground', undefined];
			decorations.update(section.leaves);
			for (const [index, source] of sources.entries()) {
				const leaf = section.leaves.find(item => item.source.sourceKey === source.sourceKey)!;
				const item = settingsTreeItem(leaf, vscode.Uri.file(root));
				const uri = sourceGitUri(root, source.sourceKey);
				assert.equal(item.label, 'БСП');
				assert.equal(item.description, keys[index]);
				assert.equal(item.resourceUri?.toString(), uri.toString());
				assert.notEqual(uri.scheme, 'file');
				assert.equal(decorations.provideFileDecoration(uri)?.color?.id, colors[index]);
				assert.equal(decorations.provideFileDecoration(vscode.Uri.file(source.entry)), undefined);
				assert.ok(String(item.tooltip).includes(leaf.git!.tooltip));
			}
			const mixed = section.leaves.find(item => item.git?.state === 'error')!;
			assert.ok(mixed.git?.tooltip.includes(bad + ' — Тайм-аут'));
			assert.ok(mixed.git?.tooltip.includes('Проверка по доступным репозиториям продолжается.'));
			const partial = checkModeGitDetails({ mode: 'changes', projectKey: root, gitState: 'partial', clean: false,
				repositories: state.repositories!, sources: sources.map(source => source.git!), errors: mixed.source.git!.errors });
			assert.match(partial.description ?? '', /Часть репозиториев Git недоступна/);
			assert.match(partial.tooltip ?? '', /Тайм-аут/);
			decorations.update(section.leaves);
			assert.equal(changes.length, 1);
			decorations.update(buildSourceSection(root, state, 'all').leaves);
			assert.deepEqual(changes[1], changes[0]);
			assert.equal(decorations.provideFileDecoration(sourceGitUri(root, sources[0].sourceKey)), undefined);
			decorations.update(section.leaves);
			decorations.dispose();
			assert.deepEqual(changes[3], changes[2]);
			assert.equal(decorations.provideFileDecoration(sourceGitUri(root, sources[0].sourceKey)), undefined);
		} finally { decorations.dispose(); }
	});
});
