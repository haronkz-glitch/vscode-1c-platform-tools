// Run from the extension checkout, with this script in the Tasks checkout.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const path = require('node:path');
const ts = createRequire(path.resolve('package.json'))('typescript');

const revision = '00d049a5';
const root = 'src/features/codeStyle/';
function source(file) {
    return execFileSync('git', ['show', revision + ':' + root + file + '.ts'], { encoding: 'utf8' });
}

function compile(content, imports = {}) {
    const code = ts.transpileModule(content, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const exports = {};
    new Function('exports', 'require', code)(exports, name => imports[name]);
    return exports;
}



const identity = compile(source('core/stableIdentity'), { 'node:crypto': require('node:crypto') });
const complete = compile(source('execution/completeIssue'));
const original = source('execution/normalizeIssues');
const prefix = `
    const shared = validated.length > 1 ? require('node:crypto').createHash('sha256')
        .update(JSON.stringify([target.projectKey, target.sourceKey, target.targetKey]).slice(0, -1) + ',') : undefined;
`;
const modified = original.replace('const duplicates =', prefix + 'const duplicates =')
    .replace('issue.id = stableIssueId(', 'issue.id = shared ? shared.copy().update(JSON.stringify([rule.id, anchor, String(occurrence)]).slice(1)).digest("hex").slice(0, 24) : stableIssueId(');
assert.ok(modified.includes('shared.copy()'));
function build(code) {
    return compile(code, { '../core/stableIdentity': identity, './completeIssue': complete,
        'node:crypto': require('node:crypto') }).normalizeIssues;
}
const a = build(original);
function checkout() {
    const read = file => require('node:fs').readFileSync(root + file + '.ts', 'utf8');
    const current = compile(read('core/stableIdentity'), { 'node:crypto': require('node:crypto') });
    return compile(read('execution/normalizeIssues'), {
        '../core/stableIdentity': current,
        './completeIssue': compile(read('execution/completeIssue')),
        'node:crypto': require('node:crypto'),
    }).normalizeIssues;
}
const b = process.argv[2] === 'checkout' ? checkout() : build(modified);
const target = { projectKey: 'п'.repeat(37), sourceKey: 'с'.repeat(115), targetKey: 'т'.repeat(219), sourceKind: 'bsl' };
const uri = 'file:///' + 'x'.repeat(392);
const median = numbers => [...numbers].sort((x,y) => x-y)[7];
for (const length of [1, 2, 10, 100, 10000]) {
    const raw = Array.from({ length }, (_, i) => ({
        message: 'Замечание 😃', anchor: i % 5 ? 'если:"\
' + i % 100 : undefined,
        location: { uri, range: { start: { line: i, character: 0 }, end: { line: i, character: 1 } } },
    }));
    const args = [raw, { id: 'example' }, target, {}, '1', value => value, new Set(), 'compact'];
    assert.deepStrictEqual(a(...args), b(...args));
    let reads = 0;
    args[1] = { get id() { return 'id-' + ++reads; } };
    const expected = a(...args);
    reads = 0;
    assert.deepStrictEqual(b(...args), expected);
    assert.equal(reads, length * 2);
    args[1] = { id: 'example' };
    const count = Math.ceil(3000 / length);
    function run(fn) {
        const start = performance.now();
        for (let i = 0; i < count; i++) { fn(...args); }
        return (performance.now() - start) / count;
    }
    const rows = [];
    for (let i = -4; i < 16; i++) {
        const pair = i % 2 ? [run(b), run(a)].reverse() : [run(a), run(b)];
        if (i >= 0) { rows.push(pair); }
    }
    console.log(JSON.stringify({ length, node: process.version, baseline: median(rows.map(row => row[0])),
        variant: median(rows.map(row => row[1])), wins: rows.filter(([x, y]) => y < x).length, rows }));
}
