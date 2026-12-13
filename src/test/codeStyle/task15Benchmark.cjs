const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { build } = require('esbuild');
const { runTests } = require('@vscode/test-electron');

const repo = path.resolve(__dirname, '../../..');
const base = '97ccad04e4e21e73e0d42fcf5516c5df3d1d60a6';
const feature = 'src/features/codeStyle/';
const uriFiles = new Set(['core/issueStore.ts', 'core/bslBatch.ts', 'core/issueIndex.ts', 'core/scanSummary.ts']);
const dirtyFile = 'core/sourceVersion.ts';
const series = ['ABEFCDG', 'GDCFBEA'];
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();

async function main() {
	const [fixture, executable, settings, rule, output, order = '1', mode = 'timing'] = process.argv.slice(2);
	assert.ok(fixture && executable && settings && rule && output, 'Usage: node task15Benchmark.cjs <fixture root> <Code.exe> <settings.json> <rule script> <output dir> [1|2|A-G] [timing|profile|corpus]');
	assert.ok(['timing', 'profile', 'corpus'].includes(mode));
	const variants = series[Number(order) - 1] ?? order;
	assert.match(variants, /^[A-G]+$/);
	const environment = JSON.parse(await fs.readFile(settings, 'utf8'));
	environment['1c-platform-tools.codeStyle.scanOnSave'] = false;
	environment['1c-platform-tools.ipc.enabled'] = false;
	environment['1c-platform-tools.codeStyle.maxConcurrency'] = 8;
	await fs.access(path.resolve(fixture));
	const outputDir = path.resolve(output);
	await fs.mkdir(outputDir, { recursive: true });
	for (const variant of variants) {
		const run = await fs.mkdtemp(path.join(outputDir, variant + '-'));
		const profile = path.join(run, 'profile');
		const harness = path.join(run, 'harness');
		const entry = path.join(harness, 'measurement.cjs');
		const worker = path.join(run, 'worker.cjs');
		const report = path.join(run, 'report');
		await fs.mkdir(path.join(profile, 'User'), { recursive: true });
		await fs.mkdir(harness, { recursive: true });
		await fs.writeFile(path.join(profile, 'User/settings.json'), JSON.stringify(environment));
		await fs.writeFile(path.join(harness, 'package.json'), JSON.stringify({ name: 'task15-benchmark', publisher: 'local', version: '1.0.0', engines: { vscode: '*' } }));
		const plugins = [overlays(variant, mode)];
		const options = { absWorkingDir: repo, bundle: true, platform: 'node', format: 'cjs', target: 'node20',
			alias: { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' }, plugins };
		await build({ ...options, entryPoints: [feature + 'workers/workerEntry.ts'], outfile: worker });
		await build({ ...options,
			stdin: { contents: await fs.readFile(path.join(__dirname, 'task15Measurement.cjs'), 'utf8'), resolveDir: repo },
			outfile: entry, external: ['vscode'] });
		const digest = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
		await runTests({
			vscodeExecutablePath: path.resolve(executable), extensionDevelopmentPath: harness, extensionTestsPath: entry,
			launchArgs: [path.resolve(fixture), '--disable-workspace-trust', '--disable-updates', '--skip-welcome', '--disable-extension=TypeScriptTeam.jsts-chat-features',
				'--extensions-dir=' + path.join(run, 'extensions'), '--user-data-dir=' + profile],
			extensionTestsEnv: {
				TASK15_REPO: repo, TASK15_RULE: path.resolve(rule), TASK15_OUTPUT: report, TASK15_WORKER: worker,
				TASK15_FIXTURE: path.resolve(fixture),
				TASK15_VARIANT: variant, TASK15_MODE: mode, TASK15_COMMIT: git('rev-parse', 'HEAD'), TASK15_SYSTEM_NODE: process.version,
				TASK15_HOST_SHA: await digest(entry), TASK15_WORKER_SHA: await digest(worker),
			},
		});
		const result = JSON.parse(await fs.readFile(report + '.json', 'utf8'));
		assert.equal(result.runs.length, mode === 'corpus' ? 0 : mode === 'profile' ? 1 : 4);
		console.log('Task 15 benchmark', variant, report + '.json');
	}
}

function overlays(variant, mode) {
	const direct = 'CDG'.includes(variant);
	const projectSource = direct ? 'sources/project/projectSource' : 'sources/projectSource';
	return {
		name: 'task15-benchmark-overlays',
		setup(builder) {
			// Resolve moved modules before onLoad selects a revision for each file.
			builder.onResolve({ filter: /^\./ }, ({ resolveDir, path: id }) => {
				if (id.endsWith('.ts')) { return; }
				const file = path.resolve(resolveDir, id.replace(/sources\/(?:project\/)?projectSource$/, projectSource) + '.ts');
				if (file.startsWith(path.resolve(repo, feature) + path.sep)) { return { path: file }; }
			});

			builder.onLoad({ filter: /[\\/]codeStyle[\\/].*\.ts$/ }, async ({ path: file }) => {
				const relative = path.relative(repo, file).split(path.sep).join('/');
				if (!relative.startsWith(feature)) { return; }
				const name = relative.slice(feature.length);
				const useCurrent = direct
					? variant === 'G' || (!uriFiles.has(name) && name !== dirtyFile)
					: (variant === 'E' && uriFiles.has(name)) || (variant === 'F' && name === dirtyFile);
				const fromBase = !useCurrent && name !== 'sources/bsl/bslDecoding.ts';
				let contents = fromBase ? git('show', base + ':' + relative) : await fs.readFile(file, 'utf8');
				if (name === 'core/issueIndex.ts' && 'CD'.includes(variant)) {
					contents = replaceOnce(contents, 'RULE_AREAS, RULE_CATEGORIES, SEVERITIES, ',
						"RULE_AREAS, RULE_CATEGORIES, SEVERITIES } from '../contracts/diagnostics';\nimport { ");
				}
				if (name === 'core/issueIndex.ts' && variant === 'E') {
					contents = replaceOnce(contents, "'../contracts/diagnostics'", "'./types'");
				}
				if (name === 'core/issueStore.ts' && variant === 'E') {
					contents = replaceOnce(contents, /\bassertSavedCanonical\b/g, 'assertSaved');
				}
				if (name === 'core/issueStore.ts' && variant === 'F') {
					contents = replaceOnce(contents, /\bassertSaved\b/g, 'assertSavedCanonical');
				}
				if (name === 'execution/targetSources.ts' && 'CD'.includes(variant)) {
					contents = contents.replace(/\bassertSavedCanonical\b/g, 'assertSaved');
				}
				if (name === 'core/targetSources.ts' && variant === 'F') {
					contents = replaceOnce(contents, '{ assertSaved, freezeSnapshot, readPersisted }',
						'{ assertSavedCanonical, freezeSnapshot, readPersisted }');
					contents = replaceOnce(contents, /\bassertSaved\((?=this\.targetUri\b|this\.configuration\b|uri\b)/g, 'assertSavedCanonical(');
				}
				if (variant === 'B' && name === dirtyFile) {
					contents = replaceOnce(contents, 'return vscode.workspace.decode(bytes, { uri: resource });',
						'return tryDecodeUtf8Bom(bytes) ?? vscode.workspace.decode(bytes, { uri: resource });');
					contents = "import { tryDecodeUtf8Bom } from '../sources/bsl/bslDecoding';\n" + contents;
				}
				if ('CD'.includes(variant) && name === 'workers/workerBslInput.ts') {
					const readImport = /import \{ (?:readFileSync|readFile) \} from 'node:fs(?:\/promises)?';/;
					const readCall = /(?:await )?(?:readFileSync|readFile)\(input\.fsPath\)/;
					contents = replaceOnce(contents, readImport, variant === 'C'
						? "import { readFile } from 'node:fs/promises';"
						: "import { readFileSync } from 'node:fs';");
					contents = replaceOnce(contents, readCall, variant === 'C'
						? 'await readFile(input.fsPath)' : 'readFileSync(input.fsPath)');
				}
				if (mode === 'profile' && name === projectSource + '.ts') {
					contents = replaceOnce(contents, /function collectSourceRoots\([^\n]+\{/, match =>
						match + '\n\tconst task15Start = performance.now();\n\ttry {');
					contents = replaceOnce(contents, /\n}\r?\nexport function sourceRoots/,
						"\n\t} finally { globalThis.__task15Count?.('rootBuilds', task15Start); }\n}\nexport function sourceRoots");
				}
				if (mode === 'profile' && name === 'core/identity.ts') {
					contents = replaceOnce(contents, /function canonicalFileUri\([^\n]+\{/, match =>
						match + "\n\tglobalThis.__task15Count?.('canonicalFileUri');");
				}
				return { contents, loader: 'ts', resolveDir: path.dirname(file) };
			});
		},
	};
}

function replaceOnce(source, pattern, replacement) {
	assert.ok(typeof pattern === 'string' ? source.includes(pattern) : pattern.test(source), String(pattern));
	return source.replace(pattern, replacement);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
