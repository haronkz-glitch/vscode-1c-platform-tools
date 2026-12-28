const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { parseArgs } = require('node:util');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '../../../..');
const read = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
const sha = data => createHash('sha256').update(data).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const inputs = ['src/features', 'src/shared', 'package.json', 'package-lock.json', 'src/test/fixtures'];
const usage = 'node src/test/codeStyle/profile/run.cjs --mode simple|detailed|compare|pair --config <local.json> --out <new-directory> [--workers 4|8] [--java-lanes 1|2 (simple cold only)] [--worktree-sha256 <sha>]';

function options(args) {
	const { values } = parseArgs({ args, options: Object.fromEntries(['mode', 'config', 'out', 'worktree-sha256', 'workers', 'java-lanes']
		.map(k => [k, { type: 'string', multiple: true }])) });
	for (const k of ['mode', 'config', 'out']) { assert(values[k]?.length === 1 && values[k][0], usage); }
	const mode = values.mode[0];
	assert(['simple', 'detailed', 'compare', 'pair'].includes(mode), usage);
	const expected = values['worktree-sha256'];
	if (expected) { assert(expected.length === 1 && /^[0-9a-f]{64}$/.test(expected[0]), usage); }
	const count = values.workers ?? ['4'];
	assert(count.length === 1 && ['4', '8'].includes(count[0]) && (!values.workers || mode === 'compare'), usage);
	const lanes = values['java-lanes'];
	if (lanes) { assert(mode === 'simple' && lanes.length === 1 && ['1','2'].includes(lanes[0]), usage); }
	return { mode, javaLanes: lanes && Number(lanes[0]), workers: Number(count[0]), config: path.resolve(values.config[0]), dir: path.resolve(values.out[0]), worktree: expected?.[0] };
}

function analysisFingerprint() {
	const files = [...new Set([
		...git('diff', '--name-only', '-z', 'HEAD', '--', ...inputs).split('\0'),
		...git('ls-files', '--others', '--exclude-standard', '-z', '--', ...inputs).split('\0'),
	].filter(Boolean))].sort();
	return files.length ? sha(JSON.stringify([git('rev-parse', 'HEAD'), files.map(file => [
		file, fs.existsSync(path.join(root, file)) ? sha(fs.readFileSync(path.join(root, file))) : null
	])])) : undefined;
}

function outside(parent, dir) {
	const relative = path.relative(fs.realpathSync(parent), dir);
	return relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative);
}

function settings({ java, jar }) {
	return {
		'1c-platform-tools.components.path.metadataJar': jar, '1c-platform-tools.components.path.java': java,
		'1c-platform-tools.codeStyle.enabled': true, '1c-platform-tools.codeStyle.scanOnSave': false,
		'1c-platform-tools.codeStyle.maxConcurrency': 12, '1c-platform-tools.codeStyle.projectDisabledSources': {},
		'git.enabled': false, 'extensions.autoUpdate': 'off'
	};
}

