import * as sourceVersion from '../../features/codeStyle/core/sourceVersion';
import * as inputs from '../../features/codeStyle/sources/freshness/inputs';
import * as assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import * as vscode from 'vscode';
import { CodeStyleEngine, createConfigurationCache } from '../../features/codeStyle/execution/engine';
import * as scanSelection from '../../features/codeStyle/core/scanSelection';
import * as gitCoverage from '../../features/codeStyle/core/gitCoverage';
import * as identity from '../../features/codeStyle/core/identity';
import { IssueStore } from '../../features/codeStyle/core/issueStore';
import { RuleRegistry } from '../../features/codeStyle/core/ruleCatalog/ruleRegistry';
import type { ScanPlanner } from '../../features/codeStyle/core/scanPlanner';
import * as bslProducer from '../../features/codeStyle/core/bslProducer';
import * as settingsScanWork from '../../features/codeStyle/core/settingsScanWork';
import * as settingsObservation from '../../features/codeStyle/core/settingsObservation';
import * as scanLedger from '../../features/codeStyle/core/store/scanLedger';
import * as assignmentLifecycle from '../../features/codeStyle/workers/assignmentLifecycle';
import * as workQueue from '../../features/codeStyle/core/scanWorkQueue';
import { SettingsProvider } from '../../features/codeStyle/core/settings';
import type { MetadataProperties, ProjectRef, TargetDescriptor } from '../../features/codeStyle/contracts/targets';
import { exportedRule } from '../../features/codeStyle/userRules/ruleModule';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import { builtinRules } from '../../features/codeStyle/rules/registerRules';
import { CodeStyleProblemsPublisher } from '../../features/codeStyle/presentation/problemsPublisher';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import * as projects from '../../features/codeStyle/sources/project/projectSource';
import { SourceRegistry } from '../../features/codeStyle/sources/sourceRegistry';
import { WorkerPool, type WorkerMeasurement } from '../../features/codeStyle/workers/workerPool';
import { logger } from '../../shared/logger';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { environment, token } from './helpers';
import * as cache from '../../features/codeStyle/cache/cache';
import { loadSubject } from './loadSubject';
import { taskDto } from './storedFieldTypesHelpers';
import { runTask14Benchmark } from './task14Benchmark';

const heavy = process.env.TASK13_BENCH === '1';
const nativeRequire = createRequire(__filename);
const repoRoot = fixturePath('../../..');

suite('Task14 benchmark', () => {
	test('перечисляет тысячи BSL-модулей в нескольких корнях', async function () {
		if (process.env.TASK14_BENCH !== '1') { this.skip(); return; }
		this.timeout(180_000);
		await runTask14Benchmark();
	});
});

async function plannerFor(project: ProjectRef) {
	const { ScanPlanner: Planner } = await loadSubject<{ ScanPlanner: typeof ScanPlanner }>('core/scanPlanner.ts', {
		'./bslProducer': bslProducer,
		'./settingsScanWork': settingsScanWork, './settingsObservation': settingsObservation,
		'./store/scanLedger': scanLedger, '../workers/assignmentLifecycle': assignmentLifecycle,
		'./sourceVersion': sourceVersion,
		vscode, '../../../shared/logger': { logger }, './identity': identity, '../sources/freshness/inputs': inputs, '../execution/engine': { createConfigurationCache }, '../cache/cache': cache, './scanSelection': scanSelection, './scanWorkQueue': workQueue,
		'./gitCoverage': gitCoverage,
		'./issueStore': { IssueStore }, '../sources/project/projectSource': { ...projects, projectByExplicitRoot: async () => project },
	});
	return Planner;
}

function moduleText(module: number, procedures: number): string {
	return Array.from({ length: procedures }, (_, i) => [
		'Процедура Обработка' + module + '_' + i + '()',
		'',
		'    // Многострочный литерал и вложенные блоки',
		'    #Если Сервер Тогда',
		'    Если Проверить() Тогда',
		'',
		'        Для Счетчик = 1 По 10 Цикл',
		'            Текст = "начало',
		'                |окончание";',
		'        КонецЦикла;',
		'',
		'    КонецЕсли;',
		'    #КонецЕсли',
		// One missing blank line per module gives the equality check a nonempty result.
		...(i === 0 ? [] : ['']),
		'КонецПроцедуры',
	].join('\n')).join('\n\n');
}

