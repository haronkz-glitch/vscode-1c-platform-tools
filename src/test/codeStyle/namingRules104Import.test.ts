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
import { CodeStyleEngine, createConfigurationCache, type WorkerExecution } from '../../features/codeStyle/execution/engine';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import * as log from '../../shared/logger';
import * as trust from '../../shared/workspaceTrust';
import { effective, environment, token, rule } from './helpers';

const ids = ['procedure-name-action', 'variable-parameter-naming'] as const;
const scripts = ids.map(id => vscode.Uri.file(fixturePath('..','..','..','user-rules',id+'.js')));

/** Actual loader and worker admission. For old rev17 simulate only absence of new capabilities. */
async function runtime(old: boolean) {
	const validation = await loadSubject<typeof validator>('core/ruleCatalog/validateRule.ts', {
		'../../contracts/diagnostics':diagnostics, '../../contracts/rule':old ? {
			...contracts, RULE_CONTEXT_METHODS:contracts.RULE_CONTEXT_METHODS.filter(n => !['analyzeWords','analyzeBslNames'].includes(n)),
		} : contracts, '../../contracts/targets':targets, './ruleVersions':versions,
	});
	const catalog = await loadSubject<typeof registries>('core/ruleCatalog/ruleRegistry.ts', {
		'./validateRule':validation, '../stableIdentity':identity,
	});
	const fileModules = await loadSubject<typeof modules>('userRules/ruleModule.ts', {
		'node:buffer':buffer,'node:crypto':crypto,'node:fs':syncFs,'../core/ruleCatalog/validateRule':validation,
	});
	const moduleBoundary = {...fileModules,forgetRuleModule:modules.forgetRuleModule};
	const imports = await loadSubject<typeof loaders>('userRules/userRuleLoader.ts', {
		'node:module':nodeModule,'node:path':path,'node:util':util,'./ruleModule':moduleBoundary,
		'../../../shared/logger':log,'../../../shared/workspaceTrust':trust,
	},{__filename});
	const compute = await loadSubject<typeof workers>('workers/workerRules.ts', {
		'node:module':nodeModule,'../core/ruleCatalog/ruleRegistry':catalog,'../core/sourceError':sourceError,
		'../rules/registerRules':builtin,'../userRules/ruleModule':moduleBoundary,
	},{__filename});
	return {catalog,imports,compute};
}