async function bundle(dir, mode, laneBench = false, diagnostic127 = false) {
	const out = path.join(dir, 'out');
	const assets = path.join(out, 'codeStyle/sdbl');
	fs.mkdirSync(assets, { recursive: true });
	fs.cpSync(path.join(path.dirname(require.resolve('az/package.json')), 'dicts'),
		path.join(out, 'codeStyle/morphology/dicts'), { recursive: true });
	for (const file of [require.resolve('web-tree-sitter/web-tree-sitter.wasm'),
		path.join(root, 'src/features/codeStyle/analysis/sdbl/grammar/tree-sitter-sdbl.wasm')]) {
		assert(WebAssembly.validate(fs.readFileSync(file)), file);
		fs.copyFileSync(file, path.join(assets, path.basename(file)));
	}
	const traced = mode !== 'simple';
	const laneProbe = laneBench && require('./laneProbe.cjs').plugin();
	const store127 = diagnostic127 && require('./store127Probe.cjs').plugin();
	const probes = traced && require('./probes.cjs').probes(mode);
	const worker = path.join(out, 'worker.cjs'), host = path.join(out, 'host.cjs'), dispatcher = path.join(out, 'dispatcher.cjs');
	const esbuild = require('esbuild');
	const scenario = await esbuild.transform(read(path.join(__dirname, 'host.cjs')), {
		minifySyntax: true, define: { PROFILE_DETAILED: String(traced) },
		...(mode === 'pair' && { sourcemap: 'inline' })
	});
	for (const outfile of [worker, host, dispatcher]) {
		await esbuild.build({
			...(outfile === dispatcher ? { entryPoints: ['src/features/codeStyle/workers/dispatcher.ts'] } : outfile === worker ? { entryPoints: ['src/features/codeStyle/workers/workerEntry.ts'] } :
				{ stdin: { contents: scenario.code, resolveDir: __dirname, sourcefile: 'host.cjs' } }),
			absWorkingDir: root, outfile, bundle: true, platform: 'node',
			target: 'node20', format: 'cjs', external: ['vscode'], alias: { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' },
			...(mode === 'pair' && { sourcemap: 'external', sourcesContent: false }),
			plugins: traced ? [probes.plugin] : laneProbe ? [laneProbe.plugin] : store127 ? [store127.plugin] : [],
			banner: traced ? { js: `require(${JSON.stringify(require.resolve('./trace.cjs'))});` } : {}
		});
	}
	if (traced) { probes.verify(); }
	if (laneProbe) { laneProbe.verify(); }
	if (store127) { store127.verify(); }
	if (mode === 'pair') { fs.writeFileSync(path.join(out, 'source-lines.json'), JSON.stringify(probes.sourceLines)); }
	const code = read(host);
	for (const pattern of [/\b(MEMORY_LIMIT\w*) = 1e4;[\s\S]*?this\.ready\.size === \1\b/, /BSL_ENUMERATION_BATCH_SIZE = 16;/,
		/batch.length === BSL_ENUMERATION_BATCH_SIZE/]) { assert(pattern.test(code), String(pattern)); }
	return { worker, host, dispatcher };
}

async function main({ config, mode, dir, worktree, workers, javaLanes }) {
	assert.equal(process.cwd(), root, 'Run from the checkout root');
	const cfg = JSON.parse(read(config));
	const baseline = cfg.suite === 'bsl125' && require('../../../../docs/code-style-issue-126-measurements.json');
	if (baseline) {
		assert(['simple', 'pair'].includes(mode) && !javaLanes && !cfg.exports74 && workers === 4);
		assert(mode !== 'pair' || cfg.hot === true, 'Set hot: true to capture both passes');
	}
	if (javaLanes) { assert(!cfg.hot && !cfg.exports74, 'A6 requires a cold configuration, without hot or exports74'); }
	assert(mode !== 'pair' || !cfg.exports74, 'Pair uses independent checksums');
	assert(mode !== 'compare' || cfg.hot === true, 'Compare requires a full warm-up');
	assert(cfg.hot === undefined || typeof cfg.hot === 'boolean', 'Expected boolean hot');
	assert(cfg.sourceNames === undefined || Array.isArray(cfg.sourceNames) && cfg.sourceNames.length > 0 &&
		cfg.sourceNames.every(name => typeof name === 'string' && name), 'Expected an explicit source name list');
	for (const key of ['project', 'rules', 'code', 'java', 'jar', 'exports74']) {
		if (key === 'exports74' && !cfg[key]) { continue; }
		cfg[key] = path.resolve(path.dirname(config), cfg[key]);
		assert(fs.existsSync(cfg[key]), key);
	}
	assert(/^[a-z0-9_-]+$/i.test(cfg.id ?? ''), 'Use an anonymous corpus id');
	const real = path.join(fs.realpathSync(path.dirname(dir)), path.basename(dir));
	const allowed = baseline ? !outside(root, real) && !outside(path.join(root, 'build'), real) : outside(root, real);
	assert(allowed && outside(cfg.project, real) && !fs.existsSync(dir), 'Expected a new output directory outside the corpus');
	assert.equal(analysisFingerprint(), worktree, 'Analysis source fingerprint differs');
	const rules = fs.readdirSync(cfg.rules).filter(f => f.endsWith('.js')).sort();
	assert.equal(rules.length, baseline ? 30 : 15);
	const hashes = rules.map(file => sha(fs.readFileSync(path.join(cfg.rules, file))));
	assert(fs.statSync(cfg.code).isFile(), 'VS Code executable required');
	const java = execFileSync(cfg.java, ['--version'], { encoding: 'utf8' }).split(/\r?\n/)[0];
	const sparrow = execFileSync(cfg.java, ['-jar', cfg.jar, '--version'], { encoding: 'utf8' }).trim();
	assert(/md-sparrow \d+\.\d+/.test(sparrow) && java, 'Runtime not available');
	const meta = {
		format: mode === 'simple' ? 1 : 2, mode, hot: mode !== 'pair' && !!cfg.hot, corpus: cfg.id, revision: git('rev-parse', 'HEAD'),
		...(mode === 'pair' && { productRevision: git('log', '-1', '--format=%H', '--', ...inputs) }),
		worktreeSha256: worktree, ...(javaLanes && { javaLanes }),
		...((javaLanes || baseline) && { jarSha256: sha(fs.readFileSync(cfg.jar)) }),
		bench: sha(JSON.stringify(fs.readdirSync(__dirname).filter(f => f.endsWith('.cjs') || f.endsWith('.ps1')).sort()
			.map(f => [f, sha(fs.readFileSync(path.join(__dirname, f)))]))),
		rulesSha256: sha(JSON.stringify(hashes)), date: new Date().toISOString(),
		environment: { platform: os.platform(), release: os.release(), cpu: os.cpus()[0].model, threads: os.cpus().length, availableThreads: os.availableParallelism(),
			ram: os.totalmem(), java, sparrow, node: process.version, esbuild: require('esbuild').version }
	};
	if (baseline) {
		assert.equal(meta.jarSha256, baseline.jarSha256);
		assert.equal(meta.rulesSha256, baseline.profiles.find(p => p.task === 126).rulesSha256);
		Object.assign(meta, { suite: cfg.suite, heapFlags: baseline.heapFlags, sampleMs: baseline.sampleMs });
	}
	if (cfg.store127Diagnostic) { assert(baseline && mode === 'simple' && cfg.hot === true && !javaLanes); meta.store127Diagnostic = true; }
	fs.mkdirSync(dir);
	const { worker, host, dispatcher } = await bundle(dir, mode, !!javaLanes, !!cfg.store127Diagnostic);
	if (mode !== 'simple' || javaLanes) { meta.bundleSha256 = sha(JSON.stringify([worker, host, dispatcher].map(file => sha(read(file))))); }
	const profile = path.join(dir, 'profile');
	const values = settings(cfg);
	fs.mkdirSync(path.join(profile, 'User'), { recursive: true });
	fs.writeFileSync(path.join(profile, 'User/settings.json'), JSON.stringify(values));
	const manifest = JSON.parse(read('package.json'));
	const properties = Object.fromEntries(manifest.contributes.configuration.flatMap(group =>
		Object.entries(group.properties ?? {}).filter(([k]) => k in values)));
	fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'code-style-profile', publisher: 'local',
		version: '1.0.0', engines: { vscode: '*' }, contributes: { configuration: { title: 'Profile', properties } } }));
	for (const sub of ['storage', 'profile/User/globalStorage', 'profile/User/workspaceStorage', 'extensions']) {
		assert(!fs.existsSync(path.join(dir, sub)), sub);
	}
	const { runTests } = require('@vscode/test-electron');
	const sampling = javaLanes && require('./laneProbe.cjs').startSampling(dir);
	try { await runTests({ vscodeExecutablePath: cfg.code, extensionDevelopmentPath: dir, extensionTestsPath: host,
		launchArgs: [cfg.project, '--disable-workspace-trust', '--disable-updates', '--skip-welcome', '--disable-extensions',
			...(baseline ? ['--js-flags=' + meta.heapFlags] : []),
			'--extensions-dir=' + path.join(dir, 'extensions'), '--user-data-dir=' + profile],
		extensionTestsEnv: { ...(javaLanes && { PROFILE_JAVA_LANES: String(javaLanes) }), PROFILE_DIR: dir, PROFILE_CONFIG: JSON.stringify({ cfg, rules, meta, worker, dispatcher, root, workers }) } }); } finally { if (sampling) { await sampling(); } }
	assert.equal(git('rev-parse', 'HEAD'), meta.revision, 'HEAD changed during measurement');
	assert.equal(analysisFingerprint(), worktree, 'Analysis sources changed during measurement');
	if (mode === 'pair') { require('./pairReport.cjs').report(dir); }
	else if (baseline) { assert(fs.existsSync(path.join(dir, 'profile.json')), 'Missing measured passes'); }
	else {
		if (javaLanes) { require('./laneProbe.cjs').attachStats(dir, javaLanes); }
		summarize(dir);
	}
}

