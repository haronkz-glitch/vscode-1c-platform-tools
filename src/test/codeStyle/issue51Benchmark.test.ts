import * as inputs from '../../features/codeStyle/sources/freshness/inputs';
import * as mergeDependency from '../../features/codeStyle/execution/mergeDependency';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import * as vscode from 'vscode';
import { logger } from '../../shared/logger';
import * as trust from '../../shared/workspaceTrust';
import * as cache from '../../features/codeStyle/cache/cache';
import { createHostCache } from '../../features/codeStyle/cache/hostCache';
import * as versions from '../../features/codeStyle/core/sourceVersion';
import * as errors from '../../features/codeStyle/core/sourceError';
import { compareText } from '../../features/codeStyle/core/stableIdentity';
import * as runner from '../../features/codeStyle/execution/targetRunner';
import * as sources from '../../features/codeStyle/execution/targetSources';
import * as projects from '../../features/codeStyle/sources/project/projectSource';
import * as dataOperation from '../../features/codeStyle/workers/dataOperation';
import * as dataProtocol from '../../features/codeStyle/workers/dataProtocol';
import { loadSubject } from './loadSubject';
import * as assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { channel } from 'node:diagnostics_channel';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { mock } from 'node:test';
import { serialize } from 'node:v8';
import { setEnvironmentData, type Worker } from 'node:worker_threads';
import { CodeStyleEngine, type EnginePair } from '../../features/codeStyle/execution/engine';
import type { RuleBinding } from '../../features/codeStyle/core/requests/targetData';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { validateRule } from '../../features/codeStyle/core/ruleCatalog/validateRule';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { fileUri } from '../../features/codeStyle/sources/project/projectSource';
import { QueryMetadataSource } from '../../features/codeStyle/sources/metadata/queries/queryMetadataSource';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { WorkerPool, type WorkerMeasurement } from '../../features/codeStyle/workers/workerPool';
import type { HostMessage, WorkerMessage } from '../../features/codeStyle/workers/workerProtocol';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { environment, token, type Environment } from './helpers';
import { bslTarget } from './issue50Fixture';
import { metadataRuntime, rights, roleFixture } from './roleRightsFormats';

const requireFile = createRequire(__filename);
const index = 'temp-table-index';
const filters = 'virtual-table-filters';
const names = 'query-ambiguous-field';
const dereference = 'read-attributes-by-reference';
const coverage = 'query-composite-reference-field-coverage';
const deletion = 'right-delete';
const related = 'right-related-role-consistency';
const batches = [
	['28', [index]], ['35', [names]], ['28+32+35', [index, filters, names]],
	['25+28+32+35', [index, filters, names, dereference]],
	['25', [dereference]], ['32', [filters]], ['50', [coverage]],
	['25+28+32+35+50', [index, filters, names, dereference, coverage]],
	['44', [deletion]], ['47', [related]],
	['43+44+45+46+47', ['right-interactive-delete', deletion, 'right-predefined-data-deletion',
		'right-subordinate-register-update', related]],
] as const;
const counters = ['bslParses', 'sdblParses', 'typeResolutions', 'transitions', 'semantics', 'selects',
	'visited', 'versions', 'requests', 'indexes', 'cacheReads', 'cacheMisses'] as const;
const indices = Object.fromEntries(counters.map((name, i) => [name, i]));

async function rightsTarget(e: Environment) {
	const { object } = await roleFixture(e, 'designer', [['Role', 'ReadGoods'], ['Role', 'EditGoods']]);
	await object('Role', 'ReadGoods', 5);
	await e.write('Roles/ReadGoods/Ext/Rights.xml', rights(false, true, { Read: true }));
	await e.write('Roles/EditGoods/Ext/Rights.xml', rights(false, true,
		{ Read: false, InteractiveDeletePredefinedData: true, InteractiveDeleteMarkedPredefinedData: true }));
	return object('Role', 'EditGoods', 6);
}

