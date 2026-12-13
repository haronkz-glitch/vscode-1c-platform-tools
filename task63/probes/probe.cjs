// Adapted from Tasks:task62/probes/speed.cjs. From repo root: node --expose-gc probe.cjs host|bsl|sdbl [--smoke]
const assert = require('node:assert/strict'), path = require('node:path'), os = require('node:os');
const { execFileSync } = require('node:child_process');
const ts = require('node:module').createRequire(path.resolve('package.json'))('typescript');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const ref = '53672447', codeStyle = 'src/features/codeStyle/';
const smoke = process.argv.includes('--smoke');
const runs = smoke ? 1 : 12, warmup = smoke ? 0 : 3;
const n = x => smoke ? 2 : x;
const compiled = new Map(), sources = new Map();
function replace(src, from, to) {
  assert.equal(src.split(from).length, 2, from);
  return src.replace(from,to);
}

function host(src,v) {
  if (v === 'named' || v === 'noCreate') {
    src = replace(src, 'getOrCompute = (...args: [...Args<K, T>, reusable: (value: T) => boolean]) =>\n\t\tshared(this.#entries, ...args)',
      'getOrCompute: (...args: [...Args<K, T>, reusable: (value: T) => boolean]) => Promise<T> =\n' +
      '\t\t(key, stamp, token, read, reusable) => shared(this.#entries, key, stamp, token, read, reusable)');
    src = replace(src, '(...args) => shared(cache, ...args)', '(key, stamp, token, read) => shared(cache, key, stamp, token, read)');
  }
  // Diagnostic only, violates the shared getOrCreate design.
  if (v === 'noCreate') {
    src = replace(src,'const entry = getOrCreate(cache, key, () => {','let entry = cache.get(key);\n\tif (entry?.stamp !== stamp) {');
    src = replace(src,'return current;\n\t}, cached => cached.stamp === stamp);','cache.set(key, current);\n\t\tentry = current;\n\t}');
  }
  return src;
}
function bsl(src,v) {
  if (v === 'index' || v === 'simple' || v === 'ascii') {
    src = replace(src, "return directive.text.split('//', 1)[0].toLowerCase()",
      "const text = directive.text;\n\tconst comment = text.indexOf('//');\n\treturn (comment < 0 ? text : text.slice(0, comment)).toLowerCase()");
  }
  if (v === 'simple' || v === 'regex') {
    src = replace(src, String.raw`[\p{L}\p{M}\p{N}_]+`, String.raw`(?:[\wа-яё]|[\p{L}\p{M}\p{N}])+`);
  }
  if (v === 'ascii' || v === 'brackets') {
    src = replace(src,'const end = tokens.at(-1);','const end = tokens[tokens.length-1];')
      .replaceAll('operators.at(-1)','operators[operators.length-1]').replaceAll('stack.at(-1)!','stack[stack.length-1]!');
  }
  // Diagnostics only. Both bypass guarantees from #60.
  if (v === 'noCache') src = replace(src,
    "directive.kind === 'preprocessor' && Object.isFrozen(directive)\n\t\t\t? directives.getOrCompute(directive) : lexDirective(directive)", "lexDirective(directive)");
  if (v === 'noGuard') src = replace(src, " && Object.isFrozen(directive)", "");
  return src;
}
function sdbl(src,v) {
  if (v !== 'control') {
    const step = 'const collected = createCache((entry: Analysis) => collect(entry, reads));\n\t\t\t';
    const old = 'const result = Promise.all([...chosen].map(async ([fact, entry]) => [fact, await collect(entry, reads)] as const))\n\t\t\t\t.then(results => combineQueryFacts(new Map(results)));';
    if (v === 'adjacent') {
      return replace(src,old,'const result = Promise.all([...chosen.values()].map((entry,i,entries) =>\n'+
        '\t\t\t\ti && entries[i-1] === entry ? entry.result : collect(entry, reads)))\n'+
        '\t\t\t\t.then(results => combineQueryFacts(new Map([...chosen.keys()].map((fact, i) => [fact, results[i]]))));');
    }
    src = replace(src,'import { createSourceCache }','import { createCache, createSourceCache }');
    src = replace(src,old,step + (v === 'bound' ? old.replace('await collect(entry, reads)','await collected.getOrCompute(entry)') :
      'const result = Promise.all([...chosen.values()].map(collected.getOrCompute))\n' +
      '\t\t\t\t.then(results => combineQueryFacts(new Map([...chosen.keys()].map((fact, i) => [fact, results[i]]))));'));
  }
  return src;
}
class CancellationTokenSource {
  listeners = new Set();
  token = {
    isCancellationRequested: false,
    onCancellationRequested: fn => {
      this.listeners.add(fn);
      return { dispose: () => this.listeners.delete(fn) };
    },
  };
  cancel() {
    this.token.isCancellationRequested = true;
    for (const fn of this.listeners) fn();
  }
  dispose() { this.listeners.clear(); }
}
const edits = {host:['cache/hostCache',host], bsl:['analysis/bsl/branchTracker',bsl], sdbl:['ruleApi/targetQuerySemantics',sdbl]};
function loader(group,variant,hook = s=>s) {
  const mocks = {
    vscode: { CancellationTokenSource },
    'src/features/metadata/queryObjectKinds': { queryTableObjectKind: () => 'Document' },
  };
  const modules = new Map();
  function load(id) {
    if (Object.hasOwn(mocks,id)) return mocks[id];
    if (id.startsWith('node:')) return require(id);
    assert.ok(id.startsWith(codeStyle), id);
    if (modules.has(id)) return modules.get(id);
    if (!sources.has(id)) sources.set(id,git('show',ref+':'+id+'.ts').replaceAll('\r\n','\n'));
    let source = sources.get(id);
    const [file,patch] = edits[group];
    if (id === codeStyle + file) source = hook(patch(source,variant));
    if (!compiled.has(source)) {
      const code = ts.transpileModule(source, { compilerOptions: {
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true
      }}).outputText;
      compiled.set(source,new Function('exports','require',code));
    }
    const ex = {};
    modules.set(id,ex);
    compiled.get(source)(ex,key => load(key.startsWith('.') ? path.posix.join(path.posix.dirname(id),key) : key));
    return ex;
  }
  return id => load(codeStyle + id);
}
function prepareHost(v) {
  const cs = loader('host',v), {createHostCache,createPendingHostCache} = cs('cache/hostCache');
  const tokens = [new CancellationTokenSource(), new CancellationTokenSource()];
  const hostRead = createHostCache().getOrCompute;
  const pendingRead = createPendingHostCache().getOrCompute;
  const measure = async (mode, count) => {
    let reads = 0;
    const read = async () => ({ serial: ++reads });
    const reusable = () => true;
    const get = mode === 'pending'
      ? (stamp,i) => pendingRead('documentPostingRegisters',stamp,tokens[i].token,read)
      : (stamp,i) => hostRead('documentPostingRegisters',stamp,tokens[i].token,read,reusable);
    const known = await get('hot',0);
    reads = 0;
    let matches = 0;
    const t = performance.now();
    for (let i=0; i<count; i++) {
      if (mode === 'pair' || mode === 'pending') {
        const [a,b] = await Promise.all([get(String(i),0),get(String(i),1)]);
        if (a === b) matches++;
      } else if (mode === 'hit') {
        if (await get('hot',0) === known) matches++;
      } else await get(String(i),0);
    }
    const ms = performance.now()-t;
    assert.equal(reads,mode === 'hit' ? 0 : count);
    assert.equal(matches,mode === 'miss' ? 0 : count);
    for (const token of tokens) assert.equal(token.listeners.size,0);
    return {ms,count,reads,matches};
  };
  return {hit:()=>measure('hit',n(120000)),miss:()=>measure('miss',n(9000)),
    pair:()=>measure('pair',n(6000)),pending:()=>measure('pending',n(6000))};
}
const median = x => {
  const s = [...x].sort((a,b)=>a-b);
  return (s[Math.floor((s.length-1)/2)] + s[Math.floor(s.length/2)])/2;
};
const variants = {host:['control','named','noCreate'],bsl:['control','index','noCache','noGuard'],sdbl:['control','bound','ordered','adjacent']};
async function main(group) {
  const pair = process.argv.find(x=>x.startsWith('--pair='))?.slice(7);
  if(pair) assert.ok((group === 'sdbl' ? ['ordered'] : ['index','regex','brackets']).includes(pair),pair);
  const versions = pair ? ['control',pair] : process.argv.includes('--extra') ? ['control','index','simple','ascii'] : variants[group];
  const env = {node:process.version,ts:ts.version,os:os.platform(),release:os.release(),cpu:os.cpus()[0].model,
    ...(process.argv.includes('--balanced') && {balanced:true}), version:git('rev-parse',ref).trim(),group,variants:versions,runs,warmup};
  if (process.argv.includes('--iterator')) {
    // Recreate exactly the instrumentation on a different array in task62's SDBL setup.
    let indexes = 0;
    const fields = Array.from({length:200},(_,i) => ({name:'Field'+i,kind:'attribute'}));
    Object.defineProperty(fields,Symbol.iterator,{value() { indexes++; return Array.prototype[Symbol.iterator].call(this); }});
    env.iterator = true;
  }
  const jobs = versions.map(({host:prepareHost,bsl:prepareBsl,sdbl:prepareSdbl})[group]), rows = [];
  const orders = versions.length===2 ? [[0,1],[1,0]] : versions.length===4 ? [[0,1,3,2],[1,2,0,3],[2,3,1,0],[3,0,2,1]] :
    [[0,1,2],[2,1,0],[1,2,0],[0,2,1],[2,0,1],[1,0,2]];
  for(let r=-warmup;r<runs;r++) {
    for(const test of Object.keys(jobs[0])) {
      global.gc();
      for(const i of orders[(r+2*orders.length)%orders.length]) {
        const {ms,count,...stats} = await jobs[i][test]();
        if (r >= 0) rows.push({test,r,v:versions[i],us:ms*1000/count,count,...stats});
      }
    }
    console.error(group,'round',r);
  }
  const summary = [];
  for(const test of Object.keys(jobs[0])) {
    const samples = versions.map(v=>rows.filter(row=>row.test===test && row.v===v).map(row=>row.us));
    const dist = s => {
      const m = median(s);
      return [+m.toFixed(4),+median(s.map(x=>Math.abs(x-m))).toFixed(4)];
    };
    for(const [i,s] of samples.entries()) {
      const [us,mad] = dist(s);
      const delta = s.map((x,r)=>(x/samples[0][r]-1)*100);
      summary.push({test,v:versions[i],us,mad,vsControl:dist(delta),faster:delta.filter(d=>d<0).length});
    }
  }
  console.log(JSON.stringify({env,summary,rows}));
}

