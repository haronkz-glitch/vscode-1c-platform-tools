// Run from repository root: node --expose-gc path/to/speed.cjs [--smoke]
// Adapted from Tasks/task58/probes/bench.cjs. Only load production code inside Code Style.
const assert = require('node:assert/strict'), path = require('node:path'), os = require('node:os');
const { pathToFileURL, fileURLToPath } = require('node:url');
const { execFileSync } = require('node:child_process');
const ts = require('node:module').createRequire(path.resolve('package.json'))('typescript');
const versions = ['52b0645', '4be81200', '53672447'];
const smoke = process.argv.includes('--smoke'), runs = smoke ? 1 : 12, warmup = smoke ? 0 : 3;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const codeStyle = 'src/features/codeStyle/';
const compiled = new Map();
function loader(version, mocks) {
  const modules = new Map();
  function load(id) {
    if (Object.hasOwn(mocks,id)) return mocks[id];
    if (id.startsWith('node:')) return require(id);
    assert.ok(id.startsWith(codeStyle), id);
    if (modules.has(id)) return modules.get(id);
    const source = git('show', version + ':' + id + '.ts');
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

function prepare(version) {
  const after = version === versions[2];
  let paths = 0;
  const mocks = {
    vscode: { workspace: { textDocuments: [] }, CancellationTokenSource, Disposable: { from() {} } },
    'src/shared/workspaceProjects': { onDidChangeProjects() {} },
    'src/shared/objectPaths': {},
    'src/shared/logger': { logger: { warn(m) { throw Error(m); } } },
    'src/shared/projectLayout': { sameOrUnder: (file,root) => file.startsWith(root + path.sep), directoryKey: p => p.toLowerCase() },
    'src/features/metadata/objectBelonging': {},
    'src/features/metadata/queryObjectKinds': { queryTableObjectKind: () => 'Document' },
    [codeStyle+'sources/project/projectSource']: { filePath: uri => { paths++; return fileURLToPath(uri); } },
  };
  const cs = loader(version,mocks);
  let issues = 0;
  const keys = Array.from({length:8}, (_,i) => 'attributes["field' + i + '"].type');
  const cases = new Map();
  const items = Array.from({length:128},(_,i) => {
    const owner = { presentationTarget: { uri: 'file:///a' + i + '.xml', targetKey: 'a'+i, sourceKey:'src' } };
    const pair = { ...owner.presentationTarget, ruleId:'test', status:'completed', checkedPropertyKeys:keys, sourceVersion:'1' };
    cases.set(pair.targetKey,{pairStates:[pair],issues:[{...pair,severity:'warning',message:'warn',
      propertyFindings: [{propertyKey:keys[0],message:'warn'}]}]});
    return keys.map((_,j) => ({owner,nodeKind:'attribute',name:'Field'+j}));
  }).flat();
  const service = { getIssues: t => { issues++; return cases.get(t.targetKey); },
    applicableMetadataRules: () => [{ id: 'test' }], onDidChangeRules() {}, onDidChangeIssues() {} };
  mocks[codeStyle+'registerCodeStyleFeature'] = { getCodeStyleService: () => service };
  mocks[codeStyle+'presentation/metadataBadge'] = { MetadataBadgeCache:class {} };
  const tree = new (cs('presentation/metadataPresentation').MetadataTreePresentation)({subscriptions:[]},()=>{});
  function draw(cold, count) {
    if (!cold) for(const item of items) tree.decorate(item);
    issues = 0;
    let decorated = 0;
    const t = performance.now();
    for(let i=0; i<count; i++) {
      if (cold) tree.clearRenderedItems();
      for (const item of items) if (tree.decorate(item).tooltip === 'warn') decorated++;
    }
    const ms = performance.now()-t;
    assert.equal(decorated,128*count);
    assert.equal(issues,cold ? count*128:0);
    return {ms,count,issues,decorated};
  }

  const tokens = [new CancellationTokenSource().token, new CancellationTokenSource().token];
  const hostRead = version === versions[0]
    ? cs('sources/metadata/sharedMetadataRead').shared.bind(null,new Map())
    : cs('cache/hostCache').createHostCache().getOrCompute;
  const host = async (mode, count) => {
    let reads = 0;
    const read = async () => ({ serial: ++reads });
    const reusable = () => true;
    const get = (stamp,i) => hostRead('documentPostingRegisters',stamp,tokens[i],read,reusable);
    const known = await get('hot',0);
    reads = 0;
    let matches = 0;
    const t = performance.now();
    for (let i=0; i<count; i++) {
      if (mode === 'pair') {
        const [a,b] = await Promise.all([get(String(i),0),get(String(i),1)]);
        if (a === b) matches++;
      } else if (mode === 'hit') {
        if (await get('hot',0) === known) matches++;
      } else await get(String(i),0);
    }
    const ms = performance.now()-t;
    assert.equal(reads,mode === 'hit' ? 0 : count);
    assert.equal(matches,mode === 'miss' ? 0 : count);
    return {ms,count,reads,matches};
  };

  const { analyzeBsl } = cs('analysis/bsl/analyzeBsl');
  const { createBranchTracker } = cs('analysis/bsl/branchTracker');
  const text = [
    '# If ExternalConnection Or MobileAppServer Then // комментарий',
    '#Если НЕ (Клиент ИЛИ ExternalConnection) Тогда', '#Область Тест', '#КонецОбласти',
    '#ИначеЕсли Клиент Тогда', '#Else', '#КонецЕсли', '#ElsIf CLIENT Then', '#Иначе', '#EndIf',
    '#If Client Or Server And Not Client Then', '#EndIf',
    '#Если Клиент И Неизвестно Тогда', '#Иначе', '#КонецЕсли',
    '#If Client And ( Then', '#Else', '#EndIf',
  ].join('\n');
  const parse = () => analyzeBsl({ text, uri: 'file:///a.bsl',version:'1' }, tokens[0]).model.codeTokens;
  const flags = {client:[3,12], 'клиент':[3,12], server:[4,11], mobileappserver:[4,11], externalconnection:[8,7]};
  const visit = (list, n) => {
    let checksum = 0;
    for (let j=0; j<n; j++) {
      const track = j ? createBranchTracker(3,s=>flags[s] && [1,2]) : createBranchTracker(15,s=>flags[s]);
      for (const d of list) checksum += track(d);
    }
    return checksum;
  };
  function bsl(n,count) {
    // Count text accesses on a separate instrumented input. Keep plain frozen tokens in timed loops.
    let lexed = 0;
    const sample = parse().map(d => Object.freeze({...d, get text() { lexed++; return d.text; }}));
    const expected = visit(sample,n);
    assert.equal(lexed,18 * (after ? 1 : n));
    const inputs = Array.from({length:count},parse);
    let checksum = 0;
    const t = performance.now();
    for (const input of inputs) checksum += visit(input,n);
    const ms = performance.now()-t;
    assert.equal(checksum,expected * count);
    return {ms,count,lexedPerSample:lexed,checksum};
  }
  const { targetQuerySemantics } = cs('ruleApi/targetQuerySemantics');
  const { freezeSnapshot } = cs('core/freezeSnapshot');
  const loc = (a,b) => ({range:{start:{line:0,character:a},end:{line:0,character:b}}});
  const syntax = size => freezeSnapshot({status:'ready', model:{uri:'file:///a.bsl', sourceVersion:'1', skippedPackages:[],
    packages:[{...loc(0,56), instructions:[{...loc(0,56),kind:'select',unions:[],additionalClauses:[],first:{
      ...loc(0,56),allowed:false,distinct:false,additionalClauses:[],
      fields:[{...loc(7,8),expression:{...loc(7,8),kind:'literal',literalKind:'number',lexeme:'1'}}],
      sources:['A','B'].slice(0,size).map((text,i) => {
        const k = 14+i*21;
        return {...loc(k,k+19), kind:'table',alias:{text,...loc(k+18,k+19)},name:{kind:'name',...loc(k,k+16),
          segments:[{text:'Документ',...loc(k,k+8)},{text:'Поставка',...loc(k+9,k+16)}]}};
      })
    }}]}]}});
  const single = syntax(1), join = syntax(2);
  const fields = Array.from({length:200},(_,i) => ({name:'Field'+i,kind:'attribute'}));
  let indexes = 0;
  Object.defineProperty(fields,Symbol.iterator,{value() { indexes++; return Array.prototype[Symbol.iterator].call(this); }});
  const schema = freezeSnapshot({name:'Документ.Поставка',object:'Документ.Поставка',objectKind:'Document',
    kind:'main',complete:true,parameters:[],fields});
  const options = { facts:['nameProblems','selects'] };
  async function sdbl(mode,count) {
    let reads = 0, analyses = 0, matches = 0;
    const source = async () => { reads++; return {schema}; };
    const make = () => targetQuerySemantics(tokens[0],source);
    const model = mode === 'single' ? single : join;
    const get = async () => { analyses++; return model; };
    let deps = 0;
    const facts = async (run,id) => {
      const keys = new Set();
      const value = await run(id,get,keys,options);
      deps += keys.size;
      return value;
    };
    const hot = make(), known = await facts(hot,'a');
    const scope = known.packages[0].scopes[0];
    assert.equal(scope.sources.length, mode==='single' ? 1 : 2);
    assert.equal(known.packages[0].selects.length,1);
    assert.deepEqual(known.packages[0].nameProblems,[]);
    if(mode !== 'single') assert.notEqual(scope.sources[0].id,scope.sources[1].id);
    reads = analyses = deps = indexes = 0;
    const t = performance.now();
    for(let i=0; i<count; i++) {
      const value = await facts(mode === 'hit' ? hot : make(),'b');
      if(value === known) matches++;
    }
    const ms = performance.now()-t;
    assert.equal(deps,count);
    assert.equal(analyses,mode === 'hit' ? 0 : count);
    assert.equal(reads,analyses);
    assert.equal(matches,count-analyses);
    assert.equal(indexes,analyses * (after || mode === 'single' ? 1 : 2));
    return {ms,count,reads,analyses,matches,deps,indexes};
  }

  const reader = cs('actions/issuesOperations').createIssueReader();
  function page(repeated,count) {
    const root = path.resolve(path.parse(process.cwd()).root,'project');
    const position = file => ({uri:pathToFileURL(path.join(root,file+'.bsl')).href,...loc(0,1)});
    const props = {area:'bsl',category:'style',severity:'warning'};
    const snapshot = {project:{key:'p',root,excludedRoots:[]},settings:{projectKey:'p',rules:{r:{...props,enabled:true}}},
      checkMode:'all',revision:'1',sourceKeys:['src'],rules:[{id:'r',title:'rule',description:'demo'}],targets:new Map(),
      issues:[0,1].map(i=>({id:'x'+i,ruleId:'r',projectKey:'p',sourceKey:'src',sourceKind:'bsl',targetKey:'a',
        ...props,message:'test',location:position('A'),relatedLocations: repeated ?
          [position('A'),position('B')] : [position('C'+i),position('D'+i)]}))};
    const context = {projectKey:'p',readIssueSnapshot: async () => ({status:'ready',snapshot})};
    const request = {action:'listIssues',limit:2,filters:{},detail:'full'};
    return async () => {
      paths = 0;
      let result, items = 0;
      const t = performance.now();
      for(let i=0; i<count; i++) {
        result = await reader(context,request);
        items += result.data.items?.length ?? 0;
      }
      const ms = performance.now()-t;
      assert.ok(result.success,JSON.stringify(result.error));
      assert.equal(items,2*count);
      assert.equal(paths,(after && repeated ? 2 : 5)*count);
      assert.deepEqual(result.data.items.map(item => item.relatedLocations.map(l => l.file)),
        repeated ? [['A.bsl','B.bsl'],['A.bsl','B.bsl']] : [['C0.bsl','D0.bsl'],['C1.bsl','D1.bsl']]);
      return {ms,count,paths,items};
    };
  }
  const n = count => smoke ? 2 : count;
  return {
    treeMiss:()=>draw(true,n(24)), treeHit:()=>draw(false,n(48)),
    hostMiss:()=>host('miss',n(5000)), hostPair:()=>host('pair',n(4000)), hostHit:()=>host('hit',n(60000)),
    bslOne:()=>bsl(1,n(650)), bslTwo:()=>bsl(2,n(650)),
    sdblSingle:()=>sdbl('single',n(250)), sdblJoin:()=>sdbl('join',n(250)), sdblHit:()=>sdbl('hit',n(25000)),
    pageUnique:page(false,n(800)), pageRepeated:page(true,n(800))
  };
}
const median = x => {
  const s = [...x].sort((a,b)=>a-b);
  return (s[Math.floor((s.length-1)/2)] + s[Math.floor(s.length/2)])/2;
};
async function main() {
  const env = {node:process.version,ts:ts.version,os:os.platform(),release:os.release(),cpu:os.cpus()[0].model,
    versions:versions.map(v=>git('rev-parse',v).trim()),runs,warmup};
  const jobs = versions.map(prepare), rows = [];
  const orders = [[0,1,2],[2,1,0],[1,2,0],[0,2,1],[2,0,1],[1,0,2]];
  for(let r=-warmup;r<runs;r++) {
    for(const test of Object.keys(jobs[0])) {
      global.gc();
      for(const i of orders[(r+6)%6]) {
        const {ms,count,...stats} = await jobs[i][test]();
        if (r >= 0) rows.push({test,r,v:versions[i],us:ms*1000/count,count,...stats});
      }
    }
    console.error('round',r);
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
      const delta = index => dist(s.map((x,r)=>(x/samples[index][r]-1)*100));
      summary.push({test,v:versions[i],us,mad,vsStart:delta(0),vs59:delta(1)});
    }
  }
  console.error('completed',rows.length,'samples');
  console.log(JSON.stringify({env,summary,rows}));
}
main().catch(err=>{console.error(err);process.exitCode=1});
