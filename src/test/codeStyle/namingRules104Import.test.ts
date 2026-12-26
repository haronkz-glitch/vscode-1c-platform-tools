import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import * as vscode from 'vscode';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import * as contracts from '../../features/codeStyle/contracts/rule';
import * as versions from '../../features/codeStyle/core/ruleCatalog/ruleVersions';
import * as modules from '../../features/codeStyle/userRules/ruleModule';
import * as builtin from '../../features/codeStyle/rules/registerRules';
import { UserRuleStorage } from '../../features/codeStyle/userRules/userRuleStorage';
import type { CodeStyleService } from '../../features/codeStyle/service';
import type { ModuleBinding } from '../../features/codeStyle/core/requests/targetData';
import { CodeStyleEngine, createConfigurationCache, type WorkerExecution } from '../../features/codeStyle/execution/engine';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import { effective, environment, token, rule } from './helpers';
import { userRuleImportFixture } from './userRuleImportFixture';

const ids = ['procedure-name-action', 'variable-parameter-naming'] as const;
const scripts = ids.map(id => vscode.Uri.file(fixturePath('..','..','..','user-rules',id+'.js')));

/** Actual loader and worker admission. At the current version simulate only absence of capabilities. */
function runtime(old: boolean) {
	return userRuleImportFixture(old ? {
		...contracts, RULE_CONTEXT_METHODS:contracts.RULE_CONTEXT_METHODS.filter(n => !['analyzeWords','analyzeBslNames'].includes(n)),
	} : contracts, versions, builtin.registerRules, __filename);
}

suite('Task 104: независимый импорт и реальный Host fallback', () => {
	for (const old of [true,false]) {
		test('Отбор capabilities, старый allowlist=' + old, async function () {
			this.timeout(60000);
			const impl = await runtime(old);
			const originalScripts = await Promise.all(scripts.map(source => fs.readFile(source.fsPath)));
			for (const order of old ? [[0,1]] : [[0,1],[1,0]]) {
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
							assert.deepEqual(ids.map(n=>registry.get(n)),[undefined,undefined]);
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
				assert.deepEqual(await Promise.all(scripts.map(source => fs.readFile(source.fsPath))), originalScripts);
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
