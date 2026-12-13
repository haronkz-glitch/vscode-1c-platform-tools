const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');

async function launch() {
	const { build } = require('esbuild');
	const { runTests } = require('@vscode/test-electron');
	const [checkout, fixture, executable, settings, rule, output, mode] = process.argv.slice(2);
	assert.ok(output && ['base', 'scope'].includes(mode), 'Usage: node task16Benchmark.cjs <checkout> <fixture> <Code.exe> <settings.json> <rule.js> <output dir> <base|scope>');
	const source = path.resolve(checkout);
	await fs.mkdir(path.resolve(output), { recursive: true });
	const run = await fs.mkdtemp(path.join(path.resolve(output), mode + '-'));
	const profile = path.join(run, 'profile');
	const harness = path.join(run, 'harness');
	const worker = path.join(run, 'worker.cjs');
	const report = path.join(run, 'report.json');
	const entry = path.join(harness, 'measurement.cjs');
	const configuration = JSON.parse(await fs.readFile(settings, 'utf8'));
	Object.assign(configuration, {
		'1c-platform-tools.ipc.enabled': false,
		'1c-platform-tools.codeStyle.enabled': true,
		'1c-platform-tools.codeStyle.scanOnSave': false,
		'1c-platform-tools.codeStyle.maxConcurrency': 8,
		'1c-platform-tools.codeStyle.projectDisabledSources': {},
	});
	await fs.mkdir(path.join(profile, 'User'), { recursive: true });
	await fs.mkdir(harness);
	await fs.writeFile(path.join(profile, 'User/settings.json'), JSON.stringify(configuration));
	const { contributes } = JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8'));
	const disabledKey = '1c-platform-tools.codeStyle.projectDisabledSources';
	const properties = contributes.configuration.find(group => group.properties?.[disabledKey])?.properties;
	const manifest = { name: 'task16-benchmark', publisher: 'local', version: '1.0.0', engines: { vscode: '*' },
		...(properties && { contributes: { configuration: { title: 'Code Style benchmark', properties: { [disabledKey]: properties[disabledKey] } } } }) };
	await fs.writeFile(path.join(harness, 'package.json'), JSON.stringify(manifest));
	const options = { absWorkingDir: source, platform: 'node', target: 'node20', format: 'cjs', bundle: true,
		alias: { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' } };
	await build({ ...options, entryPoints: ['src/features/codeStyle/workers/workerEntry.ts'], outfile: worker });
	// The same measurement runs against the isolated baseline and the new code.
	let contents = await fs.readFile(path.join(__dirname, 'task16Measurement.cjs'), 'utf8');
	if (!existsSync(path.join(source, 'src/features/codeStyle/sources/project/projectSource.ts'))) {
		contents = contents.replace('sources/project/projectSource', 'sources/projectSource');
	}
	await build({ ...options, stdin: { contents, resolveDir: source }, external: ['vscode'], outfile: entry });
	await runTests({ vscodeExecutablePath: path.resolve(executable), extensionDevelopmentPath: harness, extensionTestsPath: entry,
		launchArgs: [path.resolve(fixture), '--disable-workspace-trust', '--disable-updates', '--skip-welcome',
			'--extensions-dir=' + path.join(run, 'extensions'), '--user-data-dir=' + profile],
		extensionTestsEnv: { TASK16_ROOT: path.resolve(fixture), TASK16_CHECKOUT: source, TASK16_RULE: path.resolve(rule),
			TASK16_WORKER: worker, TASK16_REPORT: report, TASK16_MODE: mode } });
	const measured = JSON.parse(await fs.readFile(report, 'utf8'));
	assert.equal(measured.runs.length, mode === 'base' ? 1 : 2, 'Extension Host exited before writing measurements');
	console.log(report);
}

if (require.main === module) { launch().catch(error => { console.error(error); process.exitCode = 1; }); }
