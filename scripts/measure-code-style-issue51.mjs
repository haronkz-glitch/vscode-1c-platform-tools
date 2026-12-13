import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';

const style = 'src/features/codeStyle/';
const probes = [
	['analysis/bsl/analyzeBsl.ts', 'bslParses', /export function analyzeBsl\([^\n]+\{\n/u],
	['analysis/sdbl/analyzeQueries.ts', 'sdblParses', /(?=const tree = parser\.parse\()/u],
	['analysis/metadata/resolveTypes.ts', 'typeResolutions', /export async function resolveValueType\([\s\S]*?\)\s*:\s*Promise<[^>]+>\s*\{\n/u],
	['analysis/sdbl/values/queryFieldPath.ts', 'transitions', /async function transition\([^\n]+\{\n/u],
	['analysis/sdbl/analyzeQuerySemantics.ts', 'semantics', /: Promise<QuerySemanticAnalysisResult> \{\n/u],
	['analysis/sdbl/resolution/resolveQuerySelect.ts', 'selects', /: Promise<ResolvedSelect> \{\n/u],
	['ruleApi/metadataApi.ts', 'visited', /(?=for \(const child of Object\.values\(item\)\))/u],
	['core/sourceVersion.ts', 'versions', /export async function persistedVersion\([^\n]+\{\n/u],
	['execution/targetSources.ts', 'requests', /async request\(req: SourceRequest,[^\n]*\n[^\n]*\{\n/u],
	['sources/metadata/composition/metadataConsumers.ts', 'indexes', /composition\.relations\.getOrCompute\('documentPostingRegisters',[^\n]+\{\n/u],
	['cache/hostCache.ts', 'cacheReads', /(?=const entry = getOrCreate\()/u],
	['cache/hostCache.ts', 'cacheMisses', /(?=const source = new vscode\.CancellationTokenSource\(\);)/u],
];
const count = `import { getEnvironmentData, isMainThread } from 'node:worker_threads';
import { channel } from 'node:diagnostics_channel';
let issue51Counters;
function issue51Count(name: string) {
	if (name === 'versions') { channel('issue51-version').publish(undefined); }
	const config = getEnvironmentData('issue51-benchmark') as { buffer: SharedArrayBuffer; indices: Record<string, number> };
	issue51Counters ??= new Int32Array(config.buffer);
	Atomics.add(issue51Counters, config.indices[name] * 2 + Number(!isMainThread), 1);
}
`;
const common = {
	bundle: true,
	platform: 'node',
	format: 'cjs',
	target: 'node20',
	sourcemap: true,
	mainFields: ['main', 'module'],
	alias: { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' },
	plugins: [{
		name: 'issue51-probes',
		setup(builder) {
			builder.onLoad({ filter: /\.ts$/ }, async args => {
				const relative = path.relative(process.cwd(), args.path).split(path.sep).join('/');
				const matches = probes.filter(([file]) => relative === style + file);
				if (!matches.length) { return; }
				let source = (await readFile(args.path, 'utf8')).replaceAll('\r\n', '\n');
				for (const [, name, pattern] of matches) {
					if (source.match(new RegExp(pattern, 'gu'))?.length !== 1) {
						throw new Error('Ожидалось одно совпадение для счётчика ' + name + ' в ' + relative);
					}
					source = source.replace(pattern, '$&issue51Count(' + JSON.stringify(name) + ');\n');
				}
				return { contents: count + source, loader: 'ts' };
			});
		},
	}],
};

await build({ ...common, entryPoints: [style + 'workers/workerEntry.ts'],
	outfile: 'out/codeStyle/issue51-worker.js' });
await build({ ...common, entryPoints: ['src/test/codeStyle/issue51Benchmark.test.ts'],
	outfile: 'out/test/codeStyle/issue51Benchmark.test.js', external: ['vscode'] });
