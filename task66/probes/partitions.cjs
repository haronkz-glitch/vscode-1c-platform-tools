// node partitions.cjs from extension checkout. C is knowingly unsafe. D checks key order and replays ordering.
const assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks');
const {build,create,entry,regression,read,compile}=require('./store.cjs');
const text=read('core/issueStore');
function changeSource() {
    const input=text.replace(/\r\n/g,'\n');
    const point='const issues = copyIssues(entry.issues);';
    const inserted=`
    if (!changed && previous && status === 'completed' && !unchecked?.length && !previous.uncheckedIssues &&
        previous.ticket.target.uri === ticket.target.uri && ordered(previous.issues,entry.issues)) {
        const partitions=this.issueIndex.byPair.get(key);
        if (partitions) {
            this.issueIndex.update(partitions,false,buckets);
            this.issueIndex.update(partitions,true,buckets);
        }
        for(const uri of previous.uris.indexed) {
            const keys=this.byUri.get(uri);
            keys.delete(key); if (!keys.size) this.byUri.delete(uri); keys.add(key); this.byUri.set(uri,keys);
        }
        this.pairs.set(key,{...previous,ticket:storedTicket,lastSequence:ticket.sequence,error:entry.error});
        this.removedAt.delete(key);
        return presentationUris(previous);
    }
    `;
    const transformed=input.replace(/if \(status !== 'cancelled'\) \{\s*const changed = pairChanged\(/,
        "let changed = true; if (status !== 'cancelled') { changed = pairChanged(")
        .replace(point,inserted+point);
    assert.ok(transformed.includes(inserted));
    return compile(`function ordered(a,b) {
        if(!a || typeof a!=='object' || a===b) return true;
        if(Array.isArray(a)) { for(let i=0; i<a.length; i++) if(!ordered(a[i],b[i])) return false; return true; }
        const keys=Object.keys(a), next=Object.keys(b);
        for (let i=0;i<keys.length;i++) if(keys[i]!==next[i] || !ordered(a[keys[i]],b[keys[i]])) return false;
        return true;
    }\n`+transformed).IssueStore;
}
const variants={A:build('A'), C:build('C'), D:changeSource()};
async function order(Store,rearrange) {
    const store=create(Store);
    store.setRuleRevisions('p',{s:'1'});
    const uri='file:///p/1.bsl';
    const events=[];
    store.onDidChange(event=>events.push(event));
    const make = (rule,seq) => {
        const e=entry(store,1,seq,[],1);
        e.ticket.ruleId=rule;
        e.issues[0].ruleId=rule;
        e.issues[0].id+=rule;
        return e;
    };
    await store.commitTarget([make('r',1),make('s',1)]);
    const state=()=>store.getIssueTreeSummary('severity').groups.find(g=>g.key==='warning').rules.map(rule=>rule.ruleId);
    const before=state();
    const old=store.issueIndex.byPair.get(JSON.stringify(['p','r',uri]));
    const e=make('r',2);
    if(rearrange) e.issues[0].location.range.start={character:0,line:0};
    await store.commitTarget([e]);
    const after=state();
    const reused=old===store.issueIndex.byPair.get(JSON.stringify(['p','r',uri]));
    const keys=Object.keys(store.getIssues({ruleId:'r'})[0].location.range.start);
    const byUri=[...store.byUri.get(uri)].map(k=>JSON.parse(k)[1]);
    const affected=store.invalidateUri(uri).map(p=>p.ruleId);
    return {before,after,byUri,affected,keys,events,reused};
}
async function sample(Store) {
    const store=create(Store);
    const n=32, count=40;
    const rows=Array.from({length:n},(_,i)=>entry(store,i,1,[],count));
    for(const e of rows) await store.commitTarget([e]);
    const start=performance.now();
    for(const row of rows) await store.commitTarget([{...row,ticket:{...row.ticket,sequence:2,runId:'run-2'}}]);
    const ms=performance.now()-start;
    assert.equal(store.getIssueTreeSummary('severity').total,n*count);
    return ms;
}
(async()=>{
    assert.deepStrictEqual(await regression(variants.A), await regression(variants.D));
    const cases=[];
    for(const rearrange of [false,true]) {
        const result={};
        for(const [id,Store] of Object.entries(variants)) result[id]=await order(Store,rearrange);
        const {reused,...base}=result.A;
        const {reused:reuseD,...actual}=result.D;
        assert.deepStrictEqual(actual,base);
        assert.equal(reuseD,!rearrange);
        assert.notDeepStrictEqual(result.A.after,result.C.after);
        assert.notDeepStrictEqual(result.A.affected,result.C.affected);
        for(const v of Object.values(result)) v.events=v.events.map(e=>e.ruleIds);
        cases.push({rearrange,...result});
    }
    const samples={A:[],C:[],D:[]};
    for(const id of 'ACDDCA') await sample(variants[id]);
    for(const id of 'ACDDCAACDDCA') samples[id].push(await sample(variants[id]));
    console.log(JSON.stringify({node:process.version,cases,samples}));
})().catch(e=>{console.error(e);process.exitCode=1;});
