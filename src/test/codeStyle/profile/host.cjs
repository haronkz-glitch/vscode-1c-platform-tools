const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const vscode = require('vscode');
const { CodeStyleService } = require('../../../features/codeStyle/service');
const { WorkerPool, WORKER_COUNT } = require('../../../features/codeStyle/workers/workerPool');
const { UserRuleLoader } = require('../../../features/codeStyle/userRules/userRuleLoader');
const { UserRuleStorage } = require('../../../features/codeStyle/userRules/userRuleStorage');
const { projectByExplicitRoot, sourceRoots } = require('../../../features/codeStyle/sources/project/projectSource');
const { stopMdSparrowResidents } = require('../../../features/metadata/mdSparrowRunner');
const { createMockExtensionContext } = require('../../fixtures/mocks/vscodeMocks');

const dir = process.env.PROFILE_DIR;
const { cfg, rules, meta, worker, dispatcher, root, workers: cfgWorkers } = JSON.parse(process.env.PROFILE_CONFIG);
const baseline = meta.suite === 'bsl125' && JSON.parse(fs.readFileSync(path.join(root, 'docs/code-style-issue-126-measurements.json'), 'utf8'));
const now = () => process.hrtime.bigint();
const hash = () => createHash('sha256');
const pass = meta.hot ? 2 : 1;
const hashInput = meta.javaLanes && path.join(dir, 'hash-input');

function digest(name, rows) {
	const sha = hash();
	let identical = cfg.exports74 ? true : null;
	const files = new Set(cfg.exports74 && fs.readdirSync(cfg.exports74).filter(f => f.startsWith(name + pass + '-') && f.endsWith('.json')));
	for (let i = 0; i < rows.length; i += 5000) {
		const bytes = Buffer.from(JSON.stringify(rows.slice(i, i + 5000)));
		sha.update(bytes);
		const file = name + pass + '-' + i + '.json';
		if (cfg.exports74 && (!files.delete(file) || !bytes.equals(fs.readFileSync(path.join(cfg.exports74, file))))) { identical = false; }
		if (hashInput) { fs.writeFileSync(path.join(hashInput, file), bytes); }
	}
	const canonicalSha256 = meta.mode === 'compare' || meta.mode === 'pair'
		? require('./comparison.cjs').canonicalDigest(rows) : undefined;
	return { canonicalSha256, count: rows.length, sha256: sha.digest('hex'), identical: files.size ? false : identical };
}

async function cpuByRole(pool) {
	const workers = { dispatcher: pool.dispatcher.thread, data: pool.data.worker, store: pool.storeClient.worker };
	pool.slots.forEach(({ instance }, i) => { workers['compute' + (i + 1)] = instance?.worker; });
	return Promise.all(Object.entries(workers).map(async ([role, thread]) => {
		if (!thread) { return { role, ms: 0 }; }
		const { user, system } = await thread.cpuUsage();
		return { role, threadId: thread.threadId, ms: (user + system) / 1000 };
	}));
}

// Keep the #126 grouping and multiplicity without pinning a full cold scan during the hot one.
async function verifyScan(service, project, scan, id) {
	const { canonicalDigest } = require('./comparison.cjs');
	assert.deepEqual(scan.selectedRules.map(rule => rule.id).sort(), baseline.ruleIds);
	assert.deepEqual([...new Set(scan.pairs.map(pair => pair.ruleId))].sort(), baseline.ruleIds);
	assert.deepEqual([...scan.inventorySources].sort(), project.sources);
	const summary = await service.getIssueTreeSummary('severity');
	const rows = [];
	for (const { key, rules } of summary.groups) {
		for (const { ruleId } of rules) {
			for (const file of await service.getIssueTreeFiles({ grouping: 'severity', groupKey: key, ruleId })) {
				assert.equal(file.projectKey, project.key);
				const issues = await service.getIssueTreeIssues(file);
				assert.equal(issues.length, file.count);
				rows.push([hash().update(file.uri).digest('hex'), ruleId, key, issues.length, canonicalDigest(issues)]);
			}
		}
	}
	fs.writeFileSync(path.join(dir, id + '-groups.json'), JSON.stringify(rows));
	assert.equal(rows.reduce((n, row) => n + row[3], 0), summary.total);
	assert.equal(scan.pairs.reduce((n, pair) => n + pair.issues, 0), summary.total);
	const unchecked = scan.pairs.filter(pair => pair.unchecked?.length);
	return {
		status: scan.status, errors: scan.errors.length, targets: scan.actualTargets.length,
		errorCodes: [...new Set(scan.errors.map(e => e.code))], unchecked: unchecked.length,
		pairs: { count: scan.pairs.length, canonicalSha256: canonicalDigest(scan.pairs) },
		issues: { count: summary.total, groups: rows.length, canonicalSha256: canonicalDigest(rows) },
		targetsSha256: canonicalDigest(scan.actualTargets), errorsSha256: canonicalDigest(scan.errors),
		uncheckedSha256: canonicalDigest(unchecked),
		rules: scan.selectedRules.length, sources: scan.inventorySources.length, checkMode: scan.checkMode
	};
}