suite('Task13 benchmark', () => {
	for (const workload of ['findings', 'template', 'analyzer'] as const) {
		test(workload + ' — одинаковый результат Host, одного и четырёх Worker', async function () {
			this.timeout(heavy ? 30 * 60_000 : 60_000);
			const e = await environment();
			const files = heavy ? (workload === 'findings' ? 3000 : 240) : 8;
			const procedures = heavy ? 100 : 4;
			const text = (n: number) => workload === 'findings' ? '// synthetic' :
				(workload === 'template' ? '//' + 'А'.repeat(80) + '\n' : '') + moduleText(n, procedures);
			const fixture = workload === 'findings' ? fixturePath('codeStyle/worker-load.cjs')
				: workload === 'template' ? path.join(repoRoot, 'docs/code-style-authoring/template.js')
				: path.join(repoRoot, 'user-rules/block-blank-lines.js');
			const installed = path.join(e.root, 'Правило для теста.cjs');
			const fingerprints = new Set<string>();
			try {
				await fs.copyFile(fixture, installed);
				const fingerprint = createHash('sha256').update(await fs.readFile(installed)).digest('hex');
				const { rule } = exportedRule(nativeRequire(installed));
				await fs.writeFile(vscode.Uri.parse(e.target.uri).fsPath, text(0));
				for (let i = 1; i < files; i += 32) {
					await Promise.all(Array.from({ length: Math.min(32, files - i) }, (_, offset) =>
						e.write('Module-' + (i + offset) + '.bsl', text(i + offset))));
				}
				const Planner = await plannerFor(e.project);
				for (const workers of [0, 1, 4]) {
					const store = new IssueStore();
					const publisher = new CodeStyleProblemsPublisher(store);
					const bsl = new BslSourceProvider(), sources = new SourceRegistry(), rules = new RuleRegistry();
					const samples: WorkerMeasurement[] = [];
					const pool = workers ? new WorkerPool(path.join(repoRoot, 'out/codeStyle/worker.js'), workers, sample => samples.push(sample)) : undefined;
					rules.addUserRules([workload === 'template' ? { ...rule, defaultEnabled: true } : rule],
						workers ? new Map([[rule.id, { kind: 'module', path: installed, fingerprint }]]) : undefined);
					const settings = new SettingsProvider(rules);
					const effective = settings.read(e.root);
					settings.safeRead = () => ({ settings: { ...effective, maxConcurrency: 8 } });
					sources.register(bsl);
					const xml = identity.canonicalFileUri(projects.fileUri(path.join(e.dir, 'Configuration.xml')));
					if (workload === 'findings') {
						sources.register({ kind: 'metadata', enumerate: async () => ({
							targets: [{ ...e.target, sourceVersion: undefined, uri: xml, sourceKind: 'metadata', targetKey: 'fixture-xml' }],
							revision: '1', complete: true, errors: [],
						}), read: async () => assert.fail('Descriptor-only rule requested data') });
					}
					const engine = new CodeStyleEngine();
					const planner = new Planner(rules, sources, settings, engine, store, pool);
					let reads = 0, readMs = 0, storeMs = 0, problemsMs = 0, bslBatches = 0;
					let start = 0, firstBsl = 0, firstMetadata = 0, bslBatchesAtMetadataDispatch = -1;
					let enumMs = 0, engineMs = 0, waitMs = 0;
					const enumerate = bsl.enumerate.bind(bsl);
					bsl.enumerate = async (...args) => {
						const t = performance.now();
						try { return await enumerate(...args); } finally { enumMs += performance.now() - t; }
					};
					const batches = bsl.enumerateBatches.bind(bsl);
					bsl.enumerateBatches = (...args) => {
						const iterator = batches(...args), next = iterator.next.bind(iterator);
						iterator.next = async () => {
							const t = performance.now();
							try { return await next(); } finally { enumMs += performance.now() - t; }
						};
						return iterator;
					};
					const check = engine.checkTarget.bind(engine);
					engine.checkTarget = async (...args) => {
						const t = performance.now();
						if (!pool && args[1].sourceKind === 'metadata') { bslBatchesAtMetadataDispatch = bslBatches; }
						try { return await check(...args); } finally { engineMs += performance.now() - t; }
					};
					const queue = planner['work'];
					const ready = queue.ready.bind(queue);
					queue.ready = (kind, cancellation, execute) => {
						const t = performance.now();
						return ready(kind, cancellation, () => {
							waitMs += performance.now() - t;
							if (kind === 'metadata') { bslBatchesAtMetadataDispatch = bslBatches; }
							return execute();
						});
					};
					const subscription = store.onDidChange(change => {
						if (change.reason !== 'commit') { return; }
						if (change.uris.includes(xml)) { firstMetadata ||= performance.now() - start; }
						else { bslBatches++; firstBsl ||= performance.now() - start; }
					});
					const read = bsl.read.bind(bsl);
					bsl.read = async (...args) => {
						const t = performance.now(); reads++;
						try { return await read(...args); } finally { readMs += performance.now() - t; }
					};
					const results = store['results'], apply = results.apply.bind(results);
					results.apply = (...args) => {
						const t = performance.now();
						try { return apply(...args); } finally { storeMs += performance.now() - t; }
					};
					const collection = publisher['collection'];
					collection.set = new Proxy(collection.set, { apply(method, receiver, args) {
						const t = performance.now();
						try { return Reflect.apply(method, receiver, args); } finally { problemsMs += performance.now() - t; }
					} });
					try {
						// First scan includes startup and warms each isolate. Measure three more in the same pool.
						for (let run = 0; run < (heavy ? 4 : 1); run++) {
							store.invalidateProject(e.project.key);
							samples.length = 0;
							reads = readMs = storeMs = problemsMs = bslBatches = firstBsl = firstMetadata = 0;
							enumMs = engineMs = waitMs = 0;
							bslBatchesAtMetadataDispatch = -1;
							const loop = monitorEventLoopDelay({ resolution: 10 });
							loop.enable();
							start = performance.now();
							const result = await planner.scan({ mode: 'full', projectRoot: e.root }, 'bench-' + run, run + 1, token)
								.finally(() => loop.disable());
							const wall = performance.now() - start;
							assert.equal(result.status, 'completed', JSON.stringify(result.errors.slice(0, 4)));
							assert.equal(bslBatches, files);
							const localReads = samples.filter(sample => sample.bslRoute !== undefined).length;
							assert.equal(reads, workload !== 'findings' && !workers ? files : 0);
							assert.equal(localReads, workload !== 'findings' && workers ? files : 0);
							assert.equal(samples.length, workers ? result.actualTargets.length : 0);
							const heapByThread = new Map<number, number>();
							let roundTrip = 0, workerMs = 0, sourceMs = 0;
							for (const s of samples) {
								heapByThread.set(s.threadId, Math.max(s.heapUsed, heapByThread.get(s.threadId) ?? 0));
								roundTrip += s.roundTripMs; workerMs += s.workerMs; sourceMs += s.sourceMs;
							}
							const { rss, heapUsed } = process.memoryUsage();
							const metrics = { workload, workers, run, files, procedures, issues: result.issues, wall, firstBsl, firstMetadata,
								reads, localReads, bslBatches, enumMs, engineMs, waitMs, readMs, storeMs, problemsMs, roundTrip, workerMs, sourceMs, transportMs: roundTrip - workerMs,
								loopMaxMs: loop.max / 1e6, rss, heapUsed, workerHeaps: [...heapByThread.values()] };
							console.log('Task13 sample ' + JSON.stringify(metrics));
							if (workload === 'findings') {
								assert.equal(result.issues, files * 100 + 1);
								assert.ok(firstMetadata > 0, 'Metadata result was not published');
								assert.ok(bslBatchesAtMetadataDispatch >= 0 && bslBatchesAtMetadataDispatch < files,
									`Metadata dispatch observed after ${bslBatchesAtMetadataDispatch} of ${files} BSL batches`);
							} else { assert.ok(result.issues >= files); }
							assert.equal(store.getIssueTreeSummary('area').total, result.issues);
							if (run === 0) {
								const digest = createHash('sha256');
								for (const file of store.getIssueTreeFiles({ grouping: 'area', groupKey: rule.area, ruleId: rule.id })) {
									for (const issue of store.getIssueTreeIssues(file)) { digest.update(JSON.stringify(issue)); }
								}
								digest.update(JSON.stringify(result.pairs));
								fingerprints.add(digest.digest('hex'));
							}
						}
						if (workers === 4 && workload === 'findings') {
							const selected = () => store.getIssues({ uri: e.target.uri });
							const before = selected();
							const neighbor = { uri: projects.fileUri(path.join(e.dir, 'Module-1.bsl')) };
							const untouched = store.getIssues(neighbor);
							assert.equal(untouched.length, 100);
							await fs.appendFile(vscode.Uri.parse(e.target.uri).fsPath, '\n// новая версия');
							const partial = await planner.scan({ mode: 'partial', projectRoot: e.root, files: [e.target.uri], ruleIds: [rule.id] },
								'replace-file', 5, token);
							assert.equal(partial.status, 'completed');
							const after = selected();
							assert.equal(after.length, 100);
							assert.deepEqual(after.map(issue => issue.id), before.map(issue => issue.id));
							assert.ok(after.every((issue, i) => issue.message !== before[i].message));
							assert.deepEqual(store.getIssues(neighbor), untouched);
							assert.equal(store.getIssueTreeSummary('area').total, files * 100 + 1);
						}
					} finally { subscription.dispose(); planner.dispose(); await pool?.dispose(); publisher.dispose(); store.dispose(); }
				}
				assert.equal(fingerprints.size, 1, 'Stored issues and pair states differ across execution modes');
			} finally { delete nativeRequire.cache[installed]; await e.cleanup(); }
		});
	}
});

