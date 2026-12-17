import { createHostCache } from '../../features/codeStyle/cache/hostCache';
import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { mock } from 'node:test';
import { CodeStyleEngine } from '../../features/codeStyle/execution/engine';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import type { MetadataObjectIdentity, TargetDescriptor } from '../../features/codeStyle/contracts/targets';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import type { SourceProvider } from '../../features/codeStyle/contracts/sourceProvider';
import { fileUri } from '../../features/codeStyle/sources/project/projectSource';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { fixture } from './composition53Fixture';
import { issuedTicket, effective, environment, token, type Environment } from './helpers';

const requireFile = createRequire(__filename);
const benchmark = process.env.CODE_STYLE_ISSUE53_INCOMING === '1';
const count = benchmark ? 100 : 3;
const kind = 'AccumulationRegister';
const privileged = { posting: 'ALLOW', postInPrivilegedMode: true, unpostInPrivilegedMode: true };

async function roleSource(e: Environment, rightsUri: string) {
	const { provider, add, reads, snapshot } = await fixture(e);
	const objects: MetadataObjectIdentity[] = [];
	for (let i = 0; i < count; i++) { objects.push(await add(kind + '.R' + i, {})); }
	const extra = await add(kind + '.Extra', {});
	for (let i = 0; i < count * 5 - 1; i++) {
		await add('Document.D' + i, { document: { ...privileged, registerRecords: i < count ? [objects[i].fullName] : [] } });
	}
	const movements: string[] = [];
	const other = await add('Document.Other', { document: { ...privileged, postInPrivilegedMode: false, registerRecords: movements } });
	const documents = snapshot.documents.map(item => canonicalFileUri(item.object.uri));
	const source: SourceProvider = provider;
	source.readRoleRights = async () => ({ status: 'ready', roleName: 'Test', complete: true, rightsUri, objects,
		rightsByKind: { [kind]: ['Update', 'Edit'] }, setForNewObjects: true, records: [] });
	const change = () => {
		movements.push(extra.fullName, objects[0].fullName);
		return e.write(other.targetKey + '.xml', 'changed');
	};
	return { source, snapshot, reads, documents, change };
}

suite('Code Style #53: входящие связи на одной цели роли', () => {
	test('Разные регистры делят проверку документов, каждое правило сохраняет свои зависимости', async function () {
		this.timeout(90_000);
		const e = await environment();
		const { project, store } = e;
		const pool = new WorkerPool(fixturePath('../../..', 'out/codeStyle/worker.js'), 1);
		try {
			const configurationFile = path.join(e.dir, 'Configuration.xml'), objectFile = await e.write('Roles/Test.xml');
			const rightsUri = fileUri(await e.write('Roles/Test/Ext/Rights.xml'));
			const target: TargetDescriptor = { ...e.target, uri: fileUri(objectFile), sourceKind: 'metadata', name: 'Test',
				targetKey: 'role', objectType: 'Role', metadata: { objectFile, configurationFile,
					targetVersion: await persistedVersion(fileUri(objectFile)), configurationVersion: await persistedVersion(fileUri(configurationFile)) } };
			const files = [fixturePath('../../../user-rules/right-subordinate-register-update.js'), fixturePath('codeStyle', 'issue53-incoming.cjs')];
			const rules = files.map(file => requireFile(file) as RuleDefinition);
			const [audit, probe] = rules;
			const bindings = new Map(rules.map(({ id }, i) => [id, { id, kind: 'module' as const, definitionRevision: 1,
				path: files[i], fingerprint: fingerprint(files[i]) }]));
			const options = Object.fromEntries(Object.entries(audit.options!).map(([key, option]) => [key, option.default]));
			store.setRuleRevisions(project.key, { [audit.id]: 'r1', [probe.id]: 'r1' });
			const engine = new CodeStyleEngine();
			await pool.start();
			let sequence = 0;
			for (const worker of [false, true]) {
				const { source, snapshot, reads, documents, change } = await roleSource(e, rightsUri);
				let builds = 0;
				const watchIndex = () => {
					const get = snapshot.relations.getOrCompute;
					return mock.method(snapshot.relations, 'getOrCompute', (...[key, stamp, active, read, reusable]: Parameters<typeof get>) =>
						get(key, stamp, active, token => { builds++; return read(token); }, reusable));
				};
				let indexes = watchIndex();
				const stats = mock.method(requireFile('node:fs/promises') as typeof import('node:fs/promises'), 'stat');
				const docStats = () => stats.mock.calls.filter(call => /cf-Document\./iu.test(String(call.arguments[0]))).length;
				try {
					for (const phase of ['cold', 'warm', 'stale', 'updated']) {
						const linked = phase === 'updated';
						const together = linked || phase === 'stale';
						const runId = 'incoming-' + ++sequence;
						const settings = { [audit.id]: { ...effective, options }, [probe.id]: { ...effective, options: { linked } } };
						reads.length = 0;
						stats.mock.resetCalls();
						builds = 0;
						const start = performance.now();
						const { pairs } = await engine.checkTarget(project, target, source, together ? rules : [audit], settings,
							token, uri => store.fileGeneration(uri), undefined, undefined, worker ? { runId, bindings, pool, dispatch: (_token, run) => run() } : undefined);
						const ms = Math.round(performance.now() - start), checks = docStats();
						assert.equal(pairs.length, together ? 2 : 1);
						for (const pair of pairs) {
							assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
							assert.deepEqual(pair.unchecked ?? [], []);
							const expected = pair.ruleId === audit.id ? [rightsUri] : [];
							const lookups = pair.dependencies.flatMap(dep => dep.usages?.filter(usage => usage.reason === 'lookup') ?? []);
							assert.ok(lookups.length);
							assert.deepEqual(new Set(pair.dependencies.map(dep => dep.uri)),
								new Set([...documents, ...expected.map(canonicalFileUri), canonicalFileUri(fileUri(configurationFile))]));
						}
						assert.equal(pairs[0].issues.length, (count - Number(linked)) * 2);
						assert.equal(builds, Number(phase === 'cold' || linked));
						assert.equal(reads.length, phase === 'cold' ? documents.length : Number(linked));
						assert.equal(checks, phase === 'cold' || linked ? documents.length : 0);
						if (phase === 'stale') {
							store.invalidateUri(fileUri(await change()));
							indexes.mock.restore();
							snapshot.relations = createHostCache();
							indexes = watchIndex();
							snapshot.consumers = new WeakMap();
						}
						stats.mock.resetCalls();
						const publish = performance.now();
						for (const pair of pairs) {
							const ticket = issuedTicket(store, { runId, sequence, project, projectKey: project.key, ruleId: pair.ruleId,
								ruleDefinitionRevision: 1, target, sourceVersion: pair.sourceVersion, dependencies: pair.dependencies,
								area: audit.area, category: audit.category, severity: 'warning', settingsRevision: 'r1', cancellation: token });
							assert.equal(await store.commit(ticket, pair.issues), phase !== 'stale');
						}
						if (benchmark) {
							console.log('Incoming53 ' + JSON.stringify({ worker, phase, ms, checks, reads: reads.length,
								builds, publishMs: Math.round(performance.now() - publish), publishChecks: docStats() }));
						}
					}
				} finally { stats.mock.restore(); indexes.mock.restore(); }
			}
		} finally { await pool.dispose(); await e.cleanup(); }
	});
});
