import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { canonicalFileUri, compareText, targetKeyOf } from '../../features/codeStyle/core/identity';
import type { IssueStore } from '../../features/codeStyle/core/issueStore';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import type { Issue } from '../../features/codeStyle/contracts/diagnostics';
import type { IssueTreeBranch, StoreChange } from '../../features/codeStyle/core/types';
import { fileUri, sourceRoots } from '../../features/codeStyle/sources/project/projectSource';
import { withFacts, issuedTicket, environment, type Environment } from './helpers';

/** Full reads are the independent oracle for the small mutation fixtures only. */
function checkIndex(store: IssueStore): void {
	const current = store.getIssues({ status: 'current' });
	for (const grouping of ['severity', 'category', 'area'] as const) {
		const { total, groups } = store.getIssueTreeSummary(grouping);
		assert.equal(total, current.length);
		assert.equal(total, groups.reduce((sum, group) => sum + group.count, 0));
		for (const group of groups) {
			const inGroup = current.filter(issue => issue[grouping] === group.key);
			assert.equal(group.count, inGroup.length);
			assert.deepEqual(group.rules.map(rule => rule.ruleId).sort(), [...new Set(inGroup.map(issue => issue.ruleId))].sort());
			for (const rule of group.rules) {
				const inRule = inGroup.filter(issue => issue.ruleId === rule.ruleId);
				assert.equal(rule.count, inRule.length);
				const branch: IssueTreeBranch = { grouping, groupKey: group.key, ruleId: rule.ruleId };
				const files = store.getIssueTreeFiles(branch);
				assert.equal(files.reduce((sum, file) => sum + file.count, 0), inRule.length);
				assert.deepEqual(files, [...files].sort((a, b) => compareText(a.projectKey, b.projectKey) || compareText(a.uri, b.uri)));
				for (const file of files) {
					const expected = inRule.filter(issue => issue.projectKey === file.projectKey && canonicalFileUri(issue.location.uri) === file.uri);
					assert.ok(file.count > 0);
					assert.equal(file.count, expected.length);
					assert.deepEqual(store.getIssueTreeFile(file), file);
					assert.deepEqual(store.getIssueTreeIssues(file).map(issue => issue.id).sort(), expected.map(issue => issue.id).sort());
				}
			}
		}
	}
}