suite('Task13 metadata', () => {
	test('Сохраняет результаты и покрытие трёх встроенных правил в разных потоках', async function () {
		this.timeout(30_000);
		const e = await environment();
		try {
			const targets: TargetDescriptor[] = [];
			const dtos = new Map<string, MetadataProperties>();
			const configurationFile = path.join(e.dir, 'Configuration.xml');
			const configurationVersion = await persistedVersion(projects.fileUri(configurationFile));
			for (const format of ['designer', 'edt'] as const) {
				for (const objectType of ['Tasks', 'CommonModule']) {
					const objectFile = await e.write(objectType + (format === 'edt' ? '.mdo' : '.xml'));
					const uri = projects.fileUri(objectFile);
					targets.push({ ...e.target, sourceKind: 'metadata', objectType, format, uri, targetKey: uri,
						metadata: { configurationFile, configurationVersion, objectFile, targetVersion: await persistedVersion(uri) } });
					dtos.set(uri, objectType === 'Tasks' ? await taskDto(format) : {
						kind: 'commonModule', internalName: 'Проверка', commonModule: {
							clientManagedApplication: false, clientOrdinaryApplication: true, server: true, serverCall: true,
							externalConnection: true, global: false, privileged: false, returnValuesReuse: 'DONT_USE',
						},
					});
				}
			}
			const sources = new SourceRegistry();
			sources.register({ kind: 'metadata', enumerate: async () => ({ targets, complete: true, revision: '1', errors: [] }),
				read: async (_project, t) => ({ kind: 'metadata', uri: t.uri, version: t.metadata!.targetVersion!, dto: dtos.get(t.uri) }),
				readConfiguration: async () => ({ usePurposes: [] }),
			});
			const Planner = await plannerFor(e.project);
			const rules = new RuleRegistry();
			rules.registerBuiltins(builtinRules.filter(rule => rule.sourceKinds.includes('metadata')));
			let expected;
			for (const workers of [0, 1, 4]) {
				const store = new IssueStore();
				const samples: WorkerMeasurement[] = [];
				const pool = workers ? new WorkerPool(path.join(repoRoot, 'out/codeStyle/worker.js'), workers, s => samples.push(s)) : undefined;
				const planner = new Planner(rules, sources, new SettingsProvider(rules), new CodeStyleEngine(), store, pool);
				try {
					const result = await planner.scan({ projectRoot: e.root, mode: 'full' }, 'metadata', 1, token);
					assert.equal(result.status, 'partial', JSON.stringify(result.errors));
					assert.deepEqual(result.errors, []);
					const unchecked = result.pairs.flatMap(pair => pair.unchecked ?? []);
					assert.equal(unchecked.length, 4);
					assert.ok(unchecked.every(reason => reason.code === 'metadata-declared-type' &&
						reason.propertyKeys?.some(key => key.startsWith('addressingAttributes['))));
					assert.equal(samples.length, workers ? targets.length : 0);
					const issues = store.getIssues();
					assert.deepEqual(new Set(issues.map(issue => issue.ruleId)), new Set(rules.list().map(rule => rule.id)));
					const snapshot = { issues, pairs: result.pairs, states: store.getPairStates() };
					if (expected) { assert.deepEqual(snapshot, expected); } else { expected = snapshot; }
				} finally { planner.dispose(); await pool?.dispose(); store.dispose(); }
			}
		} finally { await e.cleanup(); }
	});
});