async function referencePass(service, project, firstCommit, id, beforeTree) {
	const delay = require('node:perf_hooks').monitorEventLoopDelay({ resolution: 20 });
	const previous = await cpuByRole(service.pool);
	let peakRss = process.memoryUsage.rss();
	const sample = () => { peakRss = Math.max(peakRss, process.memoryUsage.rss()); };
	const timer = setInterval(sample, meta.sampleMs);
	delay.enable();
	const cpu = process.cpuUsage(), host = process.threadCpuUsage();
	const start = now();
	let scan, end;
	try {
		scan = await service.scanProject(project.root);
		end = now();
	} finally {
		clearInterval(timer);
		delay.disable();
	}
	sample();
	const ms = ({ user, system }) => (user + system) / 1000;
	const hostProcessCpuMs = ms(process.cpuUsage(cpu));
	const cpuMs = { host: ms(process.threadCpuUsage(host)) };
	for (const [i, current] of (await cpuByRole(service.pool)).entries()) {
		const before = previous[i];
		assert(current.threadId && (!before.threadId || current.threadId === before.threadId), 'Missing or replaced ' + current.role);
		cpuMs[current.role] = current.ms - before.ms;
	}
	const elapsedMs = Number(end - start) / 1e6;
	const first = firstCommit();
	if (beforeTree) { await beforeTree(id); }
	console.log('Profile:', id, elapsedMs, 'ms, errors', scan.errors.length);
	return { id, start: String(start), end: String(end), elapsedMs, peakRss, hostProcessCpuMs, cpuMs,
		firstMs: first && first >= start && first <= end ? Number(first - start) / 1e6 : null,
		loopP95Ms: delay.percentile(95) / 1e6, loopMaxMs: delay.max / 1e6,
		result: await verifyScan(service, project, scan, id) };
}

async function measurePair(service, project, probe, firstCommit, resetCommit) {
	await probe.start(service, vscode, WORKER_COUNT);
	const capture = async () => {
		const start = now();
		const scan = await service.scanProject(project.root);
		const end = now();
		return { start: String(start), end: String(end), elapsedMs: Number(end - start) / 1e6,
			firstMs: firstCommit() ? Number(firstCommit() - start) / 1e6 : null, scan };
	};
	const cold = await capture();
	const issues = async () => (await service.getIssues({ projectKey: project.key }, { includeScans: false })).issues;
	const coldIssues = await issues();
	resetCommit();
	const hot = await capture();
	const diagnostics = await probe.stop();
	const hotIssues = await issues();
	return {
		diagnostics,
		passes: [cold, hot].map(({ scan, ...bounds }, index) => ({
			...bounds, id: index ? 'hot' : 'cold',
			result: {
				status: scan.status, errors: scan.errors.length, targets: scan.actualTargets.length,
				errorCodes: [...new Set(scan.errors.map(error => error.code))],
				unchecked: scan.pairs.filter(pair => pair.unchecked?.length).length,
				pairs: digest('allPairs', scan.pairs),
				issues: digest('issues', index ? hotIssues : coldIssues),
				rules: scan.selectedRules.length, sources: scan.inventorySources.length, checkMode: scan.checkMode
			}
		}))
	};
}

