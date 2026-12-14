// Run with node edge.cjs from the extension checkout. No filesystem I/O other than reading Git.
const assert=require('node:assert/strict');
const {build,create,entry,regression}=require('./store.cjs');
const uri='file:///p/root.xml';
async function edges(Store) {
    const store=create(Store), events=[], states=[];
    store.onDidChange(e=>events.push(e));
    function verify() {
        if (!store.expectedVersions) return;
        const all=new Map();
        for (const pair of store.pairs.values()) {
            if (pair.stale) continue;
            const {ticket}=pair;
            const records=[...(ticket.sourceVersion?[{uri:ticket.target.uri,version:ticket.sourceVersion}]:[]),...ticket.dependencies];
            for (const {uri,version} of records) {
                const k=uri.toLowerCase();
                if (!all.has(k)) all.set(k,new Map());
                const m=all.get(k);
                m.set(version,(m.get(version) ?? 0)+1);
            }
        }
        assert.deepStrictEqual(store.expectedVersions,all);
    }
    async function run(e) {
        const result=await store.commitTarget([e]);
        verify();
        states.push({result,pairs:store.getPairStates(),issues:store.getIssues({status:'all'}),revision:store.resultRevision('p')});
    }
    const a=entry(store,1,1,[],1);
    a.issues[0].relatedLocations=[{...a.issues[0].location,uri}];
    await run(a);
    assert.equal(store.tracksUri(uri),true);
    if (store.expectedVersions) assert.equal(store.expectedVersions.has(uri),false);
    await run(entry(store,2,2,[uri],1));
    const other=entry(store,3,8,[uri.toUpperCase()],1);
    other.ticket.dependencies[0].version='v2';
    store.applyEntry(other,new Map());
    verify();
    await run(entry(store,4,3,[uri],1));
    assert.equal(store.getPairStates({targetKey:other.ticket.target.targetKey})[0].stale,false);
    await run(entry(store,5,9,[uri],1));
    assert.equal(store.getPairStates({targetKey:other.ticket.target.targetKey})[0].stale,true);
    const err=entry(store,2,10,[uri]);
    err.status='error';
    await run(err);
    assert.equal(store.getPairStates({targetKey:err.ticket.target.targetKey})[0].stale,false);
    await run({...entry(store,2,11,[uri]),status:'skipped'});
    await run({...entry(store,2,12,[uri]),status:'skipped'});
    store.invalidateUri(uri);verify();
    store.invalidateUri(uri);verify();
    store.removeProject('p');verify();
    store.dispose();verify();
    return {states,events};
}
async function keyOrder(Store) {
    const store=create(Store);
    const first=entry(store,1,1,[],1),second=entry(store,1,2,[],1);
    second.issues[0].location.range.start={character:0,line:0};
    for (const batch of [first,second]) await store.commitTarget([batch]);
    return Object.keys(store.getIssues()[0].location.range.start);
}
(async()=>{
    const A=build('A'), B=build('B'), C=build('C');
    assert.deepStrictEqual(await regression(B),await regression(A));
    assert.deepStrictEqual(await edges(B),await edges(A));
    const order={A:await keyOrder(A),B:await keyOrder(B),C:await keyOrder(C)};
    assert.deepStrictEqual(order.A,order.B);
    assert.notDeepStrictEqual(order.A,order.C);
    console.log(JSON.stringify({checks:'passed',keyOrder:order}));
})().catch(e=>{console.error(e);process.exitCode=1;});