function settingsFor(rules: readonly RuleDefinition[]) {
	return Object.fromEntries(rules.map(rule => [rule.id, {
		enabled: true, configuredEnabled: true, severity: rule.defaultSeverity,
		area: rule.area, category: rule.category, revision: 'r1',
		options: Object.fromEntries(Object.entries(rule.options ?? {}).map(([id, option]) => [id,
			id === 'minRowsForIndex' ? 0 : id === 'checkInteractiveDeleteMarked' ? false : option.default])),
	}]));
}

// These APIs return worker-required in the Host. Keep all BSL rules in the benchmark.
const workerOnlyBsl = new Map<string, RuleDefinition['requires'][number]>([
	['variable-parameter-naming', 'analyzeBslNames'],
	['procedure-name-action', 'analyzeBslNames'],
	['complex-block-comments', 'analyzeBslLayout'],
]);
const completedEmptyBsl = ['bsp-single-read-in-loop', 'bsp-repeated-attribute-reads', 'object-mutation-after-write', 'tail-if-early-return'];
function assertPairIds(pairs: readonly EnginePair[], selected: readonly RuleDefinition[]) {
	assert.deepEqual(pairs.map(pair => pair.ruleId).sort(), selected.map(rule => rule.id).sort());
}

function normalizedPairs(pairs: readonly EnginePair[]) {
	return pairs.map(pair => ({
		rule: pair.ruleId, status: pair.status,
		issues: pair.issues.map(issue => ({ message: issue.message, range: issue.location.range,
			severity: issue.severity, anchor: issue.anchor })),
		dependencies: pair.dependencies.map(dep => ({
			file: decodeURIComponent(new URL(dep.uri).pathname).split('/configuration/').at(-1),
			inventory: dep.inventory, missing: dep.version === null,
		})),
		unverifiedPropertyKeys: pair.unverifiedPropertyKeys,
		unchecked: 'unchecked' in pair ? pair.unchecked : undefined,
	}));
}

function relativeFile(root: string, value: unknown): string | undefined {
	if (typeof value !== 'string' || !path.isAbsolute(value)) { return; }
	const relative = path.relative(root, value);
	if (relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
		return relative.split(path.sep).join('/');
	}
}

function measureMessages() {
	const worker = (requireFile('node:worker_threads') as { Worker: typeof Worker }).Worker.prototype;
	const post = worker.postMessage;
	const emit = worker.emit;
	type Totals = { count: number; control: number; payload: number };
	type Packet = { key: string; full: object; control: object; flags: number };
	const outgoing: Packet[] = [];
	const incoming: Packet[] = [];
	const replies = new Map<number, string>();
	let active: { worker: Worker; taskId: number } | undefined;
	const current = (worker: Worker, message: HostMessage | WorkerMessage) =>
		active?.worker === worker && !!message && 'taskId' in message && message.taskId === active.taskId;
	const add = (packets: Packet[], key: string, full: object, control: object, flags = 0) => {
		packets.push({ key, full, control, flags });
	};
	const measure = (packets: readonly Packet[]) => {
		const map: Record<string, Totals> = {};
		for (const { key, full, control, flags } of packets) {
			const totals = map[key] ??= { count: 0, control: 0, payload: 0 };
			const controlBytes = serialize(control).length;
			totals.count++;
			totals.control += controlBytes + flags;
			totals.payload += serialize(full).length - controlBytes;
		}
		return map;
	};
	const without = (input: object, ...omitted: string[]) =>
		Object.fromEntries(Object.entries(input).filter(([key]) => !omitted.includes(key)));
	const outbound = mock.method(worker, 'postMessage', function (this: Worker, message: HostMessage, transfers?: Parameters<Worker['postMessage']>[1]) {
		if (message?.type === 'execute' && message.task?.runId?.startsWith('issue51-')) {
			active = { worker: this, taskId: message.taskId };
		}
		if (!current(this, message)) { return post.call(this, message, transfers); }
		if (message.type === 'execute') {
			const { flags, ...full } = message;
			add(outgoing, 'execute', full, { ...full, task: without(message.task, 'prefetched') }, flags.byteLength);
		} else if (message.type === 'sourceResponse') {
			add(outgoing, 'sourceResponse/' + replies.get(message.requestId), message, without(message, 'value', 'error'));
		} else { add(outgoing, message.type, message, message); }
		return post.call(this, message, transfers);
	});
	const inbound = mock.method(worker, 'emit', function (this: Worker, event: string | symbol, ...args: unknown[]) {
		if (event === 'message') {
			const [message] = args as [WorkerMessage];
			if (!current(this, message)) { return emit.call(this, event, ...args); }
			if (message.type === 'sourceRequest') {
				replies.set(message.requestId, message.request.kind);
				add(incoming, 'sourceRequest/' + message.request.kind, message, { ...message, request: { kind: message.request.kind } });
			} else if (message.type === 'result') {
				add(incoming, 'result', message, without(message, 'pairs', 'bslRead'));
			} else { add(incoming, message.type, message, message); }
		}
		return emit.call(this, event, ...args);
	});
	return {
		sample: () => ({ outgoing: measure(outgoing), incoming: measure(incoming) }),
		reset: () => {
			outgoing.length = 0;
			incoming.length = 0;
			active = undefined;
			replies.clear();
		},
		restore: () => { inbound.mock.restore(); outbound.mock.restore(); },
	};
}

