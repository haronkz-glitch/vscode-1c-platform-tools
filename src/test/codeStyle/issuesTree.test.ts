import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { buildIssuesTree, GROUPS, type Grouping } from '../../features/codeStyle/presentation/issuesTreeModel';
import { issuesTreeItem } from '../../features/codeStyle/presentation/issuesTreeItem';
import { IssuesTreeProvider } from '../../features/codeStyle/presentation/registerCodeStyleViews';
import type { Issue, IssueFilter, RuleDescriptor } from '../../features/codeStyle/core/types';
import { environment, rule, type Environment } from './helpers';

suite('Code Style: дерево замечаний', () => {
	let env: Environment;
	let uri: vscode.Uri;
	setup(async () => { env = await environment(); uri = vscode.Uri.file(env.root); });
	teardown(async () => { await env.cleanup(); });

	const descriptor = (id: string, patch: Partial<RuleDescriptor> = {}): RuleDescriptor =>
		({ ...rule(id), origin: 'user', ...patch });

	test('все режимы сохраняют отдельные нарушения, сортировку и принадлежность правил', () => {
		const rules = ['test-b', 'test-a', 'unused'].map(id => descriptor(id));
		const inOtherProject = { ...env.issue('c'), projectKey: env.project.key + '-second', severity: 'hint' } as const;
		const atLaterLine = { ...env.issue('later'), location: { uri: env.target.uri, range: {
			start: { line: 8, character: 1 }, end: { line: 8, character: 2 } } } };
		const b = { ...env.issue('four', 'test-b'), area: 'rights', category: 'security' } as const;
		const issues = [inOtherProject, atLaterLine, env.issue('two'), b, env.issue('one')];
		for (const mode of Object.keys(GROUPS) as Grouping[]) {
			const groups = buildIssuesTree(mode, issues, rules);
			assert.deepEqual(groups.map(g => g.key), GROUPS[mode]);
			assert.equal(groups.reduce((n, g) => n + g.count, 0), issues.length);
			const ids = new Set<string>();
			const leaves: Issue[] = [];
			for (const group of groups) {
				ids.add(group.id);
				const expected = issues.filter(issue => issue[mode] === group.key);
				assert.equal(group.count, expected.length);
				assert.deepEqual(group.children.map(r => r.ruleId), [...new Set(expected.map(i => i.ruleId))].sort());
				const item = issuesTreeItem(group, uri);
				assert.ok(String(item.label).endsWith(`(${group.count})`));
				assert.equal(item.collapsibleState, group.count ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
				for (const r of group.children) {
					ids.add(r.id);
					assert.equal(r.children.length, expected.filter(i => i.ruleId === r.ruleId).length);
					assert.ok(String(issuesTreeItem(r, uri).label).endsWith(`(${r.children.length})`));
					for (const leaf of r.children) {
						ids.add(leaf.id);
						assert.ok(issues.includes(leaf.issue));
						assert.equal(leaf.issue[mode], group.key);
						leaves.push(leaf.issue);
					}
					if (r.children.length >= 3) {
						assert.deepEqual(r.children.slice(0, 3).map(i => i.issue.id), ['one', 'two', 'later']);
					}
				}
			}
			assert.deepEqual(leaves.map(i => i.id).sort(), issues.map(i => i.id).sort());
			assert.equal(ids.size, groups.length + groups.reduce((n, g) => n + g.children.length, 0) + issues.length);
			assert.deepEqual(buildIssuesTree(mode, [...issues].reverse(), rules), groups);
		}
		const byTitle = buildIssuesTree('severity', issues, [descriptor('test-a', { title: 'Я' }), descriptor('test-b', { title: 'А' })]);
		assert.deepEqual(byTitle.find(g => g.key === 'warning')!.children.map(r => r.ruleId), ['test-b', 'test-a']);
	});

	test('подписи и безопасные подсказки показывают доступные подробности и ссылки', () => {
		const r = descriptor('test-a', { title: 'Название', origin: 'builtin', description: 'Описание [ссылка](command:unsafe)',
			references: [{ title: 'Стандарт', url: 'https://example.com/a(b)', points: ['3.2'] }] });
		const issue = { ...env.issue(), sourceKind: 'metadata', severity: 'error', anchor: 'property', profileId: 'Server',
			message: 'Объект Тест, реквизит Тип: текст [опция](command:unsafe)',
			propertyDifferences: [{ propertyKey: 'flag', actual: false, expected: true, message: 'Флаг' }],
			propertyFindings: [{ propertyKey: 'prop', message: 'Детали про тип' }], relatedLocations: [env.issue().location] } as const;
		const group = buildIssuesTree('category', [issue], [r])[0];
		const ruleItem = issuesTreeItem(group.children[0], uri);
		const item = issuesTreeItem(group.children[0].children[0], uri);
		assert.equal(item.label, 'Объект Тест, реквизит Тип');
		assert.equal(item.command, undefined);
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
		const simple = buildIssuesTree('category', [env.issue()], [descriptor('test-a')])[0].children[0].children[0];
		const bsl = issuesTreeItem(simple, uri);
		assert.equal(bsl.label, 'Module.bsl:1');
		const plain = (bsl.tooltip as vscode.MarkdownString).value;
		assert.ok(!plain.includes('профиль') && !plain.includes('стандарт') && !plain.includes('Ожидается'));
		const custom = { ...issue, message: 'Ошибка: реквизит не указан' };
		const userRule = buildIssuesTree('category', [custom], [descriptor('test-a')])[0].children[0];
		const customItem = issuesTreeItem(userRule.children[0], uri);
		assert.equal(customItem.label, path.relative(custom.projectKey, vscode.Uri.parse(custom.location.uri).fsPath));
		assert.ok(String(customItem.description).includes(custom.message));
	});

	test('события хранилища и правил обновляют снимок, смена режима сохраняет данные', async () => {
		const rulesChanged = new vscode.EventEmitter<{ kind: 'updated'; ruleIds: string[] }>();
		let rules = [descriptor('test-a')];
		const provider = new IssuesTreeProvider({
			getIssues: (filter?: IssueFilter, options?: { includeScans: false }) => {
				assert.deepEqual(filter, { status: 'current' });
				assert.deepEqual(options, { includeScans: false });
				return env.store.query(filter);
			},
			listRules: () => rules, onDidChangeIssues: env.store.onDidChange, onDidChangeRules: rulesChanged.event,
		}, uri, 'severity');
		const update = async (change: () => unknown) => {
			const changed = new Promise<void>(resolve => {
				const sub = provider.onDidChangeTreeData(() => { sub.dispose(); resolve(); });
			});
			await change();
			await changed;
		};
		const commit = async (ids: string[], sequence: number) => {
			assert.ok(await env.store.commit(await env.ticket(sequence), ids.map(id => env.issue(id))));
		};
		try {
			assert.equal(provider.total, 0);
			await update(() => commit(['one'], 1));
			assert.equal(provider.total, 1);
			const before = env.store.getIssues();
			provider.setGrouping('area');
			assert.deepEqual(env.store.getIssues(), before);
			await update(() => commit(['two', 'three'], 2));
			assert.equal(provider.total, 2);
			const group = provider.getChildren()[0];
			const ruleId = provider.getChildren(group)[0].id;
			rules = [descriptor('test-a', { title: 'Обновлено' })];
			await update(() => rulesChanged.fire({ kind: 'updated', ruleIds: ['test-a'] }));
			const updated = provider.getChildren(provider.getChildren()[0])[0];
			assert.equal(updated.id, ruleId);
			assert.equal(provider.getTreeItem(updated).label, 'Обновлено (2)');
			await update(() => env.store.invalidateUri(env.target.uri));
			assert.equal(provider.total, 0);
			await update(() => commit(['fresh'], 3));
			await update(async () => assert.ok(env.store.fail(await env.ticket(4), 'error', { code: 'failure', message: 'Ошибка проверки' })));
			assert.equal(provider.total, 0);
			await update(() => commit(['last'], 5));
			await update(() => env.store.removeUri(env.target.uri));
			assert.equal(provider.total, 0);
		} finally { provider.dispose(); rulesChanged.dispose(); }
	});
});
