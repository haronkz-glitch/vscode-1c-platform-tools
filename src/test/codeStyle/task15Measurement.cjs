const assert = require('node:assert/strict');
const { AsyncLocalStorage } = require('node:async_hooks');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const inspector = require('node:inspector/promises');
const path = require('node:path');
const os = require('node:os');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const { setTimeout: wait } = require('node:timers/promises');
const { setFlagsFromString, getHeapStatistics } = require('node:v8');
const { runInNewContext } = require('node:vm');
const vscode = require('vscode');
const { CodeStyleService } = require('./src/features/codeStyle/service');
const { WorkerPool, WORKER_COUNT } = require('./src/features/codeStyle/workers/workerPool');
const { UserRuleLoader } = require('./src/features/codeStyle/userRules/userRuleLoader');
const { UserRuleStorage } = require('./src/features/codeStyle/userRules/userRuleStorage');
const { projectsForWorkspace, sourceRoots } = require('./src/features/codeStyle/sources/project/projectSource');
const { tryDecodeUtf8Bom } = require('./src/features/codeStyle/sources/bsl/bslDecoding');
const { stopMdSparrowResidents } = require('./src/features/metadata/mdSparrowRunner');
const { createMockExtensionContext } = require('./src/test/fixtures/mocks/vscodeMocks');

