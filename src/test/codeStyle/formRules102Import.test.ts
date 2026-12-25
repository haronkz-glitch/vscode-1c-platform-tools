import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import * as nodeModule from 'node:module';
import * as util from 'node:util';
import * as buffer from 'node:buffer';
import * as crypto from 'node:crypto';
import * as syncFs from 'node:fs';
import * as vscode from 'vscode';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { loadSubject } from './loadSubject';
import * as contracts from '../../features/codeStyle/contracts/rule';
import * as targets from '../../features/codeStyle/contracts/targets';
import * as diagnostics from '../../features/codeStyle/contracts/diagnostics';
import * as versions from '../../features/codeStyle/core/ruleCatalog/ruleVersions';
import type * as validator from '../../features/codeStyle/core/ruleCatalog/validateRule';
import type * as registries from '../../features/codeStyle/core/ruleCatalog/ruleRegistry';
import * as identity from '../../features/codeStyle/core/stableIdentity';
import * as modules from '../../features/codeStyle/userRules/ruleModule';
import * as builtin from '../../features/codeStyle/rules/registerRules';
import * as sourceError from '../../features/codeStyle/core/sourceError';
import type * as workers from '../../features/codeStyle/workers/workerRules';
import type * as loaders from '../../features/codeStyle/userRules/userRuleLoader';
import { UserRuleStorage } from '../../features/codeStyle/userRules/userRuleStorage';
import type { CodeStyleService } from '../../features/codeStyle/service';
import type { ModuleBinding } from '../../features/codeStyle/core/requests/targetData';
import { runTarget } from '../../features/codeStyle/execution/targetRunner';
import { createFormModel } from '../../features/codeStyle/analysis/forms/formModel';
import { selectFormParts } from '../../features/codeStyle/analysis/forms/formSelection';
import * as log from '../../shared/logger';
import * as trust from '../../shared/workspaceTrust';
import { effective, environment, token } from './helpers';

