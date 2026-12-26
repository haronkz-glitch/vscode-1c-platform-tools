import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { refreshProjects } from '../../shared/workspaceProjects';
import { canonicalFileUri, keyOfPath, projectKeyOf } from '../../features/codeStyle/core/identity';
import { builtinRules } from '../../features/codeStyle/rules/registerRules';
import { CodeStyleService } from '../../features/codeStyle/service';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { UserRuleStorage } from '../../features/codeStyle/userRules/userRuleStorage';
import { UserRuleLoader } from '../../features/codeStyle/userRules/userRuleLoader';
import { ChangedTargets } from '../../features/codeStyle/core/checkScope';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { CodeStyleEngine } from '../../features/codeStyle/execution/engine';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { cleanupTestWorkspace, createTestWorkspace } from '../fixtures/helpers/testWorkspace';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { effective, rule, token } from './helpers';
import { saveAndObserveBsl } from './bslBatchOperations';
import { registerFixture115, verifiedJar115, type Format115 } from './task115RegisterFixture';

const a='query-subquery-in-join-condition',b='query-intermediate-names',c='register-key-dimension-index';
const program='Procedure Test()\nQ = "SELECT X INTO Wrong FROM (SELECT X FROM T) Bad JOIN U ON X IN (SELECT X FROM V)";\nEndProcedure';
interface Item {ruleId:string;file:string;sourceKind:string;anchor:string;message:string;
	range:{start:{line:number;column:number};end:{line:number;column:number}}}
type MoveFolder=(i:number,remove:number,...add:{uri:vscode.Uri}[])=>Promise<void>;

