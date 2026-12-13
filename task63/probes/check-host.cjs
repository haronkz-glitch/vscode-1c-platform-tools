// From the repository root with the project's TypeScript and type declarations installed.
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ts = require(require.resolve('typescript', { paths: [process.cwd()] }));
const rev = '53672447';
const read = file => execFileSync('git', ['show', rev + ':src/' + file + '.ts'], { encoding: 'utf8' });
const hostPath = 'features/codeStyle/cache/hostCache';
const testPath = 'test/codeStyle/hostCache.test';
const helpers = read('test/codeStyle/helpers');
const files = new Map();
function set(id, text) { files.set(path.resolve('src', id + '.ts'), text); }
for (const file of ['features/codeStyle/core/sourceError', 'features/codeStyle/cache/internal', testPath]) set(file, read(file));
set('test/codeStyle/helpers', "import type * as vscode from 'vscode';\nexport declare const token: vscode.CancellationToken;\n" +
    helpers.slice(helpers.indexOf('export function deferred'), helpers.indexOf('export async function environment')));
const original = read(hostPath);
function check(label, code) {
    set(hostPath, code);
    const opt = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, strict: true, skipLibCheck: true,
        types: ['node', 'mocha', 'vscode'], noEmit: true };
    const host = ts.createCompilerHost(opt);
    const fallback = host.readFile;
    host.readFile = file => files.get(path.resolve(file)) ?? fallback(file);
    const program = ts.createProgram([...files.keys()], opt, host);
    const diagnostics = ts.getPreEmitDiagnostics(program);
    console.log(label, ts.version, diagnostics.length, diagnostics.map(d=>[d.code,ts.flattenDiagnosticMessageText(d.messageText, ' ')]));
    return diagnostics;
}
const assert = require('node:assert/strict');
const candidate = original
    .replace('readonly getOrCompute = (...args: [...Args<K, T>, reusable: (value: T) => boolean]) =>',
        'readonly getOrCompute: (...args: [...Args<K, T>, reusable: (value: T) => boolean]) => Promise<T> =\n\t\t(key, stamp, token, read, reusable) =>')
    .replace('shared(this.#entries, ...args);', 'shared(this.#entries, key, stamp, token, read, reusable);')
    .replace('(...args) => shared(cache, ...args)', '(key, stamp, token, read) => shared(cache, key, stamp, token, read)');
assert.ok(candidate.includes('shared(this.#entries, key, stamp, token, read, reusable)'));
assert.ok(candidate.includes('shared(cache, key, stamp, token, read)'));
assert.equal(check('base', original).length, 0);
assert.equal(check('named', candidate).length, 0);
set(testPath, read(testPath).replace(/^.*@ts-expect-error.*$/gm,''));
const errors = check('named without expected-error comments',candidate);
assert.equal(errors.length,4);
assert.ok(errors.every(d => d.code === 2322 && path.resolve(d.file.fileName) === path.resolve('src', testPath + '.ts')));
