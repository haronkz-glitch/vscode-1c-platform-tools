// node --expose-gc memory.cjs [unique count]. Retained JS heap; never includes filesystem caches.
const assert = require('node:assert/strict');
const {build,create,entry}=require('./store.cjs');
const Store = build('B');
assert.ok(global.gc);
const n = Number(process.argv[2] || 2500);
const collect=()=>{ for (let j=0;j<3;j++) global.gc(); return process.memoryUsage().heapUsed; };
function measure(shared) {
    const store=create(Store);
    for (let i=0;i<n;i++) {
        const e=entry(store,shared?0:i,1,['file:///p/configuration.xml'],0);
        if (shared) e.ticket.target.targetKey+='|'+i;
        store.applyEntry(e,new Map());
    }
    const keys=store.expectedVersions.size;
    const samples=[];
    for(let j=0;j<4;j++) {
        const before=collect();
        store.expectedVersions.clear();
        const after=collect();
        for(const pair of store.pairs.values()) store.countVersions(pair,1);
        assert.equal(store.expectedVersions.size,keys);
        if (j) samples.push({before,after,diff:before-after});
    }
    store.dispose();
    return {pairs:n,keys,shared,samples};
}
console.log(JSON.stringify({node:process.version,groups:[measure(false),measure(true)]},null,2));
