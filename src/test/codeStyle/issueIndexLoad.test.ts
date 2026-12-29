import * as fileFacts from '../../features/codeStyle/core/store/fileFacts';
import * as fileSelection from '../../features/codeStyle/core/store/fileSelection';
import * as issueRows from '../../features/codeStyle/core/store/issueRows';
import * as pairRows from '../../features/codeStyle/core/store/pairRows';
import * as scanHistory from '../../features/codeStyle/core/store/scanHistory';
import * as storeReader from '../../features/codeStyle/core/store/storeReader';
import * as inputObservations from '../../features/codeStyle/core/store/inputObservations';
import * as proofInputs from '../../features/codeStyle/sources/freshness/inputs';
import * as reuseEnvironment from '../../features/codeStyle/core/store/reuseEnvironment';
import * as pairReuse from '../../features/codeStyle/core/store/pairReuse';
import * as storeSignal from '../../features/codeStyle/core/store/signal';
import * as inventoryInputs from '../../features/codeStyle/core/store/inventoryInputs';
import * as assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { mock } from 'node:test';
import * as util from 'node:util';
import * as vscode from 'vscode';
import * as layout from '../../shared/projectLayout';
import * as identity from '../../features/codeStyle/core/identity';
import * as bslBatch from '../../features/codeStyle/core/store/bslBatch';
import * as metadataVerification from '../../features/codeStyle/core/store/metadataVerification';
import * as contracts from '../../features/codeStyle/core/store/contracts';
import * as sourceVersion from '../../features/codeStyle/core/sourceVersion';
import * as projects from '../../features/codeStyle/sources/project/projectSource';
import * as scanSummary from '../../features/codeStyle/core/store/scanSummary';
import * as sourceScope from '../../features/codeStyle/core/sourceScope';
import * as checkScope from '../../features/codeStyle/core/checkScope';
import * as resultCoverage from '../../features/codeStyle/core/store/resultCoverage';
import * as diagnostics from '../../features/codeStyle/contracts/diagnostics';
import type { BucketChanges, IssueIndex } from '../../features/codeStyle/core/store/issueIndex';
import { IssueStore } from '../../features/codeStyle/core/issueStore';
import { loadSubject } from './loadSubject';
import * as gitCoverage from '../../features/codeStyle/core/gitCoverage';
import { withFacts, environment } from './helpers';

