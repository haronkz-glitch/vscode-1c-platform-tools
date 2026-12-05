import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const grammar = fileURLToPath(new URL('../src/features/codeStyle/analysis/sdbl/grammar/', import.meta.url));
const npm = process.env.npm_execpath;
if (!npm) {
	throw new Error('Run the grammar generator with npm run gen:sdbl.');
}
const cli = [npm, 'exec', '--yes', '--package=tree-sitter-cli@0.27.1', '--', 'tree-sitter'];
const work = mkdtempSync(path.join(tmpdir(), 'platform-tools-sdbl-'));

try {
	for (const file of ['grammar.js', 'tree-sitter.json']) {
		copyFileSync(path.join(grammar, file), path.join(work, file));
	}
	const options = { cwd: work, stdio: 'inherit' };
	execFileSync(process.execPath, [...cli, 'generate', '--abi', '15'], options);
	execFileSync(process.execPath, [...cli, 'build', '--wasm', '--output', path.join(grammar, 'tree-sitter-sdbl.wasm')], options);
} finally {
	rmSync(work, { recursive: true, force: true });
}
