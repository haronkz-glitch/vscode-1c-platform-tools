import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { GROUPS, type Grouping } from '../../features/codeStyle/presentation/issuesTreeModel';
import { issuesTreeItem } from '../../features/codeStyle/presentation/issuesTreeItem';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import { environment, type Environment } from './helpers';
import { childrenOfKind, descriptor, nextTreeEvent, treeHarness } from './issuesTreeHarness';

suite('Code Style: дерево замечаний', () => {
	let env: Environment;
	let uri: vscode.Uri;
	setup(async () => { env = await environment(); uri = vscode.Uri.file(env.root); });
	teardown(async () => { await env.cleanup(); });

	test('подписи и безопасные подсказки показывают доступные подробности и ссылки', () => {
		const r = descriptor('test-a', { title: 'Название', origin: 'builtin', description: 'Описание [ссылка](command:unsafe)',
			references: [{ title: 'Стандарт', url: 'https://example.com/a(b)', points: ['3.2'] }] });
		const issue = { ...env.issue(), sourceKind: 'metadata', severity: 'error', anchor: 'property', profileId: 'Server',
			message: 'Объект Тест, реквизит Тип: текст [опция](command:unsafe)',
			propertyDifferences: [{ propertyKey: 'flag', actual: false, expected: true, message: 'Флаг' }],
			propertyFindings: [{ propertyKey: 'prop', message: 'Детали про тип' }], relatedLocations: [env.issue().location] } as const;
		const ruleItem = issuesTreeItem({ kind: 'rule', id: 'rule', count: 1, rule: r, grouping: 'category',
			groupKey: 'style', ruleId: r.id, parent: { kind: 'group', key: 'style', id: 'group', count: 1 } }, uri);
		const item = issuesTreeItem({ kind: 'issue', id: issue.id, issue, rule: r }, uri);
		assert.equal(item.label, 'Объект Тест, реквизит Тип');
		assert.equal(ruleItem.command, undefined);
		assert.equal(item.collapsibleState, vscode.TreeItemCollapsibleState.None);
		assert.equal((item.iconPath as vscode.ThemeIcon).id, 'error');
		const tooltip = item.tooltip as vscode.MarkdownString;
		assert.ok(!tooltip.isTrusted && !tooltip.supportHtml);
		for (const tip of [tooltip, ruleItem.tooltip as vscode.MarkdownString]) {
			assert.ok(tip.value.includes('https://example.com/a%28b%29'));
			assert.ok(tip.value.includes('3.2') && tip.value.includes('Название') && tip.value.includes('Описание'));
			assert.ok(!tip.value.includes('](command:unsafe)'));
		}
		for (const detail of [issue.message, 'Server', 'flag', 'false', 'true', 'Флаг', 'prop', 'Детали про тип',
			'Связанное место', 'property', 'test-a', 'По предполагаемому профилю']) {
			assert.ok(tooltip.value.includes(new vscode.MarkdownString().appendText(detail).value), detail);
		}
		const bsl = issuesTreeItem({ kind: 'issue', id: 'one', issue: env.issue(), rule: descriptor('test-a') }, uri);
		assert.equal(bsl.label, 'Module.bsl:1');
		for (const leaf of [item, bsl]) {
			assert.ok(leaf.command?.arguments);
			assert.equal(leaf.command.command, 'vscode.open');
			const [target, options] = leaf.command.arguments as [vscode.Uri, vscode.TextDocumentShowOptions];
			assert.equal(target.toString(), env.target.uri);
			assert.ok(options.selection?.isEqual(new vscode.Range(0, 0, 0, 2)));
		}
		const plain = (bsl.tooltip as vscode.MarkdownString).value;
		assert.ok(!plain.includes('профиль') && !plain.includes('стандарт') && !plain.includes('Ожидается'));
		const custom = { ...issue, message: 'Ошибка: реквизит не указан' };
		const customItem = issuesTreeItem({ kind: 'issue', id: custom.id, issue: custom, rule: descriptor('test-a') }, uri);
		assert.equal(customItem.label, path.relative(custom.projectKey, vscode.Uri.parse(custom.location.uri).fsPath));
		assert.ok(String(customItem.description).includes(custom.message));
	});

	test('три группировки показывают только запрошенный уровень, стабильные id и пути одноимённых модулей', async () => {
		const second = await environment();
		const tree = treeHarness(env.store, env.root);
		try {
			for (const [i, fixture] of [env, second].entries()) {
				env.store.setRuleRevisions(fixture.project.key, { 'test-a': 'r1', 'test-b': 'r1' });
				assert.ok(await env.store.commit(await fixture.ticket(), [fixture.issue('b' + i), fixture.issue('a' + i)]));
			}
			assert.ok(await env.store.commit(await env.ticket(1, 'test-b'), [env.issue('other', 'test-b')]));
			tree.rules[1] = descriptor('test-b', { title: 'А' });
			tree.rulesChanged.fire({ kind: 'updated', ruleIds: ['test-b'] });
			const { provider, calls } = tree;
			for (const mode of Object.keys(GROUPS) as Grouping[]) {
				provider.setGrouping(mode);
				const roots = childrenOfKind(provider, 'group');
				assert.deepEqual(roots.map(group => group.key), GROUPS[mode]);
				assert.equal(roots.reduce((sum, group) => sum + group.count, 0), 5);
				const group = roots.find(g => g.count)!;
				const empty = roots.find(g => !g.count)!;
				assert.equal(provider.getTreeItem(empty).collapsibleState, vscode.TreeItemCollapsibleState.None);
				assert.equal(provider.getTreeItem(group).collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
				const before = { ...calls };
				const rules = childrenOfKind(provider, 'rule', group);
				assert.deepEqual(rules.map(r => r.ruleId), ['test-b', 'test-a']);
				assert.equal(calls.lists, before.lists);
				const files = childrenOfKind(provider, 'file', rules[1]);
				assert.equal(calls.leaves, before.leaves);
				assert.equal(files.length, 2);
				assert.deepEqual(files.map(f => f.projectKey), [env.project.key, second.project.key].sort());
				assert.ok(files.every(f => f.count === 2 && /ОбщийМодуль\.Test \(2\)$/.test(String(provider.getTreeItem(f).label))));
				assert.notEqual(provider.getTreeItem(files[0]).description, provider.getTreeItem(files[1]).description);
				assert.notEqual(files[0].id, files[1].id);
				for (const file of files) {
					const leaves = childrenOfKind(provider, 'issue', file);
					assert.deepEqual(leaves.map(leaf => leaf.issue.id[0]), ['a', 'b']);
					assert.deepEqual(provider.getChildren(leaves[0]), []);
					assert.equal(provider.getChildren(file)[0], leaves[0]);
					assert.equal(provider.getTreeItem(leaves[0]), provider.getTreeItem(leaves[0]));
				}
				assert.equal(calls.leaves - before.leaves, 2);
				assert.equal(calls.global, 0);
			}
		} finally { tree.dispose(); await second.cleanup(); }
	});

	test('ранние чтения, объединение событий, кеш открытых соседей, скрытие и сворачивание', async () => {
		const { provider, calls, rules, rulesChanged, dispose } = treeHarness(env.store, env.root);
		const otherUri = vscode.Uri.file(await env.write('Other/Module.bsl')).toString();
		const other = { ...env.target, targetKey: 'other', uri: otherUri };
		let sequence = 0;
		const commit = async (ids: string[], target = env.target) => {
			const ticket = env.store.ticket({ ...await env.ticket(++sequence), target, sourceVersion: await persistedVersion(target.uri) });
			const issues = ids.map(id => {
				const issue = env.issue(id);
				return { ...issue, targetKey: target.targetKey, location: { ...issue.location, uri: target.uri } };
			});
			assert.ok(await env.store.commit(ticket, issues));
		};
		try {
			await commit(['initial']);
			await commit(['neighbor'], other);
			const group = childrenOfKind(provider, 'group').find(g => g.count)!;
			const [r] = childrenOfKind(provider, 'rule', group);
			const files = childrenOfKind(provider, 'file', r);
			const file = files.find(f => f.uri === canonicalFileUri(env.target.uri))!;
			const neighbor = files.find(f => f !== file)!;
			assert.ok(file && neighbor);
			const initialEvent = nextTreeEvent(provider);
			const first = childrenOfKind(provider, 'issue', file)[0];
			const sibling = childrenOfKind(provider, 'issue', neighbor)[0];
			const siblingItem = provider.getTreeItem(sibling);
			assert.deepEqual(await initialEvent, [group]);
			const changed = nextTreeEvent(provider);
			const before = { ...calls };
			await commit(['intermediate']);
			await commit(['fresh', 'extra']);
			assert.equal(calls.files, before.files);
			let fresh = childrenOfKind(provider, 'issue', file);
			assert.deepEqual(fresh.map(n => n.issue.id), ['extra', 'fresh']);
			assert.notEqual(first, fresh[0]);
			assert.equal(calls.files, before.files + 1);
			await commit(['replaced', 'updated']);
			fresh = childrenOfKind(provider, 'issue', file);
			assert.deepEqual(fresh.map(n => n.issue.id), ['replaced', 'updated']);
			assert.deepEqual(await changed, [group]);
			assert.equal(provider.total, 3);
			for (const f of provider.getChildren(provider.getChildren(group)[0])) {
				for (const leaf of provider.getChildren(f)) { provider.getTreeItem(leaf); }
			}
			assert.equal(provider.getChildren(file)[0], fresh[0]);
			assert.equal(provider.getTreeItem(sibling), siblingItem);
			assert.equal(calls.leaves, before.leaves + 2);
			assert.equal(calls.lists, before.lists);
			const equalCount = nextTreeEvent(provider);
			await commit(['same', 'count']);
			assert.deepEqual(await equalCount, [file]);
			const rename = nextTreeEvent(provider);
			rules[0] = descriptor('test-a', { title: 'Обновлено' });
			rulesChanged.fire({ kind: 'updated', ruleIds: ['test-a'] });
			await rename;
			assert.equal(provider.getTreeItem(r).label, 'Обновлено (3)');
			const collapsed = childrenOfKind(provider, 'issue', neighbor)[0];
			provider.collapse(group);
			assert.notEqual(provider.getChildren(neighbor)[0], collapsed);
			const removal = nextTreeEvent(provider);
			await commit([]);
			assert.deepEqual(provider.getChildren(file), []);
			assert.deepEqual(provider.getChildren(r), [neighbor]);
			assert.deepEqual(await removal, [group]);
			await commit(['hidden'], other);
			const callsBeforeHide = { ...calls };
			provider.setVisible(false);
			await commit(['hidden2'], other);
			assert.deepEqual(provider.getChildren(neighbor), []);
			await new Promise(resolve => setTimeout(resolve, 130));
			assert.deepEqual(calls, callsBeforeHide);
			provider.setVisible(true);
			const newGroup = childrenOfKind(provider, 'group').find(g => g.count)!;
			const [newRule] = childrenOfKind(provider, 'rule', newGroup);
			const [newFile] = childrenOfKind(provider, 'file', newRule);
			assert.equal(newFile.id, neighbor.id);
			assert.equal(childrenOfKind(provider, 'issue', newFile)[0].issue.id, 'hidden2');
			const removed = nextTreeEvent(provider);
			await commit([], other);
			assert.deepEqual(provider.getChildren(newFile), []);
			assert.deepEqual(await removed, [newGroup]);
			const emptyCalls = { ...calls };
			await commit([], other);
			await new Promise(resolve => setTimeout(resolve, 130));
			assert.deepEqual(calls, emptyCalls);
			await commit(['disposed'], other);
			const disposeCalls = { ...calls };
			provider.dispose();
			await new Promise(resolve => setTimeout(resolve, 130));
			assert.deepEqual(calls, disposeCalls);
		} finally { dispose(); }
	});
});
