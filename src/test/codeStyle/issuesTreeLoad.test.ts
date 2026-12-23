import * as inputs from '../../features/codeStyle/sources/freshness/inputs';
import * as assert from 'node:assert/strict';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CodeStyleEngine, createConfigurationCache } from '../../features/codeStyle/execution/engine';
import * as sourceVersion from '../../features/codeStyle/core/sourceVersion';
import * as scanSelection from '../../features/codeStyle/core/scanSelection';
import * as gitCoverage from '../../features/codeStyle/core/gitCoverage';
import * as identity from '../../features/codeStyle/core/identity';
import { IssueStore } from '../../features/codeStyle/core/issueStore';
import type { ScanPlanner } from '../../features/codeStyle/core/scanPlanner';
import * as bslProducer from '../../features/codeStyle/core/bslProducer';
import * as settingsScanWork from '../../features/codeStyle/core/settingsScanWork';
import * as settingsObservation from '../../features/codeStyle/core/settingsObservation';
import * as scanLedger from '../../features/codeStyle/core/store/scanLedger';
import * as assignmentLifecycle from '../../features/codeStyle/workers/assignmentLifecycle';
import * as workQueue from '../../features/codeStyle/core/scanWorkQueue';
import { RuleRegistry } from '../../features/codeStyle/core/ruleCatalog/ruleRegistry';
import { SettingsProvider } from '../../features/codeStyle/core/settings';
import { CodeStyleProblemsPublisher } from '../../features/codeStyle/presentation/problemsPublisher';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import * as projects from '../../features/codeStyle/sources/project/projectSource';
import { SourceRegistry } from '../../features/codeStyle/sources/sourceRegistry';
import { logger } from '../../shared/logger';
import { environment, rule, token } from './helpers';
import { childrenOfKind, nextTreeEvent, treeHarness } from './issuesTreeHarness';
import * as cache from '../../features/codeStyle/cache/cache';
import { loadSubject } from './loadSubject';

