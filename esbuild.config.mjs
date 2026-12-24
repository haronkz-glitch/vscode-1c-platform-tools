/**
 * Сборка расширения через esbuild: один бандл с встроенными зависимостями (minimatch, glob)
 * + browser bundle для webview-canvas (Cytoscape + ELK).
 * node_modules не нужен в VSIX.
 */
import * as esbuild from 'esbuild';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const watch = process.argv.includes('--watch');

const require = createRequire(import.meta.url);
const sdblGrammar = path.join(__dirname, 'src', 'features', 'codeStyle', 'analysis', 'sdbl', 'grammar');
const sdblResources = path.join(__dirname, 'out', 'codeStyle', 'sdbl');
const treeSitterWasm = require.resolve('web-tree-sitter/web-tree-sitter.wasm');

fs.mkdirSync(sdblResources, { recursive: true });
fs.copyFileSync(treeSitterWasm, path.join(sdblResources, 'web-tree-sitter.wasm'));
fs.copyFileSync(path.join(path.dirname(treeSitterWasm), 'LICENSE'), path.join(sdblResources, 'web-tree-sitter.LICENSE'));
fs.copyFileSync(path.join(sdblGrammar, 'tree-sitter-sdbl.wasm'), path.join(sdblResources, 'tree-sitter-sdbl.wasm'));
fs.copyFileSync(path.join(sdblGrammar, 'LICENSE'), path.join(sdblResources, 'tree-sitter-sdbl.LICENSE'));

const morphologySource = path.join(__dirname, 'src', 'features', 'codeStyle', 'analysis', 'morphology');
const morphologyResources = path.join(__dirname, 'out', 'codeStyle', 'morphology');
const azRoot = path.dirname(require.resolve('az/package.json'));
fs.mkdirSync(morphologyResources, { recursive: true });
fs.cpSync(path.join(azRoot, 'dicts'), path.join(morphologyResources, 'dicts'), { recursive: true });
for (const notice of ['THIRD_PARTY_NOTICES.md', 'AZ-LICENSE', 'CC-BY-SA-3.0']) {
	fs.copyFileSync(path.join(morphologySource, notice), path.join(morphologyResources, notice));
}


const srcTestDir = path.join(__dirname, 'src', 'test');
const testEntryPoints = fs.existsSync(srcTestDir)
	? fs.readdirSync(srcTestDir, { recursive: true })
		.filter((f) => typeof f === 'string' && (f.endsWith('.test.ts') || f.endsWith('.node.ts')))
		.map((f) => path.join(srcTestDir, f))
	: [];

/**
 * Убирает прошлую сборку тестов.
 *
 * esbuild перезаписывает файлы, но не удаляет: тест, у которого исходника уже
 * нет, продолжал бы запускаться из out и падать на устаревших проверках.
 */
function cleanTestBuild() {
	fs.rmSync(path.join(__dirname, 'out', 'test'), { recursive: true, force: true });
}

const extensionOptions = {
	entryPoints: [path.join(__dirname, 'src', 'extension.ts')],
	bundle: true,
	outfile: path.join(__dirname, 'out', 'extension.js'),
	platform: 'node',
	format: 'cjs',
	target: 'node20',
	external: ['vscode'],
	sourcemap: true,
	// Предпочтение CJS-сборок зависимостей для корректного бандлинга в format: 'cjs'
	mainFields: ['main', 'module'],
	// UMD-сборка jsonc-parser использует динамические require('./impl/…'),
	// которые esbuild не разворачивает — бандлим её ESM-вариант
	alias: { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' },
};

const workerOptions = {
	...extensionOptions,
	entryPoints: [path.join(__dirname, 'src', 'features', 'codeStyle', 'workers', 'workerEntry.ts')],
	outfile: path.join(__dirname, 'out', 'codeStyle', 'worker.js'),
	external: [],
	plugins: [{
		name: 'worker-without-vscode',
		setup(build) {
			build.onResolve({ filter: /^vscode$/ }, () => ({
				errors: [{ text: 'The Code Style worker cannot import the VS Code runtime.' }],
			}));
		},
	}],
};

const dispatcherOptions = {
	...workerOptions,
	entryPoints: [path.join(__dirname, 'src', 'features', 'codeStyle', 'workers', 'dispatcher.ts')],
	outfile: path.join(__dirname, 'out', 'codeStyle', 'dispatcher.js'),
};

const testOptions = {
	entryPoints: testEntryPoints,
	bundle: true,
	outbase: path.join(__dirname, 'src'),
	outdir: path.join(__dirname, 'out'),
	platform: 'node',
	format: 'cjs',
	target: 'node20',
	external: ['vscode'],
	sourcemap: true,
	mainFields: ['main', 'module'],
	alias: { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' },
};

const erCanvasOptions = {
	entryPoints: [path.join(__dirname, 'src', 'webviews', 'metadataErCanvas', 'index.ts')],
	bundle: true,
	outfile: path.join(__dirname, 'out', 'webviews', 'metadataErCanvas', 'index.js'),
	platform: 'browser',
	format: 'iife',
	target: ['es2022', 'chrome120'],
	sourcemap: true,
	logLevel: 'info',
	define: { 'process.env.NODE_ENV': '"production"' },
	loader: { '.js': 'js' },
};

if (watch) {
	const extCtx = await esbuild.context(extensionOptions);
	await extCtx.watch();
	const workerCtx = await esbuild.context(workerOptions);
	await workerCtx.watch();
	await (await esbuild.context(dispatcherOptions)).watch();
	const erCtx = await esbuild.context(erCanvasOptions);
	await erCtx.watch();
	if (testEntryPoints.length > 0) {
		cleanTestBuild();
		const testCtx = await esbuild.context(testOptions);
		await testCtx.watch();
	}
	console.log('watching...');
} else {
	await esbuild.build(extensionOptions);
	await esbuild.build(workerOptions);
	await esbuild.build(dispatcherOptions);
	await esbuild.build(erCanvasOptions);
	if (testEntryPoints.length > 0) {
		cleanTestBuild();
		await esbuild.build(testOptions);
	}
}
