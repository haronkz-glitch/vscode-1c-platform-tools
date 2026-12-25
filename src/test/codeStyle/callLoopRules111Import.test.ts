import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { refreshProjects } from '../../shared/workspaceProjects';
import * as contracts from '../../features/codeStyle/contracts/rule';
import * as targets from '../../features/codeStyle/contracts/targets';
import * as diagnostics from '../../features/codeStyle/contracts/diagnostics';
import * as versions from '../../features/codeStyle/core/ruleCatalog/ruleVersions';
import type * as validation from '../../features/codeStyle/core/ruleCatalog/validateRule';
import { projectKeyOf } from '../../features/codeStyle/core/identity';
import { builtinRules } from '../../features/codeStyle/rules/registerRules';
import { CodeStyleService } from '../../features/codeStyle/service';
import { UserRuleLoader } from '../../features/codeStyle/userRules/userRuleLoader';
import { UserRuleStorage } from '../../features/codeStyle/userRules/userRuleStorage';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { cleanupTestWorkspace, createTestWorkspace } from '../fixtures/helpers/testWorkspace';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { loadSubject } from './loadSubject';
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

interface Item {
	ruleId: string; file: string; sourceKind: string;
	range: { start: { line: number; column: number }; end: { line: number; column: number } };
}
const script = (id: string) => vscode.Uri.file(fixturePath('../../../user-rules', id + '.js'));

/** A private workspace: file watchers from unrelated integration cases never see this fixture. */
export async function verifyCallLoopImports(moveFolder: (index: number, remove: number, ...added: { uri: vscode.Uri }[]) => Promise<void>,
	format: 'designer' | 'edt') {
	const jar = process.env.MD_SPARROW_JAR;
	const {files,formFile,serviceFile,formText} = loopFixture(format,!!jar);
	const root = await createTestWorkspace({ template:'empty-project', customFiles:files });
	const storage = await createTestWorkspace({ template: 'empty-project' }), globalStorageUri = vscode.Uri.file(storage);
	const context = { ...createMockExtensionContext(root, fixturePath('../../..')), globalStorageUri, globalStoragePath: storage };
	const cfg = vscode.workspace.getConfiguration('1c-platform-tools'), auto = 'codeStyle.scanOnSave', rules = 'codeStyle.projectRules';
	const prevAuto = cfg.inspect(auto)?.globalValue, prevRules = cfg.inspect(rules)?.globalValue;
	const index = vscode.workspace.workspaceFolders!.length;
	const runtime = jar ? metadataRuntime(root, jar) : undefined;
	let installed = false, loader: UserRuleLoader | undefined, service: CodeStyleService | undefined;
	const pool = new WorkerPool(fixturePath('../../../out/codeStyle/worker.js'), 1, undefined, fixturePath('../../../out/codeStyle/dispatcher.js'));
	try {
		await cfg.update(auto, false, vscode.ConfigurationTarget.Global);
		await cfg.update(rules, { [projectKeyOf(root)]: Object.fromEntries(builtinRules.map(r => [r.id, { enabled: false }])) }, vscode.ConfigurationTarget.Global);
		await moveFolder(index, 0, { uri: vscode.Uri.file(root) });
		installed = true;
		await refreshProjects();
		const current = service = new CodeStyleService(context, pool, false);
		await current['events']['projects'].ready;
		current['events'].knownProject(projectKeyOf(root))!.watchers?.dispose();
		loader = new UserRuleLoader(new UserRuleStorage(globalStorageUri), current);
		assert.deepEqual(await loader.restore(), { loaded: 0, errors: [] });
		const old = await loadSubject<typeof validation>('core/ruleCatalog/validateRule.ts', {
			'../../contracts/diagnostics': diagnostics, '../../contracts/targets': targets, './ruleVersions': versions,
			'../../contracts/rule': { ...contracts, RULE_CONTEXT_METHODS: contracts.RULE_CONTEXT_METHODS.filter(name => name !== 'analyzeBslCalls') },
		});
		for (const id of [client, server]) {
			const definition: contracts.RuleDefinition = require(script(id).fsPath);
			assert.throws(() => old.validateRule(definition), /requires.*analyzeBslCalls/u);
			assert.equal((await loader.importScript(script(id))).status, 'added');
		}
		assert.equal((await loader.importScript(script(legacy))).status, 'added');
		assert.deepEqual(current.listRules().filter(r => [client, server, legacy].includes(r.id)).map(r => r.origin), ['user','user','user']);
		await pool.start(); await pool.storeClient!.ready();
		assert.ok(pool.storeClient!.worker && pool.dispatcher && pool.data && pool['slots'][0].instance!.worker.threadId > 0);
		for (const selected of format === 'designer' ? [[client], [server], [client, server, legacy]] : [[client, server, legacy]]) {
			await current.updateRuleSelection(root, [client, server, legacy].map(id => ({ruleIds: [id], enabled: selected.includes(id)})));
			const scanned = await current.scanProject(root);
			assert.equal(scanned.status, 'completed', JSON.stringify(scanned.errors));
			const result = await current.dispatch('listIssues', {action: 'listIssues', detail: 'full',
				filters: {ruleIds: selected}}, root, 'codeStyle_getIssues');
			assert.equal(result.success, true, JSON.stringify(result.error));
			const page = result.data as unknown as { status: string; items: Item[]; hasMore: boolean };
			assert.equal(page.status, 'ready'); assert.equal(page.hasMore, false);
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
	} finally {
		loader?.dispose(); if (service) { await service.dispose(); } else { await pool.dispose(); }
		if (installed) { await moveFolder(index, 1); await refreshProjects(); }
		runtime?.mock.restore();
		await cfg.update(rules, prevRules, vscode.ConfigurationTarget.Global);
		await cfg.update(auto, prevAuto, vscode.ConfigurationTarget.Global);
		await cleanupTestWorkspace(storage); await cleanupTestWorkspace(root);
	}
}