suite('Task 104: независимый импорт и реальный Host fallback', () => {
	for (const old of [true,false]) {
		test('Отбор capabilities, старый allowlist=' + old, async function () {
			this.timeout(60000);
			const impl = await runtime(old);
			for (const order of [[0,1],[1,0]]) {
				const directory = await fs.mkdtemp(path.join(os.tmpdir(),'task104-import-'));
				const storage = new UserRuleStorage(vscode.Uri.file(directory));
				const registry = new impl.catalog.RuleRegistry(); builtin.registerRules(registry);
				const worker = new impl.compute.WorkerRules();
				const service = {
					userRuleImportTarget:(name:string)=>registry.get(name),
					addUserRule:(d:contracts.RuleDefinition,b:ModuleBinding)=>registry.addUserRules([d],new Map([[d.id,b]])),
				} as unknown as CodeStyleService;
				const loader = new impl.imports.UserRuleLoader(storage,service);
				try {
					assert.deepEqual(await loader.restore(),{loaded:0,errors:[]});
					assert.ok(ids.every(n=>!registry.get(n)));
					let loaded = 0;
					for(const i of order) {
						const id = ids[i], source = scripts[i];
						if (old) {
							await assert.rejects(loader.importScript(source), /requires.*analyzeBslNames/u);
							assert.throws(()=>worker.load({kind:'module',id,path:source.fsPath,
								fingerprint:modules.fingerprint(source.fsPath),definitionRevision:1}), /requires.*analyzeBslNames/u);
							assert.deepEqual(await storage.list(),[]);
							continue;
						}
						assert.equal((await loader.importScript(source)).status,'added');
						const binding=registry.bindingOf(id);
						assert.ok(binding?.kind==='module');
						assert.equal(registry.originOf(id),'user');
						assert.equal((await storage.list()).length,++loaded);
						assert.equal(binding.fingerprint,modules.fingerprint(source.fsPath));
						const loadedRule=worker.load(binding);
						assert.equal(loadedRule.id,id);
						assert.equal(loadedRule.defaultSeverity,'warning');
						assert.equal(loadedRule.execution,'worker');
						if (loaded===1) { assert.ok(!registry.get(ids[1-i])); }
						worker.invalidate(id,binding.definitionRevision);
					}
					if (!old) {
						assert.equal(registry.list().filter(r=>ids.includes(r.id as typeof ids[number])).length,2);
						const settings = { ...effective, options:{ checkInitialCapital:false } };
						assert.deepEqual(registry.select({enabled:true,rules:{
							[ids[0]]:effective,[ids[1]]:{...settings,enabled:false},
						}} as unknown as Parameters<typeof registry.select>[0],{ruleIds:ids}).map(r=>r.id),[ids[0]]);
						loader.dispose();
						const restored = new impl.catalog.RuleRegistry();
						const another = new impl.imports.UserRuleLoader(storage,{
							...service, userRuleImportTarget:(name:string)=>restored.get(name),
							addUserRule:(d:contracts.RuleDefinition,b:ModuleBinding)=>restored.addUserRules([d],new Map([[d.id,b]])),
						} as unknown as CodeStyleService);
						try {
							assert.deepEqual(await another.restore(),{loaded:2,errors:[]});
							assert.deepEqual(restored.list().map(r=>r.id).sort(),[...ids].sort());
						} finally { another.dispose(); }
					}
				} finally { loader.dispose(); await fs.rm(directory,{recursive:true,force:true}); }
			}
		});
	}

	test('Смешанная пачка с host rule и отдельный режим без runtime: no reads, skipped, neighbor completes', async () => {
		const e = await environment();
		try {
			const definitions = scripts.map(source => modules.exportedRule(require(source.fsPath)).rule);
			const neighbor = rule('host-naming-probe', { execution:'host', async check(ctx) {
				assert.deepEqual(await ctx.analyzeBslNames({section:'methods'}),{status:'skipped',section:'methods',reason:'worker-required'});
				assert.deepEqual(await ctx.analyzeWords(['Загрузка']),{status:'skipped',reason:'worker-required'});
				return [];
			} });
			const active = [...definitions,neighbor];
			const settings = Object.fromEntries(active.map(r => [r.id,{
				...effective, options:Object.fromEntries(Object.entries(r.options??{}).map(([key,value])=>[key,value.default])),
			}]));
			const provider = new BslSourceProvider();
			provider.read = async () => assert.fail('Host fallback must not read target');
			const runtime: WorkerExecution = {
				runId:'test', bindings:new Map(definitions.map((r,i)=>[r.id,{
					kind:'module' as const,id:r.id,definitionRevision:1,path:scripts[i].fsPath,fingerprint:modules.fingerprint(scripts[i].fsPath),
				}])),
				pool:{execute:async()=>assert.fail('Mixed binding group must not dispatch to Worker')} as unknown as WorkerExecution['pool'],
				dispatch:(_token,start)=>start(),
			};
			for(const useRuntime of [runtime,undefined]) {
				const result=await new CodeStyleEngine().checkTarget(e.project,e.target,provider,active,settings,token,()=>0,
					()=>token,createConfigurationCache(),useRuntime);
				assert.deepEqual(result.pairs.map(p=>[p.ruleId,p.status]).sort(),[
					[neighbor.id,'completed'],[ids[0],'skipped'],[ids[1],'skipped'],
				]);
			}
		} finally { await e.cleanup(); }
	});
});