suite('Code Style #51: измерения', () => {
	test('#65: одиночные и совместные проверки #25/#28/#32/#35/#50 в Host и Worker', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar || process.env.CODE_STYLE_ISSUE51_BENCHMARK === '1') { this.skip(); }
		this.timeout(120_000);
		const e = await environment();
		const config = metadataRuntime(e.root, jar);
		const measured = process.env.CODE_STYLE_ISSUE65_PROBES === '1';
		const shared = new Int32Array(new SharedArrayBuffer(counters.length * 2 * Int32Array.BYTES_PER_ELEMENT));
		if (measured) { setEnvironmentData('issue51-benchmark', { buffer: shared.buffer, indices }); }
		const pool = new WorkerPool(fixturePath('../../..', 'out/codeStyle', measured ? 'issue51-worker.js' : 'worker.js'), 1);
		try {
			await pool.start();
			// Чтения схем и типов на 00d049a5.
			const reads = new Map([[names, [4, 1]], [coverage, [4, 2]], [dereference, [0, 0]], [index, [0, 0]], [filters, [4, 2]]]);
			const ids = [...reads.keys()].sort();
			const bindings = new Map<string, RuleBinding>();
			const rules = ids.map(id => {
				const file = fixturePath('../../../user-rules', id + '.js');
				bindings.set(id, { id, kind: 'module', definitionRevision: 1, path: file, fingerprint: fingerprint(file) });
				return requireFile(file) as RuleDefinition;
			});
			const file = await bslTarget(e);
			const metadata = new MetadataSourceProvider(createMockExtensionContext(e.root, e.root));
			const execute = mock.method(pool, 'execute');
			const read = metadata.queryMetadata.read.bind(metadata.queryMetadata);
			const tables = mock.method(metadata.queryMetadata, 'read');
			const types = mock.method(metadata.queryMetadata, 'fieldType');
			const source = new BslSourceProvider(metadata, metadata.queryMetadata);
			const { targets: [target] } = await source.enumerate(e.project, { files: [fileUri(file)] }, token);
			let reverse = false, sequence = 0;
			// Меняем порядок назначения в одном месте для обоих исполнителей.
			const subject = await loadSubject<typeof import('../../features/codeStyle/execution/engine')>('execution/engine.ts', {
				'./mergeDependency': mergeDependency,
				'../workers/dataOperation': dataOperation, '../workers/dataProtocol': dataProtocol,
			'../sources/freshness/inputs': inputs,
				vscode, '../../../shared/logger': { logger }, '../../../shared/workspaceTrust': trust,
				'../cache/cache': cache, '../core/sourceVersion': versions, '../core/sourceError': errors,
				'./targetRunner': runner, './targetSources': sources, '../sources/project/projectSource': projects,
				'../core/stableIdentity': { compareText: (a: string, b: string) => reverse ? compareText(b, a) : compareText(a, b) },
			});
			const engine = new subject.CodeStyleEngine();
			async function run(worker: boolean, selected: RuleDefinition[], cancel = false) {
				execute.mock.resetCalls();
				tables.mock.resetCalls();
				types.mock.resetCalls();
				shared.fill(0);
				const one = new vscode.CancellationTokenSource();
				try {
					if (cancel) {
						tables.mock.mockImplementationOnce((...args) => {
							one.cancel();
							return read(...args);
						});
					}
					const { pairs } = await engine.checkTarget(e.project, target, source, selected, settingsFor(selected), token,
						() => 0, id => id === names ? one.token : token, undefined,
						worker ? { runId: 'issue65-' + ++sequence, pool, bindings, dispatch: (_token, start) => start() } : undefined);
					assertPairIds(pairs, selected);
					assert.equal(execute.mock.callCount(), Number(worker));
					if (!cancel) {
						assert.deepEqual([tables.mock.callCount(), types.mock.callCount()], selected.length === 1 ? reads.get(selected[0].id) : [4, 3]);
					}
					if (measured) {
						assert.equal(shared[indices.bslParses * 2 + Number(worker)], 1);
						assert.equal(shared[indices.sdblParses * 2 + Number(worker)], selected.length === 1 && selected[0].id === dereference ? 0 : 4);
					}
					return { pairs, tables: tables.mock.calls.map(call => call.arguments[2].join('.')),
						types: types.mock.calls.map(call => [call.arguments[2].name, call.arguments[3].name]) };
				} finally { one.dispose(); }
			}
			const catalog = path.join(e.dir, 'Catalogs', 'Номенклатура.xml');
			let previous: EnginePair[] | undefined;
			for (const changed of [false, true]) {
				if (changed) {
					await fs.appendFile(catalog, '\n');
					await metadata.enumerate(e.project, {}, token);
				}
				const single: EnginePair[] = [];
				for (const rule of rules) {
					const host = await run(false, [rule]);
					assert.equal(host.pairs[0].status, 'completed', JSON.stringify(host.pairs[0].error));
					assert.deepEqual(await run(true, [rule]), host);
					single.push(host.pairs[0]);
				}
				const version = (pairs: EnginePair[]) => pairs.flatMap(pair => pair.dependencies)
					.find(dep => dep.uri === canonicalFileUri(fileUri(catalog)))?.version;
				assert.ok(version(single));
				if (previous) {
					assert.notEqual(version(single), version(previous));
					assert.deepEqual(single.map(pair => pair.issues), previous.map(pair => pair.issues));
				}
				previous = single;
				for (reverse of [false, true]) {
					const expected: EnginePair[] = reverse ? [...single].reverse() : single;
					const reference = await run(false, rules);
					assert.deepEqual(reference.pairs, expected);
					assert.deepEqual(await run(false, rules), reference);
					for (let i = 0; i < 2; i++) { assert.deepEqual(await run(true, rules), reference); }
					const cancelled = await run(false, rules, true);
					assert.equal(cancelled.pairs.find(pair => pair.ruleId === names)?.status, 'cancelled');
					assert.deepEqual(cancelled.pairs.filter(pair => pair.ruleId !== names), expected.filter(pair => pair.ruleId !== names));
					assert.deepEqual(await run(true, rules, true), cancelled);
				}
			}
		} finally {
			if (measured) { setEnvironmentData('issue51-benchmark', undefined); }
			config.mock.restore();
			await pool.dispose();
			await stopMdSparrowResidents();
			await e.cleanup();
		}
	});

	test('сопоставимые сценарии на одной выгрузке', async function () {
		if (process.env.CODE_STYLE_ISSUE51_BENCHMARK !== '1') { this.skip(); }
		assert.ok(process.env.MD_SPARROW_JAR, 'Нужен путь MD_SPARROW_JAR');
		const jar = process.env.MD_SPARROW_JAR;
		this.timeout(300_000);
		const shared = new Int32Array(new SharedArrayBuffer(counters.length * 2 * Int32Array.BYTES_PER_ELEMENT));
		setEnvironmentData('issue51-benchmark', { buffer: shared.buffer, indices });
		const sizes = measureMessages();
		const samples: WorkerMeasurement[] = [];
		const pool = new WorkerPool(fixturePath('..', '..', '..', 'out', 'codeStyle', 'issue51-worker.js'), 1,
			sample => samples.push(sample));
		try {
			const probeCache = createHostCache<string, number>();
			const counts = () => [Atomics.load(shared, indices.cacheReads * 2), Atomics.load(shared, indices.cacheMisses * 2)];
			const delta = (before: number[], after: number[]) => after.map((value, index) => value - before[index]);
			let loads = 0;
			const load = async () => { loads++; return 42; };
			const before = counts();
			const first = await probeCache.getOrCompute('probe', 'stamp', token, load, () => true);
			const cold = counts();
			const repeat = await probeCache.getOrCompute('probe', 'stamp', token, load, () => true);
			const hot = counts();
			assert.deepEqual(delta(before, cold), [1, 1]);
			assert.deepEqual(delta(cold, hot), [1, 0]);
			assert.deepEqual([first, repeat, loads], [42, 42, 1]);
			shared.fill(0);
			const bindings = new Map<string, RuleBinding>();
			const rulesById = new Map<string, RuleDefinition>();
			const scripts = process.env.CODE_STYLE_ISSUE51_LEGACY_RULES ?? fixturePath('..', '..', '..', 'user-rules');
			const manifests = [];
			for (const name of (await fs.readdir(scripts)).filter(name => name.endsWith('.js')).sort()) {
				const file = path.join(scripts, name);
				const rule = requireFile(file) as RuleDefinition;
				validateRule(rule);
				const { id, title, version, minPlatformToolsVersion, requires } = rule;
				assert.ok(!rulesById.has(id), id);
				rulesById.set(id, rule);
				bindings.set(id, { id, kind: 'module', definitionRevision: 1, path: file, fingerprint: fingerprint(file) });
				manifests.push({ id, title, file: name, version, minPlatformToolsVersion, requires });
			}
			console.log('Issue51 manifests ' + JSON.stringify(manifests));
			const allBsl = [...rulesById.values()].filter(rule => rule.sourceKinds.includes('bsl')).map(rule => rule.id);
			const currentRules = process.env.CODE_STYLE_ISSUE51_LEGACY_RULES === undefined;
			if (currentRules) {
				for (const [ruleId, api] of workerOnlyBsl) {
					assert.ok(allBsl.includes(ruleId) && rulesById.get(ruleId)?.requires.includes(api), ruleId + ': ' + api);
				}
				for (const ruleId of completedEmptyBsl) { assert.ok(allBsl.includes(ruleId), ruleId); }
			}
			await pool.start();
			const engine = new CodeStyleEngine();
			let sequence = 0;
			for (const [id, ruleIds] of [...batches, ['bsl', allBsl] as const]) {
				const rules = ruleIds.map(ruleId => {
					const rule = rulesById.get(ruleId);
					assert.ok(rule, ruleId);
					return rule;
				});
				const exceptions = currentRules && id === 'bsl' ? workerOnlyBsl : new Map<string, RuleDefinition['requires'][number]>();
				const comparable = (pairs: ReturnType<typeof normalizedPairs>) => pairs.filter(pair => !exceptions.has(pair.rule));
				let hostReference: ReturnType<typeof normalizedPairs> | undefined;
				for (const executor of ['host', 'worker'] as const) {
					let reference: ReturnType<typeof normalizedPairs> | undefined;
					const e = await environment();
					const config = metadataRuntime(e.root, jar);
					try {
						const role = rules[0].area === 'rights';
						const file = role ? await rightsTarget(e) : await bslTarget(e);
						const context = createMockExtensionContext(e.root, e.root);
						const metadata = new MetadataSourceProvider(context);
						const query = new QueryMetadataSource(metadata.reads, metadata);
						const source = role ? metadata : new BslSourceProvider(metadata, query);
						const targets = await source.enumerate(e.project, { files: [fileUri(file)] }, token);
						assert.ok(targets.complete, JSON.stringify(targets.errors));
						assert.equal(targets.targets.length, 1);
						const [target] = targets.targets;
						const inventory = new AsyncLocalStorage<boolean>();
						let inventoryVersions = 0;
						const version = () => { if (inventory.getStore()) { inventoryVersions++; } };
						const native = requireFile('node:fs/promises') as typeof fs;
						const stat = native.stat;
						const readFile = native.readFile;
						const stats = mock.method(native, 'stat');
						const reads = mock.method(native, 'readFile');
						const writes = mock.method(native, 'writeFile');
						const enumerate = metadata.enumerate.bind(metadata);
						const periods: { start: number; end: number }[] = [];
						const files = { stat: new Map<string, number>(), read: new Map<string, number>(),
							inventoryStat: new Map<string, number>(), inventoryRead: new Map<string, number>() };
						const hit = (map: Map<string, number>, input: unknown) => {
							const name = relativeFile(e.dir, input);
							if (name) { map.set(name, (map.get(name) ?? 0) + 1); }
						};
						stats.mock.mockImplementation(((...args: Parameters<typeof native.stat>) => {
							hit(inventory.getStore() ? files.inventoryStat : files.stat, args[0]);
							return stat(...args);
						}) as typeof native.stat);
						reads.mock.mockImplementation(((...args: Parameters<typeof native.readFile>) => {
							hit(inventory.getStore() ? files.inventoryRead : files.read, args[0]);
							return readFile(...args);
						}) as typeof native.readFile);
						const inv = mock.method(metadata, 'enumerate', (...args: Parameters<typeof enumerate>) =>
							inventory.run(true, async () => {
								const period = { start: performance.now(), end: 0 };
								periods.push(period);
								try { return await enumerate(...args); }
								finally { period.end = performance.now(); }
							}));
						channel('issue51-version').subscribe(version);
						try {
							const runtime = executor === 'worker' ? { runId: 'issue51-' + ++sequence, bindings, pool,
								dispatch: <T>(_token: typeof token, execute: () => Promise<T>) => execute() } : undefined;
							for (const phase of ['first', 'repeat']) {
								for (const map of Object.values(files)) { map.clear(); }
								periods.length = 0;
								inventoryVersions = 0;
								writes.mock.resetCalls();
								sizes.reset();
								samples.length = 0;
								shared.fill(0);
								const start = performance.now();
								const run = await engine.checkTarget(e.project, target, source, rules, settingsFor(rules), token,
									() => 0, undefined, undefined, runtime);
								const ms = performance.now() - start;
								const heapUsed = process.memoryUsage().heapUsed;
								const operations = Object.fromEntries(counters.map((name, i) => [name, {
									host: Atomics.load(shared, i * 2), worker: Atomics.load(shared, i * 2 + 1),
								}]));
								assert.equal(operations.bslParses[executor], role ? 0 : 1);
								assert.equal(operations.sdblParses[executor], role || id === '25' ? 0 : 4);
								for (const side of ['host', 'worker'] as const) {
									assert.ok(operations.cacheMisses[side] <= operations.cacheReads[side], side + ': cache misses exceed reads');
								}
								if (id === '35' && phase === 'first') {
									assert.ok(operations.cacheReads.host + operations.cacheReads.worker > 0, 'Cold metadata cache reads');
									assert.ok(operations.cacheMisses.host + operations.cacheMisses.worker > 0, 'Cold metadata cache misses');
								}
								assert.ok(run.pairs.every(pair => pair.status === 'completed' || pair.status === 'skipped'),
									JSON.stringify(run.pairs.map(pair => pair.error)));
								const pairs = normalizedPairs(run.pairs);
								if (phase === 'first') {
									assertPairIds(run.pairs, rules);
									if (id !== 'bsl') {
										const empty = [coverage, 'right-subordinate-register-update'];
										for (const pair of pairs) {
											assert.equal(pair.issues.length, empty.includes(pair.rule) ? 0 : 1, pair.rule);
										}
									} else if (currentRules) {
										for (const pair of pairs) {
											if (exceptions.has(pair.rule)) {
												assert.equal(pair.status, executor === 'host' ? 'skipped' : 'completed', pair.rule);
												if (executor === 'host' || pair.rule === 'procedure-name-action') { assert.deepEqual(pair.issues, [], pair.rule); }
												if (executor === 'worker' && pair.rule === 'variable-parameter-naming') {
													assert.deepEqual(pair.issues.map(issue => issue.message).sort(),
														['А', 'Б', 'В', 'Г'].map(name => 'Имя «' + name + '» короче 3 символов.').sort(), pair.rule);
												}
												// complex-block-comments in Worker is checked against its individual run below.
											} else if (completedEmptyBsl.includes(pair.rule)) {
												assert.equal(pair.status, 'completed', pair.rule);
												assert.deepEqual(pair.issues, [], pair.rule);
											}
										}
									}
									reference = pairs;
									if (executor === 'host') { hostReference = pairs; }
									else {
										assert.ok(hostReference);
										assert.deepEqual(comparable(pairs), comparable(hostReference));
									}
								} else { assert.deepEqual(pairs, reference); }
								const jars = writes.mock.calls.flatMap(({ arguments: [name, body] }) => {
									if (!/(?:md-sparrow-read-json|code-style-read)-/u.test(String(name)) || typeof body !== 'string') { return []; }
									const request = JSON.parse(body) as { op: string; projectRoot?: string; objectXml?: string; configurationXml?: string };
									const inputs = [request.projectRoot, request.objectXml, request.configurationXml];
									return inputs.some(input => input && path.isAbsolute(input) &&
										(path.relative(e.root, input) === '' || relativeFile(e.root, input))) ? [request.op] : [];
								});
								const timing = samples.at(-1);
								const messages = sizes.sample();
								assert.equal(messages.outgoing.execute?.count ?? 0, executor === 'worker' ? 1 : 0);
								assert.equal(messages.incoming.result?.count ?? 0, executor === 'worker' ? 1 : 0);
								console.log('Issue51 ' + JSON.stringify({
									id, executor, phase, ms, inventoryMs: periods.reduce((sum, period) => sum + period.end - period.start, 0),
									inventoryCalls: periods.length, inventoryVersions, jars, operations, files: Object.fromEntries(Object.entries(files)
										.map(([name, entries]) => [name, Object.fromEntries(entries)])),
									messages, workerTiming: timing && { ...timing, runId: undefined, targetKey: undefined },
									heapUsed, pairs,
								}));
								if (phase === 'repeat' && (id === 'bsl' || id === '43+44+45+46+47')) {
									const check = (selected: RuleDefinition[]) => engine.checkTarget(e.project, target, source, selected,
										settingsFor(selected), token, () => 0, undefined, undefined, runtime);
									for (const rule of rules) {
										const single = (await check([rule])).pairs;
										assertPairIds(single, [rule]);
										assert.deepEqual(single, run.pairs.filter(pair => pair.ruleId === rule.id));
									}
									if (runtime) {
										// Движок сортирует по ID. Меняем порядок назначения после сортировки, сохраняя сами правила.
										const execute = pool.execute.bind(pool);
										const reverse = mock.method(pool, 'execute', (...[task, ...args]: Parameters<typeof execute>) =>
											execute({ ...task, rules: [...task.rules].reverse() }, ...args));
										try {
											sizes.reset();
											const reversed = (await check(rules)).pairs;
											assertPairIds(reversed, rules);
											assert.deepEqual(reversed, [...run.pairs].reverse());
											console.log('Issue53 reverse ' + JSON.stringify({ id, messages: sizes.sample() }));
										} finally { reverse.mock.restore(); }
									}
								}
							}
						} finally {
							channel('issue51-version').unsubscribe(version);
							inv.mock.restore();
							stats.mock.restore();
							reads.mock.restore();
							writes.mock.restore();
						}
					} finally {
						config.mock.restore();
						await e.cleanup();
					}
				}
			}
		} finally {
			sizes.restore();
			setEnvironmentData('issue51-benchmark', undefined);
			await pool.dispose();
			await stopMdSparrowResidents();
		}
	});
});
