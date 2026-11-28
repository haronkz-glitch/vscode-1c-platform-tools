import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import type { ProjectSettings, RuleDescriptor } from '../../features/codeStyle/core/types';
import { GROUPS, type Grouping } from '../../features/codeStyle/presentation/issuesTreeModel';
import { settingsTreeItem } from '../../features/codeStyle/presentation/settingsTreeItem';
import { buildSettingsTree } from '../../features/codeStyle/presentation/settingsTreeModel';
import { effective, rule } from './helpers';

const builtin: RuleDescriptor = { ...rule('test-b', { title: 'А' }), origin: 'builtin' };
const disabled: RuleDescriptor = { ...rule('test-a', { title: 'А' }), origin: 'user' };
const reclassified: RuleDescriptor = {
	...rule('test-c', { title: 'Я', description: '[Недопустимая ссылка](command:unsafe)',
		references: [{ title: 'Стандарт', url: 'https://example.com/a(b)' }] }),
	origin: 'user',
};
const settings: ProjectSettings = {
	projectKey: '/test/a', enabled: true, scanOnSave: false, maxConcurrency: 8,
	categories: { style: true, metadata: true, performance: true, security: false, reliability: true, compatibility: true },
	rules: {
		[builtin.id]: effective,
		[disabled.id]: { ...effective, enabled: false, configuredEnabled: false },
		[reclassified.id]: { ...effective, enabled: false, area: 'rights', category: 'security', severity: 'hint' },
	},
};

suite('Code Style: модель дерева настроек', () => {
	const uri = vscode.Uri.file('/extension');
	const rules = [reclassified, builtin, disabled];

	test('режимы группируют все правила по эффективным значениям с устойчивой идентичностью', () => {
		for (const mode of Object.keys(GROUPS) as Grouping[]) {
			const groups = buildSettingsTree(mode, settings, rules);
			assert.deepEqual(groups.map(group => group.key), GROUPS[mode]);
			const displayed = groups.flatMap(group => group.children);
			assert.deepEqual(displayed.map(node => node.rule.id).sort(), ['test-a', 'test-b', 'test-c']);
			assert.deepEqual(groups.find(group => group.key === effective[mode])?.children.map(node => node.rule.id), ['test-a', 'test-b']);
			for (const group of groups) {
				assert.ok(group.children.every(node => node.settings[mode] === group.key));
			}
			assert.equal(groups.reduce((sum, group) => sum + group.enabledCount, 0), 2);
			assert.ok(groups.some(group => !group.children.length));
			assert.deepEqual(buildSettingsTree(mode, settings, [...rules].reverse()), groups);
			const anotherProject = buildSettingsTree(mode, { ...settings, projectKey: '/test/b' }, rules);
			const ids = new Set(groups.flatMap(group => [group.id, ...group.children.map(node => node.id)]));
			assert.equal(ids.size, groups.length + rules.length);
			assert.ok(anotherProject.every(group => !ids.has(group.id) && group.children.every(node => !ids.has(node.id))));
		}
		const names = [reclassified, builtin].map(descriptor => ({ ...descriptor, area: 'bsl' as const }));
		const sameGroup = { ...settings, rules: { ...settings.rules, [reclassified.id]: effective } };
		assert.deepEqual(buildSettingsTree('area', sameGroup, names)[0].children.map(node => node.rule.id), ['test-b', 'test-c']);
		const idsByMode = (mode: Grouping) => buildSettingsTree(mode, settings, rules)
			.flatMap(group => group.children.map(node => node.id)).sort();
		assert.deepEqual(idsByMode('category'), idsByMode('severity'));
		assert.notEqual(buildSettingsTree('category', settings, rules).find(group => group.key === 'metadata')?.id,
			buildSettingsTree('area', settings, rules).find(group => group.key === 'metadata')?.id);
	});

	test('TreeItem показывает счётчики, штатные галочки, происхождение и безопасные подсказки', () => {
		const groups = buildSettingsTree('category', settings, rules);
		const [style, metadata] = groups;
		const mixed = settingsTreeItem(style, uri);
		const empty = settingsTreeItem(metadata, uri);
		assert.equal(mixed.label, 'Стиль (1/2)');
		assert.deepEqual(mixed.checkboxState, { state: vscode.TreeItemCheckboxState.Unchecked, tooltip: 'Включено 1 из 2' });
		assert.equal(mixed.collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
		assert.equal(empty.label, 'Метаданные (0/0)');
		assert.equal(empty.collapsibleState, vscode.TreeItemCollapsibleState.None);
		assert.equal(empty.checkboxState, undefined);
		assert.equal(empty.contextValue, undefined);

		const builtinItem = settingsTreeItem(style.children.find(node => node.rule === builtin)!, uri);
		const userNode = groups.find(group => group.key === 'security')!.children[0];
		const userItem = settingsTreeItem(userNode, uri);
		for (const [item, name] of [[builtinItem, 'rule-builtin.svg'], [userItem, 'rule.svg']] as const) {
			assert.deepEqual(item.iconPath, { light: vscode.Uri.joinPath(uri, 'resources', 'code-style', name),
				dark: vscode.Uri.joinPath(uri, 'resources', 'code-style', 'dark', name) });
			assert.equal(item.contextValue, 'codeStyleRuleSettings');
			assert.equal(item.collapsibleState, vscode.TreeItemCollapsibleState.None);
			assert.deepEqual(item.checkboxState, { state: vscode.TreeItemCheckboxState.Checked, tooltip: 'Использовать' });
		}
		const tooltip = userItem.tooltip as vscode.MarkdownString;
		assert.ok(!tooltip.isTrusted && !tooltip.supportHtml);
		assert.equal(userItem.description, 'Категория «Безопасность» выключена');
		assert.match((builtinItem.tooltip as vscode.MarkdownString).value, /Предопределённое/);
		for (const detail of ['Я', 'test-c', 'Пользовательское', 'Роли и права', 'Безопасность', 'Подсказка',
			'включено', 'Проверка временно не выполняется', 'Стандарт', 'https://example.com/a%28b%29']) {
			assert.ok(tooltip.value.includes(new vscode.MarkdownString().appendText(detail).value) ||
				tooltip.value.includes(detail), detail);
		}
		assert.ok(!tooltip.value.includes('](command:unsafe)'));
		const globallyDisabled = buildSettingsTree('category', { ...settings, enabled: false }, [reclassified])[3].children[0];
		assert.equal(settingsTreeItem(globallyDisabled, uri).description, 'Линтер Code Style выключен');
	});
});
