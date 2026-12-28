import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import type { SourceRequest, WorkerPair } from '../../features/codeStyle/core/requests/targetData';
import type { CommonModuleFlags } from '../../features/codeStyle/analysis/bsl/types';
import { descriptor, flags, clientFlags } from './task119Fixtures';
import { effective } from './helpers';

const once = (source:string, needle:string | RegExp, inject:string) => {
	const pattern = typeof needle === 'string' ? needle : new RegExp(needle.source, 'g');
	assert.equal(source.split(pattern).length,2,String(needle));
	return source.replace(pattern, match => match+inject);
};

suite('Task 119: физический Compute cache B5',()=>{
	test('Один parse/index на снимок у нескольких callers и старого SDK; новое содержимое, identity и отмена',async function () {
		this.timeout(20_000);
		const bundle=fixturePath('../../../out/codeStyle/worker.js'), probe=fixturePath('codeStyle','task119-cache-probe.cjs');
		const legacyProbe=fixturePath('codeStyle','task119-cache-legacy.cjs');
		const source=await fs.readFile(bundle,'utf8');
		// Measure actual provider builds and one caller parse/index/scope independently, not Data reads.
		// The cancelled attempt flips the actual task cancellation flag inside index construction.
		const testSource=once(once(once(once(source,'function analyzeBsl(source, cancellation) {',
			'Atomics.add(probeCounts,source.uri.endsWith("/Tool/Ext/Module.bsl")?0:3,1);'),
			/function commonMethodSnapshot\(analysis, check\d*\) \{/,
			'if(analysis.model?.uri.endsWith("/Tool/Ext/Module.bsl")){Atomics.add(probeCounts,1,1); if(Atomics.exchange(probeCounts,2,0)) Atomics.store(activeFlags(),0,1);}'),
			/function indexModel\(model, check\d*\) \{/,'if(!model.uri.endsWith("/Tool/Ext/Module.bsl")) Atomics.add(probeCounts,4,1);'),
			'function methodScope(m, ix, signatureOnly = false) {','if(m.name.text==="Run") Atomics.add(probeCounts,5,1);');
		const counts=new Int32Array(new SharedArrayBuffer(24));
		const identity={generation:1,workerInstanceId:1};
		const worker=new Worker(`
			const {parentPort,workerData}=require('node:worker_threads');
			const {compileFunction}=require('node:vm'), {createRequire}=require('node:module'), path=require('node:path');
			const probeCounts=new Int32Array(workerData.probeCounts); let taskFlags;
			parentPort.on('message',msg=>{ if(msg.type==='execute') taskFlags=new Int32Array(msg.flags); });
			const run=compileFunction(workerData.code,['require','module','exports','__filename','__dirname','probeCounts','activeFlags'],{filename:workerData.bundle});
			run(createRequire(workerData.bundle),module,module.exports,workerData.bundle,path.dirname(workerData.bundle),probeCounts,()=>taskFlags);
		`,{eval:true,workerData:{...identity,probeCounts:counts.buffer,bundle,code:testSource}});
		const root=path.resolve('src/test/fixtures/codeStyle/standalone'), uri=(rel:string)=>pathToFileURL(path.join(root,rel)).href;
		const providerUri=uri('CommonModules/Tool/Ext/Module.bsl'), providerFile=uri('CommonModules/Tool.xml');
		let active:{taskId:number;body:string;uri:string;version:string;script:string;project:string;source:string;
			caller:CommonModuleFlags;dirty:boolean; ok:(pairs:WorkerPair[])=>void;fail:(error:unknown)=>void};
		let ready:()=>void, failReady:(error:unknown)=>void;
		const initialized=new Promise<void>((resolve,reject)=>{ready=resolve;failReady=reject;});
		let nextId=0, reads=0;
		const fail=(error:unknown)=>active ? active.fail(error) : failReady(error);
		worker.on('error',fail);
		worker.on('exit',code=>{ if(code!==0){ fail(Error('Compute worker '+code)); } });
		worker.on('message',msg=>{
			try {
				if(msg.type==='ready'){ ready(); return; }
				assert.equal(msg.taskId,active.taskId);
				if(msg.type==='result'){active.ok(msg.pairs);return;}
				assert.equal(msg.type,'sourceRequest',JSON.stringify(msg));
				const q=msg.request as SourceRequest;
				let value:unknown;
				switch(q.kind){
					case 'readTarget': value={kind:'bsl',uri:active.uri,version:'caller',text:active.body}; break;
					case 'readCommonModuleFlags': value={flags:active.caller,uris:[]}; break;
					case 'readMetadataProperties': value=descriptor('Tool',{...clientFlags,server:true},providerFile,active.source); break;
					case 'resolveLocations': value=active.dirty?[]:q.uris.map(u=>[u,u]); break;
					case 'readRelated':
						assert.equal(q.uri,providerUri); reads++;
						value={uri:providerUri,version:active.version,text:active.script};break;
					default: throw Error('Unexpected Compute source request '+JSON.stringify(q));
				}
				worker.postMessage({...identity,taskId:active.taskId,type:'sourceResponse',requestId:msg.requestId,ok:true,value});
			}catch(error){fail(error);}
		});
		const original='Procedure Ping() Export\nEndProcedure\nProcedure Second() Export\nEndProcedure';
		const changed=original.replace('Second() Export','Second()');
		const run=(options:{version?:string;script?:string;project?:string;source?:string;caller?:CommonModuleFlags;order?:'legacyFirst'|'futureFirst';dirty?:true}={})=>{
			const taskId=++nextId, targetUri=uri(`CommonModules/Target${taskId}/Ext/Module.bsl`), project=options.project??'p1';
			const body='Procedure Run()\nProbe();\n'+(options.order?'#If Server Then\nTool.Ping();\n#EndIf\n':'')+'EndProcedure';
			const binding=(id:string,path:string)=>({kind:'module',path,fingerprint:fingerprint(path),id,definitionRevision:1,
				settings:{...effective,options:{}}});
			const future=binding('task119-cache-probe',probe), legacy=binding('task119-cache-legacy',legacyProbe);
			const rules=options.order==='legacyFirst'?[legacy,future]:options.order==='futureFirst'?[future,legacy]:[future];
			counts.fill(0,3);
			return new Promise<WorkerPair[]>((ok,fail)=>{
				active={taskId,body,uri:targetUri,script:options.script??original,version:options.version??'1',project,
					caller:options.caller??flags,source:options.source??'base',dirty:!!options.dirty,ok,fail};
				worker.postMessage({...identity,type:'execute',taskId,flags:new SharedArrayBuffer(4*(rules.length+1)),task:{
					runId:'b5',project:{key:project,root,candidate:false,excludedRoots:[],layout:{configuration:{dir:root,format:'designer'},
						others:[],extensions:[],testExtensions:[],processors:[],reports:[],testProcessors:[],externals:[],subProjects:[]}},
					targetUri,target:{projectKey:project,targetKey:'target'+taskId,sourceKey:'base',format:'designer',uri:targetUri,sourceKind:'bsl',sourceRoot:root},
					sourceVersion:'caller',prefetched:{},rules,
				}});
			});
		};
		const verify=(pairs:WorkerPair[],contexts: string[],states=['present','present'],depends=true)=>{
			const pair=pairs.find(p=>p.ruleId==='task119-cache-probe');
			assert.ok(pair);
			assert.deepEqual(pair.usedInputs,['target']);
			assert.equal(pair.status,'completed',JSON.stringify(pair));
			assert.deepEqual(pair.usedRelatedUris,depends?[providerUri]:[]);
			assert.equal(pair.issues.length,1);
			const result=JSON.parse(pair.issues[0].message);
			assert.deepEqual(result.exports,states.map(state=>[state,contexts.map(context=>[context,state==='present'?'available':state==='missing'?'unavailable':'unknown'])]));
			return result;
		};
		const countsNow=()=>[Atomics.load(counts,0),Atomics.load(counts,1),reads];
		try {
			await initialized;
			for (const [order,index] of [['legacyFirst',0],['futureFirst',1]] as const) {
				const pairs=await run({order});
				assert.equal(pairs.length,2);
				verify(pairs,['server']);
				const old=pairs.find(p=>p.ruleId==='task119-cache-legacy');
				assert.ok(old);
				assert.equal(old.status,'completed',JSON.stringify(old));
				assert.deepEqual(old.usedInputs,['target']);
				assert.deepEqual(old.usedRelatedUris,[providerUri]);
				assert.equal(old.issues.length,1);
				assert.deepEqual(JSON.parse(old.issues[0].message),['Ping','Second']);
				assert.deepEqual(Array.from(counts).slice(3),[1,1,1],order);
				assert.deepEqual(countsNow(),[1,1,1+index],order);
			}
			verify(await run({caller:clientFlags}),['managedClient','ordinaryClient']);
			verify(await run({caller:{...clientFlags,server:true}}),['managedClient','ordinaryClient','server']);
			assert.deepEqual(countsNow(),[1,1,4]);
			verify(await run({version:'1',script:changed}),['server'],['present','missing']);
			verify(await run({version:'2',script:changed}),['server'],['present','missing']);
			verify(await run({version:'2',script:changed,project:'p2'}),['server'],['present','missing']);
			verify(await run({version:'2',script:changed,source:'different'}),['server'],['present','missing']);
			verify(await run({dirty:true}),['server'],['unknown','unknown'],false);
			assert.deepEqual(countsNow(),[5,5,8]);
			// An invalid index is retried under the identical digest/version instead of caching non-proof.
			for (let i=0;i<2;i++) {
				verify(await run({version:'broken',script:'broken="unterminated'}),['server'],['unknown','unknown']);
			}
			assert.deepEqual(countsNow(),[7,5,10]);
			Atomics.store(counts,2,1);
			const cancelled=await run({version:'cancel'});
			assert.ok(!cancelled.length || cancelled.every(p=>p.status==='cancelled'&&!p.issues.length),JSON.stringify(cancelled));
			assert.deepEqual(countsNow(),[8,6,11]);
			verify(await run({version:'cancel'}),['server']);
			assert.deepEqual(countsNow(),[9,7,12]);
		} finally { await worker.terminate(); }
	});
});
