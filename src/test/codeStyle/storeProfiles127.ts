import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { StoreClient } from '../../features/codeStyle/workers/storeClient';
import type { IssueFilter } from '../../features/codeStyle/core/types';
import type { Issue } from '../../features/codeStyle/contracts/diagnostics';
import { canonicalFileUri, projectKeyOf, stableIssueId } from '../../features/codeStyle/core/identity';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { withWorkspaceImport } from './workspaceImportFixture';
import { saveAndObserveBsl } from './bslBatchOperations';
import { rangeText } from './queryNameFixture';

type Reader = Pick<StoreClient, 'read'>;
const identity = (p: Pick<Issue,'projectKey'|'targetKey'|'ruleId'>) => JSON.stringify([p.projectKey,p.targetKey,p.ruleId]);
const fields = ['projectKey','targetKey','ruleId','id','profileId','propertyFindings','relatedLocations'] as const;

/** An independent consumer: no rule IDs, implementation objects, tree, or MCP. */
async function profiles(client: Reader, filter: IssueFilter) {
	const query = {kind:'issues', filter, fields, page:{limit:1}} as const;
	const first = await client.read(query);
	const states = await client.read({kind:'pairs', filter, at:first.stamp,
		fields:['projectKey','targetKey','ruleId','status','unchecked'] as const});
	const pairs = new Map(states.rows.map(p=>[identity(p),p]));
	const counts = new Map<string, {issues:number;related:number;incomplete:boolean}>();
	const ids: string[] = [], lengths: number[] = [];
	let page = first;
	for (;;) {
		assert.deepEqual(page.stamp, first.stamp);
		assert.equal(page.total, first.total);
		lengths.push(page.rows.length);
		for (const row of page.rows) {
			assert.deepEqual(Object.keys(row).sort(), [...fields].sort());
			const pair=pairs.get(identity(row)); assert.ok(pair);
			assert.equal(pair.status,'completed');
			ids.push(row.id);
			for (const finding of row.propertyFindings ?? []) {
				const key=JSON.stringify([row.profileId,finding.propertyKey]);
				const count=counts.get(key) ?? {issues:0,related:0,incomplete:false};
				count.issues++; count.related+=row.relatedLocations?.length??0; count.incomplete ||= !!pair.unchecked?.length;
				counts.set(key,count);
			}
		}
		if (!page.next) { break; }
		assert.ok(page.rows.length && ids.length<page.total, 'Continuation must advance');
		page=await client.read({...query,at:first.stamp,page:{limit:1,after:page.next}});
	}
	return {counts,ids,lengths,total:first.total,stamp:first.stamp};
}

export async function verifyStoreProfiles(folder:vscode.Uri) {
	const id='test-store-profiles', file=vscode.Uri.joinPath(folder,'store-profile-'+randomUUID()+'.bsl');
	const uri=canonicalFileUri(file.toString()), projectKey=projectKeyOf(folder.fsPath);
	const text=['Процедура Тест()','Если А Тогда Действие(); Иначе Б(); КонецЕсли;','КонецПроцедуры'].join('\n');
	const filter={projectKey,ruleId:id,status:'current'} as const;
	await withWorkspaceImport({root:folder.fsPath},async ({current,loader,known,start,pool,root})=>{
		const added=await loader.importScript(vscode.Uri.file(fixturePath('codeStyle','test-store-profiles.cjs')));
		assert.equal(added.status,'added');assert.equal(added.ruleId,id);known.watchers?.dispose();
		await start(); const client=pool.storeClient!; assert.ok(client.worker);
		await saveAndObserveBsl(current,file,text,true);
		const execute = async (issues:number)=>{
			const scan=await current.scanFiles(root,[file.toString()],[id]);
			assert.equal(scan.status,'completed',JSON.stringify(scan.errors));
			assert.deepEqual(scan.pairs.map(p=>[p.ruleId,p.status,p.issues]), [[id,'completed',issues]]);
		};
		for(const wideFirst of [false,true]) {
			await execute(2);
			const wide=wideFirst?await client.read({kind:'issues',filter}):undefined;
			const narrow=await profiles(client,filter);
			assert.equal(narrow.total,2);assert.deepEqual(narrow.lengths,[1,1]);
			assert.deepEqual(narrow.counts,new Map([
				[JSON.stringify(['p','mode']),{issues:1,related:2,incomplete:false}],
				[JSON.stringify(['q','label']),{issues:1,related:0,incomplete:false}],
			]));
			const at=narrow.stamp, result=wide??await client.read({kind:'issues',filter,at});
			assert.deepEqual(result.stamp,at);
			const states=await client.read({kind:'pairs',filter,at,include:{target:true} as const});
			assert.equal(states.rows.length,1);
			const state=states.rows[0];assert.equal(state.status,'completed');assert.equal(canonicalFileUri(state.target.uri),uri);
			assert.deepEqual(state.checkedPropertyKeys,['mode','label']);
			const expectedIds=['p','q'].map((_,i)=>stableIssueId(id,state.target,'branch',i));
			assert.deepEqual(narrow.ids,[...expectedIds].sort());assert.deepEqual(result.rows.map(r=>r.id),narrow.ids);
			for(const [i,profile] of ['p','q'].entries()){
				const [row]=result.rows.filter(r=>r.profileId===profile);assert.ok(row);
				assert.equal(row.id,expectedIds[i]);assert.equal(row.profileLabel,i?'Второй':'Первый');
				assert.deepEqual([row.message,row.anchor,row.location.uri],['Проверить ветвь','branch',uri]);
				assert.deepEqual(row.location.range,{start:{line:1,character:25},end:{line:1,character:30}});
				assert.equal(rangeText(text,row.location.range),'Иначе');
				assert.deepEqual(row.propertyFindings,[i?{propertyKey:'label',message:'Подпись'}:{propertyKey:'mode',message:'Режим'}]);
				assert.deepEqual(row.propertyDifferences,i?[]:[{propertyKey:'mode',message:'Проверить тип',actual:false,expected:'false'}]);
				assert.deepEqual(row.fix,i?undefined:{kind:'clarify',description:'Уточнить режим'});
				assert.deepEqual(row.relatedLocations?.map(l=>[l.uri,rangeText(text,l.range)]),i?[]:[[uri,'КонецЕсли'],[uri,'КонецЕсли']]);
				const byId=await client.read({kind:'issues',filter,ids:[row.id],at});assert.deepEqual(byId.rows,[row]);
				Object.assign(row.location.range.start,{line:999});Object.assign(row.propertyFindings![0],{message:'changed locally'});
				assert.equal(byId.rows[0].location.range.start.line,1);
				assert.deepEqual((await client.read({kind:'issues',filter,ids:[row.id],at})).rows,byId.rows);
			}
			for(const [severity,expected] of [['warning',2],['error',0]] as const){
				const narrowed=await client.read({kind:'issues',filter:{...filter,uri,severity},fields:['id'] as const,at});
				assert.equal(narrowed.total,expected);assert.deepEqual(narrowed.rows.map(r=>r.id),expected?narrow.ids:[]);
			}
		}
		await saveAndObserveBsl(current,file,'Процедура Тест()\nДействие();\nКонецПроцедуры');
		await execute(0);
		assert.deepEqual((await client.read({kind:'issues',filter})).rows,[]);
	},{afterSettings:()=>fs.rm(file.fsPath,{force:true})});
}