export async function verifyTask115Imports(moveFolder:MoveFolder,format?:Format115) {
	const jar=format?process.env.MD_SPARROW_JAR:undefined;
	assert.ok(!format||jar);
	const f=format?await registerFixture115(format):undefined;
	const file=(format==='edt'?'src/':'')+'query-task115.bsl';
	const files:Record<string,string> = f ? {...f.files} : {[file]:'\uFEFF'+program,
		'Configuration.xml': '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Configuration><Properties><Name>Test</Name></Properties></Configuration></MetaDataObject>'};
	if(jar){
		files['.vscode/settings.json']=JSON.stringify({
			'1c-platform-tools.components.path.metadataJar':'',
			'1c-platform-tools.components.autoload.metadataJar':false,
			'1c-platform-tools.components.path.java':process.env.MD_SPARROW_JAVA??'java',
			'1c-platform-tools.components.autoload.java':false,
		});
	}
	const root=await createTestWorkspace({template:'empty-project',customFiles:files}), storage=await createTestWorkspace({template:'empty-project'});
	const globalStorageUri=vscode.Uri.file(storage);
	const ctx={...createMockExtensionContext(root,fixturePath('../../..')),globalStorageUri,globalStoragePath:storage};
	const config=vscode.workspace.getConfiguration('1c-platform-tools'), auto='codeStyle.scanOnSave', rules='codeStyle.projectRules';
	const oldAuto=config.inspect(auto)?.globalValue,oldRules=config.inspect(rules)?.globalValue;
	const index=vscode.workspace.workspaceFolders!.length;
	const pool=new WorkerPool(fixturePath('../../../out/codeStyle/worker.js'),1,undefined,fixturePath('../../../out/codeStyle/dispatcher.js'));
	let installed=false,loader:UserRuleLoader|undefined,service:CodeStyleService|undefined;
	const ids=f?[c]:[a,b];
	try{
		if(jar){ await verifiedJar115(storage,jar); }
		await config.update(auto,false,vscode.ConfigurationTarget.Global);
		await config.update(rules,{[projectKeyOf(root)]:Object.fromEntries(builtinRules.map(r=>[r.id,{enabled:false}]))},vscode.ConfigurationTarget.Global);
		await moveFolder(index,0,{uri:vscode.Uri.file(root)}); installed=true; await refreshProjects();
		const current=service=new CodeStyleService(ctx,pool,false);
		await current['events']['projects'].ready;
		const known=current['events'].knownProject(projectKeyOf(root))!;
		known.watchers?.dispose();
		loader=new UserRuleLoader(new UserRuleStorage(globalStorageUri),current);
		assert.deepEqual(await loader.restore(),{loaded:0,errors:[]});
		for(const id of ids){
			assert.equal(current.userRuleImportTarget(id),undefined);
			assert.equal((await loader.importScript(vscode.Uri.file(fixturePath('../../../user-rules',id+'.js')))).status,'added');
		}
		assert.deepEqual(current.listRules().filter(r=>ids.includes(r.id)).map(r=>r.origin),ids.map(()=> 'user'));
		await pool.start();await pool.storeClient!.ready();
		assert.ok(pool.storeClient!.worker&&pool.dispatcher&&pool['slots'][0].instance!.worker.threadId>0);
		const scan=async()=>{
			const result=await current.scanProject(root);
			assert.equal(result.status,'completed',JSON.stringify(result.errors));
			const page=await current.dispatch('listIssues',{action:'listIssues',detail:'full',filters:{ruleIds:ids}},root,'codeStyle_getIssues');
			assert.equal(page.success,true,JSON.stringify(page.error));
			const data=page.data as unknown as {status:string;items:Item[];hasMore:boolean};
			assert.equal(data.status,'ready');assert.equal(data.hasMore,false);
			return data.items;
		};
		if(!f){
			const rows=async()=> (await scan()).map(i=>{
				assert.equal(i.range.start.line,i.range.end.line);
				assert.equal(i.range.start.line,2);
				return [i.ruleId,program.split('\n')[i.range.start.line-1].slice(i.range.start.column-1,i.range.end.column-1)];
			}).sort();
			const join=[a,'(SELECT X FROM V)'], temp=[b,'Wrong'], nested=[b,'Bad'];
			const expected=[join,temp,nested].sort();
			assert.deepEqual(await rows(),expected);
			await current.updateRuleSettings(root,[{ruleId:b,patch:{options:{checkTempTables:false}}}]);
			assert.deepEqual(await rows(),[join,nested].sort());
			await current.updateRuleSettings(root,[{ruleId:b,patch:{options:{checkTempTables:true,checkSubqueryAliases:false}}}]);
			assert.deepEqual(await rows(),[join,temp].sort());
			await current.updateRuleSelection(root,[{ruleIds:[b],enabled:false}]);
			assert.deepEqual(await rows(),[join]);
			await current.updateRuleSelection(root,[{ruleIds:[b],enabled:true}]);
			await current.updateRuleSettings(root,[{ruleId:b,patch:{options:{checkSubqueryAliases:true}}}]);
			assert.deepEqual(await rows(),expected);
			await saveAndObserveBsl(current,vscode.Uri.file(path.join(root,file)),'\uFEFF'+program
				.replace('INTO Wrong','INTO ВТ_Верно').replace(') Bad JOIN',') ВЗ_Верно JOIN').replace('X IN (SELECT X FROM V)','X = U.X'));
			assert.deepEqual(await rows(),[]);
			return;
		}
		assert.ok(pool.data);
		const selection={dimensions:{names:['склад','Организация','Подразделение','СтруктурноеПодразделение','СКЛАД'],
			fields:['position','indexing','master']},register:['writeMode','informationRegisterPeriodicity'],additionalIndexes:{}} as const;
		// Observe raw, real JAR/owner facts via the public API, then use the actual
		// imported rule through Data → Compute → Dispatcher/Store.
		const provider=new MetadataSourceProvider(ctx);
		const cacheCounts=new Map<string,number>();
		const cached=provider.reads.cached.bind(provider.reads);
		const cacheSpy=mock.method(provider.reads,'cached',(...args:Parameters<typeof cached>)=>{
			const section=String(args[0].at(-1));
			if(section==='storage-master'||section==='storage-indexes'){
				const read=args[5];
				args[5]=active=>{
					cacheCounts.set(section,(cacheCounts.get(section)??0)+1);
					return read(active);
				};
			}
			return cached(...args);
		});
		try{
			const env=await provider.reads.environment(known.project,token);
			assert.equal(env.runtime.releaseTag,'v0.8.0-rev.1');
			const inventory=await provider.enumerate(known.project,{},token);
			assert.ok(inventory.complete,JSON.stringify(inventory.errors));
			const reg=inventory.targets.find(t=>t.name==='Prices'&&t.objectType==='InformationRegister');
			const mov=inventory.targets.find(t=>t.name==='Movements'&&t.objectType==='AccumulationRegister');
			const other=inventory.targets.find(t=>t.name==='Other'&&t.objectType==='AccumulationRegister');
			assert.ok(reg&&mov&&other);
			if(format==='edt'){ assert.ok(!reg.metadata?.schemaVersion); }
			const side=path.join(root,f.movSide);
			for(const exists of [true,false]){
				const changed=new ChangedTargets(known.project,[{path:side,exists}]);
				assert.ok(changed.allows(mov));
				assert.ok(!changed.allows(other)&&!changed.allows(reg));
				assert.ok(!new ChangedTargets(known.project,[{path:path.join(path.dirname(side),'NotIndexes.aindex'),exists}]).allows(mov));
			}
			const probe=rule('storage-facts-115',{
				sourceKinds:['metadata'],requires:['metadata.storageStructure'],check:async({metadata,target})=>{
					const ref={sourceKey:target.sourceKey,targetKey:target.targetKey,view:'local' as const};
					const result=await metadata.storageStructure(ref,selection);
					assert.ok(result.status==='ready'&&result.complete&&result.properties,JSON.stringify(result));
					assert.equal(result.properties.kind,'InformationRegister');
					assert.deepEqual(result.properties.dimensions,[
						{name:'Организация',position:0,indexing:'DONT_INDEX',master:false},
						{name:'Склад',position:1,indexing:'DONT_INDEX',master:false},
						{name:'Подразделение',position:2,indexing:'DONT_INDEX',master:true},
					]);
					assert.deepEqual(result.properties.additionalIndexes,{complete:true,declarations:[]});
					const projected=await metadata.storageStructure(ref,{dimensions:{names:['СКЛАД'],fields:['position']}});
					assert.ok(projected.status==='ready'&&projected.complete&&projected.properties);
					assert.deepEqual(projected.properties.dimensions,[{name:'Склад',position:1}]);
					assert.equal(projected.properties.register,undefined);
					assert.equal(projected.properties.additionalIndexes,undefined);
					const second=await metadata.storageStructure(ref,{dimensions:{names:['Подразделение'],fields:['master']},additionalIndexes:{leadingFields:['СКЛАД']}});
					assert.ok(second.status==='ready'&&second.complete&&second.properties);
					assert.deepEqual(second.properties.dimensions,[{name:'Подразделение',master:true}]);
					assert.deepEqual(second.properties.additionalIndexes,{complete:true,declarations:[]});
					return [];
				}
			});
			const checked=await new CodeStyleEngine().checkTarget(known.project,reg,provider,[probe],{[probe.id]:effective},token,()=>0);
			assert.equal(checked.pairs[0].status,'completed',JSON.stringify(checked.pairs[0].error));
			const missing=canonicalFileUri(vscode.Uri.file(path.join(root,f.pricesSide)).toString());
			assert.ok(checked.pairs[0].dependencies.some(d=>canonicalFileUri(d.uri)===missing&&d.version===null),JSON.stringify(checked.pairs[0].dependencies));
			assert.deepEqual(Object.fromEntries(cacheCounts),{'storage-master':1,'storage-indexes':1});
		}finally{cacheSpy.mock.restore();provider.reads.dispose();}
		const ownerKey = (file: string) => keyOfPath(path.resolve(root, file));
		const rows=async(relative?:string)=>{
			let items:Pick<Item,'ruleId'|'sourceKind'|'anchor'|'message'|'file'>[];
			if(relative){
				const uri=vscode.Uri.file(path.join(root,relative)).toString();
				const result=await current.scanFiles(root,[uri],ids);
				assert.equal(result.status,'completed',JSON.stringify(result.errors));
				assert.equal(result.actualTargets.length,1,JSON.stringify(result.actualTargets));
				assert.equal(result.pairs.length,1);
				assert.equal(result.pairs[0].status,'completed');
				const store=await current.getIssues({ruleId:c,projectKey:projectKeyOf(root)});
				items=store.issues.map(i=>({ruleId:i.ruleId,sourceKind:i.sourceKind,anchor:i.anchor??'',message:i.message,
					file:vscode.Uri.parse(i.location.uri).fsPath}));
			}else{items=await scan();}
			return items.map(i=>{
				assert.equal(i.ruleId,c);assert.equal(i.sourceKind,'metadata');
				assert.equal(i.anchor,'dimensions["склад"].indexing');
				assert.match(i.message,/Склад/u);
				return ownerKey(i.file);
			}).sort();
		};
		const initial=[ownerKey(f.mov),ownerKey(f.prices)].sort();
		assert.deepEqual(await rows(),initial);
		const notify = async (uri:vscode.Uri, created:boolean, label:string, removed=false) => {
			const scheduler=current['scheduler'], schedule=mock.method(scheduler,'schedule',()=>{}),
				full=mock.method(scheduler,'scheduleSource',()=>{});
			const before=known.settings;
			assert.ok(before);
			// Enable automatic routing without triggering an unrelated settings rescan;
			// capture the scheduler call and perform that exact targeted scan below.
			known.settings={...before,scanOnSave:true};
			try {
				if(removed){ await current['events']['deleted'](uri); }
				else{ await current['events']['changedFile'](uri,created,true); }
				const owner=canonicalFileUri(vscode.Uri.file(path.join(root,label==='owner edit'?f.prices:f.mov)).toString());
				assert.ok(schedule.mock.calls.some(call=>call.arguments[1]&&canonicalFileUri(call.arguments[1])===owner),label);
				assert.equal(full.mock.callCount(),0,label);
			}catch(error){ throw new Error('C9 '+label+' '+uri.fsPath,{cause:error}); }
			finally{
				known.settings=before;schedule.mock.restore();full.mock.restore();
			}
		};
		const movSide=vscode.Uri.file(path.join(root,f.movSide));
		await fs.mkdir(path.dirname(movSide.fsPath),{recursive:true});
		await fs.writeFile(movSide.fsPath,f.indexXml('AccumulationRegister','Movements',['Склад','Организация']));
		await notify(movSide,true,'sidecar create');
		assert.ok(!(await current.getIssues({ruleId:c})).issues.some(i=>ownerKey(vscode.Uri.parse(i.location.uri).fsPath) === ownerKey(f.mov)), 'stale warning survived sidecar create');
		assert.deepEqual(await rows(f.mov),[ownerKey(f.prices)]);
		await fs.writeFile(movSide.fsPath,f.indexXml('AccumulationRegister','Movements',['Организация'],['Склад']));
		await notify(movSide,false,'sidecar edit');
		assert.deepEqual(await rows(f.mov),initial);
		await fs.writeFile(movSide.fsPath,f.indexXml('AccumulationRegister','Movements',['Склад']));
		await notify(movSide,false,'sidecar edit');
		assert.deepEqual(await rows(f.mov),[ownerKey(f.prices)]);
		await fs.unlink(movSide.fsPath);
		await notify(movSide,false,'sidecar delete',true);
		assert.deepEqual(await rows(f.mov),initial);
		await current.updateRuleSettings(root,[{ruleId:c,patch:{options:{checkAccumulationRegisters:false}}}]);
		assert.deepEqual(await rows(),[ownerKey(f.prices)]);
		await current.updateRuleSettings(root,[{ruleId:c,patch:{options:{checkAccumulationRegisters:true}}}]);
		assert.deepEqual(await rows(),initial);
		const prices=vscode.Uri.file(path.join(root,f.prices));
		const xml=f.files[f.prices];
		const indexed=format==='designer'?xml.replace('<Name>Склад</Name><Type><v8:Type>xs:string</v8:Type></Type><Indexing>DontIndex</Indexing>',
			'<Name>Склад</Name><Type><v8:Type>xs:string</v8:Type></Type><Indexing>Index</Indexing>'):
			xml.replace('<name>Склад</name>','<name>Склад</name><indexing>Index</indexing>');
		assert.notEqual(indexed,xml);
		await fs.writeFile(prices.fsPath,indexed);await notify(prices,false,'owner edit');
		assert.deepEqual(await rows(f.prices),[ownerKey(f.mov)]);
		await current.updateRuleSelection(root,[{ruleIds:[c],enabled:false}]);
		assert.equal((await current.scanProject(root)).status,'noApplicableRules');
		assert.deepEqual((await current.getIssues({ruleId:c,projectKey:projectKeyOf(root)})).issues,[]);
	}finally{
		loader?.dispose();if(service){await service.dispose();}else{await pool.dispose();}
		await stopMdSparrowResidents();
		if(installed){await moveFolder(index,1);await refreshProjects();}
		await config.update(rules,oldRules,vscode.ConfigurationTarget.Global);await config.update(auto,oldAuto,vscode.ConfigurationTarget.Global);
		await cleanupTestWorkspace(storage);await cleanupTestWorkspace(root);
	}
}
