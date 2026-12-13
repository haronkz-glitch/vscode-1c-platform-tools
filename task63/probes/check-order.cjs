// Run next to probe.cjs. This checks propagation and order, not elapsed time.
const assert = require('node:assert/strict');
const {loader} = require('./probe.cjs');

async function check(variant) {
    const cs = loader('sdbl', variant);
    const {targetQuerySemantics} = cs('ruleApi/targetQuerySemantics');
    const {QUERY_SEMANTIC_FACTS: facts} = cs('analysis/sdbl/semanticTypes');
    const analyzer = cs('analysis/sdbl/analyzeQuerySemantics');
    const combine = cs('analysis/sdbl/combineQueryFacts');
    const original = combine.combineQueryFacts;
    const results = [];
    for (const order of [['a','b'], ['b','a']]) {
        const gates = {a:Promise.withResolvers(), b:Promise.withResolvers()};
        const token = {isCancellationRequested:false};
        let calls = 0, reads = 0, merges = 0;
        const run = targetQuerySemantics(token, async () => { reads++; return {schema:undefined}; });
        analyzer.analyzeQuerySemantics = async (id, token, read) => {
            calls++;
            await read(['T',id]);
            await gates[id].promise;
            return {status:'ready', model:{id}, packages:[]};
        };
        combine.combineQueryFacts = entries => {
            merges++;
            assert.deepEqual([...entries.keys()], facts);
            assert.deepEqual([...entries.values()].map(value=>value.model.id), ['a','a','a','a','b']);
            return original(entries);
        };
        const a = run('a', async ()=>'a', new Set(), {facts:facts.slice(0,4)});
        const b = run('b', async ()=>'b', new Set(), {facts:facts.slice(4)});
        const answer = {a,b};
        const first = new Set(), second = new Set(), repeated = new Set();
        const unexpected = async () => assert.fail('redundant analysis');
        const one = run('first', unexpected, first, {facts});
        const two = run('second', unexpected, second, {facts:[...facts].reverse()});
        gates[order[0]].resolve();
        await answer[order[0]];
        assert.deepEqual([first.size,second.size],[0,0]);
        gates[order[1]].resolve();
        await answer[order[1]];
        const result = await one;
        assert.equal(result, await two);
        assert.equal(result, await run('again',unexpected,repeated,{facts}));
        for (const deps of [first,second,repeated]) assert.deepEqual([...deps],order.map(id=>'table:t.'+id));
        assert.deepEqual([calls,reads,merges],[2,2,1]);
        results.push([...first]);
    }
    const {SourceDataError} = cs('core/sourceError');
    combine.combineQueryFacts = original;
    for (const code of ['sourceReadFailed','cancelled','staleSource']) {
        const gate = Promise.withResolvers();
        const error = new SourceDataError(code, 'test');
        const run = targetQuerySemantics({isCancellationRequested:false},async ()=>({schema:undefined}));
        let calls = 0;
        analyzer.analyzeQuerySemantics = async (id, token, read) => {
            calls++;
            await read(['T',id]);
            if (id === 'bad') { await gate.promise; throw error; }
            return {status:'ready',model:{id},packages:[]};
        };
        const failed = assert.rejects(run('bad',async ()=>'bad',new Set(),{facts:facts.slice(0,4)}), e=>e===error);
        const ok = run('ok',async ()=>'ok',new Set(),{facts:facts.slice(4)});
        const deps = new Set();
        const all = () => run('combined',async ()=>'retry',deps,{facts});
        const combined = assert.rejects(all(),e=>e===error);
        await ok;
        gate.resolve();
        await Promise.all([failed,combined]);
        assert.equal(deps.size,0);
        if (code === 'staleSource') {
            await assert.rejects(all(),e=>e===error);
            assert.equal(calls,2);
        } else {
            assert.equal((await all()).status,'ready');
            assert.equal(calls,3);
            assert.deepEqual([...deps].sort(),['table:t.ok','table:t.retry']);
        }
    }
    console.log(variant,results,'errors and retries OK');
}
check('control').then(()=>check('ordered')).catch(error=>{console.error(error);process.exitCode=1;});
