// Node-only diagnostic on history fallback and issue equality, intentionally outside VS Code.
const assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks');
const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {create,build,entry,imports}=require('./store.cjs');
const {copyScan}=imports['./scanSummary'];
const store=create(build('A'));
const rows=[];
function sample(fn) {
    const times=[];
    for (let r=0;r<7;r++) {
        const start=performance.now(),result=fn();
        const elapsed=performance.now()-start;
        assert.ok(result); if(r>=2) times.push(elapsed);
    }
    return {times,median:[...times].sort((a,b)=>a-b)[2]};
}
for (const keys of [0,100,1000]) {
    const pairs=Array.from({length:100},(_,i)=>({
        sourceKey:'s',ruleId:'right-delete',targetKey:'target-'+i,issues:0,status:'completed',
        ...(keys && {unchecked:[{code:'role-right-unknown',reason:'Unknown',propertyKeys:Array.from({length:keys},(_,j)=>'catalog.item'+j+':delete')}]})
    }));
    const scan={runId:'scan-1',projectKey:'p',pairs,actualTargets:pairs.map(p=>p.targetKey),errors:[],requested:{mode:'full'},status:keys?'partial':'completed'};
    const copy=copyScan(scan);
    assert.deepStrictEqual(copy,scan);
    if(keys) assert.notEqual(copy.pairs[0].unchecked[0].propertyKeys,pairs[0].unchecked[0].propertyKeys);
    rows.push({keys,bytes:Buffer.byteLength(JSON.stringify(scan)),copyScan:sample(()=>copyScan(scan))});
}
const items=entry(store,1,1,[],2000).issues;
const again=structuredClone(items);
const digest=issues=>createHash('sha256').update(JSON.stringify(issues)).digest('hex');
const saved=digest(items);
const equality={items:items.length,deep:sample(()=>isDeepStrictEqual(items,again)),jsonSha256:sample(()=>digest(again)===saved)};
console.log(JSON.stringify({node:process.version,rows,equality},null,2));
