// From the repo root: node contracts.cjs. Run just the three Code Style cache suites with a VS Code stub.
const fs=require('node:fs'),path=require('node:path'),exec=require('node:child_process').execFileSync;
const ts=require(path.resolve('node_modules/typescript'));
const rev='53672447', git=file=>exec('git',['show',file],{encoding:'utf8'});
const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'contracts-'));
function write(file,contents) {
 const name=path.join(root,file);
 fs.mkdirSync(path.dirname(name),{recursive:true});
 fs.writeFileSync(name,contents);
 return name;
}
const files=['cache','hostCache','sourceCache'].map(name=>'test/codeStyle/'+name+'.test');
const sources=['cache/cache','cache/hostCache','cache/internal','core/sourceError'].map(name=>'features/codeStyle/'+name);
const inputs=[...files,...sources].map(name=>write(name+'.ts',git(rev+':src/'+name+'.ts')));
write('node_modules/vscode/index.js',git('b611f40e:task58/probes/memory/vscode.cjs'));
const helpers=git(rev+':src/test/codeStyle/helpers.ts');
inputs.push(write('test/codeStyle/helpers.ts',`
 import * as vscode from 'vscode';
 export const token=new vscode.CancellationTokenSource().token;
`+helpers.slice(helpers.indexOf('export function deferred'),helpers.indexOf('export async function environment'))));
const program=ts.createProgram(inputs,{strict:true,skipLibCheck:true,target:ts.ScriptTarget.ES2022,
 module:ts.ModuleKind.CommonJS,typeRoots:[path.resolve('node_modules/@types')],types:['node','mocha','vscode']});
const diagnostics=ts.getPreEmitDiagnostics(program);
if(diagnostics.length)throw new Error(diagnostics.map(d=>d.file?.fileName+' '+d.start+' '+ts.flattenDiagnosticMessageText(d.messageText,' ')).join('\n'));
if(program.emit().emitSkipped)throw new Error('Emit skipped');
const tests=[];
global.suite=(_,run)=>run();
global.test=(name,run)=>tests.push({name,run});
(async()=>{
 const passed={};
 for(const file of files) {
  require(path.join(root,file+'.js'));
  passed[file]=tests.length;
  for(const {name,run} of tests.splice(0)) {
   try {await run();} catch(error) {console.error(name); throw error;}
  }
 }
 console.log(JSON.stringify({rev,node:process.version,ts:ts.version,diagnostics:diagnostics.length,passed}));
})().catch(error=>{console.error(error);process.exitCode=1});