suite('Code Style: нагрузка дерева и смешанного прохода', () => {
	test('3000 файлов × 100 замечаний, публикация metadata и точечное обновление', async function () {
		this.timeout(240_000);
		const e = await environment();
		const publisher = new CodeStyleProblemsPublisher(e.store);
		const tree = treeHarness(e.store, e.root);
		tree.provider.setGrouping('area');
		let classifications = 0, classificationMs = 0, summariesMs = 0;
		const classify = tree.provider['classifyFile'];
		tree.provider['classifyFile'] = (...args) => {
			const start = performance.now();
			try { classifications++; return classify(...args); } finally { classificationMs += performance.now() - start; }
		};
		const fileSummaries = e.store.getIssueTreeFiles.bind(e.store);
		e.store.getIssueTreeFiles = (...args) => {
			const start = performance.now();
			try { return fileSummaries(...args); } finally { summariesMs += performance.now() - start; }
		};
		tree.provider.getChildren().forEach(group => tree.provider.getTreeItem(group));
		const seenLeaves = new WeakSet<object>();
		let issueNodes = 0;
		const getChildren = tree.provider.getChildren.bind(tree.provider);
		tree.provider.getChildren = node => {
			const children = getChildren(node);
			if (node?.kind === 'file') {
				for (const leaf of children) {
					if (!seenLeaves.has(leaf)) { seenLeaves.add(leaf); issueNodes++; }
				}
			}
			return children;
		};
		const times: Record<string, number> = {};
		const heapMiB: Record<string, number> = {};
		const memory = (at: string) => { heapMiB[at] = Math.round(process.memoryUsage().heapUsed / 1024 ** 2); };
		const measure = <T>(name: string, callback: () => T): T => {
			const start = performance.now();
			try { return callback(); } finally { times[name] = (times[name] ?? 0) + performance.now() - start; }
		};
		const rules = new RuleRegistry(), sources = new SourceRegistry();
		const engine = new CodeStyleEngine();
		const check = engine.checkTarget.bind(engine);
		engine.checkTarget = async (...args) => {
			const start = performance.now();
			try { return await check(...args); } finally { times.engineSlotMs = (times.engineSlotMs ?? 0) + performance.now() - start; }
		};
		const results = e.store['results'], apply = results.apply.bind(results);
		results.apply = (...args) => measure('applyEntryMs', () => apply(...args));
		const bsl = new BslSourceProvider();
		const batches = bsl.enumerateBatches.bind(bsl);
		bsl.enumerateBatches = (...args) => {
			const iterator = batches(...args), next = iterator.next.bind(iterator);
			iterator.next = async () => {
				const start = performance.now();
				try { return await next(); } finally { times.bslEnumerationMs = (times.bslEnumerationMs ?? 0) + performance.now() - start; }
			};
			return iterator;
		};
		sources.register(bsl);
		const xml = identity.canonicalFileUri(vscode.Uri.file(path.join(e.dir, 'Configuration.xml')).toString());
		sources.register({ kind: 'metadata', enumerate: async () => measure('metadataInventoryMs', () => ({
			targets: [{ ...e.target, sourceVersion: undefined, uri: xml, sourceKind: 'metadata' as const, targetKey: 'fixture-xml' }],
			revision: '1', complete: true, errors: [],
		})), read: async () => assert.fail('Правилу достаточно дескриптора') });
		let perFile = 100, revision = 1;
		rules.register(rule('test-a', { check: ({ target }) => Array.from({ length: perFile }, (_, line) => ({
			message: 'BSL ' + revision + '-' + line, anchor: 'line-' + line,
			location: { uri: target.uri, range: { start: { line, character: 0 }, end: { line, character: 1 } } },
		})) }));
		rules.register(rule('test-b', { area: 'metadata', sourceKinds: ['metadata'], check: ({ target }) => [{
			message: 'Metadata', location: { uri: target.uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } },
		}] }));
		const settings = new SettingsProvider(rules);
		const effective = settings.read(e.root);
		settings.safeRead = () => ({ settings: { ...effective, maxConcurrency: 8 } });
		const { ScanPlanner: Planner } = await loadSubject<{ ScanPlanner: typeof ScanPlanner }>('core/scanPlanner.ts', {
			'./bslProducer': bslProducer,
			'./settingsScanWork': settingsScanWork, './settingsObservation': settingsObservation,
			'./store/scanLedger': scanLedger, '../workers/assignmentLifecycle': assignmentLifecycle,
			'./sourceVersion': sourceVersion,
			vscode, '../../../shared/logger': { logger }, './identity': identity, '../sources/freshness/inputs': inputs, '../execution/engine': { createConfigurationCache }, '../cache/cache': cache, './scanSelection': scanSelection, './scanWorkQueue': workQueue,
			'./gitCoverage': gitCoverage,
			'./issueStore': { IssueStore },
			'../sources/project/projectSource': { ...projects, projectByExplicitRoot: async () => e.project },
		});
		const planner = new Planner(rules, sources, settings, engine, e.store);
		let started = 0, bslCommits = 0, bslWhenMetadata = -1, storeEvents = 0, treeEvents = 0;
		const storeListener = e.store.onDidChange(change => {
			storeEvents++;
			if (change.reason !== 'commit') { return; }
			if (change.ruleIds.includes('test-a')) { bslCommits++; }
			if (change.ruleIds.includes('test-b') && bslWhenMetadata < 0) {
				times.firstMetadataMs = performance.now() - started;
				bslWhenMetadata = bslCommits;
			}
		});
		const treeListener = tree.provider.onDidChangeTreeData(nodes => {
			treeEvents++;
			for (const node of nodes ?? []) { tree.provider.getTreeItem(node); }
		});
		const global = { query: 0, issues: 0, pairStates: 0, diagnostics: 0 };
		const collection = publisher['collection'];
		collection.set = new Proxy(collection.set, { apply(method, receiver, args) {
			global.diagnostics += args[1]?.length ?? 0;
			return Reflect.apply(method, receiver, args);
		} });
		const getIssues = e.store.getIssues.bind(e.store);
		e.store.getIssues = (filter = {}) => {
			if (!filter.uri) { global.issues++; }
			return getIssues(filter);
		};
		const query = e.store.query.bind(e.store), states = e.store.getPairStates.bind(e.store);
		e.store.query = filter => { global.query++; return query(filter); };
		e.store.getPairStates = filter => { global.pairStates++; return states(filter); };
		try {
			for (let i = 1; i < 3000; i += 32) {
				await Promise.all(Array.from({ length: Math.min(32, 3000 - i) }, (_, j) =>
					e.write((i + j) % 2 ? 'Documents/Document-' + (i + j) + '/Ext/ObjectModule.bsl' : 'Module-' + (i + j) + '.bsl', '// synthetic')));
			}
			memory('beforeScan');
			started = performance.now();
			const mixed = await planner.scan({ projectRoot: e.root, mode: 'full' }, 'mixed', 1, token);
			times.fullPassMs = performance.now() - started;
			const scanTimes = { ...times };
			assert.equal(mixed.status, 'completed', JSON.stringify(mixed.errors.slice(0, 4)));
			assert.equal(mixed.issues, 300001);
			assert.equal(bslCommits, 3000);
			assert.ok(bslWhenMetadata >= 0 && bslWhenMetadata < 3000);
			assert.equal(global.diagnostics, 300001);
			assert.equal(e.store.getIssueTreeSummary('area').total, 300001);
			const { provider, calls } = tree;
			if (provider.total !== mixed.issues) { await nextTreeEvent(provider); }
			const groups = measure('rootMs', () => childrenOfKind(provider, 'group'));
			const group = groups.find(g => g.key === 'bsl')!;
			const metadata = groups.find(g => g.key === 'metadata')!;
			assert.deepEqual([provider.total, group.count, metadata.count], [300001, 300000, 1]);
			assert.ok(treeEvents > 0);
			assert.equal(calls.lists + calls.files + calls.leaves + issueNodes, 0);
			assert.equal([...provider['leaves'].values()].length, 0);
			memory('collapsed');
			const [ruleNode] = measure('groupMs', () => childrenOfKind(provider, 'rule', group));
			assert.equal(calls.lists + calls.leaves, 0);
			const entries = measure('filesMs', () => provider.getChildren(ruleNode));
			const objects = entries.filter(node => node.kind === 'object');
			const files = entries.flatMap(node => node.kind === 'object' ? node.modules : node.kind === 'file' ? [node] : []);
			assert.equal(files.length, 3000);
			assert.equal(objects.length, 1500);
			assert.equal(classifications, 3000);
			assert.equal(calls.leaves, 0);
			assert.equal(issueNodes, 0);
			const file = measure('objectMs', () => childrenOfKind(provider, 'file', objects[0])[0]);
			await new Promise(resolve => setTimeout(resolve, 130));
			let sequence = 1;
			const replace = async (count: number) => {
				perFile = count;
				revision++;
				const partialStart = performance.now();
				const result = await planner.scan({ projectRoot: e.root, mode: 'partial', files: [file.context?.target?.uri ?? file.uri], ruleIds: ['test-a'] },
					'file-' + (++sequence), sequence, token);
				times['partial' + sequence + 'Ms'] = performance.now() - partialStart;
				assert.equal(result.status, 'completed', JSON.stringify(result.errors));
				assert.equal(result.issues, count);
			};
			const collapsedChange = nextTreeEvent(provider);
			await replace(100);
			assert.deepEqual(await collapsedChange, [file]);
			assert.deepEqual([calls.files, calls.leaves, calls.copies, calls.issueSorts, issueNodes], [1, 0, 0, 0, 0]);
			assert.equal(classifications, 3000);
			const leaves = measure('fileMs', () => childrenOfKind(provider, 'issue', file));
			assert.equal(leaves.length, 100);
			assert.equal(leaves[0].issue.message, 'BSL 2-0');
			assert.equal(calls.copies, 100);
			assert.equal(issueNodes, 100);
			memory('oneFileOpen');
			const changed = nextTreeEvent(provider);
			await replace(100);
			const fresh = measure('changedFileMs', () => childrenOfKind(provider, 'issue', file));
			assert.equal(fresh[0].issue.message, 'BSL 3-0');
			assert.deepEqual([provider.total, group.count, metadata.count], [300001, 300000, 1]);
			assert.deepEqual(await changed, [file]);
			assert.equal(calls.copies, 200);
			assert.deepEqual([calls.issueSorts, calls.issuesSorted], [2, 200]);
			assert.equal(calls.files, 2);
			assert.equal(calls.lists, 1);
			const removed = nextTreeEvent(provider);
			await replace(0);
			assert.deepEqual(provider.getChildren(file), []);
			assert.equal(provider.getChildren(ruleNode).length, 2999);
			assert.deepEqual([provider.total, group.count, metadata.count], [299901, 299900, 1]);
			assert.equal(vscode.languages.getDiagnostics(vscode.Uri.parse(xml)).filter(d => d.code === 'test-b').length, 1);
			assert.deepEqual(await removed, [group]);
			assert.equal(calls.copies, 200);
			const bulk = nextTreeEvent(provider);
			await replace(4096);
			await bulk;
			const largeFile = provider.getChildren(ruleNode).flatMap(node => node.kind === 'object' ? node.modules : node.kind === 'file' ? [node] : [])
				.find(node => node.id === file.id)!;
			assert.equal(childrenOfKind(provider, 'issue', largeFile).length, 4096);
			provider.collapse(ruleNode);
			assert.equal([...provider['leaves'].values()].length, 0);
			assert.equal(provider.getChildren(largeFile).length, 4096);
			provider.setVisible(false);
			assert.equal([...provider['leaves'].values()].length, 0);
			assert.equal(e.store.getIssueTreeSummary('severity').total, 299901 + 4096);
			measure('invalidateProjectMs', () => e.store.invalidateProject(e.project.key));
			assert.equal(e.store.getIssueTreeSummary('severity').total, 0);
			assert.deepEqual([global.query, global.pairStates, global.issues, calls.global], [0, 0, 0, 0]);
			assert.equal(issueNodes, 8392);
			console.log('Task12 load ' + JSON.stringify({ os: os.release(), platform: process.platform, arch: process.arch,
				vscode: vscode.version, node: process.versions.node, maxConcurrency: 8, metadata: 'synthetic descriptor',
				bslWhenMetadata, storeEvents, treeEvents, issueNodes, classifications, classificationMs, summariesMs, calls, global, heapMiB,
				times: Object.fromEntries(Object.entries({ ...times, ...scanTimes }).map(([k, v]) => [k, Number(v.toFixed(2))])) }));
		} finally {
			storeListener.dispose(); treeListener.dispose(); planner.dispose(); tree.dispose(); publisher.dispose();
			await e.cleanup();
		}
	});
});
