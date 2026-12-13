// From repository root: node --expose-gc <path-to-this-file> [--smoke]
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const projectRequire = require('node:module').createRequire(path.resolve('package.json'));
const ts = projectRequire('typescript');
const smoke = process.argv.includes('--smoke');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'audit58speed-'));
const versions = ['52b0645', '5328d9e', 'a506db9', '50c9034'];
const runs = smoke ? 1 : 12, warmup = smoke ? 0 : 3;
const git = (args, input) => execFileSync('git', args, { input, maxBuffer: 20 * 1024 * 1024 });
const compilers = new Map();
const codeStyle = 'src/features/codeStyle/';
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
function loader(version, mocks) {
  const names = git(['ls-tree','-r','--name-only',version,'--','src/features/codeStyle','src/features/metadata','src/shared','src/test/codeStyle/queryNameFixture.ts'])
    .toString().split(/\r?\n/).filter(file => file.endsWith('.ts') || file.endsWith('tree-sitter-sdbl.wasm'));
  const raw = git(['cat-file','--batch'], names.map(name => version + ':' + name + '\n').join(''));
  let offset = 0;
  const sources = new Map(), modules = new Map();
  for (const name of names) {
    const eol = raw.indexOf(10, offset);
    const [sha,type,size] = raw.toString('utf8', offset, eol).split(' ');
    assert.equal(type, 'blob', name);
    const bytes = raw.subarray(eol + 1, eol + 1 + Number(size));
    sources.set(name.slice(0, -3), { sha, bytes });
    offset = eol + 2 + Number(size);
    if (name.endsWith('wasm')) {
      const wasm = path.join(base,version,'out/codeStyle/sdbl');
      fs.mkdirSync(wasm,{ recursive:true });
      fs.writeFileSync(path.join(wasm,'tree-sitter-sdbl.wasm'),bytes);
      fs.copyFileSync('node_modules/web-tree-sitter/web-tree-sitter.wasm', path.join(wasm,'web-tree-sitter.wasm'));
    }
  }
  function load(id) {
    if (Object.hasOwn(mocks,id)) return mocks[id];
    if (!id.startsWith('src/')) return projectRequire(id);
    if (modules.has(id)) return modules.get(id);
    const src = sources.get(id);
    assert.ok(src, id);
    if (!compilers.has(src.sha)) {
      const code = ts.transpileModule(src.bytes.toString(), { compilerOptions: {
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true
      }}).outputText;
      compilers.set(src.sha, new Function('exports','require','__dirname',code));
    }
    const ex = {};
    modules.set(id,ex);
    const dir = path.posix.dirname(id);
    compilers.get(src.sha)(ex,key => load(key.startsWith('.') ? path.posix.join(dir,key) : key),path.join(base,version,'out',dir));
    return ex;
  }
  return load;
}
const fixtureDir = path.join(base,'cf');
fs.mkdirSync(path.join(fixtureDir,'Catalogs'),{recursive:true});
for(const file of ['Configuration.xml','Catalogs/Номенклатура.xml']) {
  fs.writeFileSync(path.join(fixtureDir,file),git(['show','52b0645:src/test/fixtures/codeStyle/task35-platform/cf/' + file]));
}
const parsedUri = uri => ({ scheme: 'file', fsPath: fileURLToPath(uri), toString: () => uri });
async function prepare(version) {
  const mocks = {
    vscode: { workspace: { textDocuments: [] }, CancellationTokenSource, Disposable: { from() {} },
      Uri: { file: f => parsedUri(pathToFileURL(f).href), parse: parsedUri } },
    'src/shared/workspaceProjects': { onDidChangeProjects() {} },
    'src/shared/logger': { logger: { scope: () => ({}), warn(m) { throw Error(m); } } },
    'src/features/metadata/objectBelonging': {},
    'src/features/metadata/isAdopted': {},
    'src/features/metadata/mdSparrowBootstrap': { ensureMdSparrowRuntime: async () => ({jarPath:'mock.jar', releaseTag:'1'}) },
    'src/features/metadata/mdSparrowSchemaVersion': {},
    'src/features/metadata/mdSparrowParams': {},
  };
  const load = loader(version,mocks), cs = id => load(codeStyle + id);
  const f = load('src/test/codeStyle/queryNameFixture');
  const { analyzeBsl } = cs('analysis/bsl/analyzeBsl');
  const { analyzeQueries } = cs('analysis/sdbl/analyzeQueries');
  const { targetQuerySemantics } = cs('ruleApi/targetQuerySemantics');
  const query = f.queryModule('ВЫБРАТЬ Н.Код, Н.Поставщик, К.Наименование ПОМЕСТИТЬ ВТ ИЗ ' +
    f.pairedSources + ' ГДЕ Н.Код = &Код;\nВЫБРАТЬ ВТ.Код, ВТ.НетПоля ИЗ ВТ');
  const parse = () => analyzeQueries(analyzeBsl({ uri:f.uri,version:'1',text:query },f.token),f.token);
  const parsed = await parse();
  assert.equal(parsed.model.packages.length,1);
  assert.deepEqual(parsed.model.skippedPackages,[]);
  let analyses, tables;
  const semantics = cs('analysis/sdbl/analyzeQuerySemantics'), analyze = semantics.analyzeQuerySemantics;
  semantics.analyzeQuerySemantics = (...args) => { analyses++; return analyze(...args); };
  const make = () => targetQuerySemantics(f.token, async (id,req) => {
    assert.equal(req.kind, 'readQueryTable');
    tables++;
    return { schema: await f.readSchema(req.name) };
  });
  const options = { facts:['nameProblems','selects'] };
  const readFacts = async (run,syntax,id) => {
    const deps = new Set();
    const value = await run(id,syntax,deps,options);
    if (value.packages[0].nameProblems[0]?.kind !== 'not-found' || deps.size !== 2 ||
       value.packages[0].selects.length !== 2) throw Error('unexpected facts ' + JSON.stringify([value.packages[0].nameProblems, value.packages[0].selects.length, [...deps]]));
    return value;
  };
  const hot = make(), syntax = async () => parsed;
  const known = await readFacts(hot,syntax,'baseline');
  const q = async (mode, count) => {
    tables = analyses = 0;
    let matched = 0;
    const t = performance.now();
    for (let i = 0; i < count; i++) {
      if (mode === 'pipeline') {
        const value = await parse(), run = make(), read = async () => value;
        const first = await readFacts(run,read,'a');
        for (const id of ['b','c','d']) if (await readFacts(run,read,id) === first) matched++;
      } else {
        const result = await readFacts(mode === 'cold' ? make() : hot,syntax,'rule');
        if (result === known) matched++;
      }
    }
    const ms = performance.now()-t;
    assert.equal(matched, count * (mode === 'pipeline' ? 3 : mode === 'cold' ? 0 : 1));
    assert.equal(analyses, mode === 'hit' ? 0 : count);
    assert.equal(tables, 2 * analyses);
    return {ms,count,analyses,tables,matched};
  };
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
  const root = { key:'cf',root:fixtureDir,entry:path.join(fixtureDir,'Configuration.xml'), format:'designer', kind:'configuration' };
  const owner = { name:'Номенклатура',sourceKey:'cf',targetKey:'catalog', metadata: {
    objectFile:path.join(fixtureDir,'Catalogs','Номенклатура.xml'),schemaVersion:'V2_17'} };
  const project = {key:'p',root:fixtureDir}, target = {projectKey:'p'};
  const catalog = {ru:'Справочник',en:'Catalog'}, address = [catalog.ru,owner.name];
  const dto = cs('sources/metadata/queries/queryMetadataDto');
  dto.readQueryMetadataNames = async () => ({objects:new Map([[catalog.ru.toLowerCase(),catalog]])});
  const mdCache = load('src/features/metadata/mdSparrowCache');
  mocks[codeStyle+'sources/project/sourceOwnership'] = { bslSource: () => root };
  mocks[codeStyle+'sources/metadata/metadataInventory'] = {};
  mocks[codeStyle+'sources/metadata/queries/queryMetadataComposition'] = {};
  mocks[codeStyle+'sources/metadata/composition/metadataEffectiveProperties'] = {};
  const metadata = {consumers:{queryObjects:async () => ({complete:true,roots:[root],dependencies:[],
    item:{target:owner,object:{...owner,kind:catalog.en,displayName:f.items,fullName:'Catalog.Номенклатура'}}})}};
  const output = JSON.stringify({object:f.items,kind:catalog.en,tables:[{kind:'main',name:f.items,params:[],
    fields:Array.from({length:200},(_,i)=>({name:'Field'+i,kind:'attribute',type:{types:['xs:string']}}))}]});
  let reads, versionsRead, fileCache, started, release;
  mocks['src/features/metadata/mdSparrowParams'].runMdSparrowParamsRead = async () => {
    reads++;
    if(started) { started.resolve(); await release.promise; }
    return {exitCode:0,stdout:output};
  };
  const cached = mdCache.cachedByFiles;
  mdCache.cachedByFiles = (...args) => { fileCache++; return cached(...args); };
  const {persistedVersion} = cs('core/sourceVersion');
  const source = new (cs('sources/metadata/queries/queryMetadataSource').QueryMetadataSource)({},metadata);
  const read = t => source.read(project,target,address, uri => { versionsRead++; return persistedVersion(uri); }, t);
  const tok = new CancellationTokenSource().token;
  function verify(table) {
    if (table?.complete !== true || table.name !== f.items || table.fields.length !== 200 || table.fields[199].name !== 'Field199') throw Error('bad schema');
  }
  verify(await read(tok));
  const md = async (mode,count) => {
    const hit = mode === 'hit', pair = mode === 'pair' || mode === 'cancel';
    let joined;
    const lookup = source.pending.get;
    if(pair) source.pending.get = function (key) {
      const result = lookup.call(this,key);
      if (result) joined.resolve();
      return result;
    };
    reads = versionsRead = fileCache = 0;
    const t = performance.now();
    for(let i=0;i<count;i++) {
      if (!hit) mdCache.forgetCachedReads();
      if(!pair) verify(await read(tok));
      else {
        joined = Promise.withResolvers();
        started = Promise.withResolvers();
        release = Promise.withResolvers();
        const c = new CancellationTokenSource();
        const first = read(c.token).catch(e => e);
        await started.promise;
        const second = read(tok);
        await joined.promise;
        if(mode === 'cancel') c.cancel();
        release.resolve();
        const [a,b] = await Promise.all([first,second]);
        verify(b);
        if(mode === 'cancel') assert.equal(a.code,'cancelled');
        else verify(a);
        c.dispose();
        started = undefined;
      }
    }
    const ms = performance.now()-t;
    if (pair) delete source.pending.get;
    assert.equal(reads, hit ? 0 : count*(mode === 'cancel' && version !== '50c9034' ? 2 : 1));
    assert.equal(versionsRead,count*(pair?4:2));
    assert.equal(fileCache,hit ? count : reads);
    return {ms,count,reads,versionsRead,fileCache};
  };
  const n = x => smoke ? 1 : x;
  return {
    treeCold: () => draw(true,n(42)), treeHit: () => draw(false,n(42)),
    pipeline: () => q('pipeline',n(80)), semanticCold: () => q('cold',n(200)), semanticHit: () => q('hit',n(40000)),
    schemaCold: () => md('cold',n(40)), schemaHit: () => md('hit',n(40)),
    schemaPair: () => md('pair',n(32)), schemaCancel: () => md('cancel',n(32)),
  };
}
const median = values => {
  const a = values.slice().sort((x,y)=>x-y);
  return (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2;
};
async function main() {
  const rows = [], jobs = new Map();
  const env = {base,node:process.version,ts:ts.version,win:os.release(),cpu:os.cpus()[0].model,warmup,runs,
    versions:versions.map(v=>git(['rev-parse',v]).toString().trim())};
  console.log(env);
  for(const v of versions) jobs.set(v,await prepare(v));
  const tests = Object.keys(jobs.get(versions[0]));
  const orders = [[0,1,3,2],[1,2,0,3],[2,3,1,0],[3,0,2,1]];
  for(let r=-warmup; r<runs;r++) {
    for (const test of tests) {
      global.gc?.();
      for (const i of orders[(r+4)%4]) {
        const version = versions[i];
        const result = await jobs.get(version)[test]();
        if(r>=0) rows.push({r,test,version,...result,us:result.ms*1000/result.count});
      }
    }
    console.log('round',r,new Date().toISOString());
    fs.writeFileSync(path.join(base,'raw.json'),JSON.stringify({env,rows},null,2));
  }
  const summary = [];
  for(const test of tests) {
    const samples = v => rows.filter(row=>row.test===test && row.version===v).map(row=>row.us);
    const baseline = samples(versions[0]);
    for(const v of versions) {
      const s = samples(v), mid = median(s);
      const pair = s.map((value,i)=>(value/baseline[i]-1)*100);
      const paired = median(pair);
      const fmt = n=> +n.toFixed(3);
      summary.push({test,v,median:fmt(mid),mad:fmt(median(s.map(x=>Math.abs(x-mid)))),
        min:fmt(Math.min(...s)),max:fmt(Math.max(...s)),diffPct:fmt(paired),
        madPct:fmt(median(pair.map(x=>Math.abs(x-paired))))});
    }
  }
  console.table(summary);
  fs.writeFileSync(path.join(base,'summary.json'),JSON.stringify(summary,null,2));
}
const watchdog = setTimeout(()=>{throw new Error('timeout');},smoke?30000:300000);
main().then(()=>clearTimeout(watchdog),e=>{console.error(e);process.exitCode=1;clearTimeout(watchdog);});