exports.run = async () => {
	const repo = process.env.TASK15_REPO;
	const ruleFile = process.env.TASK15_RULE;
	const output = process.env.TASK15_OUTPUT;
	const profileMode = process.env.TASK15_MODE === 'profile';
	const root = process.env.TASK15_FIXTURE;
	const rel = file => path.relative(root, file) || '.';
	const projectList = await projectsForWorkspace();
	assert.equal(projectList.length, 5);
	assert.equal(WORKER_COUNT, 4);
	const known = new Map(projectList.map(p => [p.key, sourceRoots(p).map(s => s.root)]));
	const relRoots = projectList.map(p => ({ project: rel(p.root), roots: known.get(p.key).map(rel) }));
	const scope = new AsyncLocalStorage();
	const admission = new AsyncLocalStorage();
	const round = n => Math.round(n * 10) / 10;
	const hash = (items, compare) => {
		const digest = createHash('sha256');
		for (const item of compare ? [...items].sort(compare) : items) { digest.update(JSON.stringify(item)); digest.update('\n'); }
		return digest.digest('hex');
	};
	const keyed = (a, b) => a.targetKey.localeCompare(b.targetKey) || (a.ruleId ?? '').localeCompare(b.ruleId ?? '');
	let run;
	const track = (stats, label, t) => {
		const row = stats[label] ??= { calls: 0, ms: 0 };
		row.calls++;
		row.ms += performance.now() - t;
	};
	const replace = (obj, name, compose) => {
		const previous = obj[name];
		obj[name] = compose(previous);
		return () => { obj[name] = previous; };
	};
	const spies = (profileMode ? ['readFile', 'realpath', 'readdir', 'stat'] : []).map(name => replace(fs, name, original => async function (...args) {
		const active = scope.getStore();
		if (!active || typeof args[0] !== 'string' || !run) { return original.apply(this, args); }
		const file = args[0], t = performance.now();
		const label = active.phase === 'bsl.enumerate' ? name + '.' + (active.roots.includes(file) || file === active.root ? 'root' :
			/\.bsl$/i.test(file) ? 'file' : 'directory') : name;
		if (active.phase === 'bsl.enumerate' && name === 'readdir' && active.roots.includes(file)) {
			if (active.lastRoot) { active.row.roots[active.lastRoot.name] = round(t - active.lastRoot.t); }
			active.lastRoot = { name: rel(file), t };
		}
		try { return await original.apply(this, args); } finally {
			track(active.row.io, label, t);
			if (active.phase.startsWith('metadata') && /[\\/](?:Configuration\.xml|Configuration\.mdo)$/i.test(file)) {
				const byFile = active.row.configurations ??= {};
				const relative = rel(file);
				const key = process.platform === 'win32' ? relative.toLowerCase() : relative;
				track(byFile[key] ??= {}, name, t);
			}
		}
	}));
	if (profileMode) { spies.push(replace(vscode.workspace, 'decode', original => async function (...args) {
		if (!run) { return original.apply(this, args); }
		const t = performance.now();
		try { return await original.apply(this, args); } finally { track(run.reads.io, 'decode', t); }
	})); }
	const pool = new WorkerPool(process.env.TASK15_WORKER, WORKER_COUNT, profileMode ? sample => {
		if (!run) { return; }
		const kind = sample.targetKey.includes('|bsl|') ? 'bsl' : 'metadata';
		const row = run.workers[kind] ??= { calls: 0, threads: [], workerMs: 0, sourceMs: 0, roundTripMs: 0 };
		row.calls++;
		if (!row.threads.includes(sample.threadId)) { row.threads.push(sample.threadId); }
		row.workerMs += sample.workerMs;
		row.sourceMs += sample.sourceMs;
		row.roundTripMs += sample.roundTripMs;
		row.deliveryAndDispatchMs = (row.deliveryAndDispatchMs ?? 0) + sample.roundTripMs - sample.workerMs;
		row.maxWorkerHeap = Math.max(row.maxWorkerHeap ?? 0, sample.heapUsed ?? 0);
		if (sample.bslRoute) {
			const route = (row.routes ??= {})[sample.bslRoute] ??= { files: 0, bytes: 0, decoded: 0 };
			route.files++;
			route.bytes += sample.bslBytes ?? 0;
			route.decoded += Number(sample.bslDecoded === true);
		}
		for (const [name, value] of Object.entries(sample)) {
			if (typeof value === 'number' && !['threadId', 'heapUsed', 'workerMs', 'sourceMs', 'roundTripMs'].includes(name)) {
				row[name] = (row[name] ?? 0) + value;
			}
		}
	} : undefined);
	const storageDir = vscode.Uri.file(path.join(path.dirname(output), path.basename(output) + '-storage-' + randomUUID()));
	const context = { ...createMockExtensionContext(root, repo), globalStorageUri: storageDir, globalStoragePath: storageDir.fsPath };
	const service = new CodeStyleService(context, pool);
	const loader = new UserRuleLoader(new UserRuleStorage(storageDir), service);
	const report = {
		variant: process.env.TASK15_VARIANT,
		mode: process.env.TASK15_MODE,
		projects: relRoots,
		environment: {
			commit: process.env.TASK15_COMMIT, node: process.versions.node, systemNode: process.env.TASK15_SYSTEM_NODE,
			hostBundleSha256: process.env.TASK15_HOST_SHA, workerBundleSha256: process.env.TASK15_WORKER_SHA,
			vscode: vscode.version, os: os.version(), osRelease: os.release(), arch: process.arch,
			cpu: os.cpus()[0]?.model, logicalCpus: os.cpus().length,
			ram: os.totalmem(), uvThreadpoolSize: process.env.UV_THREADPOOL_SIZE ?? null,
			heapLimit: getHeapStatistics().heap_size_limit, workers: WORKER_COUNT, maxConcurrency: 8,
		},
		runs: [],
	};
	const profiler = profileMode ? new inspector.Session() : undefined;
	try {
		if (process.env.TASK15_MODE === 'corpus') {
			report.corpus = await inspectCorpus(service.sources.list().find(provider => provider.kind === 'bsl'), projectList);
			await fs.writeFile(output + '.json', JSON.stringify(report, null, 2));
			assert.equal(report.corpus.mismatches, 0);
			return;
		}
		const imported = await loader.importScript(vscode.Uri.file(ruleFile));
		report.settings = projectList.map(p => service.getSettings(p.root));
		assert.ok(report.settings.every(s => s?.enabled && !s.scanOnSave && s.maxConcurrency === 8 && s.rules[imported.ruleId]?.enabled));
		report.fingerprint = createHash('sha256').update(await fs.readFile(ruleFile)).digest('hex');
		report.settingsFingerprint = hash(report.settings);
		function phase(name, work) {
			if (!profileMode || !run) { return work(); }
			const row = run.metadata[name] ??= { io: {}, operations: {} };
			const t = performance.now();
			return scope.run({ phase: name, row }, async () => {
				try { return await work(); } finally { track(row, 'total', t); }
			});
		}
		if (profileMode) {
			globalThis.__task15Count = (key, start) => {
				if (!run?.scanning) { return; }
				track(run.totals, key, start ?? performance.now());
				const row = scope.getStore()?.row;
				if (row) { track(row.operations ??= {}, key, start ?? performance.now()); }
			};
			const engine = service.planner.engine;
			const check = engine.checkTarget.bind(engine);
			engine.checkTarget = (...args) => args[1].sourceKind === 'metadata'
				? phase('metadata.engine', () => check(...args)) : check(...args);
			const execute = pool.execute.bind(pool);
			pool.execute = (task, token, ruleToken, source) => execute(task, token, ruleToken, async (ruleId, request) => {
				const start = performance.now();
				try { return await source(ruleId, request); }
				finally { track(run.requests, task.target.sourceKind + '.' + request.kind, start); }
			});
			const ready = service.planner.work.ready.bind(service.planner.work);
			service.planner.work.ready = (kind, token, work) => {
				const queued = performance.now();
				return ready(kind, token, () => {
					track(run.assignmentWait, kind, queued);
					return work();
				});
			};
			const queue = service.planner.work;
			const enqueue = queue.run.bind(queue);
			queue.run = (id, kind, limit, token, work) => {
				const queued = performance.now();
				return enqueue(id, kind, limit, token, () => admission.run(performance.now() - queued, work));
			};
		}
		for (const provider of service.sources.list()) {
			const enumerate = provider.enumerate.bind(provider);
			provider.enumerate = async (project, ...args) => {
				const phase = provider.kind + '.enumerate', t = performance.now();
				const row = { phase, project: rel(project.root), start: round(t - run.start), roots: {}, io: {} };
				if (profileMode) { row.queueDelay = round(admission.getStore()); }
				const active = { phase, row, root: project.root, roots: known.get(project.key) };
				const result = await scope.run(active, () => enumerate(project, ...args));
				if (active.lastRoot) { row.roots[active.lastRoot.name] = round(performance.now() - active.lastRoot.t); }
				row.ms = round(performance.now() - t);
				row.end = round(performance.now() - run.start);
				run.enums.push(row);
				run.inventories.set(`${row.project}/${provider.kind}`, result);
				return result;
			};
			if (profileMode && provider.kind === 'bsl') {
				const read = provider.read.bind(provider);
				provider.read = (...args) => scope.run({ phase: 'bsl.read', row: run.reads, roots: [] }, () => read(...args));
			}
			if (profileMode && provider.kind === 'metadata') {
				for (const name of ['read', 'readConfiguration']) {
					const read = provider[name].bind(provider);
					provider[name] = (...args) => phase('metadata.' + name, () => read(...args));
				}
			}
		}
		const commitTarget = service.store.commitTarget.bind(service.store);
		service.store.commitTarget = async (...args) => {
			const rows = await phase('bsl.commit', () => commitTarget(...args));
			if (rows.some(row => row.applied && row.status === 'completed')) { run.first.bslPacket ??= round(performance.now() - run.start); }
			if (rows.some(row => row.issues > 0)) { run.first.bslIssue ??= round(performance.now() - run.start); }
			return rows;
		};
		const commitMetadata = service.store.commitMetadata.bind(service.store);
		service.store.commitMetadata = async (...args) => {
			const rows = await phase('metadata.commit', () => commitMetadata(...args));
			if (rows.some(row => row.applied && row.status === 'completed')) { run.first.metadataPacket ??= round(performance.now() - run.start); }
			if (rows.some(row => row.issues > 0)) { run.first.metadataIssue ??= round(performance.now() - run.start); }
			return rows;
		};
		setFlagsFromString('--expose_gc');
		const collect = runInNewContext('gc');
		setFlagsFromString('--no-expose_gc');
		const clearResults = async () => {
			for (const project of projectList) { service.store.removeProject(project.key); }
			await wait(500);
			collect();
			report.runs.at(-1).afterCleanup = process.memoryUsage();
		};
		for (let i = 0; i < (profileMode ? 1 : 4); i++) {
			if (i) { await clearResults(); }
			console.log('TASK15 BEGIN', i, JSON.stringify(process.memoryUsage()));
			run = { start: 0, first: {}, enums: [], inventories: new Map(), reads: { io: {} }, workers: {}, metadata: {},
				requests: {}, assignmentWait: {}, totals: {} };
			const delay = profileMode ? monitorEventLoopDelay({ resolution: 10 }) : undefined;
			let peakRss = 0;
			const sampler = profileMode ? setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss); }, 100) : undefined;
			delay?.enable();
			if (profiler) { profiler.connect(); await profiler.post('Profiler.enable'); await profiler.post('Profiler.start'); }
			if (profileMode) { run.scanning = true; }
			run.start = performance.now();
			let scans;
			try {
				scans = await Promise.all(projectList.map(project => service.scan({ mode: 'full', projectRoot: project.root })));
			} finally {
				if (profileMode) { run.scanning = false; }
				clearInterval(sampler);
				delay?.disable();
			}
			const ms = round(performance.now() - run.start);
			if (profiler) {
				const { profile } = await profiler.post('Profiler.stop');
				await fs.writeFile(output + '.cpuprofile', JSON.stringify(profile));
			}
			const { issues, pairStates } = service.getIssues({}, { includeScans: false });
			const byArea = {};
			const filesByArea = {};
			for (const issue of issues) {
				byArea[issue.area] = (byArea[issue.area] ?? 0) + 1;
				(filesByArea[issue.area] ??= new Set()).add(issue.uri ?? issue.location?.uri ?? issue.targetKey);
			}
			const inventories = [...run.inventories].sort(([a], [b]) => a.localeCompare(b)).map(([name, item]) =>
				({ name, targets: item.targets.length, revision: item.revision, complete: item.complete, errors: item.errors, hash: hash(item.targets) }));
			const results = scans.map((scan, j) => ({ name: rel(projectList[j].root), status: scan.status, rules: scan.selectedRules,
				complete: scan.complete, issues: scan.issues, pairs: scan.pairs.length, errors: scan.errors, pairHash: hash(scan.pairs, keyed) }));
			const diagnostics = delay ? { peakRss, eventLoopMeanMs: delay.mean / 1e6,
				eventLoopP95Ms: delay.percentile(95) / 1e6, eventLoopMaxMs: delay.max / 1e6 } : undefined;
			const sample = { ms, diagnostics, phases: run.metadata, operations: run.totals, first: run.first, enums: run.enums,
				reads: run.reads.io, workers: run.workers, requests: run.requests, assignmentWait: run.assignmentWait, inventories, results, memory: process.memoryUsage(),
				byArea, filesByArea: Object.fromEntries(Object.entries(filesByArea).map(([area, files]) => [area, files.size])),
				issueHash: hash(issues, (a, b) => a.id.localeCompare(b.id)), stateHash: hash(pairStates, keyed) };
			report.runs.push(sample);
			await fs.writeFile(output + '.json', JSON.stringify(report, null, 2));
			console.log('TASK15 SAMPLE', i, JSON.stringify({ ms, first: sample.first, byArea, issueHash: sample.issueHash, stateHash: sample.stateHash }));
			assert.ok(scans.every(x => x.status === 'completed'), JSON.stringify(results));
		}
		await clearResults();
		await fs.writeFile(output + '.json', JSON.stringify(report, null, 2));
	} finally {
		delete globalThis.__task15Count;
		profiler?.disconnect();
		await loader.dispose();
		await service.dispose();
		await stopMdSparrowResidents();
		for (const undo of spies) { undo(); }
	}
};

