import * as assert from 'node:assert/strict';
import * as util from 'node:util';
import * as vscode from 'vscode';
import * as layout from '../../shared/projectLayout';
import * as identity from '../../features/codeStyle/core/identity';
import * as bslBatch from '../../features/codeStyle/core/bslBatch';
import * as sourceVersion from '../../features/codeStyle/core/sourceVersion';
import * as projects from '../../features/codeStyle/sources/project/projectSource';
import * as scanSummary from '../../features/codeStyle/core/scanSummary';
import * as sourceScope from '../../features/codeStyle/core/sourceScope';
import * as checkScope from '../../features/codeStyle/core/checkScope';
import * as resultCoverage from '../../features/codeStyle/core/resultCoverage';
import * as diagnostics from '../../features/codeStyle/contracts/diagnostics';
import type { BucketChanges, IssueIndex } from '../../features/codeStyle/core/issueIndex';
import type { IssueStore } from '../../features/codeStyle/core/issueStore';
import { loadSubject } from './loadSubject';
import * as gitCoverage from '../../features/codeStyle/core/gitCoverage';
import { environment } from './helpers';

suite('Code Style: нагрузка индекса', () => {
	test('012-06-0016: посещения при замене 100 замечаний на фоне 100 000 и 300 000', async function () {
		this.timeout(120_000);
		const e = await environment();
		let measured = false, pairVisits = 0, mapVisits = 0, issueReads = 0;
		const touched = new Set<diagnostics.Issue>();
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
		const handler: ProxyHandler<diagnostics.Issue> = { get(target, key, receiver) {
			if (measured) { issueReads++; touched.add(target); }
			return Reflect.get(target, key, receiver);
		} };
		let store: IssueStore | undefined;
		try {
			const index = await loadSubject<{ IssueIndex: typeof IssueIndex }>('core/issueIndex.ts', {
				'../contracts/diagnostics': diagnostics, './identity': identity,
			}, globals);
			class MeasuredIndex extends index.IssueIndex {
				override add(id: string, ownedIssues: diagnostics.Issue[], changes: BucketChanges, uris: ReadonlyMap<string, string>) {
					// Store has defensively copied these objects. Observe the same references in both indexes.
					for (let i = 0; i < ownedIssues.length; i++) { ownedIssues[i] = new Proxy(ownedIssues[i], handler); }
					super.add(id, ownedIssues, changes, uris);
				}
			}
			const subject = await loadSubject<{ IssueStore: typeof IssueStore }>('core/issueStore.ts', {
				'./sourceScope': sourceScope, './checkScope': checkScope, './gitCoverage': gitCoverage,
				'node:util': util, './resultCoverage': resultCoverage,
				vscode, '../../../shared/projectLayout': layout, '../sources/project/projectSource': projects,
				'./identity': identity, './sourceVersion': sourceVersion, './scanSummary': scanSummary, './issueIndex': { IssueIndex: MeasuredIndex },
				'./bslBatch': { ...bslBatch, finalBslVersions: async (uri: string) => new Map([[uri, 'fixture']]) },
			}, globals);
			const active = store = new subject.IssueStore();
			pairMap = active['pairs'];
			const base = await e.ticket();
			active.setRuleRevisions(e.project.key, { [base.ruleId]: base.settingsRevision });
			const sample = e.issue();
			const write = async (file: number, sequence: number) => {
				const uri = e.target.uri + '-' + file + '.bsl';
				const target = { ...e.target, uri, targetKey: uri };
				const ticket = active.ticket({ ...base, sequence, target, sourceVersion: 'fixture' });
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
			// Проверка ревизии сравнивает первое изменившееся замечание с прежним.
			assert.equal(results[0].uniqueIssues, 101);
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
