// Run from a92f34cc extension checkout with existing out/codeStyle/sdbl/*.wasm. Bundled in memory.
const assert=require('node:assert/strict');
const path=require('node:path');
const use=require('node:module').createRequire(path.resolve('package.json'));
const source=use('esbuild').buildSync({
    bundle:true,write:false,platform:'node',format:'cjs',target:'node24',external:['web-tree-sitter','vscode'],
    stdin:{resolveDir:process.cwd(),contents:`
        export * from './src/features/codeStyle/analysis/bsl/analyzeBsl';
        export * from './src/features/codeStyle/analysis/sdbl/analyzeQueries';
        export * from './src/features/codeStyle/analysis/metadata/resolveTypes';
        export * from './src/features/codeStyle/ruleApi/targetQuerySemantics';
        export * from './src/features/codeStyle/ruleApi/metadataApi';
        export * from './src/features/codeStyle/core/requests/querySourceProjection';
        export * from './src/test/codeStyle/queryNameFixture';
    `}
}).outputFiles[0].text;
const m={exports:{}};
new Function('module','exports','require','__dirname',source)(m,m.exports,use,path.resolve('out'));
const {analyzeBsl,analyzeQueries,targetQuerySemantics,TargetMetadata,queryReadKey,queryNamesSchema,resolveValueType,
    queryModule,readSchema,items,token,uri}=m.exports;
const load=name=>use('./user-rules/'+name+'.js');
const object={kind:'Catalog',name:'Номенклатура',fullName:'Catalog.Номенклатура',displayName:items,sourceKey:'cf',targetKey:'item',uri:'file:///item.xml'};
const bsl=text=>analyzeBsl({uri,version:'1',text},token);
async function owner(text,moduleKind,complete=true) {
    const rule=load('read-attributes-by-reference');
    const calls=[],used=new Set();
    const target=new TargetMetadata({sourceKind:'bsl'},async(_,request)=>{
        calls.push(request.kind);
        assert.equal(request.kind,'readMetadataOwner');
        return !moduleKind ? {status:'skipped',reason:'unavailable'} : {status:'ready',object,moduleKind,complete,
            ...(!complete && {incomplete:{key:'partial-owner',reason:'example'}})};
    });
    const result=await rule.check({checkCancellation(){},analyzeBsl:async()=>bsl(text),
        metadata:target.forRule(rule.id,used,new Set(),()=>{},p=>p,true)});
    return {calls,used:[...used],result};
}
const cases=['temp-table-index','virtual-table-filters','query-ambiguous-field','query-composite-reference-field-coverage'];
async function run(query) {
    const parsed=await analyzeQueries(bsl(queryModule(query)),token);
    assert.equal(parsed.status,'ready');
    assert.equal(parsed.model.packages.length,1);
    assert.equal(parsed.model.skippedPackages.length,0);
    const read=async(_id,req)=>{
        if(req.kind==='readQueryTable') {
            const table=await readSchema(req.name);
            if(!table) return {};
            return {schema:queryNamesSchema({...table,owner:object})};
        }
        assert.equal(req.kind,'readQueryType');
        const schema=await readSchema(req.table.split('.'));
        const field=schema.fields.find(f=>f.name===req.field);
        return {status:'ready',complete:true,type:await resolveValueType(field.type)};
    };
    async function once(order,shared) {
        const trace=[],results={};
        const create=()=>targetQuerySemantics(token,async(id,req)=>{trace.push(queryReadKey(req));return read(id,req)});
        const common=shared && create();
        for(const id of order) {
            const runner=common || create(),deps=new Set();
            const result=await load(id).check({checkCancellation(){},unwrapQueryGroups:x=>x,settings:{options:{minRowsForIndex:1000}},
                analyzeQuerySemantics:options=>runner(id,async()=>parsed,deps,options)});
            const row={deps:[...deps].sort(),result};
            if(results[id]) assert.deepStrictEqual(results[id],row);
            results[id]=row;
        }
        return {trace,results};
    }
    const solo=await once(cases,false),together=await once([...cases,...cases],true),reverse=await once([...cases].reverse(),true);
    assert.deepStrictEqual(solo.results,together.results);
    assert.deepStrictEqual(solo.results,reverse.results);
    return {query,solo:solo.trace,togetherWithRepeat:together.trace,reverse:reverse.trace,
        deps:cases.map(k=>solo.results[k].deps)};
}
(async()=>{
    const owners=[];
    for(const args of [['Процедура Тест()','object'],['// only comment','manager'],['// only comment','module'],['// only comment',null],['// only comment','object',false]]) {
        owners.push({args,...await owner(...args)});
    }
    assert.deepStrictEqual(owners.map(o=>o.calls.length),[0,1,1,1,1]);
    assert.equal(owners.at(-1).result.unchecked[0].code,'partial-owner');
    const queries=[];
    for (const query of [
        'ВЫБРАТЬ Н.Код ИЗ '+items+' КАК Н',
        'ВЫБРАТЬ Н.Код, Н.Код ИЗ '+items+' КАК Н ГДЕ Н.Код = &Код',
        'ВЫБРАТЬ Н.СамТовар.Код ИЗ '+items+' КАК Н',
        'ВЫБРАТЬ Н.Код, К.Код ИЗ '+items+' КАК Н, Catalog.Номенклатура КАК К'
    ]) queries.push(await run(query));
    console.log(JSON.stringify({node:process.version,owners,cases,queries},null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