async function inspectCorpus(provider, projects) {
	const result = { modules: 0, bytes: 0, fast: 0, otherBom: 0, noBom: 0, rejectedUtf8Bom: 0,
		fastBytes: 0, otherBomBytes: 0, noBomBytes: 0, rejectedUtf8BomBytes: 0, mismatches: 0, referenceErrors: 0 };
	const token = new vscode.CancellationTokenSource();
	try {
		for (const project of projects) {
			const inventory = await provider.enumerate(project, {}, token.token);
			assert.equal(inventory.complete, true, JSON.stringify(inventory.errors));
			const targets = inventory.targets.values();
			await Promise.all(Array.from({ length: 4 }, async () => {
				for (const target of targets) {
					const uri = vscode.Uri.parse(target.uri);
					const bytes = await fs.readFile(uri.fsPath);
					const fast = tryDecodeUtf8Bom(bytes);
					const utf8Bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
					const otherBom = (bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0xff && bytes[1] === 0xfe) ||
						(bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 0xfe && bytes[3] === 0xff);
					const kind = fast !== undefined ? 'fast' : utf8Bom ? 'rejectedUtf8Bom' : otherBom ? 'otherBom' : 'noBom';
					result.modules++;
					result.bytes += bytes.length;
					result[kind]++;
					result[kind + 'Bytes'] += bytes.length;
					const standard = () => vscode.workspace.decode(bytes, { uri }).then(text => ({ text }),
						error => ({ error: error instanceof Error ? error.name + ': ' + error.message : String(error) }));
					const baseline = await standard();
					const proposed = fast !== undefined ? { text: fast } : await standard();
					if ('error' in baseline) { result.referenceErrors++; }
					if (JSON.stringify(proposed) !== JSON.stringify(baseline)) { result.mismatches++; }
				}
			}));
		}
	} finally { token.dispose(); }
	return result;
}