/** Built-ins and the validator both use the version of the simulated release. */
async function runtime(release: string) {
	const registerRules = (registry: registries.RuleRegistry) =>
		registry.registerBuiltins(builtin.builtinRules.map(rule => ({ ...rule, minPlatformToolsVersion: release })));
	const validation = await loadSubject<typeof validator>('core/ruleCatalog/validateRule.ts', {
		'../../contracts/diagnostics':diagnostics, '../../contracts/rule':contracts, '../../contracts/targets':targets,
		'./ruleVersions':{...versions, PLATFORM_TOOLS_VERSION:release},
	});
	const catalog = await loadSubject<typeof registries>('core/ruleCatalog/ruleRegistry.ts', {
		'./validateRule':validation, '../stableIdentity':identity,
	});
	const fileModules = await loadSubject<typeof modules>('userRules/ruleModule.ts', {
		'node:buffer':buffer,'node:crypto':crypto,'node:fs':syncFs,'../core/ruleCatalog/validateRule':validation,
	});
	// loadSubject has an explicit-import resolver instead of require.cache; keep the real Node cleanup.
	const moduleBoundary = {...fileModules,forgetRuleModule:modules.forgetRuleModule};
	const imports = await loadSubject<typeof loaders>('userRules/userRuleLoader.ts', {
		'node:module':nodeModule,'node:path':path,'node:util':util,'./ruleModule':moduleBoundary,
		'../../../shared/logger':log,'../../../shared/workspaceTrust':trust,
	},{__filename});
	const compute = await loadSubject<typeof workers>('workers/workerRules.ts', {
		'node:module':nodeModule,'../core/ruleCatalog/ruleRegistry':catalog,'../core/sourceError':sourceError,
		'../rules/registerRules':{ registerRules },'../userRules/ruleModule':moduleBoundary,
	},{__filename});
	return {catalog,imports,compute,registerRules};
}
const ids = ['form-data-by-value-to-server','form-dynamic-list-ref'] as const;
suite('Task 102 A6: независимый импорт реальных пользовательских JS и допуск в Compute',()=>{
	for (const release of ['0.9.40-rev17','0.9.40-rev18']) {
		test(release+': штатное хранилище, реестр и вызов WorkerRules', async function () {
			this.timeout(60000);
			const impl = await runtime(release);
			const e = await environment();
			try {
				for (const id of ids) {
					const directory=await fs.mkdtemp(path.join(os.tmpdir(),'task102-import-'));
					const storage=new UserRuleStorage(vscode.Uri.file(directory));
					const registry=new impl.catalog.RuleRegistry(); impl.registerRules(registry);
					const worker=new impl.compute.WorkerRules();
					const service = {
						userRuleImportTarget:(name:string)=>registry.get(name),
						addUserRule:(d:contracts.RuleDefinition,b:ModuleBinding)=>registry.addUserRules([d],new Map([[d.id,b]])),
					} as unknown as CodeStyleService;
					const loader=new impl.imports.UserRuleLoader(storage,service);
					try {
						assert.deepEqual(await loader.restore(),{loaded:0,errors:[]});
						assert.ok(ids.every(n=>!registry.get(n)));
						const source=vscode.Uri.file(fixturePath('..','..','..','user-rules',id+'.js'));
						if(release==='0.9.40-rev17'){
							await assert.rejects(loader.importScript(source),/minPlatformToolsVersion/);
							assert.deepEqual(await storage.list(),[]); assert.ok(!registry.get(id));
							assert.throws(()=>worker.load({kind:'module',id,path:source.fsPath,fingerprint:modules.fingerprint(source.fsPath),definitionRevision:1}),/minPlatformToolsVersion/);
							continue;
						}
						assert.equal((await loader.importScript(source)).status,'added');
						const binding=registry.bindingOf(id),files=await storage.list();
						assert.ok(binding?.kind==='module'); assert.equal(registry.originOf(id),'user');
						assert.equal(registry.get(id)?.area,'forms'); assert.ok(!registry.get(ids.find(n=>n!==id)!));
						assert.equal(files.length,1); assert.equal(binding.path,files[0].fsPath);
						assert.equal(binding.fingerprint,modules.fingerprint(source.fsPath));
						const rule=worker.load(binding);
						assert.equal(rule.id,id); assert.equal(rule.execution,'worker');
						const targetUri=vscode.Uri.file(path.join(e.dir,'Form.xml')).toString();
						const moduleUri=vscode.Uri.file(path.join(e.dir,'Module.bsl')).toString();
						const target={...e.target,sourceKind:'form' as const,uri:targetUri,form:{own:true,descriptorUri:targetUri,moduleUri}};
						const settings={...effective,area:'forms' as const,category:rule.category,
							options:Object.fromEntries(Object.entries(rule.options??{}).map(([k,o])=>[k,o.default]))};
						const data={project:e.project,target,targetUri,sourceVersion:'1',prefetched:{}};
						const [pair]=await runTarget(data,[{...binding,settings}],()=>rule,token,()=>token,async (_id,request)=>{
							if(request.kind==='resolveLocations'){return request.uris.map(u=>[u,u] as [string,string]);}
							if(request.kind==='readRelated'){return {uri:moduleUri,version:'1',text:
								'&AtClient\nProcedure Click()\nShowQueryBox(New SpreadsheetDocument);\nSave(New SpreadsheetDocument);\nEndProcedure\n&AtServerNoContext\nProcedure Save(X)\nEndProcedure'};}
							if(request.kind==='readFormParts'){return selectFormParts(createFormModel({attributes:[],items:[],parameters:[],commands:[],events:[]},true),request.selection,()=>{});}
							throw Error('Неожиданное чтение '+request.kind);
						});
						assert.equal(pair.status,'completed',JSON.stringify(pair.error));
						assert.equal(pair.issues.length,id===ids[0]?1:0);
						assert.equal(pair.unchecked?.length ?? 0,0);
						worker.invalidate(id,binding.definitionRevision);
					} finally {loader.dispose(); await fs.rm(directory,{recursive:true,force:true});}
				}
			} finally { await e.cleanup(); }
		});
	}
});
