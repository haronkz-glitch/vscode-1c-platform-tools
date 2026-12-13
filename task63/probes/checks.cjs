// Run from the repository root: node --expose-gc checks.cjs
const assert = require('node:assert/strict');
const {createHook} = require('node:async_hooks');
const {setImmediate:tick} = require('node:timers/promises');
const {loader,bslFixture,sdblFixture} = require('./probe.cjs');

async function query(v,size) {
  // Instrument counts separately from timings. WeakRefs are only used by the harness.
  const cs = loader('sdbl',v,src=>src.replaceAll('const reads = new Set<string>();','const reads = new globalThis.CountedSet();'));
  const {token,syntax,schema,facts,targetQuerySemantics} = sdblFixture(cs);
  const cache = cs('cache/cache'), create = cache.createCache;
  const refs = [];
  cache.createCache = compute => {
    const instance = create(compute);
    refs.push(new WeakRef(instance));
    return instance;
  };
  const scans=[];
  globalThis.CountedSet = class extends Set {
    index=scans.push(0)-1;
    [Symbol.iterator]() { scans[this.index]++; return super[Symbol.iterator](); }
  };
  const model = syntax(size);
  let analyses=0,reads=0;
  const get=async()=>{analyses++;return model;};
  const run=targetQuerySemantics(token,async(_,req)=>{
    assert.equal(req.kind,'readQueryTable');
    reads++;
    return {schema:schema(req.name.join('.'))};
  });
  const expected = Array.from({length:size},(_,i)=>'table:документ.поставка'+i).reverse();
  const read=async (id,group)=>{
    const keys=new Set();
    const result=await run(id,get,keys,{facts:group});
    assert.deepEqual([...keys],expected);
    assert.equal(result.status,'ready');
    return result;
  };
  await read('a',facts.slice(0,4));
  await read('b',facts.slice(4));
  assert.deepEqual(scans,[1,1]);
  scans.fill(0);
  refs.length=0;
  let promises=0;
  const hook=createHook({init(_id,type){if(type==='PROMISE') promises++;}});
  hook.enable();
  const result=await read('c',facts);
  hook.disable();
  assert.deepEqual(scans,[v==='control'?4:1,1,1]);
  const compositionScans=[...scans];
  assert.equal(refs.length,v==='control'?0:1);
  await tick();
  global.gc();
  await tick();
  global.gc();
  const remaining=refs.filter(r=>r.deref()).length;
  assert.equal(remaining,0);
  // Keep the target alive through both collections, hit the same Analysis from a different reader.
  assert.equal(await read('d',facts.slice().reverse()),result);
  assert.deepEqual(scans,[v==='control'?4:1,1,2]);
  assert.equal(analyses,2);
  assert.equal(reads,size);
  cache.createCache=create;
  delete globalThis.CountedSet;
  return {result,stats:{v,size,analyses,reads,compositionScans,promises,temporaryCaches:refs.length,remaining}};
}
function branches(v) {
  const cs=loader('bsl',v,src=>src.replace('function lexDirective(', 'export function lexDirective('));
  const {lexDirective}=cs('analysis/bsl/branchTracker');
  const {parse,createBranchTracker,flags}=bslFixture(cs,'normal');
  const corpus=['','//','# If client//Then','#// If Client Then','# Если Клиент Тогда // текст',
    '#если Ёж ИЛИ ΓράμμαаＢ_ءح۹9ֶΔЖієKя𐐀 Тогда//',' #If / / Server Then \n','//\n#If Client Then',
    '#if İ Then//ж','/','///','#If '+'ёa'.repeat(4096)+' Then'];
  const lexed=corpus.map(text=>lexDirective({text}));
  const trace=[];
  const track=all=>createBranchTracker(all,s=>{
    trace.push([all,s]);
    return all===15 ? flags[s] : flags[s] && [1,2];
  });
  let accesses=0;
  const run=()=>{
    const left=track(15),right=track(3);
    const sample=parse().map(d=>Object.freeze({...d,get text(){accesses++;return d.text;}}));
    return sample.map(d=>[left(d),right(d)]);
  };
  const results=run();
  assert.equal(accesses,18);
  assert.deepEqual(run(),results);
  assert.equal(accesses,36);
  const mutable={kind:'preprocessor',text:'#If Client Then'};
  const tracker=track(15);
  assert.equal(tracker(mutable),3);
  mutable.text='#Else';
  assert.equal(tracker(mutable),12);
  return {lexed,trace,results,accesses};
}
async function main() {
  const control=branches('control');
  assert.deepEqual(branches('index'),control);
  const sdbl=[];
  for (const size of [1,32,64]) {
    const a=await query('control',size);
    const b=await query('ordered',size);
    assert.deepEqual(b.result,a.result);
    sdbl.push(a.stats,b.stats);
  }
  console.log(JSON.stringify({node:process.version,bsl:{lexCases:control.lexed.length,trace:control.trace,results:control.results,textAccesses:control.accesses},sdbl}));
}
main().catch(err=>{console.error(err);process.exitCode=1});
