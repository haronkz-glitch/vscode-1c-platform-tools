// Run in an extension checkout with npm dependencies. Only Git blobs are compiled.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createRequire} = require('node:module');
const ts = createRequire(require('node:path').resolve('package.json'))('typescript');
const {isDeepStrictEqual} = require('node:util');
const {performance} = require('node:perf_hooks');
const revision = 'a92f34cc';
const root = 'src/features/codeStyle/';
const read = file => execFileSync('git', ['show', revision + ':' + root + file + '.ts'], { encoding: 'utf8' });
const stats = {};
const versions = new Map();
const imports = {
    'node:util': require('node:util'),
    'vscode': {Uri:{parse:fsPath=>({fsPath})}, EventEmitter: class {
        listeners = [];
        event = fn => this.listeners.push(fn);
        fire(data) { for (const fn of this.listeners) fn(data); }
        dispose() { this.listeners.length = 0; }
    }},
    './identity': {canonicalFileUri: uri => uri.toLowerCase(), compareText: (a,b) => a < b ? -1 : a > b ? 1 : 0},
    './sourceVersion': {
        assertSavedCanonical() {},
        async persistedVersion(uri) {
            stats.files++;
            if (versions.get(uri) === false) throw Error('io');
            return versions.has(uri) ? versions.get(uri) : 'v1';
        }
    },
    '../sources/project/projectSource': {async ensureOwnedUri(_, uri) {
        if (versions.get(uri) === null) throw Object.assign(Error('missing'), {code:'ENOENT'});
        return versions.get(uri) ?? 'v1';
    }},
    './gitCoverage': {isGitError: () => false}
};
function compile(content) {
    const code = ts.transpileModule(content, {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
    const exports = {};
    new Function('exports','require','stats',code)(exports, name => imports[name] ?? {}, stats);
    return exports;
}
imports['../contracts/diagnostics'] = compile(read('contracts/diagnostics'));
for (const file of ['sourceScope','resultCoverage','issueIndex','bslBatch','scanSummary']) imports['./'+file] = compile(read('core/'+file));
const source = read('core/issueStore');
function build(which) {
    let code = which.includes('B') ? require('./versions.cjs')(source) : source;
    if (which.includes('C')) code = require('./reuse.cjs')(code);
    if (process.env.COUNT) code = code
        .replace('for (const id of this.byUri.get(file) ?? []) {', '$& stats.visits++;')
        .replace('const expected = ticketVersionForUri(pair, file);', 'stats.checks++; $&')
        .replace('dep => uris.keys.get(dep.uri) === uri', 'dep => (++stats.find, uris.keys.get(dep.uri) === uri)')
        .replace('const issues = copyIssues(entry.issues);','stats.copies += entry.issues.length; $&')
        .replace('this.replacePair(key, buckets, previous, next);','stats.replacements++; $&');
    return compile(code).IssueStore;
}
function create(Store) {
    const store = new Store();
    store.setRuleRevisions('p', {r:'1'});
    return store;
}
const file = i => 'file:///p/'+i;
const shared = file('configuration.xml');
function entry(store, i, sequence, dependencies=[], count=0, kind='bsl') {
    const uri = file(i + (kind==='bsl' ? '.bsl' : '.xml'));
    const target = { sourceKey:'s', projectKey:'p', targetKey:uri, uri, sourceKind:kind };
    const ticket = store.ticket({runId:'run-'+sequence, sequence, project:{key:'p'}, projectKey:'p', ruleId:'r', ruleDefinitionRevision:1,
        area:'bsl', category:'style', severity:'warning', target, settingsRevision:'1', sourceVersion:'v1',
        dependencies:dependencies.map(uri => ({uri, generation:store.fileGeneration(uri),version:versions.has(uri) ? versions.get(uri) : 'v1'})),
        cancellation:{isCancellationRequested:false}});
    const issues = Array.from({length:count}, (_, j) => ({message:'message'+j, anchor:String(j), fix:undefined, profileId:undefined,
        profileLabel:undefined, propertyFindings:undefined, propertyDifferences:undefined, relatedLocations:undefined, id:uri+'#'+j,
        ruleId:'r', area:'bsl', category:'style', severity:'warning', ...target, sourceVersion:'v1',
        location:{uri, range:{start:{line:j,character:0},end:{line:j,character:3}}}}));
    return {status:'completed',ticket,issues};
}
function reset() { Object.assign(stats,{events:0, buckets:0, files:0, visits:0, checks:0, find:0,copies:0,replacements:0}); }
async function sample(Store, {size,common,seed=0,issues=0}) {
    const store = create(Store);
    store.onDidChange(e => {stats.events++;stats.buckets+=e.issueBuckets.length;});
    const deps = Array.from({length:common}, (_, j) => j ? file('common'+j+'.xml') : shared);
    const result = [];
    for (const sequence of [1,2]) {
        const rows = Array.from({length:size}, (_,i) => [entry(store, i, sequence, deps,issues)]);
        reset();
        const before = store.resultRevision('p');
        const start = performance.now();
        for (const batch of rows) {
            const [result] = await store.commitTarget(batch);
            if (!result.applied) throw Error('not applied');
        }
        const ms = performance.now()-start;
        if (sequence===2) assert.equal(store.resultRevision('p'),before);
        assert.equal(store.getIssueTreeSummary('severity').total,issues*size);
        result.push({ms, ...stats});
        // Metadata arrive at the end of the first BSL pass. Deliberately outside timers.
        if (sequence===1) for (let i=0; i<seed; i++) {
            const e=entry(store,'m'+i,1,[shared],0,'metadata');
            assert.equal(await store.commit(e.ticket,[]),true);
        }
    }
    store.dispose();
    return result;
}
async function regression(Store) {
    const store=create(Store);
    const events=[], changes=[], results=[];
    store.onDidChange(e=>events.push(e));
    store.onDidChangeBeforeCommit(e=>changes.push(e));
    let seq=0;
    async function run(i, dependencies=[], edit=()=>{}) {
        const e=entry(store,i,++seq,dependencies,2);
        edit(e);
        results.push({committed:await store.commitTarget([e]),states:store.getPairStates(),issues:store.getIssues({status:'all'}),summary:store.getIssueTreeSummary('severity')});
    }
    await run(1,[shared]); await run(1,[shared]); await run(2,[shared]);
    await run(3,[shared],e=>{ e.ticket.cancellation.isCancellationRequested=true; });
    await run(1,[shared],e=>{ e.ticket.sequence=1; });
    await run(1,[shared],e=>{ e.issues[0].message='same id'; });
    await run(1,[shared],e=>{ e.issues.pop(); e.unchecked=[{code:'x',reason:'x',propertyKeys:['1']}]; });
    await run(1,[shared],e=>{ e.issues.pop(); e.unchecked=[{code:'x',reason:'x',propertyKeys:['1']}]; });
    await run(1,[shared],e=>{ e.status='skipped'; e.issues=[]; });
    await run(1,[shared],e=>{ e.status='skipped'; e.issues=[]; });
    await run(1,[shared]); await run(2,[shared],e=>{ e.status='error'; e.issues=[]; });
    versions.set(shared,'v2'); await run(3,[shared]);
    versions.set(shared,null); await run(4,[shared]); await run(5,[shared]);
    versions.set(shared,'v3'); await run(6,[shared]);
    await run(7,[shared],e=>{versions.set(shared,false);});
    versions.clear(); await run(8,[shared]); store.invalidateUri(shared); await run(9,[shared]);
    store.removeRule('r',false);
    if (store.expectedVersions) assert.equal(store.expectedVersions.size,0);
    store.dispose();
    return {events,changes,results};
}
module.exports={build,entry,create,regression,imports,stats,reset,read,compile};
if (require.main===module) (async()=>{
    const order=process.argv[2] || 'ABBA';
    const cases = process.env.DENSE ? [{size:400, common:0,issues:80},{size:400,common:0,issues:0}] :
        [{size:600,common:0},{size:600,common:1},{size:600,common:1,seed:2400},{size:600,common:4}];
    const classes={A:build('A')};
    const baseline=await regression(classes.A);
    for (const k of new Set(order)) {
        classes[k] ??= build(k);
        assert.deepStrictEqual(await regression(classes[k]),baseline);
        for (let n=0;n<2;n++) await sample(classes[k],{size:120,common:2,issues:8});
    }
    const rows=[];
    for (const c of cases) for (const k of order) rows.push({...c,variant:k,passes:await sample(classes[k],c)});
    console.log(JSON.stringify({revision,node:process.version,typescript:ts.version,order,count:!!process.env.COUNT,rows},null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
