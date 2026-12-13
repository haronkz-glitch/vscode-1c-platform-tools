// Run node --expose-gc <TEMP>/partial.cjs 50c9034 [split]
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),tick=require('node:timers/promises').setImmediate;
const os=require('node:os'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'});
const rev=process.argv[2]||'50c9034',split=process.argv[3]==='split';
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'task58-partial-'));
const dir=path.join(temp,'cf'),outfile=path.join(temp,'model.cjs');
const modules=['core/issueStore','sources/project/projectSource','sources/metadata/metadataSource','core/identity','core/sourceVersion','core/scanPlanner','execution/engine'];
const changed=new Set(git('diff','--name-only',rev,'50c9034','--','src').trim().split('\n'));
const stub=path.join(temp,'adapter.cjs');fs.writeFileSync(stub,fs.readFileSync(path.join(__dirname,'vscode.cjs'),'utf8')+'; module.exports.window={createOutputChannel:()=>({info(){},trace(){},debug(){},error:console.error,warn:console.warn})};');const src='import * as v from "vscode";export {v};'+modules.map(x=>'export * from "./src/features/codeStyle/'+x+'";').join('\n');
(async()=>{
await require(path.resolve('node_modules/esbuild')).build({stdin:{contents:src,resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',format:'cjs',target:'node20',alias:{vscode:stub,'jsonc-parser':'jsonc-parser/lib/esm/main.js'},outfile,plugins:[{name:'revision',setup(b){b.onLoad({filter:/\.ts$/},args=>{const f=path.relative(process.cwd(),args.path).replaceAll('\\','/');if(changed.has(f))return {loader:'ts',contents:git('show',rev+':'+f)};});}}]});
const x=require(outfile);
x.v.workspace.textDocuments=[];x.v.workspace.getConfiguration=()=>({get:(k,d)=>d});
x.v.workspace.workspaceFolders=[{name:'Demo',uri:{scheme:'file',fsPath:temp}}];
const token=new x.v.CancellationTokenSource().token;
fs.mkdirSync(dir);const config=path.join(dir,'Configuration.xml');fs.copyFileSync('src/test/fixtures/codeStyle/task35-platform/cf/Configuration.xml',config);
fs.writeFileSync(path.join(temp,'packagedef'),'');
const version=await x.persistedVersion(x.fileUri(config));
const roleFile=i=>path.join(dir,'Roles','EditRole'+i+'.xml');
fs.mkdirSync(path.join(dir,'Roles'));
const files=Array.from({length:12},(_,i)=>{fs.writeFileSync(roleFile(i),'<Role/>');return x.fileUri(roleFile(i))});
const versions=await Promise.all(files.map(uri=>x.persistedVersion(uri)));
const refs={project:[],inventory:[],index:[],objects:[]},rows=[];
function see(k,obj){refs[k].push(new WeakRef(obj));return obj}
const projectKey=x.projectKeyOf(temp);
const store=new x.IssueStore();
const md=new x.MetadataSourceProvider({},key=>store.inventoryRevision(key));
const rule=require(path.resolve('user-rules/right-related-role-consistency.js'));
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
 return see('inventory',{targets:Array.from({length:1001},(_,i)=>make(i-1)),errors:[],revision:'v',complete:true});
};
const list=md.listMetadata;
md.listMetadata=async function(project,target,...rest){
 const result=await list(project,target,...rest);assert.equal(result.status,'ready');assert.equal(result.objects.length,1000);see('objects',result.objects);
 const index=await md.inventory.sources.get(project).get(target.sourceKey).value;assert.equal(index.byKey.size,1000);see('index',index);
 assert.ok(md.fullInventories.has(project));assert.equal((await md.fullInventories.get(project).inventory).targets.length,1001);
 return result;
};
if(split){
 const wrappers=new WeakMap(),ticket=store.ticket.bind(store);
 store.ticket=input=>{let p=wrappers.get(input.project);if(!p){p={...input.project};wrappers.set(input.project,p)}return ticket({...input,project:p})};
}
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
console.log(JSON.stringify({rev,node:process.version,split,rows}));
})().catch(e=>{console.error(e);process.exitCode=1});