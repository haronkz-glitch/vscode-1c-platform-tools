import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { canonicalFileUri, keyOfPath, projectKeyOf } from '../../features/codeStyle/core/identity';
import { withWorkspaceImport, type MoveFolder } from './workspaceImportFixture';
import { saveAndObserveBsl } from './bslBatchOperations';
import { metadataWriter } from './roleRightsFormats';
import { verifiedJar115 } from './task115RegisterFixture';
import { client, messageExport, server, shared } from './task119Fixtures';

const bsp = 'bsp-reuse', platform = 'prefer-platform-methods', previous = 'bsp-predefined-values';
const append = 'For Each I In S Do\nD.Add(I);\nEndDo;';
const fill = 'For Each Row In T Do\nRow.Code=1;\nEndDo;';
const callerCode = [
	'Procedure Test()', 'Сообщить("сервер");', 'S=New Array; S.Add(1); D=New Array;',
	append, 'T=New ValueTable; T.Columns.Add("Code");', fill, 'EndProcedure',
].join('\n');
const formCode = '&AtClient\nProcedure Test()\nMessage("не доказано");\n#If ThinClient Then\nMessage("клиент");\n#EndIf\nPredefinedValue("Catalog.X.Default");\nEndProcedure';

async function nativeFixture(format:'designer'|'edt', jar:string,withoutBsp=false) {
	const sharedBsp = format==='designer', designer = format==='designer', files:Record<string,string>={};
	const write=metadataWriter(async (p,text='')=>{ files[p]=text; return p; },format);
	const tag=(name:string,value:string|boolean)=> {
		const key=designer?name:name[0].toLowerCase()+name.slice(1);
		return `<${key}>${value}</${key}>`;
	};
	const modules=['Probe',...(withoutBsp?[]:[server,client,...(sharedBsp?[shared]:[])])];
	const children=modules.map(name=>designer?tag('CommonModule',name):tag('CommonModules','CommonModule.'+name));
	children.push(designer?tag('CommonForm','ProbeForm'):tag('CommonForms','CommonForm.ProbeForm'));
	await write('Configuration','Configuration',1,children.join(''),tag('CompatibilityMode','DontUse'));
	for (const [idx,name] of modules.entries()) {
		await write('CommonModule',name,2+idx,'',Object.entries({
			Global:false,Server:name!==client,ServerCall:false,ClientManagedApplication:name===client,
			ClientOrdinaryApplication:false,ExternalConnection:false,
		}).map(([field,value])=>tag(field,value)).join(''));
	}
	await write('CommonForm','ProbeForm',10,'',tag('FormType','Managed'));
	const prefix=designer?'':'src/';
	const module=(name:string)=>`${prefix}CommonModules/${name}/${designer?'Ext/':''}Module.bsl`;
	const form=`${prefix}CommonForms/ProbeForm/${designer?'Ext/Form/':''}Module.bsl`;
	files[designer?'CommonForms/ProbeForm/Ext/Form.xml':'src/CommonForms/ProbeForm/Form.form']=designer ?
		'<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.21"><Attributes/></Form>' :
		'<form:Form xmlns:form="http://g5.1c.ru/v8/dt/form"/>';
	if (!withoutBsp) {
		files[module(server)]='\uFEFF'+messageExport;
		files[module(client)]='\uFEFF'+messageExport;
		if (sharedBsp) {
			files[module(shared)]='\uFEFFПроцедура ДополнитьМассив(МассивПриемник, МассивИсточник, ТолькоУникальныеЗначения=Ложь) Экспорт\nКонецПроцедуры';
		}
	}
	files[module('Probe')]='\uFEFF'+callerCode;
	files[form]='\uFEFF'+formCode;
	files['.vscode/settings.json']=JSON.stringify({
		'1c-platform-tools.components.path.metadataJar':'',
		'1c-platform-tools.components.autoload.metadataJar':false,
		'1c-platform-tools.components.path.java':process.env.MD_SPARROW_JAVA??'java',
		'1c-platform-tools.components.autoload.java':false,
	});
	return {files,form,caller:module('Probe'),clientFile:module(client),sharedBsp,jar};
}