function bslFixture(cs,mode) {
  const token = new CancellationTokenSource().token;
  const { analyzeBsl } = cs('analysis/bsl/analyzeBsl');
  const { createBranchTracker } = cs('analysis/bsl/branchTracker');
  const lines = [
    '# If ExternalConnection Or MobileAppServer Then // комментарий',
    '#Если НЕ (Клиент ИЛИ ExternalConnection) Тогда', '#Область Тест', '#КонецОбласти',
    '#ИначеЕсли Клиент Тогда', '#Else', '#КонецЕсли', '#ElsIf CLIENT Then', '#Иначе', '#EndIf',
    '#If Client Or Server And Not Client Then', '#EndIf',
    '#Если Клиент И Неизвестно Тогда', '#Иначе', '#КонецЕсли',
    '#If Client And ( Then', '#Else', '#EndIf',
  ];
  if (mode === 'unicode' || mode === 'long') {
    const name = mode === 'unicode' ? 'ΓράμμαаＢ_ءح۹9ֶΔЖієKя𐐀' : 'КлиентClient1_ё'.repeat(64);
    for (let i=0; i<lines.length; i++) lines[i] = lines[i].replace(/externalconnection|mobileappserver|client|server|клиент|неизвестно/gi,name);
  }
  const text = lines.map(line => mode === 'comments' ? line+' // ещё комментарий' : mode === 'plain' ? line.split('//')[0] : line).join('\n');
  const parse = () => analyzeBsl({ text, uri: 'file:///a.bsl',version:'1' }, token).model.codeTokens;
  const flags = {client:[3,12], 'клиент':[3,12], server:[4,11], mobileappserver:[4,11], externalconnection:[8,7]};
  const visit = (list, n) => {
    let checksum = 0;
    for (let j=0; j<n; j++) {
      const track = j ? createBranchTracker(3,s=>flags[s] && [1,2]) : createBranchTracker(15,s=>flags[s]);
      for (const d of list) checksum += track(d);
    }
    return checksum;
  };

  return {visit,parse,flags,createBranchTracker};
}
function prepareBsl(v) {
  const cs = loader('bsl',v);
  function measure(mode,k,count) {
    const {visit,parse} = bslFixture(cs,mode);
    let lexed = 0;
    const freeze = d => mode === 'mutable' ? d : Object.freeze(d);
    const sample = parse().map(d => freeze({...d, get text() { lexed++; return d.text; }}));
    const expected = visit(sample,k);
    assert.equal(lexed,18 * (v === 'noCache' || mode === 'mutable' && v !== 'noGuard' ? k : 1));
    const inputs = mode === 'hot' ? Array(count).fill(parse()) : Array.from({length:count},() =>
      mode === 'mutable' ? parse().map(d=>({...d})) : parse());
    if (mode === 'hot') visit(inputs[0],k);
    if (process.argv.includes('--balanced')) global.gc();
    let checksum = 0;
    const t = performance.now();
    for (const input of inputs) checksum += visit(input,k);
    const ms = performance.now()-t;
    assert.equal(checksum,expected * count);
    return {ms,count,lexedPerFreshSample:lexed,checksum};
  }
  if(process.argv.some(x=>x.startsWith('--pair='))) return {
    one:()=>measure('normal',1,n(1300)), two:()=>measure('normal',2,n(1300)), hot:()=>measure('hot',2,n(2500)),
    unicode:()=>measure('unicode',1,n(750)),long:()=>measure('long',1,n(100)), mutable:()=>measure('mutable',2,n(750))
  };
  return {one:()=>measure('normal',1,n(650)),two:()=>measure('normal',2,n(650)),hot:()=>measure('hot',2,n(1500)),
    plain:()=>measure('plain',1,n(650)),comments:()=>measure('comments',1,n(650)),mutable:()=>measure('mutable',2,n(650))};
}

