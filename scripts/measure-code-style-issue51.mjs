import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';

const style = 'src/features/codeStyle/';
const probes = [
	['analysis/bsl/analyzeBsl.ts', 'bslParses', /export function analyzeBsl\([^\n]+\{\n/u],
	['analysis/sdbl/analyzeQueries.ts', 'sdblParses', /(?=const tree = parser\.parse\()/u],
	['analysis/metadata/resolveTypes.ts', 'typeResolutions', /export async function resolveValueType\([\s\S]*?\)\s*:\s*Promise<[^>]+>\s*\{\n/u],
	['analysis/sdbl/queryFieldPath.ts', 'transitions', /async function transition\([^\n]+\{\n/u],
];
const count = `import { getEnvironmentData, isMainThread } from 'node:worker_threads';
let issue51Counters;
function issue51Count(name: string) {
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
				const probe = probes.find(([file]) => relative === style + file);
				if (!probe) { return; }
				const [, name, pattern] = probe;
				const source = (await readFile(args.path, 'utf8')).replaceAll('\r\n', '\n');
				if (!pattern.test(source)) { throw new Error('Не найден счётчик ' + name + ' в ' + relative); }
				return { contents: count + source.replace(pattern, '$&issue51Count(' + JSON.stringify(name) + ');\n'), loader: 'ts' };
			});
		},
	}],
};

await build({ ...common, entryPoints: [style + 'workers/workerEntry.ts'],
	outfile: 'out/codeStyle/issue51-worker.js' });
await build({ ...common, entryPoints: ['src/test/codeStyle/issue51Benchmark.test.ts'],
	outfile: 'out/test/codeStyle/issue51Benchmark.test.js', external: ['vscode'] });
