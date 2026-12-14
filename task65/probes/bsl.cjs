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


const tokenizer = source('analysis/bsl/tokenize');
const analyzer = source('analysis/bsl/analyzeBsl');
function build(mode) {
    let lex = tokenizer;
    let analyze = analyzer;
    if (mode === 'emit') {
        lex = lex.replace('tokens.push(keyword ?', 'const token: BslToken = keyword ?')
            .replace(' : { kind, text, range });', ' : { kind, text, range };\n' +
                'Object.freeze(range.start); Object.freeze(range.end); Object.freeze(range); tokens.push(Object.freeze(token));');
        analyze = analyze.replace(/for \(const token of lexical.tokens\) \{[^}]+\}/, '');
        assert.ok(!analyze.includes('Object.freeze(token)') && lex.includes('tokens.push(Object.freeze(token))'));
    }
    if (mode === 'lists' || mode === 'after') {
        lex = lex.replace('const tokens:', 'const codeTokens: BslToken[] = [];\nconst tokens:')
            .replace('previousText = text;', 'codeTokens.push(tokens[tokens.length - 1]); previousText = text;')
            .replace('{ tokens, nonBlankPrefix }', '{ tokens, nonBlankPrefix, codeTokens }');
        analyze = analyze.replace("lexical.tokens.filter(token => token.kind !== 'comment')", 'lexical.codeTokens');
        assert.ok(analyze.includes('Object.freeze(lexical.codeTokens)'));
        if (mode === 'after') {
            analyze = analyze.replace('Object.freeze(lexical.codeTokens)', 'lexical.codeTokens')
                .replace('Object.freeze(lexical.tokens);', 'Object.freeze(lexical.tokens); Object.freeze(codeTokens);')
                .replace('const body = stack.at(-1);', "if (!token.keyword && token.kind !== 'preprocessor') { continue; } const body = stack.at(-1);");
        }
    }
    if (mode === 'match') {
        lex = lex.replace('end: number) {\n\t\tconst text = lines[line].slice(start, end);',
            'end: number, text = lines[line].slice(start, end)) {')
            .replace('match.index, lexeme.lastIndex);', 'match.index, lexeme.lastIndex, text);');
        assert.ok(lex.includes('text = lines[line].slice(start, end))'));
    }
    if (mode === 'checkout') {
        const read = file => require('node:fs').readFileSync(root + 'analysis/bsl/' + file + '.ts', 'utf8');
        lex = read('tokenize');
        analyze = read('analyzeBsl');
    }
    return compile(analyze, {
        './tokenize': compile(lex),
        '../../core/freezeSnapshot': compile(source('core/freezeSnapshot')),
    }).analyzeBsl;
}
const candidate = process.argv[2] || 'checkout';
assert.ok(['lists', 'match', 'emit', 'after', 'checkout'].includes(candidate));
const order = process.argv.includes('--reverse') ? [candidate, 'base'] : ['base', candidate];
const functions = order.map(build);
const [a, b] = order[0] === 'base' ? functions : functions.reverse();
const token = { isCancellationRequested: false };
const median = values => {
    const sorted = [...values].sort((x, y) => x - y);
    return (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
};
for (const [size, count, line] of [[30, 10, 'Сумма = 1; // строка'], [300, 50, 'Сумма = 1; // строка'],
    [100, 20, 'Если Значение > 1 Тогда Объект.Имя = "😃"; КонецЕсли;']]) {
    const text = Array.from({ length: size }, (_, i) =>
        'Процедура Пример' + i + '()\n' + ('    ' + line + '\n').repeat(count) + 'КонецПроцедуры').join('\n');
    const input = { text, uri: 'file:///example.bsl', version: '1' };
    const control = a(input, token);
    assert.equal(control.status, 'ready');
    assert.deepStrictEqual(b(input, token), control);
    const iterations = size === 30 ? 50 : 4;
    for (let i = 0; i < 10 * iterations; i++) {
            a(input, token);
            b(input, token);
    }
    const rows = [];
    function run(fn) {
        const start = performance.now();
        for (let i = 0; i < iterations; i++) {
            assert.equal(fn(input, token).model.tokens.length, control.model.tokens.length);
        }
        const elapsed = (performance.now() - start) / iterations;
        return elapsed;
    }
    for (let i = -12; i < 20; i++) {
        const backwards = Boolean(i % 2) !== process.argv.includes('--reverse');
        const pair = backwards ? [run(b), run(a)].reverse() : [run(a), run(b)];
        if (i >= 0) { rows.push(pair); }
    }
    console.log(JSON.stringify({ candidate, node: process.version, tokens: control.model.tokens.length,
        baseline: median(rows.map(row => row[0])), variant: median(rows.map(row => row[1])),
        percent: median(rows.map(([x, y]) => 100 * (y / x - 1))), wins: rows.filter(([x, y]) => y < x).length, rows }));
}