/** B4 (both formats) and the only B8/PD1 runtime control (Designer). */
export async function verifyTask119Import(moveFolder:MoveFolder,format:'designer'|'edt',jar:string) {
	const f=await nativeFixture(format,jar), ids=f.sharedBsp?[bsp,platform,previous]:[bsp];
	await withWorkspaceImport({files:f.files,moveFolder}, async ({current,root,pool,importScripts,start,scan,known})=>{
		assert.equal(known.project.layout.configuration?.format,format);
		await importScripts(ids); await start(); assert.ok(pool.data);
		const page=await scan(ids);
		const caller = keyOfPath(f.caller), formFile = keyOfPath(f.form);
		const row=(i:typeof page.items[number])=>[i.ruleId,keyOfPath(i.file),
			i.range.start.line,i.range.start.column,i.range.end.line,i.range.end.column];
		const expected=[
			[bsp,caller,2,1,2,9],
			[bsp,formFile,5,1,5,8],
			...(f.sharedBsp?[[bsp,caller,4,1,6,6],[platform,caller,8,1,10,6],[previous,formFile,7,1,7,16]]:[]),
		];
		assert.deepEqual(page.items.map(row).sort(),expected.sort(),JSON.stringify(page.items));
		const common=page.items.find(i=>keyOfPath(i.file)===caller && i.range.start.line===2);
		const form=page.items.find(i=>keyOfPath(i.file)===formFile && i.ruleId===bsp);
		assert.ok(common?.message.includes(server+'.СообщитьПользователю'));
		assert.ok(form?.message.includes(client+'.СообщитьПользователю'));
		if(f.sharedBsp){
			assert.ok(page.items.some(i=>i.message.includes(shared+'.ДополнитьМассив(D, S, Ложь)')));
			assert.ok(page.items.some(i=>i.ruleId===platform && i.message.includes('T.ЗаполнитьЗначения(1, "Code")')));
			const stored = await current.getIssues({projectKey:projectKeyOf(root)});
			assert.equal(stored.issues.length, expected.length);
			assert.ok(stored.issues.every(i=>i.fix===undefined));
		}
		const provider=vscode.Uri.file(path.join(root,f.clientFile)), target=vscode.Uri.file(path.join(root,f.form));
		await saveAndObserveBsl(current,provider,'\uFEFF'+messageExport.replace(' Экспорт',''));
		const local=await current.scanFiles(root,[target.toString()],[bsp]);
		assert.equal(local.actualTargets.length,1,JSON.stringify(local));
		assert.deepEqual(local.pairs.map(p=>[p.ruleId,p.status,p.issues]),[[bsp,'completed',0]],JSON.stringify(local.errors));
		const precise=await current.getIssues({ruleId:bsp,projectKey:projectKeyOf(root)});
		const targetUri=canonicalFileUri(target.toString());
		assert.deepEqual(precise.issues.filter(i=>canonicalFileUri(i.location.uri)===targetUri),[]);
		assert.deepEqual(precise.pairStates.filter(p=>canonicalFileUri(p.uri)===targetUri)
			.map(p=>[p.status,p.stale]),[['completed',false]]);

		assert.equal(local.pairs[0].targetKey,precise.pairStates.find(p=>canonicalFileUri(p.uri)===targetUri)?.targetKey);
		if(f.sharedBsp){
			await current.updateRuleSettings(root,[{ruleId:platform,patch:{options:{checkFillColumnValues:false}}}]);
			const after=await scan(ids);
			assert.deepEqual(after.items.map(row).sort(),expected.filter(r=>r[0]!==platform && !(r[0]===bsp && r[1]===formFile)).sort());

			// B8: cancel a real prospective provider read before its answer is published.
			// Unlike the existing generic lifecycle tests, this reaches the new BSL-export request.
			await saveAndObserveBsl(current,provider,'\uFEFF'+messageExport);
			const execute=pool.execute.bind(pool);
			let reached=0;
			pool.execute=(...args:Parameters<typeof execute>)=>{
				const request=args[3];
				args[3]=async (ruleId,sourceRequest)=>{
					const answer=await request(ruleId,sourceRequest);
					if(ruleId===bsp && sourceRequest.kind==='readRelated' &&
						canonicalFileUri(sourceRequest.uri)===canonicalFileUri(provider.toString())){
						reached++;
						current['scheduler'].cancelProject(projectKeyOf(root));
					}
					return answer;
				};
				return execute(...args);
			};
			try {
				const cancelled=await current.scanFiles(root,[target.toString()],[bsp]);
				assert.equal(reached,1,'отмена на фактическом readRelated провайдера');
				assert.equal(cancelled.status,'cancelled',JSON.stringify(cancelled));
				assert.deepEqual((await current.getIssues({ruleId:bsp,projectKey:projectKeyOf(root)})).issues
					.filter(i=>canonicalFileUri(i.location.uri)===targetUri),[]);
			} finally { pool.execute=execute; }
		}
	}, {prepare:async (_root,storage)=>verifiedJar115(storage,f.jar), afterService:stopMdSparrowResidents});

	if(format==='designer'){
		// A separate fixture with no BSP descriptors or sources at all, not just a private method.
		const empty=await nativeFixture(format,jar,true);
		await withWorkspaceImport({files:empty.files,moveFolder},async ({current,root,pool,importScripts,start,scan})=>{
			await importScripts([bsp]); await start(); assert.ok(pool.data);
			assert.deepEqual((await scan([bsp])).items,[]);
			const pairs=(await current.getIssues({ruleId:bsp,projectKey:projectKeyOf(root)})).pairStates;
			assert.deepEqual(pairs.map(p=>[canonicalFileUri(p.uri),p.ruleId,p.status,p.stale]).sort(),
				[empty.caller,empty.form].map(file=>[canonicalFileUri(vscode.Uri.file(path.join(root,file)).toString()),bsp,'completed',false]).sort());
		}, {prepare:async (_root,storage)=>verifiedJar115(storage,jar),afterService:stopMdSparrowResidents});
	}
}