exports.run = async () => {
	if (PROFILE_DETAILED && meta.mode === 'pair') {
		await globalThis.profile75.preflight();
		if (process.report) {
			process.report.directory = dir;
			process.report.excludeEnv = true;
			process.report.reportOnFatalError = true;
		}
	}
	const project = await projectByExplicitRoot(cfg.project);
	const sources = sourceRoots(project);
	const selected = (cfg.sourceNames ?? ['CF', 'AS', 'ОсновныеДоработки']).map((name, index) => {
		const matches = sources.filter(s => s.kind === (index ? 'extension' : 'configuration') && path.basename(s.root) === name);
		assert.equal(matches.length, 1, name);
		assert(fs.statSync(matches[0].entry).isFile());
		return matches[0];
	});
	const fingerprint = () => require('./comparison.cjs').corpusDigest(selected.map(source => source.root));
	if (baseline || meta.javaLanes || meta.mode === 'compare' || meta.mode === 'pair') { meta.corpusSha256 = fingerprint(); }
	const disabled = sources.filter(s => !selected.includes(s)).map(s => s.key);
	if (baseline) {
		assert.equal(meta.corpusSha256, baseline.corpusSha256Before);
		meta.sourcesSha256 = hash().update(JSON.stringify(selected.map(s => s.key))).digest('hex');
		assert.equal(meta.sourcesSha256, baseline.sourcesSha256);
		await vscode.workspace.getConfiguration('1c-platform-tools').update('codeStyle.projectDisabledSources',
			{ [project.key]: disabled }, vscode.ConfigurationTarget.Global);
	}
	const storage = vscode.Uri.file(path.join(dir, 'storage'));
	fs.mkdirSync(storage.fsPath);
	assert.deepEqual(fs.readdirSync(storage.fsPath), []);
	const context = { ...createMockExtensionContext(cfg.project, root), globalStorageUri: storage, globalStoragePath: storage.fsPath,
		storageUri: storage, storagePath: storage.fsPath };
	assert.equal(WORKER_COUNT, 4);
	const workers = cfgWorkers ?? WORKER_COUNT;
	let probe, pool;
	if (PROFILE_DETAILED) {
		probe = globalThis.profile75;
		pool = new WorkerPool(worker, workers, probe.observe, dispatcher);
	} else {
		pool = new WorkerPool(worker, workers, undefined, dispatcher);
	}
	const service = new CodeStyleService(context, pool);
	assert(service.pool === pool && service.planner.pool === pool && service.planner.work.pool === pool && pool.dispatcher,
		'Expected CodeStyleService using the #80 WorkerPool and dispatcher');
	assert.equal(pool.slots.length, workers);
	let start, first, end;
	const subscription = service.onDidChangeIssues(event => {
		if (!first && event.reason === 'commit' && event.issueBuckets.length) { first = now(); }
	});
	try {
		const loader = new UserRuleLoader(new UserRuleStorage(storage), service);
		for (const file of rules) {
			const result = await loader.importScript(vscode.Uri.file(path.join(cfg.rules, file)));
			assert.equal(result.status, 'added', file);
		}
		if (!baseline) { await service.updateSourceSettings(project.root, disabled.map(sourceKey => ({ sourceKey, enabled: false }))); }
		const { settings, disabledSources, checkMode, error } = service.getSettingsState(project.root);
		assert(!error && settings.enabled && !settings.scanOnSave && settings.maxConcurrency === 12 && checkMode === 'all');
		assert.deepEqual(new Set(disabledSources), new Set(disabled));
		for (const records of [service.rules.select(settings), service.listRules()]) {
			if (baseline) { assert.deepEqual(records.map(rule => rule.id).sort(), baseline.ruleIds); }
			else { assert.equal(records.length, 18); }
		}
		const runtime = vscode.workspace.getConfiguration('1c-platform-tools', vscode.Uri.file(project.root));
		assert.equal(runtime.get('components.path.java'), cfg.java);
		assert.equal(runtime.get('components.path.metadataJar'), cfg.jar);
		const revisions = Object.fromEntries(Object.entries(settings.rules).map(([id, rule]) => [id, rule.revision]));
		if (cfg.exports74) {
			const baseline = JSON.parse(fs.readFileSync(path.join(cfg.exports74, 'summary' + pass + '.json'), 'utf8'));
			assert.deepEqual(revisions, baseline.ruleRevisions);
			assert.deepEqual(new Set(selected.map(s => s.key)), new Set(baseline.inventorySources));
		}
		meta.environment.hostNode = process.version;
		meta.environment.v8 = process.versions.v8;
		meta.environment.vscode = vscode.version;
		meta.parameters = { workers, window: settings.maxConcurrency, batch: 16, cache: 10000,
			rules: service.listRules().length, sources: selected.length, checkMode, scanOnSave: settings.scanOnSave };
		meta.settingsSha256 = hash().update(JSON.stringify([meta.mode === 'compare' ? { ...meta.parameters, workers: undefined } : meta.parameters, settings.categories, Object.entries(baseline ? settings.rules : revisions).sort()])).digest('hex');
		const scheduler = service.scheduler;
		assert(!scheduler.sequence && !scheduler.jobs.size && !scheduler.pending.size && !scheduler.preparing.size &&
			!first && !pool.starting && !pool.nextTask && !fs.existsSync(path.join(storage.fsPath, 'md-sparrow-cache')) &&
			!fs.existsSync(path.join(storage.fsPath, 'code-style', 'metadata-inventory')), 'Unexpected warm-up');
		if (baseline) {
			assert(process.execArgv.includes('--js-flags=' + meta.heapFlags), 'Missing V8 flags');
			assert.equal(meta.settingsSha256, baseline.settingsSha256);
			assert.deepEqual(meta.parameters, baseline.parameters);
			assert.deepEqual(meta.environment, baseline.environment);
			const passes = [];
			const captureStore = meta.store127Diagnostic && (async phase => {
				const data = await require('./store127Probe.cjs').sample(phase);
				fs.writeFileSync(path.join(dir, phase + '-store127.json'), JSON.stringify(data));
			});
			if (captureStore) { await pool.start(); await pool.storeClient.ready(); await captureStore('empty'); }
			const target = { root: project.root, key: project.key, sources: selected.map(s => s.key).sort() };
			await probe?.start(service, vscode, workers);
			for (const id of cfg.hot ? ['cold', 'hot'] : ['cold']) {
				first = undefined;
				const pass = await referencePass(service, target, () => first, id, captureStore);
				fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify(pass));
				passes.push(pass);
				assert.equal(pass.result.errors, 0);
			}
			if (captureStore) {
				const series = await require('./store127Probe.cjs').pageSeries(service, target);
				fs.writeFileSync(path.join(dir, 'pages-store127.json'), JSON.stringify(series));
				const mix=await require('./store127Mix.cjs').sessions(require('./store127Probe.cjs').contact);
				fs.writeFileSync(path.join(dir, 'mix-store127.json'), JSON.stringify(mix));
				const cross=await require('./store127Cross.cjs').sessions(service,target,pool.storeClient,require('./store127Probe.cjs').contact);
				fs.writeFileSync(path.join(dir, 'cross-store127.json'), JSON.stringify(cross));
			}
			const diagnostics = await probe?.stop();
			meta.corpusAfterSha256 = fingerprint();
			assert.equal(meta.corpusAfterSha256, meta.corpusSha256);
			fs.writeFileSync(path.join(dir, probe ? 'pair.json' : 'profile.json'),
				JSON.stringify({ ...meta, passes, diagnostics }, null, 2));
			return;
		}
		if (meta.mode === 'pair') {
			const measured = await measurePair(service, project, probe, () => first, () => { first = undefined; });
			assert.equal(fingerprint(), meta.corpusSha256, 'Corpus changed during measurement');
			fs.writeFileSync(path.join(dir, 'pair.json'), JSON.stringify({ ...meta, ...measured }));
			return;
		}
		if (meta.hot) {
			const coldStart = now();
			const warm = await service.scanProject(project.root);
			const elapsedMs = Number(now() - coldStart) / 1e6;
			assert(warm.checkMode === 'all' && ['partial', 'completed'].includes(warm.status));
			assert.equal(pool.restoreAndCountAvailable(), workers);
			meta.warmup = { status: warm.status, targets: warm.actualTargets.length,
				elapsedMs, errors: warm.errors.length, unchecked: warm.pairs.filter(pair => pair.unchecked?.length).length,
				pairs: digest('allPairs', warm.pairs),
				issues: digest('issues', (await service.getIssues({ projectKey: project.key }, { includeScans: false })).issues) };
			first = undefined;
		}
		if (probe) { await probe.start(service, vscode, workers); }
		console.log('Profile: starting scanProject');
		start = now();
		const scan = await service.scanProject(project.root);
		end = now();
		console.log(`Profile: scanProject returned ${scan.status} (${scan.pairs.length} pairs)`);
		if (probe) { meta.diagnostics = await probe.stop(); }
		const issues = await service.store.getIssues({ projectKey: project.key, status: 'current' });
		console.log(`Profile: read ${issues.length} issues from Store`);
		const uncheckedDetails = scan.pairs.filter(pair => pair.unchecked?.length);
		if (hashInput) { fs.mkdirSync(hashInput); }
		const result = {
			status: scan.status, errors: scan.errors.length, targets: scan.actualTargets.length,
			unchecked: uncheckedDetails.length, errorDetails: scan.errors,
			pairs: digest('allPairs', scan.pairs), issues: digest('issues', issues),
			rules: scan.selectedRules.length, sources: scan.inventorySources.length, checkMode: scan.checkMode
		};
		console.log('Profile: result data recorded');
		if (meta.javaLanes || meta.mode === 'compare') { assert.equal(fingerprint(), meta.corpusSha256, 'Corpus changed during measurement'); }
		fs.writeFileSync(path.join(dir, 'scan.json'), JSON.stringify({ ...meta, result, uncheckedDetails,
			start: String(start), end: String(end), elapsedMs: Number(end - start) / 1e6,
			firstMs: first && first <= end ? Number(first - start) / 1e6 : null }));
	} catch (error) {
		console.error('Profile failed:', error);
		throw error;
	} finally {
		subscription.dispose();
		probe?.dispose();
		try { await service.dispose(); } finally { stopMdSparrowResidents(); }
	}
};
