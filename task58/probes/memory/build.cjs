// From clean checkout 50c9034 with installed dependencies and out/codeStyle/sdbl/*.wasm
const fs=require('node:fs'),p=require('node:path'),exec=require('node:child_process').execFileSync;
const build=require(p.resolve('node_modules/esbuild')).build;
const git=(...args)=>exec('git',args,{encoding:'utf8'});
const stub=p.join(__dirname,'vscode.cjs');
const out=p.join(__dirname,'out');
fs.mkdirSync(p.join(out,'codeStyle/sdbl'),{recursive:true});
for(const name of ['tree-sitter-sdbl','web-tree-sitter'])fs.copyFileSync('out/codeStyle/sdbl/'+name+'.wasm',p.join(out,'codeStyle/sdbl',name+'.wasm'));
(async()=>{
for(const rev of ['52b0645','5328d9e','a506db9','50c9034']){
 const changed=new Set(git('diff','--name-only',rev,'50c9034','--','src').trim().split('\n'));
 const modules=['analysis/bsl/analyzeBsl','analysis/sdbl/analyzeQueries','analysis/sdbl/semanticTypes','ruleApi/targetQuerySemantics','execution/targetSources','presentation/issuesTreeProvider','sources/metadata/sharedMetadataRead','../metadata/mdSparrowCache','core/sourceError'];
 if(rev!=='52b0645') modules.push('core/cache');
 if(['a506db9','50c9034'].includes(rev)) modules.push('core/requests/sourceCache');
 await build({stdin:{contents:modules.map(x=>'export * from "./src/features/codeStyle/'+x+'";').join('\n'),resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',format:'cjs',target:'node20',alias:{vscode:stub,'jsonc-parser':'jsonc-parser/lib/esm/main.js'},outfile:p.join(out,rev+'.cjs'),plugins:[{name:'revision',setup(b){
 b.onLoad({filter:/\.ts$/},args=>{ const f=p.relative(process.cwd(),args.path).replaceAll('\\','/');if(changed.has(f))return {loader:'ts',contents:git('show',rev+':'+f)}; });
 }}]});
}
})();