suite('Code Style: нагрузка индекса', () => {
	test('Точное имя не обходит посторонние поиски того же корня', async () => {
		const e = await environment();
		try {
			const { store, project, target } = e;
			const root = identity.canonicalFileUri(projects.fileUri(projects.sourceRoots(project)[0].entry));
			const version = await sourceVersion.persistedVersion(root);
			const ids = Array.from({ length: 32 }, (_, i) => 'rule-' + i);
			store.setRuleRevisions(project.key, Object.fromEntries(ids.map(id => [id, 'r1'])));
			const tickets = await Promise.all(ids.map(async (ruleId, i) => (withFacts({ ...await e.ticket(1, ruleId), dependencies: [{
				uri: root, version, generation: 0, inventory: true,
				usages: [{ reason: 'lookup', name: 'catalog.item' + i, candidates: [], complete: true }],
			}] } as const))));
			const result = await store.commitTarget(tickets.map(ticket => ({ ticket, status: 'completed', issues: [] })));
			assert.ok(result.every(row => row.applied));
			const reads = mock.method(store['freshness']['bases'], 'get');
			try {
				const affected = store.invalidateDescriptor(projects.fileUri(await e.write('Catalogs/Item5.xml')), {
					root, projectKey: project.key, kind: 'Catalog', name: 'catalog.item5', key: 'Item5',
					current: { version, complete: true, list: () => assert.fail(), lookup: () => ['Item5'] },
				});
				assert.deepEqual(affected.map(pair => pair.ruleId), [ids[5]]);
				assert.deepEqual(new Set(reads.mock.calls.map(call => call.arguments[0])),
					new Set([IssueStore.pairId(project.key, ids[5], target.targetKey)]));
			} finally { reads.mock.restore(); }
		} finally { await e.cleanup(); }
	});

	for (const missing of [true, false]) {
		test('066 K1/A1: обходятся только отличающиеся версии общего входа, отсутствие=' + missing, async () => {
			const e = await environment();
			try {
				const { store, project } = e;
				const { inputs } = store['freshness'], bases = store['freshness']['bases'];
				const base = await e.ticket(), path = vscode.Uri.joinPath(vscode.Uri.file(e.dir), 'Shared.xml');
				const uri = identity.canonicalFileUri(path.toString());
				const write = async (i: number, sequence: number, version: string | null, kind: 'metadata' | 'bsl') => {
					const targetKey = kind + i;
					const name = targetKey + (kind === 'metadata' ? '.xml' : '.bsl');
					if (sequence < 3) { await e.write(name); }
					const target = { ...e.target, targetKey, sourceKind: kind,
						uri: vscode.Uri.joinPath(vscode.Uri.file(e.dir), name).toString() };
					const source = await sourceVersion.persistedVersion(target.uri);
					const ticket = withFacts({ ...base, sequence, target, sourceVersion: source, dependencies: [{ uri, version, generation: 0 }] });
					const entry = { ticket, status: 'completed' as const, issues: [] };
					const [result] = kind === 'bsl' ? await store.commitTarget([entry]) : await store.commitMetadata([entry]);
					assert.ok(result.applied);
				};
				const file = async () => { await e.write('Shared.xml'); return sourceVersion.persistedVersion(uri); };
				const old = missing ? await file() : null;
				for (let i = 0; i < 2; i++) { await write(i, 1, old, 'metadata'); }
				if (missing) { await fs.unlink(path.fsPath); }
				const current = missing ? null : await file();
				const visits = mock.method(bases, 'get');
				const countForeign = (self: string) => new Set(visits.mock.calls.map(call => call.arguments[0]).filter(id => id !== self));
				const mismatched = new Set(inputs['versions'].get(project.key)!.get(uri)!.groups.get(old));
				assert.equal(mismatched.size, 2);
				for (let i = 2; i < 34; i++) {
					visits.mock.resetCalls();
					await write(i, 2, current, 'metadata');
					const own = IssueStore.pairId(project.key, base.ruleId, 'metadata' + i);
					assert.deepEqual(countForeign(own), i === 2 ? mismatched : new Set());
				}
				const versions = inputs['versions'].get(project.key)!.get(uri)!;
				const matching = versions.groups.get(current)!;
				assert.equal(matching.size, 32);
				assert.equal(versions.groups.has(old), false);
				const skipped = mock.method(matching, Symbol.iterator);
				const reverse = mock.method(inputs['byUri'].get(uri)!, Symbol.iterator);
				const set = mock.method(matching, 'add'), remove = mock.method(matching, 'delete');
				for (const sequence of [2, 3]) {
					for (let i = 0; i < 32; i++) {
						visits.mock.resetCalls();
						await write(i, sequence, current, 'bsl');
						const own = IssueStore.pairId(project.key, base.ruleId, 'bsl' + i);
						assert.deepEqual(countForeign(own), new Set());
					}
					assert.equal(skipped.mock.callCount(), 0);
					assert.equal(reverse.mock.callCount(), 0);
					assert.equal(matching.size, 64);
					assert.equal(set.mock.callCount(), 32);
					assert.equal(remove.mock.callCount(), 0);
				}
				assert.equal(versions.groups.has(old), false);
				assert.deepEqual(store.getPairStates({ status: 'stale' }).map(row => row.targetKey), ['metadata0', 'metadata1']);
				assert.deepEqual(await store.changedVersionUris(project.key, () => true), []);
				assert.equal(store.knownSourceVersion(uri), undefined);
				store.removeProject(project.key);
				assert.ok(!inputs['versions'].has(project.key));
				assert.ok(!inputs['known'].has(uri));
				assert.ok(!inputs['byUri'].has(uri));
			} finally { await e.cleanup(); }
		});
	}

	test('066 K2: повтор продвигает порядок без замены выдачи, разделов и связей', async () => {
		const e = await environment();
		try {
			const { store, project } = e, base = await e.ticket();
			const pairs = store['results']['pairs'], issueIndex = store['results']['issueIndex'];
			const freshness = store['freshness'], { inputs } = freshness;
			const target = identity.canonicalFileUri(e.target.uri);
			const dependency = identity.canonicalFileUri(projects.fileUri(await e.write('Shared.xml')));
			let copies = 0;
			const propertyFindings = new Proxy([{ propertyKey: 'title', message: 'Title' }], {
				get(rows, key, receiver) {
					if (key === 'map') { copies++; }
					return Reflect.get(rows, key, receiver);
				},
			});
			const first = { ...e.issue('A'), propertyFindings }, second = { ...e.issue('B'), severity: 'hint' as const };
			const ticket = (sequence: number, version = 'target-v1') => withFacts({
				...base, sequence, runId: 'run-' + sequence, project: IssueStore.projectSnapshot(project),
				sourceVersion: version, dependencies: [{ uri: dependency, version: 'shared-v1', generation: 0 }],
			});
			const id = IssueStore.pairId(project.key, base.ruleId, base.target.targetKey);
			const changes: string[] = [], versions: string[] = [];
			store.onDidChange(change => changes.push(change.reason));
			store.observeVersions(uri => versions.push(uri));
			const events = (reasons: string[], uris: string[]) => {
				assert.deepEqual(changes.splice(0), reasons);
				assert.deepEqual(versions.splice(0).sort(), uris.sort());
			};
			const add = mock.method(issueIndex, 'add');
			const write = async (sequence: number, issues: diagnostics.Issue[] | 'skipped',
				reasons: string[], uris: string[], version = 'target-v1') => {
				const next = ticket(sequence, version), skip = issues === 'skipped';
				assert.ok(await (skip ? store.deactivatePair(next) : store.commit(next, issues)));
				events(reasons, uris);
				assert.equal(pairs.get(id)!.status, skip ? 'skipped' : 'completed');
				assert.deepEqual(freshness.forUri(dependency).map(([key]) => key), [id]);
				assert.deepEqual(freshness.forUri(dependency, true).map(([key]) => key), skip ? [id] : []);
				assert.equal(store.knownSourceVersion(target), version);
				assert.equal(store.knownSourceVersion(dependency), 'shared-v1');
				const basis = freshness.get(id, skip)!;
				assert.equal(basis.ticket.project, next.project);
				assert.equal(basis.lastSequence, sequence);
				assert.deepEqual([basis.stale, basis.observed, basis.confirmed], [false, true, true]);
				return basis;
			};
			await write(1, [first, second], ['commit'], [target, dependency, target, dependency]);
			assert.equal(add.mock.callCount(), 1);
			assert.equal(copies, 1);
			const sections = issueIndex['byPair'].get(id)!;
			const original = [...sections.values()].map(part => part.issues);
			const byUri = inputs['byUri'].get(target)!;
			const attached = mock.method(byUri, 'add'), detached = mock.method(byUri, 'delete');
			const repeat = async (sequence: number, issues: diagnostics.Issue[] | 'skipped') => {
				const skip = issues === 'skipped';
				const previous = freshness.get(id, skip)!;
				const { order, uris, ticket: { project: snapshot, dependencies } } = previous;
				const saved = pairs.get(id)!.issues;
				add.mock.resetCalls();
				const current = await write(sequence, issues, [], []);
				assert.notEqual(current, previous);
				assert.notEqual(current.ticket.project, snapshot);
				assert.equal(previous.ticket.project, snapshot);
				assert.equal(current.uris, uris);
				assert.equal(current.ticket.dependencies, dependencies);
				assert.ok(current.order > order);
				assert.equal(pairs.get(id)!.issues, saved);
				assert.equal(add.mock.callCount(), 0);
				assert.ok(!await store.commit(ticket(sequence - 1), [e.issue('late')]));
				events([], []);
				assert.equal(freshness.get(id, skip), current);
				assert.equal(pairs.get(id)!.issues, saved);
			};
			copies = 0;
			await repeat(2, [first, second]);
			assert.equal(copies, 0);
			assert.equal(issueIndex['byPair'].get(id), sections);
			await write(3, [{ ...first, message: 'changed' }, second], ['commit'], []);
			const updated = [...issueIndex['byPair'].get(id)!.values()];
			assert.equal(updated.filter(part => original.includes(part.issues)).length, 1);
			await write(4, [], ['commit'], []);
			await repeat(5, []);
			assert.equal(attached.mock.callCount(), 0);
			assert.equal(detached.mock.callCount(), 0);
			await write(6, 'skipped', ['invalidate'], [target, dependency]);
			const retained = freshness.get(id)!;
			assert.deepEqual([retained.stale, retained.observed, retained.confirmed], [true, false, false]);
			await repeat(7, 'skipped');
			const { uris, ticket: { dependencies, projectKey }, superseded } = freshness.get(id, true)!;
			const changed = await write(8, 'skipped', [], [target], 'target-v2');
			assert.equal(changed.uris, uris);
			assert.equal(changed.ticket.dependencies, dependencies);
			assert.equal(changed.ticket.projectKey, projectKey);
			assert.equal(changed.superseded, superseded);
			store.removeRule(base.ruleId, true);
			events(['remove'], [target, dependency, target, dependency, target, dependency]);
			assert.equal(issueIndex['byPair'].size, 0);
			assert.equal(inputs['byUri'].size, 0);
			assert.equal(inputs['skippedByUri'].size, 0);
		} finally { await e.cleanup(); }
	});

	test('066 K4: подтверждение отдельных маршрутов обходит только собственные пропуски', async () => {
		const e = await environment();
		try {
			const { store, project, target } = e;
			const base = await e.ticket();
			const rules = Array.from({ length: 12 }, (_, i) => 'rule-' + i);
			store.setRuleRevisions(project.key, Object.fromEntries(rules.map(rule => [rule, 'r1'])));
			for (const ruleId of rules) {
				assert.ok(await store.deactivatePair({ ...base, ruleId }));
			}
			const { inputs } = store['freshness'], skipped = store['freshness']['skipped'];
			assert.equal(skipped.size, rules.length);
			const visits: string[] = [];
			for (const [id, value] of skipped) {
				skipped.set(id, new Proxy(value, { get(row, property, receiver) {
					if (property === 'ticket' || property === 'uris') { visits.push(id); }
					return Reflect.get(row, property, receiver);
				} }));
			}
			for (const ruleId of rules) {
				visits.length = 0;
				store.applyCoverageInventory({ projectKey: project.key, projectGeneration: base.projectGeneration,
					inventoryGeneration: store.inventoryRevision(project.key), sourceKey: target.sourceKey, kind: target.sourceKind,
					ruleId, sequence: 2, observedAt: store.resultRevision(project.key), sourceGeneration: base.sourceScopeGeneration,
					ruleEpoch: base.settingsGeneration, ruleDefinitionRevision: 1, ruleRevision: 'r1' }, true, new Set());
				assert.deepEqual([...new Set(visits)], [IssueStore.pairId(project.key, ruleId, target.targetKey)]);
			}
			assert.equal(skipped.size, 0);
			assert.equal(inputs['skippedByUri'].size, 0);
			assert.equal(inputs['known'].size, 0);
			assert.equal(inputs['versions'].size, 0);
		} finally { await e.cleanup(); }
	});

	test('012-06-0016: посещения при замене 100 замечаний на фоне 100 000 и 300 000', async function () {
		this.timeout(120_000);
		const e = await environment();
		let measured = false, pairVisits = 0, mapVisits = 0, issueReads = 0;
		const touched = new Set<issueRows.IssueRow>();
		let pairMap: object;
		// Count actual lookups and yielded entries in Store AND index, including iterations in queries.
		class MeasuredMap<K, V> extends Map<K, V> {
			private visit(): void {
				if (!measured) { return; }
				if (this === pairMap) { pairVisits++; }
				else { mapVisits++; }
			}
			override get(key: K): V | undefined { this.visit(); return super.get(key); }
			private iterator<T>(iterator: MapIterator<T>): MapIterator<T> {
				if (!measured) { return iterator; }
				const next = iterator.next.bind(iterator);
				iterator.next = () => {
					const result = next();
					if (!result.done) { this.visit(); }
					return result;
				};
				return iterator;
			}
			override keys() { return this.iterator(super.keys()); }
			override values() { return this.iterator(super.values()); }
			override entries() { return this.iterator(super.entries()); }
			override [Symbol.iterator]() { return this.entries(); }
			override forEach(callback: (value: V, key: K, map: Map<K, V>) => void, thisArg?: unknown): void {
				super.forEach((value, key) => { this.visit(); callback.call(thisArg, value, key, this); });
			}
		}
		const globals = { Map: MeasuredMap };
		const handler: ProxyHandler<issueRows.IssueRow> = { get(target, key, receiver) {
			if (measured) { issueReads++; touched.add(target); }
			return Reflect.get(target, key, receiver);
		} };
		let store: IssueStore | undefined;
		try {
			const index = await loadSubject<{ IssueIndex: typeof IssueIndex }>('core/store/issueIndex.ts', {
				'../../contracts/diagnostics': diagnostics, '../identity': identity,
			}, globals);
			class MeasuredIndex extends index.IssueIndex {
				override add(id: string, ownedIssues: issueRows.IssueRow[], changes: BucketChanges, uris: ReadonlyMap<string, string>) {
					// Store has defensively copied these objects. Observe the same references in both indexes.
					for (let i = 0; i < ownedIssues.length; i++) { ownedIssues[i] = new Proxy(ownedIssues[i], handler); }
					super.add(id, ownedIssues, changes, uris);
				}
			}
			const shared = { vscode, 'node:util': util, '../../../../shared/projectLayout': layout, '../identity': identity,
				'../checkScope': checkScope, '../sourceScope': sourceScope, './contracts': contracts,
				'../gitCoverage': gitCoverage, '../../sources/project/sourcePaths': projects };
			const inputIndex = await loadSubject('core/store/inputIndex.ts', { '../sourceVersion': sourceVersion }, globals);
			const freshness = await loadSubject('core/store/freshness.ts', { ...shared, './fileFacts': fileFacts, './fileSelection': fileSelection, './inventoryInputs': inventoryInputs, './inputIndex': inputIndex, './reuseEnvironment': reuseEnvironment }, globals);
			const owner = await loadSubject('core/store/results.ts', { ...shared, './issueRows':issueRows,'./pairRows':pairRows,'./scanHistory':scanHistory,'./issueIndex': { IssueIndex: MeasuredIndex },
				'./scanSummary': scanSummary, '../gitCoverage': gitCoverage, './resultCoverage': resultCoverage }, globals);
			const subject = await loadSubject<{ IssueStore: typeof IssueStore }>('core/issueStore.ts', {
				vscode, 'node:util': util, '../../../shared/projectLayout': layout, '../sources/project/sourcePaths': projects, './store/signal': storeSignal,
				'./identity': identity, './sourceVersion': sourceVersion, './gitCoverage': gitCoverage, './checkScope': checkScope,
				'./store/storeReader':storeReader,'./store/freshness': freshness, './store/results': owner, './store/contracts': contracts,
				'./store/pairReuse': pairReuse,
				'./store/metadataVerification': metadataVerification,
				'./store/bslBatch': bslBatch, './store/inputObservations': inputObservations,
				'../sources/freshness/inputs': proofInputs,
			}, globals);
			const active = store = new subject.IssueStore();
			pairMap = active['results']['pairs'];
			const base = await e.ticket();
			active.setRuleRevisions(e.project.key, { [base.ruleId]: base.settingsRevision });
			const sample = e.issue();
			const write = async (file: number, sequence: number) => {
				const uri = e.target.uri + '-' + file + '.bsl';
				const target = { ...e.target, uri, targetKey: uri };
				const ticket = active.ticket(withFacts({ ...base, sequence, target, sourceVersion: 'fixture' }));
				const location = { ...sample.location, uri };
				const issues = Array.from({ length: 100 }, (_, i) => ({
					...sample, location, targetKey: uri, id: [file, sequence, i].join('-'),
				}));
				const [result] = await active.commitTarget([{ ticket, status: 'completed', issues }]);
				assert.equal(result.issues, 100);
			};
			const results = [];
			for (let count = 1; count <= 3000; count++) {
				await write(count, 1);
				if (count !== 1000 && count !== 3000) { continue; }
				pairVisits = mapVisits = issueReads = 0;
				touched.clear();
				measured = true;
				await write(1, count);
				const file = { grouping: 'area', groupKey: 'bsl', ruleId: base.ruleId,
					projectKey: e.project.key, uri: identity.canonicalFileUri(e.target.uri + '-1.bsl') } as const;
				for (const grouping of ['severity', 'area', 'category'] as const) {
					assert.equal(active.getIssueTreeSummary(grouping).total, count * 100);
				}
				assert.equal(active.getIssueTreeFile(file)?.count, 100);
				assert.equal(active.getIssueTreeIssues(file).length, 100);
				measured = false;
				results.push({ pairVisits, mapVisits, issueReads, uniqueIssues: touched.size });
			}
			// Сравнение вкладов Problems читает 100 прежних замечаний, чтение индекса — 100 новых.
			assert.equal(results[0].uniqueIssues, 200);
			assert.ok(results[0].pairVisits > 0 && results[0].pairVisits < 10);
			assert.ok(results[0].mapVisits < 1000);
			assert.deepEqual(results[0], results[1]);
			console.log('012-06-0016 store visits 100k / 300k', JSON.stringify(results));
			const changes: number[] = [];
			active.onDidChange(change => changes.push(change.uris.length));
			const select = (...files: number[]) => active.applyCheckScope(e.project.key, { mode: 'changes',
				changed: new checkScope.ChangedTargets(e.project, files.map(n => ({
					path: projects.filePath(e.target.uri + '-' + n + '.bsl')!, exists: true,
				}))) });
			select(1, 2);
			assert.equal(active.getIssueTreeSummary('severity').total, 200);
			select(2);
			assert.equal(active.getPairStates().length, 1);
			assert.equal(active.getIssues({ status: 'all' }).length, 100);
			select();
			assert.equal(active.getIssueTreeSummary('area').total, 0);
			assert.equal(active.getPairStates({ status: 'all' }).length, 0);
			assert.deepEqual(changes, [2998, 1, 1]);
		} finally { measured = false; store?.dispose(); await e.cleanup(); }
	});
});
