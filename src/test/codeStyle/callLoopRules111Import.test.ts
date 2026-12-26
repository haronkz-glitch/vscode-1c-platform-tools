import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { verifyMissingCapability, withWorkspaceImport, type MoveFolder } from './workspaceImportFixture';
import { metadataRuntime } from './roleRightsFormats';

const client = 'form-server-call-in-loop', server = 'bsp-single-read-in-loop', legacy = 'form-data-by-value-to-server';
const formLines = (withMetadata: boolean) => [
	'&AtClient', 'Procedure Click(Rows)', '    For Each Row In Rows Do',
	'        RefreshPrice(1);', '        RefreshTotals();', ...(withMetadata ? ['        ServerTools.RefreshRemote();'] : []), '    EndDo;',
	'    SaveSheet(New SpreadsheetDocument);', 'EndProcedure',
	'&AtServerNoContext', 'Procedure RefreshPrice(Val Row)', 'EndProcedure',
	'&AtServer', 'Procedure RefreshTotals()', 'EndProcedure',
	'&AtServerNoContext', 'Procedure SaveSheet(Val Sheet)', 'EndProcedure',
];
const serviceText = ['Procedure ReadRows(Rows)', '    For Each Row In Rows Do',
	'        Code = Common.ObjectAttributeValue(Row, "Code");', '    EndDo;', 'EndProcedure'];
const moduleText = ['Function ObjectAttributeValue(Ref, Name) Export', 'EndFunction',
	'Function ObjectsAttributeValue(Refs, Name) Export', 'EndFunction'];
interface LoopFixture {
	files: Record<string,string>; formFile: string; serviceFile: string; formText: string[];
}
function loopFixture(format: 'designer' | 'edt', withMetadata: boolean): LoopFixture {
	const designer = format === 'designer', formText = formLines(withMetadata);
	const files: Record<string,string> = {};
	const descriptor = (kind: string, name: string, n: number, props: Record<string,string> = {}, children: [string,string][] = []) => {
		const uuid = '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
		const lower = (k: string) => k === 'HTTPService' ? 'httpService' : k[0].toLowerCase() + k.slice(1);
		const tags = Object.entries({ Name:name, ...props }).map(([k,v]) => {
			const tag = designer ? k : lower(k); return '<'+tag+'>'+v+'</'+tag+'>';
		}).join('');
		const nested = children.map(([k,v]) => designer ? '<'+k+'>'+v+'</'+k+'>' :
			'<'+lower(k)+'s>'+k+'.'+v+'</'+lower(k)+'s>').join('');
		const group = kind === 'Configuration' ? '' : kind+'s/';
		if (designer) {
			files[group+(kind === 'Configuration' ? 'Configuration' : name)+'.xml'] =
				'<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.21"><'+kind+' uuid="'+uuid+
				'"><Properties>'+tags+'</Properties><ChildObjects>'+nested+'</ChildObjects></'+kind+'></MetaDataObject>';
		} else {
			const filename = kind === 'Configuration' ? 'Configuration' : name;
			files['src/'+group+filename+'/'+filename+'.mdo'] = '<mdclass:'+kind+' xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="'+
				uuid+'">'+tags+nested+'</mdclass:'+kind+'>';
		}
	};
	const modulePath = (group: string, name: string) => (designer ? '' : 'src/')+group+'/'+name+'/' +
		(designer ? group==='CommonForms' ? 'Ext/Form/' : 'Ext/' : '') + 'Module.bsl';
	const formFile = modulePath('CommonForms','Editor'), serviceFile = modulePath('HTTPServices','ReadService');
	const children: [string,string][] = [['CommonForm','Editor']];
	if (withMetadata) {
		children.push(['HTTPService','ReadService'],['CommonModule','Common'],['CommonModule','ServerTools']);
		descriptor('HTTPService','ReadService',3);
		const flags = {Global:'false',Server:'true',ServerCall:'false',ClientManagedApplication:'false',
			ClientOrdinaryApplication:'true',ExternalConnection:'true'};
		descriptor('CommonModule','Common',4,flags);
		descriptor('CommonModule','ServerTools',5,{...flags,ServerCall:'true',ClientOrdinaryApplication:'false',ExternalConnection:'false'});
		files[serviceFile] = '\uFEFF'+serviceText.join('\n');
		files[modulePath('CommonModules','Common')] = '\uFEFF'+moduleText.join('\n');
		files[modulePath('CommonModules','ServerTools')] = '\uFEFFProcedure RefreshRemote() Export\nEndProcedure';
	}
	descriptor('Configuration','Loops',1,{},children);
	descriptor('CommonForm','Editor',2,{FormType:'Managed'});
	if (designer) { files['CommonForms/Editor/Ext/Form.xml'] = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.21"><Attributes/></Form>'; }
	else { files['src/CommonForms/Editor/Form.form'] = '<form:Form xmlns:form="http://g5.1c.ru/v8/dt/form"/>'; }
	files[formFile] = '\uFEFF'+formText.join('\n');
	return {files,formFile,serviceFile,formText};
}

/** A private workspace: file watchers from unrelated integration cases never see this fixture. */
export async function verifyCallLoopImports(moveFolder: MoveFolder,
	format: 'designer' | 'edt') {
	const jar = process.env.MD_SPARROW_JAR;
	const {files,formFile,serviceFile,formText} = loopFixture(format,!!jar);
	await withWorkspaceImport({files, moveFolder}, async ({current, root, pool, importScripts, start, scan}) => {
		if (format === 'designer') { await verifyMissingCapability('analyzeBslCalls', [client, server]); }
		await importScripts([client, server, legacy]);
		await start(); assert.ok(pool.data);
		for (const selected of format === 'designer' ? [[client], [server], [client, server, legacy]] : [[client, server, legacy]]) {
			await current.updateRuleSelection(root, [client, server, legacy].map(id => ({ruleIds: [id], enabled: selected.includes(id)})));
			const page = await scan(selected);
			const projected = page.items.map(i => {
				const file = i.file.split(path.sep).join('/');
				assert.equal(file.toLowerCase(), (i.ruleId === server ? serviceFile : formFile).toLowerCase());
				assert.equal(i.sourceKind, i.ruleId === server ? 'bsl' : 'form');
				assert.equal(i.range.start.line, i.range.end.line);
				const line = (i.ruleId === server ? serviceText : formText)[i.range.start.line - 1];
				return [i.ruleId, line.slice(i.range.start.column - 1, i.range.end.column - 1)].join(':');
			}).sort();
			assert.deepEqual(projected, [
				...(selected.includes(client) ? [client + ':RefreshPrice', client + ':RefreshTotals'] : []),
				...(selected.includes(client) && jar ? [client + ':RefreshRemote'] : []),
				...(selected.includes(server) && jar ? [server + ':ObjectAttributeValue'] : []),
				...(selected.includes(legacy) ? [legacy + ':New SpreadsheetDocument'] : []),
			].sort());
		}
	}, {prepare: root => { if (jar) { const runtime = metadataRuntime(root, jar); return () => runtime.mock.restore(); } }});
}