function sdblFixture(cs) {
  const { targetQuerySemantics } = cs('ruleApi/targetQuerySemantics');
  const { freezeSnapshot } = cs('core/freezeSnapshot');
  const loc = (a,b) => ({range:{start:{line:0,character:a},end:{line:0,character:b}}});
  const syntax = size => freezeSnapshot({status:'ready', model:{uri:'file:///a.bsl', sourceVersion:'1', skippedPackages:[],
    packages:[{...loc(0,56), instructions:[{...loc(0,56),kind:'select',unions:[],additionalClauses:[],first:{
      ...loc(0,56),allowed:false,distinct:false,additionalClauses:[],
      fields:[{...loc(7,8),expression:{...loc(7,8),kind:'literal',literalKind:'number',lexeme:'1'}}],
      sources:Array.from({length:size},(_,i) => {
        const text = 'T'+i;
        const k = 14+i*21;
        return {...loc(k,k+19), kind:'table',alias:{text,...loc(k+18,k+19)},name:{kind:'name',...loc(k,k+16),
          segments:[{text:'Документ',...loc(k,k+8)},{text:'Поставка'+i,...loc(k+9,k+16)}]}};
      })
    }}]}]}});

  const token = new CancellationTokenSource().token;
  const {QUERY_SEMANTIC_FACTS:facts} = cs('analysis/sdbl/semanticTypes');
  const schema = name => freezeSnapshot({name,object:name,objectKind:'Document',kind:'main',complete:true,parameters:[],fields:[]});
  return {token,syntax,schema,facts,targetQuerySemantics};
}
function prepareSdbl(v) {
  const cs = loader('sdbl',v);
  const {token,syntax,schema,facts,targetQuerySemantics} = sdblFixture(cs);
  const liveMode = process.argv.includes('--live');
  const models = liveMode ? new Map([1,32,64].map(size=>[size,syntax(size)])) : [1,64].map(syntax);
  const schemas = new Map(Array.from({length:64},(_,i)=>{
    const name = 'Документ.Поставка'+i;
    return [name,schema(name)];
  }));
  function setup(size) {
    let analyses = 0, reads = 0;
    const get = liveMode ? async ()=>{ analyses++; return models.get(size); } :
      async ()=>{ analyses++; return models[size === 1 ? 0 : 1]; };
    const source = async (_,req)=>{reads++; return {schema:schemas.get(req.name.join('.'))};};
    return {get,source,stats:()=>({analyses,reads})};
  }
  async function real(size,count,mode) {
    const {get,source,stats} = setup(size);
    const make = ()=>targetQuerySemantics(token,source);
    const first = {facts:facts.slice(0,4)}, all = {facts};
    const hot = make();
    const known = await hot('warm',get,new Set(),all);
    const t = performance.now();
    let deps=0,matches=0;
    for(let i=0;i<count;i++) {
      const run = mode === 'hit' ? hot : make();
      if(mode === 'missing') await run('a',get,new Set(),first);
      const keys = new Set();
      const value = await run('b',get,keys,all);
      if(value === known) matches++;
      deps += keys.size;
    }
    const ms = performance.now()-t;
    const {analyses,reads}=stats();
    assert.equal(deps,size*count);
    assert.equal(matches,mode==='hit' ? count : 0);
    assert.equal(analyses,1+(mode==='hit'?0:mode==='missing'?count*2:count));
    assert.equal(reads,size*(1+(mode==='hit'?0:count)));
    return {ms,count,deps,matches,analyses:analyses-1,reads:reads-size};
  }
  async function live(size,count) {
    const {get,source,stats} = setup(size);
    const targets = [];
    for(let i=0;i<count;i++) {
      const run = targetQuerySemantics(token,source);
      await run('first',get,new Set(),{facts:facts.slice(0,4)});
      await run('second',get,new Set(),{facts:facts.slice(4)});
      targets.push(run);
    }
    const before=stats();
    assert.deepEqual(before,{analyses:count*2,reads:count*size});
    let deps=0,ready=0;
    const all = {facts};
    global.gc();
    const t=performance.now();
    for(const run of targets) {
      const keys = new Set();
      const value = await run('third',get,keys,all);
      if (value.status==='ready') ready++;
      deps += keys.size;
    }
    const ms=performance.now()-t;
    assert.deepEqual(stats(),before);
    assert.equal(ready,count);
    assert.equal(deps,count*size);
    return {ms,count,deps,reads:0,analyses:0,prep:before};
  }
  if(liveMode) return {
    live1:()=>live(1,n(360)),live32:()=>live(32,n(110)),live64:()=>live(64,n(80))};
  // Time just one composition per fresh target using ready production results.
  // The setup inserts prepared Analysis entries, with synthetic dependency counts, outside the timer.
  const cache = cs('cache/cache'), create = cache.createSourceCache;
  const prepared = new Map();
  async function isolated(parts,size,count) {
    const {get,source,stats} = setup(1);
    const need = parts.reduce((sum,x)=>sum+x,0);
    const every = {facts:facts.slice(0,need)};
    const seeds = [];
    let start=0;
    for(const length of parts) {
      const group = facts.slice(start,start+length);
      start += length;
      const key = group.join(',');
      if (!prepared.has(key)) prepared.set(key,await targetQuerySemantics(token,source)('prep',get,new Set(),{facts:group}));
      const reads = new Set(Array.from({length:size},(_,i)=>'table:документ.поставка'+i));
      seeds.push([key,{facts:group,result:Promise.resolve(prepared.get(key)),reads}]);
    }
    const targets = [];
    let inject;
    const initialStats = stats();
    cache.createSourceCache = ()=>{
      const instance = create();
      if (inject) {
        inject = false;
        for (const [key,entry] of seeds) instance.seedIfAbsent(key,()=>entry);
      }
      return instance;
    };
    for(let i=0;i<count;i++) {
      inject = true;
      targets.push(targetQuerySemantics(token,source));
    }
    cache.createSourceCache = create;
    let deps=0,ready=0;
    const t = performance.now();
    for (const run of targets) {
      const keys = new Set();
      const value = await run('b',get,keys,every);
      if(value.status==='ready') ready++;
      deps += keys.size;
    }
    const ms = performance.now()-t;
    assert.equal(deps,size*count);
    assert.equal(ready,count);
    assert.deepEqual(stats(),initialStats);
    return {ms,count,deps,reads:0,analyses:0};
  }
  return {onePlusOne:()=>isolated([1,1],1,n(1100)), five:()=>isolated([1,1,1,1,1],1,n(1000)),
    small:()=>isolated([4,1],1,n(1100)), medium:()=>isolated([4,1],32,n(850)), large:()=>isolated([4,1],512,n(240)),
    missing1:()=>real(1,n(130),'missing'),missing64:()=>real(64,n(14),'missing'),
    direct:()=>real(1,n(180),'direct'),hit:()=>real(1,n(9000),'hit')};
}

module.exports = {loader,variants,CancellationTokenSource,median,bslFixture,sdblFixture};
if (require.main === module) main(process.argv[2]).catch(err=>{console.error(err);process.exitCode=1});
