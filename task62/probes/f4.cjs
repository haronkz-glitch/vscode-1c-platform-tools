// Run from repo root: node f4.cjs > f4.json
// Adapted from Tasks:task58/probes/memory/partial.cjs. Only Code Style + one rule + synthetic suppliers.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),tick=require('node:timers/promises').setImmediate;
const exec=require('node:child_process').execFileSync;
const git=(...args)=>exec('git',args,{encoding:'utf8'});
const [temp,rev]=process.argv.slice(2);
if (!rev) {
 const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'f4-'));
 const data=[];
 for(const id of ['52b0645d','4be81200','53672447']) {
  const commit=git('rev-parse',id).trim(), staging=path.join(root,id);
  fs.mkdirSync(staging);
  const archive=exec('git',['archive',commit,'src/features/codeStyle','user-rules/right-related-role-consistency.js',
   'src/test/fixtures/codeStyle/task35-platform/cf/Configuration.xml'],{maxBuffer:16*1024**2});
  exec('tar',['-xf','-','-C',staging],{input:archive});
  for(let i=0;i<3;i++) data.push(JSON.parse(exec(process.execPath,['--expose-gc',__filename,staging,commit],{encoding:'utf8'})));
 }
 console.log(JSON.stringify(data,null,2));
 return;
}
const dir=path.join(temp,'cf'),outfile=path.join(temp,'model.cjs');
const modules=['core/issueStore','sources/project/projectSource','sources/metadata/metadataSource','core/identity','core/sourceVersion','core/scanPlanner','execution/engine'];
const stub=path.join(temp,'vscode.cjs'),boundary=path.join(temp,'suppliers.cjs');
fs.writeFileSync(stub,git('show','b611f40e:task58/probes/memory/vscode.cjs'));
fs.writeFileSync(boundary,`
const path=require('node:path'),root=__dirname;
const key=file=>process.platform==='win32'?path.resolve(file).toLowerCase():path.resolve(file);
module.exports={
 directoryKey:key,projectRootKey:key,projectsSnapshot:()=>({complete:true,projects:[{root,subProject:false}],candidates:[]}),
 resolveProjectLayout:async()=>({configuration:{dir:path.join(root,'cf'),format:'designer'},others:[],extensions:[],testExtensions:[],processors:[],testProcessors:[],reports:[]}),
 sourceEntry:r=>path.join(r.dir,'Configuration.xml'),sourceDirectory:r=>r.dir,projectLayoutFailures:()=>[],
 sameOrUnder:(file,base)=>key(file)===key(base)||key(file).startsWith(key(base)+path.sep),
 logger:{scope:()=>({info(){},error:console.error,warn:console.warn,debug(){},trace(){}})},isWorkspaceTrusted:()=>true,
 fileStatVersion:s=>String(s.mtimeNs)+'-'+s.size,METADATA_TYPES:[],queryTableObjectKind:()=>undefined
};`);
const src='import * as v from "vscode";export {v};'+modules.map(x=>'export * from "./src/features/codeStyle/'+x+'";').join('\n');
(async()=>{
const allowed=path.join(temp,'src/features/codeStyle')+path.sep;
await require(path.resolve('node_modules/esbuild')).build({stdin:{contents:src,resolveDir:temp,loader:'ts'},bundle:true,platform:'node',format:'cjs',target:'node20',outfile,
 plugins:[{name:'isolated',setup(build){build.onResolve({filter:/.*/},args=>{
  if(args.path.startsWith('node:'))return {external:true};
  if(args.path==='vscode')return {path:stub};
  if(args.path.startsWith('.') && path.resolve(args.resolveDir,args.path).startsWith(allowed))return;
  return {path:boundary};
 })}}]});
const x=require(outfile);
x.v.workspace.textDocuments=[];x.v.workspace.getConfiguration=()=>({get:(k,d)=>d});
x.v.workspace.workspaceFolders=[{name:'Demo',uri:{scheme:'file',fsPath:temp}}];
const token=new x.v.CancellationTokenSource().token;
fs.mkdirSync(dir,{recursive:true});const config=path.join(dir,'Configuration.xml');fs.copyFileSync(path.join(temp,'src/test/fixtures/codeStyle/task35-platform/cf/Configuration.xml'),config);
fs.writeFileSync(path.join(temp,'packagedef'),'');
const version=await x.persistedVersion(x.fileUri(config));
const roleFile=i=>path.join(dir,'Roles','EditRole'+i+'.xml');
fs.mkdirSync(path.join(dir,'Roles'),{recursive:true});
const files=Array.from({length:12},(_,i)=>{fs.writeFileSync(roleFile(i),'<Role/>');return x.fileUri(roleFile(i))});
const versions=await Promise.all(files.map(uri=>x.persistedVersion(uri)));
const refs={project:[],inventory:[],index:[],objects:[]},rows=[];
function see(k,obj){refs[k].push(new WeakRef(obj));return obj}
const projectKey=x.projectKeyOf(temp);
const store=new x.IssueStore();
const md=new x.MetadataSourceProvider({},key=>store.inventoryRevision(key));
const rule=require(path.resolve(temp,'user-rules/right-related-role-consistency.js'));
const registry={registryRevision:1,list:()=>[rule],select:()=>[rule],bindingOf:()=>({kind:'host',id:rule.id,definitionRevision:1}),revisionOf:()=>1};
const settings={safeRead:()=>({disabledSources:[],settings:{maxConcurrency:1,rules:{[rule.id]:{area:rule.area,severity:rule.defaultSeverity,category:rule.category,enabled:true,revision:'r',options:{}}}}})};
const planner=new x.ScanPlanner(registry,new Map([['metadata',md]]),settings,new x.CodeStyleEngine(),store);
let reads=0,sequence=0,partial=0;
md.readInventory=async(project,selection)=>{
 const [root]=x.sourceRoots(project);
 const make=i=>{
 const file=i<0?config:roleFile(i);
 return {uri:x.fileUri(file),sourceKind:'metadata',sourceKey:root.key,projectKey:project.key,targetKey:x.targetKeyOf(root,'metadata',file),format:'designer',sourceRoot:dir,name:i<0?'Demo':'EditRole'+i,objectType:i<0?'Configuration':'Role',isSourceRoot:i<0,metadata:{configurationFile:config,configurationVersion:version,objectFile:file,targetVersion:versions[i]||version}};
 };
 if(selection.files){partial++;return {targets:selection.files.map(uri=>make(files.indexOf(uri))),errors:[],revision:'p',complete:true}}
 assert.deepEqual(selection,{sourceKeys:[root.key]});reads++;
 see('project',project);
 const result={targets:Array.from({length:1001},(_,i)=>make(i-1)),errors:[],revision:'v',complete:true};
 assert.equal(result.targets.length,1001);return see('inventory',result);
};
const list=md.listMetadata;
md.listMetadata=async function(project,target,...rest){
 const result=await list(project,target,...rest);assert.equal(result.status,'ready');assert.equal(result.objects.length,1000);see('objects',result.objects);
 return result;
};
const get=md.inventory.get;
md.inventory.get=async function(...args){
 const index=await get.apply(this,args);
 assert.equal(index.byKey.size,1000);
 return see('index',index);
};
async function one(selected){
 sequence++;const result=await planner.scan({projectRoot:temp,mode:'partial',files:selected},'r'+sequence,sequence,token);
 assert.deepEqual(result.errors,[]);assert.equal(result.status,'completed');assert.equal(result.pairs.length,selected.length);assert.ok(result.pairs.every(p=>p.status==='completed'));assert.equal([...store.pairs.values()].filter(p=>p.ticket.sequence===sequence).length,selected.length);
 assert.equal(reads,sequence);
}
async function mark(stage){
 for(let i=0;i<3;i++){await tick();global.gc()}
 const {heapUsed}=process.memoryUsage();const alive=Object.fromEntries(Object.entries(refs).map(([k,v])=>[k,new Set(v.map(r=>r.deref()).filter(Boolean)).size]));
 rows.push({stage,heapUsed,alive,pairs:store.pairs.size,owners:new Set([...store.pairs.values()].map(p=>p.ticket.project)).size,reads,partial});await tick();
}
await one([files[0]]);store.removeProject(projectKey);await mark('warmRemoved');
for(let i=0;i<files.length;i++){await one([files[i]]);if([0,5,11].includes(i))await mark('partial'+(i+1))}
for(let i=0;i<files.length;i++)await one([files[0]]);await mark('replaceSame');
await one(files);await mark('singleOwner');
store.invalidateProject(projectKey);await mark('invalidated');
store.removeProject(projectKey);await mark('removed');
planner.dispose();store.dispose();
assert.equal(reads,26);assert.equal(partial,26);
assert.equal(rows.find(row=>row.stage==='partial12').pairs,12);
assert.equal(rows.find(row=>row.stage==='singleOwner').owners,1);
console.log(JSON.stringify({rev,node:process.version,seen:Object.fromEntries(Object.entries(refs).map(([k,v])=>[k,v.length])),rows}));
})().catch(e=>{console.error(e);process.exitCode=1});
