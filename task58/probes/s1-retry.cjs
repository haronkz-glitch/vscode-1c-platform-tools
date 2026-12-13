// Run from main worktree with local typescript installed. No checked-out files are changed.
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const ts = require(require.resolve('typescript', {paths:[process.cwd()]}));
const rev = process.argv[2] ?? '50c9034';
const modules = {};
function load(file) {
  const src = cp.execFileSync('git', ['show', rev + ':src/features/codeStyle/' + file + '.ts'], {encoding:'utf8'});
  const js = ts.transpileModule(src, {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const out = {};
  const resolve = k => k.startsWith('node:') ? require(k) : modules[k.split('/').pop()] || {};
  new Function('exports','require',js)(out,resolve);
  return modules[file.split('/').pop()] = out;
}
class CTS {
  constructor() {
    this.handlers = new Set();
    this.token = {isCancellationRequested:false,onCancellationRequested:f=>{
      this.handlers.add(f);
      return {dispose:()=>this.handlers.delete(f)};
    }};
  }
  cancel() {
    this.token.isCancellationRequested = true;
    for (const h of this.handlers) h();
  }
  dispose() { this.handlers.clear(); }
}
function gate() {
  let resolve;
  const promise = new Promise(r=>resolve=r);
  return {promise,resolve};
}
modules.vscode = {CancellationTokenSource:CTS};
modules.sourceVersion = {...load('core/sourceError'),persistedVersion:async()=>'v1'};
const path=require('node:path');
const source = {key:'s', root:process.cwd(), entry:path.resolve('Configuration.xml'),kind:'configuration',format:'designer'};
modules.projectSource = {
  fileUri:x=>x, filePath:x=>x, sameFile:(a,b)=>a===b,
  prepareProjectSources:()=>({
    roots:[source], trustedRoots:async()=>({}), sourceForFile:()=>source, sourceByEntry:()=>source,
    resolve:file=>({source,file,key:file,ensureSafeFile:async()=>{}})
  })
};
modules.metadataTreeScope = {treeRoutes:()=>[{roots:[source]}], treeScope:async()=>({projectRoot:source.root})};
modules.metadataTreeService = {MetadataTreeChangedError:class extends Error {}};
modules.identity = {stableHashParts:()=> 'h',targetKeyOfPathKey:()=> 'tk'};
modules.queryObjectKinds = {queryTableObjectKind:()=>undefined};
if (cp.spawnSync('git',['cat-file','-e',rev+':src/features/codeStyle/core/cache.ts']).status===0) load('core/cache');
load('sources/metadata/sharedMetadataRead');
const {MetadataInventory} = load('sources/metadata/metadataInventory');
const {MetadataSourceProvider} = load('sources/metadata/metadataSource');

async function run(mode) {
  let revision = 1;
  const provider = Object.assign(Object.create(MetadataSourceProvider.prototype),{
    fullInventories:new WeakMap(), inventoryRevision:()=>revision,kind:'metadata'
  });
  const inv = new MetadataInventory(provider,()=>revision);
  const project = {key:'p',layout:{},root:source.root};
  const a = new CTS(), b = new CTS(), begun = gate(), release = gate();
  let calls = 0, covered = 0;
  // Delay only the first tree read. The real readInventory checks cancellation on return.
  modules.metadataTreeService.loadProjectMetadataTree=async(context,root,token,versions)=>{
    if (++calls===1) {
      begun.resolve(token);
      await release.promise;
    }
    versions.set(source.entry,'v1');
    return {sources:[{configurationXmlRelativePath:'Configuration.xml',groups:[],label:'Test'}]};
  };
  const orig=provider.fullInventoryCovering;
  provider.fullInventoryCovering=function(...args){covered++;return orig.apply(this,args)};
  const read=(p,t)=>inv.get(p,source,'v1',revision,t.token);
  const active=mode==='activeExternal';
  const first=active ? provider.enumerate(project,{sourceKeys:['s']},a.token) : read(project,a).catch(e=>e.code);
  const sharedToken=await begun.promise;
  if (!active) a.cancel();
  const status=active ? 'active' : await first;
  assert.equal(status,active ? 'active' : 'cancelled');
  assert.equal(sharedToken.isCancellationRequested,!active);
  if (mode==='newRevision') revision++;
  const retry=read(mode==='newRef'?{...project}:project,b);
  let done=false;
  const settled=retry.then(result=>{assert.equal(result.complete,true);done=true;});
  await new Promise(resolve=>setImmediate(resolve));
  const before={status,underlyingCancelled:sharedToken.isCancellationRequested,treeCalls:calls,covered,done};
  release.resolve();
  await Promise.all([first,settled]);
  console.log(JSON.stringify({rev,mode,before,after:{treeCalls:calls,covered,done}}));
  assert.equal(before.covered,active ? 1 : 2);
  assert.equal(before.done,mode!=='same' && !active);
  assert.equal(before.treeCalls,mode==='same'||active ? 1 : 2);
  assert.equal(calls,active ? 1 : 2);
}
(async()=>{
  console.log(process.version, 'TS', ts.version);
  for (const mode of ['same','newRevision','newRef','activeExternal']) await run(mode);
})().catch(e=>{console.error(e);process.exitCode=1;});