function summarize(dir) {
	const data = JSON.parse(read(path.join(dir, 'scan.json')));
	if (data.javaLanes) {
		const { canonicalDigestBatches } = require('./comparison.cjs');
		const hashInput = path.join(dir, 'hash-input');
		const files = fs.readdirSync(hashInput);
		function* batches(name) {
			for (const file of files.filter(file => file.startsWith(name + '1-'))) {
				yield JSON.parse(read(path.join(hashInput, file)));
			}
		}
		data.result.pairs.canonicalSha256 = canonicalDigestBatches(batches('allPairs'));
		data.result.issues.canonicalSha256 = canonicalDigestBatches(batches('issues'));
		for (const file of files) { fs.unlinkSync(path.join(hashInput, file)); }
		fs.rmdirSync(hashInput);
	}
	if (data.uncheckedDetails) {
		fs.writeFileSync(path.join(dir, 'exceptions.json'), JSON.stringify({ unchecked: data.uncheckedDetails, errors: data.result.errorDetails }));
		delete data.uncheckedDetails;
	}
	if (data.mode !== 'simple') { Object.assign(data, require('./aggregate.cjs').aggregate(dir, data)); }
	if (data.mode === 'compare') { data.comparison = require('./comparison.cjs').analyze(dir, data); }
	if (data.diagnostics) { delete data.diagnostics.hostTimeline; }
	delete data.start;
	delete data.end;
	const file = path.join(dir, 'profile.json');
	fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
	require('./report.cjs').report(file);
	console.log(file);
}

module.exports = { options, bundle, summarize, analysisFingerprint };
if (require.main === module) {
	Promise.resolve().then(() => main(options(process.argv.slice(2)))).catch(error => {
		console.error(usage, '\n', error);
		process.exitCode = 1;
	});
}
