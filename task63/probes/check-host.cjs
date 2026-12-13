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
set('test/codeStyle/helpers', "import * as vscode from 'vscode';\nexport const token = new vscode.CancellationTokenSource().token;\n" +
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
    console.log(label, ts.version, diagnostics.length, diagnostics.map(d=>d.code));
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

// Exercise the same isolated Host suite for the current implementation and the variant.
async function runHost(label, source) {
    set(hostPath, source);
    set(testPath, read(testPath));
    const stub = { exports: {} };
    const mock = execFileSync('git', ['show', 'e374c306:task58/probes/memory/vscode.cjs'], {encoding:'utf8'});
    new Function('module','require',mock)(stub, require);
    const tests = [];
    const seen = new Map();
    function load(id) {
        if (id.startsWith('node:')) return require(id);
        if (id === 'vscode') return stub.exports;
        if (seen.has(id)) return seen.get(id);
        const file = path.resolve('src', id + '.ts');
        assert.ok(files.has(file), id);
        const code = ts.transpileModule(files.get(file), {compilerOptions: {
            module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022
        }}).outputText;
        const exports = {};
        seen.set(id, exports);
        new Function('exports', 'require', 'suite', 'test', code)(exports,
            name => load(name.startsWith('.') ? path.posix.join(path.posix.dirname(id),name) : name),
            (_, body) => body(), (name, run) => tests.push({name,run}));
        return exports;
    }
    load(testPath);
    assert.equal(tests.length, 6);
    for (const test of tests) await test.run();
    console.log(label, tests.length, 'Host cases passed');
}
runHost('base', original).then(()=>runHost('named', candidate)).catch(error=>{
    console.error(error);
    process.exitCode=1;
});
