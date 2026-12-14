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

function compile(content, imports = {}, mark = () => {}) {
    const code = ts.transpileModule(content, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const exports = {};
    new Function('exports', 'require', 'mark', code)(exports, name => imports[name], mark);
    return exports;
}

const original = source('analysis/bsl/analyzeBsl');
const imports = {
    './tokenize': compile(source('analysis/bsl/tokenize')),
    '../../core/freezeSnapshot': compile(source('core/freezeSnapshot')),
};
const reference = compile(original, imports).analyzeBsl;
let instrumented = original;
for (const anchor of ['const lexical =', 'const codeTokens =', 'const bodies =',
    'for (const token of lexical.tokens)', 'return freezeSnapshot({']) {
    assert.equal(instrumented.split(anchor).length, 2, anchor);
    instrumented = instrumented.replace(anchor, 'mark(); ' + anchor);
}
const times = [];
const measured = compile(instrumented, imports, () => times.push(performance.now())).analyzeBsl;
const cancellation = { isCancellationRequested: false };
const results = { revision, node: process.version, typescript: ts.version, platform: process.platform,
    cpu: require('node:os').cpus()[0].model, cases: [] };
for (const [procedures, statements] of [[30, 10], [300, 50]]) {
    const text = Array.from({ length: procedures }, (_, i) =>
        'Процедура Пример' + i + '()\n' + '    Сумма = 1; // строка\n'.repeat(statements)
        + 'КонецПроцедуры').join('\n');
    const input = { text, uri: 'file:///example.bsl', version: '1' };
    const baseline = reference(input, cancellation);
    assert.equal(baseline.status, 'ready');
    assert.deepStrictEqual(measured(input, cancellation), baseline);
    const rows = [];
    for (let round = -6; round < 20; round++) {
        times.length = 0;
        const start = performance.now();
        const result = measured(input, cancellation);
        const end = performance.now();
        assert.equal(result.status, 'ready');
        assert.equal(times.length, 5);
        const [lines, lexical, filtered, parsed, frozen] = times;
        if (round >= 0) {
            rows.push({ split: lines - start, tokenize: lexical - lines, filter: filtered - lexical,
                parseBodies: parsed - filtered, freezeTokens: frozen - parsed, snapshot: end - frozen, total: end - start });
        }
    }
    const median = {};
    for (const key of Object.keys(rows[0])) {
        const sorted = rows.map(row => row[key]).sort((a, b) => a - b);
        median[key] = (sorted[9] + sorted[10]) / 2;
    }
    results.cases.push({ procedures, statements, tokens: baseline.model.tokens.length, median, rows });
}
console.log(JSON.stringify(results, null, 2));
