import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { GROUPS, type Grouping } from '../../features/codeStyle/presentation/issuesTreeModel';
import { issuesTreeItem } from '../../features/codeStyle/presentation/issuesTreeItem';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import { issuedTicket, environment, within, type Environment } from './helpers';
import { asyncTreeHarness, childrenOfKind, descriptor, nextTreeEvent, treeHarness } from './issuesTreeHarness';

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
		assert.notDeepEqual(item.iconPath, bsl.iconPath);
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
				assert.deepEqual(files.map(f => f.count), [2, 2]);
				assert.deepEqual(files.map(f => f.projectKey), [env.project.key, second.project.key].sort());
				const [left, right] = files.map(file => provider.getTreeItem(file));
				assert.notEqual(left.description, right.description);
				assert.notEqual(left, right);
				assert.equal(provider.getTreeItem(files[0]), left);
				assert.notEqual(files[0].id, files[1].id);
				for (const file of files) {
					const leaves = childrenOfKind(provider, 'issue', file);
					assert.deepEqual(leaves.map(leaf => [leaf.issue.id[0], leaf.issue.severity]), [['a', 'warning'], ['b', 'warning']]);
					assert.deepEqual(provider.getChildren(leaves[0]), []);
					assert.equal(provider.getChildren(file)[0], leaves[0]);
					assert.equal(provider.getTreeItem(leaves[0]), provider.getTreeItem(leaves[0]));
				}
				assert.equal(calls.leaves - before.leaves, 2);
				assert.equal(calls.global, 0);
				const warm = { ...calls };
				for (const node of [group, rules[1], ...files]) {
					assert.equal(provider.getChildren(node), provider.getChildren(node));
				}
				assert.deepEqual(calls, warm);
				const [changed, sibling] = rules.map(rule => provider.getTreeItem(rule));
				tree.rules[1] = descriptor('test-b', { title: 'А-' + mode });
				tree.rulesChanged.fire({ kind: 'updated', ruleIds: ['test-b'] });
				assert.notEqual(provider.getTreeItem(rules[0]), changed);
				assert.equal(provider.getTreeItem(rules[0]).label, 'А-' + mode + ' (1)');
				assert.equal(provider.getTreeItem(rules[1]), sibling);
			}
		} finally { tree.dispose(); await second.cleanup(); }
	});

	test('скрытие и dispose освобождают заполненные кэши, показ учитывает смену группировки', async () => {
		const { provider, dispose } = treeHarness(env.store, env.root);
		try {
			assert.ok(await env.store.commit(await env.ticket(), [env.issue()]));
			for (const mode of ['severity', 'category'] as const) {
				const group = childrenOfKind(provider, 'group').find(g => g.count)!;
				const [rule] = childrenOfKind(provider, 'rule', group);
				assert.equal(rule.grouping, mode);
				const [file] = childrenOfKind(provider, 'file', rule);
				const [leaf] = childrenOfKind(provider, 'issue', file);
				const item = provider.getTreeItem(leaf);
				provider.getTreeItem(file);
				const caches = ['rules', 'files', 'leaves', 'metadataIcons'] as const;
				for (const key of caches) { assert.ok([...provider[key].values()].length, key); }
				assert.ok(provider['descriptors'].size);
				if (mode === 'severity') { provider.setVisible(false); }
				else { provider.dispose(); }
				for (const key of caches) { assert.equal([...provider[key].values()].length, 0, key); }
				assert.notEqual(provider.getTreeItem(leaf), item);
				if (mode === 'severity') {
					assert.ok(provider['descriptors'].has(rule.ruleId));
					provider.setGrouping('category');
					provider.setVisible(true);
				} else { assert.equal(provider['descriptors'].size, 0); }
			}
		} finally { dispose(); }
	});

	test('ранние чтения, объединение событий, кеш открытых соседей, скрытие и сворачивание', async () => {
		const { provider, calls, rules, rulesChanged, dispose } = treeHarness(env.store, env.root);
		const otherUri = vscode.Uri.file(await env.write('Other/Module.bsl')).toString();
		const other = { ...env.target, targetKey: 'other', uri: otherUri };
		let sequence = 0;
		const commit = async (ids: string[], target = env.target) => {
			const ticket = issuedTicket(env.store, { ...await env.ticket(++sequence), target, sourceVersion: await persistedVersion(target.uri) });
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
			const collapsedItem = provider.getTreeItem(collapsed);
			const reads = calls.leaves;
			provider.collapse(group);
			assert.equal([...provider['leaves'].values()].length, 0);
			assert.notEqual(provider.getTreeItem(collapsed), collapsedItem);
			await commit(['same', 'count', 'added']);
			provider.getChildren(r);
			assert.equal(calls.leaves, reads);
			assert.notEqual(provider.getChildren(neighbor)[0], collapsed);
			assert.equal(calls.leaves, reads + 1);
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

	test('Store: старый ответ сводки не поглощает новую порцию и не подменяет выданные листья', async () => {
		await env.store.commit(await env.ticket(), [env.issue('original')]);
		const tree = asyncTreeHarness(env.store, env.root);
		const { provider, hold, calls } = tree;
		try {
			await within(nextTreeEvent(provider));
			const group = childrenOfKind(provider, 'group').find(g => g.count)!;
			const [rule] = childrenOfKind(provider, 'rule', group);
			const list = nextTreeEvent(provider);
			provider.getChildren(rule);
			assert.deepEqual(await within(list), [rule]);
			const [file] = childrenOfKind(provider, 'file', rule);
			const leavesRead = hold('leaves:' + file.uri);
			const issued = provider.getChildren(file);
			assert.deepEqual(issued, []);
			await env.store.commit(await env.ticket(2), [env.issue('A')]);
			const a = hold('summary');
			provider.getChildren(file);
			await within(a.started);
			const count = calls.get('summary');
			assert.deepEqual(provider.getChildren(file), []);
			assert.equal(calls.get('summary'), count);
			await env.store.commit(await env.ticket(3), [env.issue('B')]);
			await env.store.commit(await env.ticket(4, 'test-b'), [env.issue('extra', 'test-b')]);
			const b = hold('summary');
			leavesRead.resolve();
			a.resolve();
			await within(b.started); // No external call: the second event has its own deadline.
			assert.deepEqual(issued, []);
			assert.deepEqual(provider.getChildren(file), []);
			const changed = nextTreeEvent(provider);
			b.resolve();
			assert.deepEqual(await within(changed), [group]);
			assert.equal(provider.total, 2);
			assert.deepEqual(childrenOfKind(provider, 'rule', group).map(r => r.ruleId), ['test-a', 'test-b']);
			const next = nextTreeEvent(provider);
			provider.getChildren(file);
			assert.deepEqual(await within(next), [file]);
			assert.deepEqual(childrenOfKind(provider, 'issue', file).map(n => n.issue.id), ['B']);

			// Supersede a still-blocked summary, then deliver that older snapshot last.
			const older = hold('summary');
			await env.store.commit(await env.ticket(5, 'test-b'), []);
			provider.getChildren(group);
			await within(older.started);
			const newer = hold('summary');
			await env.store.commit(await env.ticket(6, 'test-b'), [env.issue('restored', 'test-b')]);
			provider.getChildren(group);
			await within(newer.started);
			newer.resolve();
			await new Promise<void>(resolve => setImmediate(resolve));
			older.resolve();
			await new Promise<void>(resolve => setImmediate(resolve));
			assert.equal(provider.total, 2);
			assert.deepEqual(childrenOfKind(provider, 'rule', group).map(r => r.ruleId), ['test-a', 'test-b']);
		} finally { await tree.dispose(); }
	});

	test('Store: сводка после ошибки, повторное раскрытие и поздний отказ старой ветви', async () => {
		await env.store.commit(await env.ticket(), [env.issue('current')]);
		const tree = asyncTreeHarness(env.store, env.root, false);
		const { provider, hold, calls, availability } = tree;
		const events: unknown[] = [];
		const listener = provider.onDidChangeTreeData(nodes => events.push(nodes));
		try {
			availability.fire(true);
			assert.equal(calls.size, 0);
			assert.equal(events.length, 0);
			const initial = hold('summary');
			provider.setVisible(true);
			assert.deepEqual(events.splice(0), [undefined]);
			await within(initial.started);
			initial.reject();
			await new Promise<void>(resolve => setImmediate(resolve));
			const shown = nextTreeEvent(provider);
			provider.getChildren();
			await within(shown);
			const group = childrenOfKind(provider, 'group').find(g => g.count)!;
			const [rule] = childrenOfKind(provider, 'rule', group);
			const old = hold('list');
			provider.getChildren(rule);
			provider.collapse(rule);
			const current = hold('list');
			provider.getChildren(rule);
			await within(current.started);
			old.reject();
			const changed = nextTreeEvent(provider);
			current.resolve();
			assert.deepEqual(await within(changed), [rule]);
			const [file] = childrenOfKind(provider, 'file', rule);
			const oldLeaves = hold('leaves:' + file.uri);
			const discarded = provider.getChildren(file);
			provider.collapse(file);
			const fresh = hold('leaves:' + file.uri);
			const kept = provider.getChildren(file);
			await within(fresh.started);
			oldLeaves.reject();
			const ready = nextTreeEvent(provider);
			fresh.resolve();
			assert.deepEqual(await within(ready), [file]);
			assert.deepEqual(discarded, []);
			assert.equal(provider.getChildren(file), kept);
			assert.deepEqual(childrenOfKind(provider, 'issue', file).map(n => n.issue.id), ['current']);

			const outdated = hold('file:' + file.uri);
			assert.ok(await env.store.commit(await env.ticket(2), [env.issue('replacement')]));
			await within(outdated.started);
			provider.collapse(rule);
			const reopened = nextTreeEvent(provider);
			provider.getChildren(rule);
			assert.deepEqual(await within(reopened), [rule]);
			const [replacement] = childrenOfKind(provider, 'file', rule);
			assert.notEqual(replacement, file);
			const read = nextTreeEvent(provider);
			const leaves = provider.getChildren(replacement);
			assert.deepEqual(await within(read), [replacement]);
			assert.equal(leaves[0].id, 'issue:replacement');
			events.length = 0;
			outdated.resolve();
			await new Promise<void>(resolve => setImmediate(resolve));
			await new Promise<void>(resolve => setImmediate(resolve));
			assert.equal(provider.getChildren(replacement), leaves);
			assert.equal(events.length, 0);

			provider.setGrouping('area');
			availability.fire(true);
			assert.deepEqual(events.splice(0), [undefined, undefined]);
			await Promise.resolve();
			provider.setVisible(false);
			await new Promise<void>(resolve => setImmediate(resolve));
			assert.equal(events.length, 0);
			provider.setVisible(true);
			await Promise.resolve();
			provider.dispose();
			await new Promise<void>(resolve => setImmediate(resolve));
			assert.deepEqual(events, [undefined]);
		} finally { listener.dispose(); await tree.dispose(); }
	});

	test('Store: поздний ответ описания сохраняет модули и не ждёт следующей сводки', async () => {
		const uri = vscode.Uri.file(await env.write('CommonModules/Test.xml')).toString();
		const description = async (sequence: number, ...ids: string[]) => {
			const ticket = issuedTicket(env.store, { ...await env.ticket(sequence),
				target: { ...env.target, targetKey: 'xml', uri }, sourceVersion: await persistedVersion(uri) });
			assert.ok(await env.store.commit(ticket, ids.map(id => ({
				...env.issue(id), targetKey: 'xml', location: { ...env.issue().location, uri },
			}))));
		};
		assert.ok(await env.store.commit(await env.ticket(), [env.issue('module')]));
		await description(2, 'old');
		const tree = asyncTreeHarness(env.store, env.root);
		const { provider, hold, calls } = tree;
		try {
			await within(nextTreeEvent(provider));
			const group = childrenOfKind(provider, 'group').find(g => g.count)!;
			const [rule] = childrenOfKind(provider, 'rule', group);
			const listed = nextTreeEvent(provider);
			provider.getChildren(rule);
			assert.deepEqual(await within(listed), [rule]);
			const [owner] = childrenOfKind(provider, 'object', rule);
			const initial = nextTreeEvent(provider);
			const [module] = childrenOfKind(provider, 'file', owner);
			assert.deepEqual(await within(initial), [owner]);
			assert.equal(provider.getChildren(owner)[1].id, 'issue:old');

			const update = hold('file:' + owner.descriptionFile!.uri);
			const count = nextTreeEvent(provider);
			await description(3, 'a', 'b');
			await within(update.started);
			assert.deepEqual(await within(count), [group]);
			assert.deepEqual([provider.total, group.count, rule.count], [3, 3, 3]);
			assert.equal(provider.getChildren(group)[0], rule);
			assert.deepEqual(provider.getChildren(owner), [module]);

			const summaries = calls.get('summary');
			const late = nextTreeEvent(provider);
			env.store.invalidateUri(env.target.uri);
			update.resolve();
			assert.deepEqual(await within(late), [owner]);
			assert.equal(owner.count, 3);
			assert.equal(calls.get('summary'), summaries);
			const remaining = nextTreeEvent(provider);
			const listener = provider.onDidChangeTreeData(() => {
				listener.dispose();
				env.store.invalidateUri(uri);
			});
			try {
				assert.deepEqual(await within(remaining), [group]);
				assert.equal(provider.total, 2);
				assert.deepEqual(await within(nextTreeEvent(provider)), [group]);
				assert.equal(provider.total, 0);
			} finally { listener.dispose(); }
		} finally { await tree.dispose(); }
	});

	test('Store: готовые файлы приходят пакетом до медленного соседа, отказ повторяется адресно', async () => {
		const paths = await Promise.all(['A', 'B', 'C', 'D'].map(name => env.write(name + '.bsl')));
		const targets = paths.map((p, i) => ({ ...env.target, uri: vscode.Uri.file(p).toString(), targetKey: 'target-' + i }));
		let seq = 0;
		const put = async (i: number, id: string) => {
			const target = targets[i], issue = env.issue(id);
			const ticket = issuedTicket(env.store, { ...await env.ticket(++seq), target, sourceVersion: await persistedVersion(target.uri) });
			assert.ok(await env.store.commit(ticket, [{ ...issue, targetKey: target.targetKey, location: { ...issue.location, uri: target.uri } }]));
		};
		for (let i = 0; i < targets.length; i++) { await put(i, 'old-' + i); }
		const tree = asyncTreeHarness(env.store, env.root);
		const { provider, hold, calls } = tree;
		try {
			await within(nextTreeEvent(provider));
			const group = childrenOfKind(provider, 'group').find(g => g.count)!;
			const [rule] = childrenOfKind(provider, 'rule', group);
			const listed = nextTreeEvent(provider);
			provider.getChildren(rule);
			await within(listed);
			const files = childrenOfKind(provider, 'file', rule);
			assert.equal(files.length, 4);
			const neighbour = files[3];
			const seen = nextTreeEvent(provider);
			const unchanged = provider.getChildren(neighbour);
			await within(seen);
			const item = provider.getTreeItem(unchanged[0]);
			const failed = hold('summary');
			for (let i = 0; i < 3; i++) { await put(i, 'new-' + i); }
			await within(failed.started);
			failed.reject();
			await new Promise<void>(resolve => setImmediate(resolve));
			const reads = files.slice(0, 3).map(f => hold('file:' + f.uri));
			assert.deepEqual(provider.getChildren(files[0]), []);
			await within(Promise.all(reads.map(r => r.started)));
			assert.deepEqual(provider.getChildren(files[1]), []);
			const first = nextTreeEvent(provider);
			reads[1].resolve(); reads[0].resolve();
			const batch = await within(first);
			assert.deepEqual(new Set(batch), new Set([files[0], files[1]]));
			assert.equal(batch?.length, 2);
			reads[2].reject();
			await new Promise<void>(resolve => setImmediate(resolve));
			const last = nextTreeEvent(provider);
			assert.deepEqual(provider.getChildren(files[2]), []);
			assert.deepEqual(await within(last), [files[2]]);
			assert.equal(provider.getChildren(neighbour), unchanged);
			assert.equal(provider.getTreeItem(unchanged[0]), item);
			assert.equal(calls.get('list'), 1);
			assert.equal(calls.get('leaves:' + neighbour.uri), 1);
			assert.equal(calls.get('file:' + files[0].uri), 1);
			assert.equal(calls.get('file:' + files[2].uri), 2);
			const refreshed = nextTreeEvent(provider);
			const leaves = files.slice(0, 3).map(file => provider.getChildren(file));
			assert.deepEqual(await within(refreshed), files.slice(0, 3));
			assert.deepEqual(leaves.map(nodes => nodes.map(node => node.id)), [['issue:new-0'], ['issue:new-1'], ['issue:new-2']]);
		} finally { await tree.dispose(); }
	});
});