suite('Code Style: индекс текущих замечаний', () => {
	let e: Environment;
	setup(async () => { e = await environment(); });
	teardown(async () => { await e.cleanup(); });

	test('042-09-0001: повтор раздела после смены ключа, алиасы и дубли сохраняют порядок событий', async () => {
		const { store } = e;
		const changes: StoreChange[] = [];
		store.onDidChange(change => changes.push(change));
		const issue = e.issue(), uri = fileUri(await e.write('Shared.bsl'));
		const alias = { ...issue, location: { ...issue.location, uri: uri.replace('Shared', '%53hared') } };
		const first = { ...issue, location: { ...issue.location, uri } };
		const mixed: Issue[] = [first, alias, { ...first, category: 'performance' }, first,
			{ ...first, severity: 'hint' }, { ...first, area: 'queries' }, issue];
		assert.ok(await store.commit(await e.ticket(), mixed));
		checkIndex(store);
		const keys = changes[0].issueBuckets;
		assert.deepEqual(keys.map(key => [key.uri, key.category, key.severity, key.area]), [first, mixed[2], mixed[4], mixed[5], issue]
			.map(item => [canonicalFileUri(item.location.uri), item.category, item.severity, item.area]));
		assert.ok(await store.commit(await e.ticket(2), [issue]));
		assert.deepEqual(changes[1].issueBuckets, keys);
		checkIndex(store);
		store.removeUri(e.target.uri);
		checkIndex(store);
	});

	for (const removal of ['XML', 'Git', 'URI', 'directory', 'project', 'sources', 'rule', 'full']) {
		test('038-09-0001: подписчик видит согласованные индексы при удалении — ' + removal, async () => {
			const { store, project, target: dependency } = e;
			const file = await e.write('CommonModules/Test.xml');
			const uri = fileUri(file);
			const target = { ...dependency, sourceKind: 'metadata' as const, uri,
				targetKey: targetKeyOf(sourceRoots(project)[0], 'metadata', file) };
			const base = await e.ticket();
			const ticket = issuedTicket(store, { ...base, target, sourceVersion: await persistedVersion(uri),
				dependencies: [{ uri: dependency.uri, version: base.sourceVersion, generation: base.sourceGeneration }] });
			const { projectKey, ruleId, projectGeneration } = ticket;
			const { sourceKey } = target;
			const inventoryGeneration = store.inventoryRevision(projectKey);
			const events: unknown[] = [];
			store.onDidChange(({ reason }) => {
				try {
					checkIndex(store);
					events.push([reason, store.tracksUri(uri), store.tracksUri(dependency.uri),
						store.getPairStates({ uri: dependency.uri }).length]);
				} catch (error) { events.push(error); }
			});
			const issue = { ...e.issue(), ...target, location: { ...e.issue().location, uri } };
			assert.ok(await store.commit(ticket, [issue]));
			switch (removal) {
				case 'XML':
					store.applyCoverageInventory({ projectKey, projectGeneration, inventoryGeneration, sourceKey, ruleId,
						kind: 'metadata', sequence: 2, observedAt: store.resultRevision(projectKey),
						sourceGeneration: ticket.sourceScopeGeneration, ruleEpoch: ticket.settingsGeneration,
						ruleDefinitionRevision: ticket.ruleDefinitionRevision, ruleRevision: ticket.settingsRevision },
					false, new Set(), undefined, uri);
					break;
				case 'Git': store.applyCheckScope(projectKey, { mode: 'changes' }); break;
				case 'URI': store.removeUri(uri); break;
				case 'directory': store.removeDirectory(fileUri(e.dir)); break;
				case 'project': store.removeProject(projectKey); break;
				case 'sources': store.removeSources(projectKey, [sourceKey]); break;
				case 'rule': store.removeRule(ruleId, true); break;
				case 'full': store.reconcileFull({ projectKey, projectGeneration, inventoryGeneration,
					sequence: 2, ruleIds: [ruleId], kinds: ['metadata'], applicablePairs: new Set() }); break;
			}
			const reason = removal === 'Git' || removal === 'sources' ? 'settings' : 'remove';
			const invalidated = ['URI', 'directory', 'project'].includes(removal);
			assert.deepEqual(events, [['commit', true, true, 1], ...(invalidated ? [['invalidate', false, false, 0]] : []),
				[reason, false, false, 0]]);
			assert.deepEqual(store.getPairStates(), []);
		});
	}

	test('038-09-0001: при одинаковом начале дерево учитывает конец диапазона до ID', async () => {
		const first = e.issue('a'), second = e.issue('b');
		const shorter = { ...second, location: { uri: e.target.uri, range: {
			start: first.location.range.start, end: { line: 0, character: 1 },
		} } };
		assert.ok(await e.store.commit(await e.ticket(), [first, shorter]));
		assert.deepEqual(e.store.getIssues({ status: 'current' }).map(issue => issue.id), ['a', 'b']);
		const [file] = e.store.getIssueTreeFiles({ grouping: 'severity', groupKey: 'warning', ruleId: first.ruleId });
		assert.deepEqual(e.store.getIssueTreeIssues(file).map(issue => issue.id), ['b', 'a']);
	});

	test('012-06-0009: индекс совпадает с полной выборкой после каждой мутации', async () => {
		let sequence = 0;
		const store = e.store;
		const commit = async () => {
			store.setRuleRevisions(e.project.key, { 'test-a': 'r1', 'test-b': 'r1' });
			const results = await store.commitTarget(await Promise.all(['test-a', 'test-b'].map(async ruleId => ({
				ticket: await e.ticket(sequence, ruleId), status: 'completed' as const, issues: [e.issue(ruleId, ruleId)],
			}))));
			assert.ok(results.every(result => result.applied));
			assert.equal(store.getIssueTreeSummary('severity').total, 2);
			checkIndex(store);
		};
		const mutations = [
			async () => store.commit(await e.ticket(++sequence), [e.issue('new'), e.issue('extra')]),
			async () => store.commit(await e.ticket(++sequence), []),
			async () => store.fail(await e.ticket(++sequence), 'error'),
			async () => store.fail(await e.ticket(++sequence), 'cancelled'),
			async () => store.deactivatePair(await e.ticket(++sequence)),
			() => store.invalidateUri(e.target.uri),
			() => store.removeUri(e.target.uri),
			() => store.removeDirectory(vscode.Uri.file(e.dir).toString()),
			() => store.setRuleRevisions(e.project.key, { 'test-a': 'r2' }),
			() => store.removeRule('test-a', false),
			() => store.removeRule('test-a', true),
			() => store.invalidateLayout(e.project.key, () => false),
			() => store.invalidateProject(e.project.key),
			() => store.removeProject(e.project.key),
			() => store.reconcileFull({ projectKey: e.project.key, sequence, inventoryGeneration: store.inventoryRevision(e.project.key),
				projectGeneration: store.projectGeneration(e.project.key), ruleIds: ['test-a'], kinds: ['bsl'], applicablePairs: new Set() }),
		];
		for (const mutate of mutations) {
			sequence++;
			await commit();
			await mutate();
			checkIndex(store);
			store.invalidateUri(e.target.uri);
			store.invalidateUri(e.target.uri);
			checkIndex(store);
		}
		store.dispose();
		checkIndex(store);
	});

	test('012-06-0009: подписчик видит целый пакет, отклонённая версия сохраняет индекс', async () => {
		const base = await e.ticket(2);
		const totals: number[] = [];
		const changedRules: string[][] = [];
		const subscription = e.store.onDidChange(change => {
			totals.push(e.store.getIssueTreeSummary('area').total);
			changedRules.push(change.issueBuckets.map(key => key.ruleId).sort());
		});
		try {
			const batch = ['test-a', 'test-b'].map(ruleId => ({
				ticket: { ...base, ruleId }, status: 'completed' as const, issues: [e.issue(ruleId, ruleId)],
			}));
			await e.store.commitTarget(batch);
			await e.store.commitTarget(batch.map(entry => ({ ...entry, ticket: { ...entry.ticket, sequence: 1 }, issues: [] })));
			assert.deepEqual(totals, [2]);
			assert.deepEqual(changedRules, [['test-a', 'test-b']]);
			checkIndex(e.store);
		} finally { subscription.dispose(); }
	});

	test('012-06-0010: вклад по основной локации объединяет цели и учитывает проект и эффективные группы', async () => {
		const other = await environment();
		const events: StoreChange[] = [];
		const subscription = e.store.onDidChange(change => events.push(change));
		try {
			const store = e.store;
			const primaryUri = vscode.Uri.file(await e.write('Shared.bsl')).toString();
			const uri = canonicalFileUri(primaryUri);
			const unrelated = vscode.Uri.file(await e.write('Related.bsl')).toString();
			const location = { ...e.issue().location, uri: primaryUri };
			const base = { ...e.issue(), location, relatedLocations: [{ ...location, uri: unrelated }] };
			const ticket = await e.ticket();
			const also = withFacts({ ...ticket, target: { ...ticket.target, targetKey: 'second-target' } });
			const add = async (issues: Issue[]) => { assert.ok(await store.commit(ticket, issues)); checkIndex(store); };
			await add([{ ...base, id: 'first' }]);
			await store.commit(also, [{ ...base, id: 'second', targetKey: also.target.targetKey }]);
			await store.commit(await e.ticket(1, 'test-b'), [{ ...base, id: 'neighbor', ruleId: 'test-b' }]);
			store.setRuleRevisions(other.project.key, { 'test-a': 'r1' });
			await store.commit(await other.ticket(), [{ ...other.issue('other'), area: 'queries', category: 'performance', severity: 'error' },
				{ ...other.issue('shared'), location }]);
			checkIndex(store);
			const branch = { grouping: 'severity', groupKey: 'warning', ruleId: 'test-a' } as const;
			const key = { ...branch, projectKey: e.project.key, uri };
			assert.deepEqual(store.getIssueTreeFile(key), { ...key, count: 2 });
			const context = { project: e.project, ...(primaryUri !== uri && { uri: primaryUri }) };
			assert.deepEqual(store.getIssueTreeFile(key, true)?.context, context);
			assert.deepEqual(store.getIssueTreeFiles(branch, true).find(file => file.projectKey === e.project.key)?.context, context);
			assert.deepEqual(store.getIssueTreeFiles({ ...branch, groupKey: 'bsl' }), []);
			const relatedKey = { ...key, uri: canonicalFileUri(unrelated) };
			assert.equal(store.getIssueTreeFile(relatedKey, true), undefined);
			assert.deepEqual(store.getIssueTreeIssues(relatedKey), []);
			await add([{ ...base, id: 'replaced', message: 'Другая позиция', severity: 'hint' }]);
			assert.deepEqual(events.at(-1)!.issueBuckets.map(bucket => bucket.severity).sort(), ['hint', 'warning']);
			assert.deepEqual(store.getIssueTreeIssues(key).map(issue => issue.id), ['second']);
			await add([{ ...base, id: 'changed', severity: 'hint' }]);
			assert.equal(events.at(-1)!.issueBuckets.length, 1);
			const hintKey = { ...key, groupKey: 'hint' as const };
			assert.deepEqual(store.getIssueTreeIssues(hintKey).map(issue => issue.id), ['changed']);
			await add([]);
			assert.equal(store.getIssueTreeFile(hintKey), undefined);
			assert.equal(events.at(-1)!.issueBuckets[0].severity, 'hint');
			assert.ok(events.at(-1)!.uris.includes(canonicalFileUri(e.target.uri)));
			const count = events.length;
			await add([]);
			assert.equal(events.length, count);
		} finally { subscription.dispose(); await other.cleanup(); }
	});

	test('066 R2: равная выдача обновляет основание, подпись файла и порядок выборочного отзыва', async () => {
		const { store, project } = e;
		const old = fileUri(await e.write('old.xml')), next = fileUri(await e.write('new.xml'));
		const ticket = async (sequence: number, uri: string) => (withFacts({
			...await e.ticket(sequence), dependencies: [{ uri, version: await persistedVersion(uri), generation: 0 }],
		}));
		const issue = e.issue();
		assert.ok(await store.commit(await ticket(1, old), [issue]));
		assert.ok(await store.commit(await e.ticket(1, 'test-b'), [e.issue('second', 'test-b')]));
		const order = () => store.getIssueTreeSummary('area').groups.find(group => group.key === 'bsl')!.rules.map(item => item.ruleId);
		assert.deepEqual(order(), ['test-a', 'test-b']);
		assert.ok(await store.commit(await ticket(2, old), [issue]));
		assert.deepEqual(order(), ['test-b', 'test-a']);
		const initial=store.read({kind:'pairs',filter:{projectKey:project.key,ruleId:'test-a'},fields:['ruleId'],include:{dependencies:true}});
		assert.deepEqual(initial.rows.map(row=>[row.ruleId,row.confirmed,row.dependencies.map(d=>d.uri)]),[['test-a',true,[old]]]);
		assert.ok(await store.commit(await ticket(3, next), [issue]));
		assert.throws(()=>store.read({kind:'pairs',filter:{projectKey:project.key},at:initial.stamp}),/устарела/);
		const changedInputs=store.read({kind:'pairs',filter:{projectKey:project.key,ruleId:'test-a'},fields:['ruleId'],include:{dependencies:true}});
		assert.deepEqual(changedInputs.rows[0].dependencies.map(d=>d.uri),[next]);
		assert.deepEqual(store.invalidateUri(old), []);
		assert.deepEqual(store.getPairStates({ uri: next }).map(row => row.ruleId), ['test-a']);
		const changed = { ...project, layout: { ...project.layout, configuration: { ...project.layout.configuration!, name: 'Новое имя' } } };
		const events: StoreChange[] = [];
		store.onDidChange(change => events.push(change));
		assert.ok(await store.commit(withFacts({ ...await ticket(4, next), project: changed }), [issue]));
		assert.equal(events.length, 1);
		assert.equal(events[0].issueBuckets.length, 1);
		const [file] = store.getIssueTreeFiles({ grouping: 'area', groupKey: 'bsl', ruleId: 'test-a' }, true);
		assert.deepEqual(file.context?.project, changed);
		checkIndex(store);
		assert.deepEqual(store.invalidateUri(e.target.uri).map(pair => pair.ruleId), ['test-b', 'test-a']);
		checkIndex(store);
	});
	test('066 R1/R2: поверхностная заморозка проекта не открывает вложенный контекст', async () => {
		const { store } = e, excludedRoots: string[] = [];
		const project = Object.freeze({ ...e.project, excludedRoots });
		assert.ok(await store.commit(withFacts({ ...await e.ticket(), project }), [e.issue()]));
		const [file] = store.getIssueTreeFiles({ grouping: 'area', groupKey: 'bsl', ruleId: 'test-a' });
		excludedRoots.push(e.dir);
		const read = () => store.getIssueTreeFile(file, true)!.context!.project.excludedRoots;
		assert.deepEqual(read(), []);
		(read() as string[]).push(e.dir);
		assert.deepEqual(read(), []);
	});
	test('034: контекст точной цели доступен по запросу и скрывается при конфликте раскладок', async () => {
		const { store, project, target } = e;
		const branch = { grouping: 'severity', groupKey: 'warning', ruleId: 'test-a' } as const;
		assert.ok(await store.commit(await e.ticket(), [e.issue()]));
		const [file] = store.getIssueTreeFiles(branch, true);
		assert.equal(file.uri, canonicalFileUri(target.uri));
		assert.equal(file.context?.target?.uri, target.uri);
		assert.equal(file.context?.target?.sourceKey, target.sourceKey);
		assert.equal(file.context?.target?.sourceRoot, target.sourceRoot);
		assert.equal(file.context?.target?.format, target.format);
		assert.deepEqual(store.getIssueTreeFile(file, true), file);
		const otherTarget = { ...target, targetKey: 'other-target' };
		const other = withFacts({ ...await e.ticket(2), target: otherTarget, project: { ...project,
			layout: { ...project.layout, configuration: { ...project.layout.configuration!, name: 'Другая конфигурация' } } } });
		assert.ok(await store.commit(other, [{ ...e.issue('other'), targetKey: otherTarget.targetKey }]));
		const ambiguous = store.getIssueTreeFile(file, true);
		assert.equal(ambiguous?.count, 2);
		assert.equal(ambiguous.context, undefined);
		assert.ok(await store.commit(withFacts({ ...other, sequence: 3 }), []));
		assert.deepEqual(store.getIssueTreeFile(file, true), file);
		const excluded = withFacts({ ...other, sequence: 4, project: { ...project, excludedRoots: [e.root + '/nested'] } });
		assert.ok(await store.commit(excluded, [{ ...e.issue('other'), targetKey: otherTarget.targetKey }]));
		assert.equal(store.getIssueTreeFile(file, true)?.context, undefined);
	});
});
