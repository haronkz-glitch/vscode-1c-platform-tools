const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),tick=require('node:timers/promises').setImmediate;
const rev=process.argv[2], x=require('./out/'+rev+'.cjs');
const {CancellationTokenSource:CTS}=require('./vscode.cjs');
const fixture='src/test/fixtures/codeStyle/task35-platform/cf/CommonModules/ПроверкиЗапросов/Ext/Module.bsl',text=fs.readFileSync(fixture,'utf8'),uri=require('node:url').pathToFileURL(path.resolve(fixture)).href;
const token=new CTS().token, rows=[],refs={},roots={},stats={};
function see(key,obj){(refs[key]??=[]).push(new WeakRef(obj));return obj}
async function mark(stage){
 for(let i=0;i<3;i++){await tick();global.gc()}
 const {heapUsed,external,arrayBuffers,rss}=process.memoryUsage();
 const alive=Object.fromEntries(Object.entries(refs).map(([k,v])=>[k,v.filter(r=>r.deref()).length]));
 rows.push({stage,heapUsed,external,arrayBuffers,rss,alive});await tick();
}
function reset(){for(const o of [refs,roots])for(const k of Object.keys(o))delete o[k]}
function payload(){return new Array(8192).fill(42)}
function schema(name,n=10){return {name:name.join('.'),kind:'main',object:name[1],objectKind:'Catalog',complete:true,parameters:[],fields:Array.from({length:n},(_,i)=>({name:i?'Field'+i:'Ссылка',kind:'attribute',type:null}))}}
function target(n=10){return new x.TargetSources({key:'P'},{sourceKind:'bsl',uri},{async readQueryTable(p,t,name){return schema(name,n)}},()=>0,new Map())}
async function query(count){
 for(let i=0;i<count;i++){
 const bsl=see('bsl',x.analyzeBsl({uri,text,version:'v'},token));assert.equal(bsl.status,'ready');
 const syntax=see('syntax',await x.analyzeQueries(bsl,token));assert.equal(syntax.status,'ready');
 stats.packages=syntax.model.packages.length;
 const host=see('host',target());
 const api=see('api',x.targetQuerySemantics(token,(id,req)=>host.request(req,token,token,'v',id)));
 roots.targets.push({bsl,syntax,api});
 }
}
async function options(opt){
 for(const {syntax,api} of roots.targets){
 const result=await api('a',async()=>syntax,new Set(),opt);
 assert.equal(result.status,'ready');assert.equal(result.model,syntax.model);see('analysis',result);
 assert.equal(result,await api('b',async()=>syntax,new Set(),opt));
 }
}
const variants=[undefined,{facts:['nameProblems']},{facts:['conditions']},{facts:['nameProblems','conditions']},{metadata:true}];
async function series(){
 roots.targets=[];await query(1);for(const o of variants)await options(o);
 reset();roots.targets=[];await mark('q0');await query(5);await mark('syntax');
 for(const [i,o] of variants.entries()){await options(o);await mark('opt'+i)}
 delete roots.targets;await mark('qDrop');reset()
}
function fill(tree){
 const rule=tree.getChildren(tree.getChildren()[0])[0];see('rule',rule);
 const files=tree.getChildren(rule);
 for(const file of files){see('file',file);for(const leaf of tree.getChildren(file)){see('leaf',leaf);see('item',tree.getTreeItem(leaf));}}
 return rule
}
function treeProvider(){
 const sub=()=>({dispose(){}});
 return new x.IssuesTreeProvider({listRules:()=>[],onDidChangeIssues:sub,onDidChangeRules:sub,
 getIssueTreeSummary:()=>({total:2000,groups:[{key:'error',count:2000,rules:[{ruleId:'R',count:2000}]}]}),
 getIssueTreeFiles:()=>Array.from({length:100},(_,i)=>({projectKey:process.cwd(),uri:uri+i,grouping:'severity',groupKey:'error',ruleId:'R',count:20})),
 getIssueTreeIssues:file=>Array.from({length:20},(_,i)=>({id:file.uri+i,ruleId:'R',severity:'error',projectKey:file.projectKey,message:'Message'+i,sourceKind:'bsl',location:{uri:file.uri,range:{start:{line:i,character:1},end:{line:i,character:2}}}}))},{},'severity');
}
function grow(){roots.tree=treeProvider();fill(roots.tree)}
async function ui(){
 await mark('ui0');grow();await mark('expanded');roots.tree.collapse(refs.rule[0].deref());await mark('collapse');roots.tree.setVisible(false);await mark('hidden');roots.tree.dispose();await mark('dispose');reset()
}
async function addCancelled(cache){
 const t=new CTS();see('token',t.token);t.token.data=see('blob',payload());
 const res=x.shared(cache,'k','v',t.token,()=>assert.fail(),()=>false);
 see('callback',[...t.token.listeners][0]);t.cancel();
 await res.then(()=>assert.fail(),e=>{assert.equal(e.code,'cancelled');see('err',e)});
 assert.equal(t.token.listeners.size,0)
}
async function cancel(){
 const cache=new Map();let resolve;
 const a=new CTS();const result=x.shared(cache,'k','v',a.token,active=>new Promise(r=>{roots.active=active;resolve=r}),()=>false).catch(e=>{assert.equal(e.code,'cancelled')});
 await tick();await mark('pending');
 for(let i=0;i<100;i++)await addCancelled(cache);
 assert.equal(cache.get('k').pending.consumers,1);assert.equal(roots.active.isCancellationRequested,false);await mark('oneLeft');
 a.cancel();await result;assert.equal(cache.size,0);assert.equal(roots.active.isCancellationRequested,true);await mark('lastLeft');
 resolve({});await mark('readerSettled');reset()
}
async function shared(){
 const cache=new Map();roots.cache=cache;
 async function stamp(stamp){for(let i=0;i<100;i++)await x.shared(cache,''+i,stamp,token,async()=>see('ready'+stamp,payload()),()=>true)}
 await mark('shared0');await stamp(1);await mark('ready');await stamp(2);await mark('replaced');cache.clear();await mark('cleared');reset();
}
async function disk(){
 await mark('file0');for(let i=0;i<120;i++)await x.cachedByFiles('file'+i,[fixture],[],async()=>see('schema',schema(['Catalog','Item'+i],512)),()=>true);
 await mark('files');x.forgetCachedReads();await mark('forgot');reset()
}
function weakload(){
 roots.cache=x.createWeakCache(key=>see('value',{key,data:payload()}));roots.keys=[];
 for(let i=0;i<100;i++){const k=see('key',{});roots.cache.getOrCreate(k);roots.keys.push(k)}
}
async function weak(){
 await mark('weak0');weakload();await mark('keys');roots.keys.length=50;await mark('half');roots.cache.clear();await mark('clearKeys');reset()
}
async function reads(){
 roots.map=new Map();
 for(const code of ['staleSource','cancelled','sourceReadFailed'])for(let i=0;i<50;i++){
 await x.getOrCreateSource(roots.map,code+i,()=>{const e=see(code,new x.SourceDataError(code,'e'));e.test=payload();return Promise.reject(e)}).catch(()=>{});
 }
 assert.equal(roots.map.size,50);await mark('rejections');roots.map.clear();await mark('dropRejections');reset()
}
async function layers(){
 roots.host=target(256);const req={kind:'readQueryTable',name:['Catalog','A']};
 const full=(await roots.host.request({...req,full:true},token,token,'v')).schema;
 const skinny=(await roots.host.request(req,token,token,'v')).schema;
 const types=(await roots.host.request({...req,typesOnly:true},token,token,'v')).types;
 assert.equal(full,roots.host.queryTables.get('catalog.a'));assert.equal(full,(await [...roots.host.queryReads.values()][0].result).schema);
 assert.notEqual(skinny.fields[0],full.fields[0]);see('full',full);see('names',skinny);see('types',types)
}
(async()=>{await ui();await cancel();await shared();await disk();if(x.createWeakCache)await weak();if(x.getOrCreateSource)await reads();await layers();await mark('hostOnly');resetHost();await mark('noHost');reset();await series();
 console.log(JSON.stringify({rev,node:process.version,v8:process.versions.v8,bytes:Buffer.byteLength(text),stats,variants,rows}))
})().catch(e=>{console.error(e);process.exitCode=1});
function resetHost(){delete roots.host}
