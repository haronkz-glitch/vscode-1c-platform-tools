const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');
const { CodeStyleService } = require('./src/features/codeStyle/service');
const { WorkerPool, WORKER_COUNT } = require('./src/features/codeStyle/workers/workerPool');
const { UserRuleLoader } = require('./src/features/codeStyle/userRules/userRuleLoader');
const { UserRuleStorage } = require('./src/features/codeStyle/userRules/userRuleStorage');
const { projectByExplicitRoot, sourceRoots } = require('./src/features/codeStyle/sources/project/projectSource');
const { stopMdSparrowResidents } = require('./src/features/metadata/mdSparrowRunner');
const { createMockExtensionContext } = require('./src/test/fixtures/mocks/vscodeMocks');

exports.run = async () => {
	const { TASK16_ROOT: root, TASK16_CHECKOUT: checkout, TASK16_RULE: rule, TASK16_WORKER: worker,
		TASK16_REPORT: report, TASK16_MODE: mode } = process.env;
	const project = await projectByExplicitRoot(root);
	assert.ok(project, 'Open a known Platform Tools project');
	const sources = sourceRoots(project);
	assert.ok(sources.length > 1, 'The real corpus must contain multiple sources in one project');
	const primary = sources.find(source => source.kind === 'configuration');
	assert.ok(primary);
	const storage = vscode.Uri.file(path.join(path.dirname(report), 'storage'));
	const context = { ...createMockExtensionContext(root, checkout), globalStorageUri: storage, globalStoragePath: storage.fsPath };
	let sample;
	const pool = new WorkerPool(worker, WORKER_COUNT, timing => {
		if (!sample) { return; }
		const row = sample.counts(timing.targetKey);
		row.worker++;
		row.workerReads += Number(timing.bslRoute !== undefined);
	});
	const service = new CodeStyleService(context, pool);
	const subscription = service.onDidChangeIssues(event => {
		if (sample && sample.firstMs === null && event.reason === 'commit' && event.issueBuckets.length) {
			sample.firstMs = performance.now() - sample.start;
		}
	});
	try {
		await new UserRuleLoader(new UserRuleStorage(storage), service).importScript(vscode.Uri.file(rule));
		for (const provider of service.sources.list()) {
			const enumerate = provider.enumerate.bind(provider), read = provider.read.bind(provider);
			provider.enumerate = async (...args) => {
				const inventory = await enumerate(...args);
				if (sample) {
					for (const target of inventory.targets) { sample.counts(target.targetKey).enumerated++; }
				}
				return inventory;
			};
			provider.read = (...args) => {
				if (sample) { sample.counts(args[1].targetKey).providerReads++; }
				return read(...args);
			};
		}
		const runs = [];
		const measure = async label => {
			const metrics = new Map();
			sample = {
				start: performance.now(), firstMs: null,
				counts(key) {
					const source = sources.find(item => key.startsWith(item.key + '|'));
					assert.ok(source, `Unknown measured target ${key}`);
					const kind = key.slice(source.key.length + 1, key.indexOf('|', source.key.length + 1));
					const id = `${path.relative(root, source.root)}/${kind}`;
					if (!metrics.has(id)) { metrics.set(id, { enumerated: 0, checked: 0, worker: 0, workerReads: 0, providerReads: 0 }); }
					return metrics.get(id);
				},
			};
			const scan = await service.scanProject(project.root);
			const totalMs = performance.now() - sample.start;
			const result = service.getIssues({ projectKey: project.key }, { includeScans: false });
			for (const target of new Set(scan.pairs.filter(pair => pair.status === 'completed').map(pair => pair.targetKey))) {
				sample.counts(target).checked++;
			}
			const digest = items => createHash('sha256').update(items.sort().join('\n')).digest('hex');
			const fingerprints = Object.fromEntries(sources.filter(source => scan.inventorySources?.includes(source.key)).map(source => [
				path.relative(root, source.root), {
					targets: digest(scan.actualTargets.filter(key => key.startsWith(source.key + '|'))),
					issues: digest(result.issues.filter(issue => issue.sourceKey === source.key).map(issue => issue.id)),
					pairs: digest(result.pairStates.filter(pair => pair.sourceKey === source.key).map(pair => JSON.stringify(pair))),
				},
			]));
			runs.push({ label, firstMs: sample.firstMs, totalMs, status: scan.status, errors: scan.errors,
				issues: result.issues.length, metrics: Object.fromEntries(metrics), fingerprints });
			sample = undefined;
		};
		await measure('all');
		if (mode === 'scope') {
			await service.updateSourceSettings(project.root, sources.filter(source => source !== primary)
				.map(source => ({ sourceKey: source.key, enabled: false })));
			await measure('primary');
			const chosen = path.relative(root, primary.root);
			assert.deepEqual(runs[1].fingerprints, { [chosen]: runs[0].fingerprints[chosen] });
			assert.ok(Object.keys(runs[1].metrics).every(key => key.startsWith(chosen + '/')));
		}
		await fs.writeFile(report, JSON.stringify({ vscode: vscode.version, node: process.versions.node, workers: WORKER_COUNT, runs }, null, 2));
		assert.ok(runs.every(run => run.status === 'completed' && run.errors.length === 0 && run.firstMs !== null));
	} finally {
		subscription.dispose();
		await service.dispose();
		stopMdSparrowResidents();
	}
};
