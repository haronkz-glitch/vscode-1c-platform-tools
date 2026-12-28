'use strict';
/* Last diagnostic phase only. Real large project A and real Store/Dispatcher.
 * B's Compute/Data endpoints emit a known valid result and receipt through separate MessagePorts. */
const assert=require('node:assert/strict'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const {MessageChannel,Worker,workerData}=require('node:worker_threads');
const {setTimeout:delay}=require('node:timers/promises');
const base=1_500_000_000,instanceId=base+999;
const point={start:{line:0,character:0},end:{line:0,character:1}};

function ack(id,slot){
	const w=workerData?.store127Times;if(!w){ return; }
	const t=new BigInt64Array(w),op=Number(Atomics.load(t,8));
	if(id===op+(slot===7?1:0)){ Atomics.store(t,slot,process.hrtime.bigint()); }
}
function plan(store,canonical,rule,op){
	const root=path.resolve(process.env.PROFILE_DIR,'fixture-project-b'),key=root.toLowerCase(),runId='profile-b-'+op;
	const project={key,root,candidate:true,excludedRoots:[],layout:{extensions:[],testExtensions:[],others:[],processors:[],reports:[],testProcessors:[],externals:[],subProjects:[]}};
	const uri=canonical(pathToFileURL(path.join(root,'Module.bsl')).href),sourceKey=key+'|configuration|designer|'+key;
	const target={projectKey:key,targetKey:sourceKey+'|bsl|Module',sourceKey,uri,sourceKind:'bsl',sourceRoot:root,format:'designer'};
	const settings={enabled:true,configuredEnabled:true,area:'bsl',category:'style',severity:'warning',revision:'r1',options:{}};
	const ref={id:rule.id,kind:'builtin',definitionRevision:rule.definitionRevision,settings};
	store.setRuleRevisions(key,{[rule.id]:'r1'});
	const ticket=store.ticket({project,target,projectKey:key,runId,sequence:op,ruleId:rule.id,ruleDefinitionRevision:rule.definitionRevision,
		area:settings.area,category:settings.category,severity:settings.severity,settingsRevision:'r1',sourceVersion:'1',dependencies:[]});
	const compact=!!store.reader,wire={...ticket,index:1};
	if(compact){delete wire.target;delete wire.project;}
	const task={runId,project,target,targetUri:uri,sourceVersion:'1',prefetched:{},rules:[ref]};
	const registered={runId,target,targetUri:uri,sourceVersion:'1',rules:[ref],...(!compact&&{project})};
	return {compact,task,wire,registered,open:{project,projectKey:key,runId,sequence:op,projectGeneration:store.projectGeneration(key),
		checkScopeRevision:store.checkScope(key).revision,sourceScopeRevision:store.sourceScope.snapshot(key).revision}};
}
function next(emitter,predicate){
	return new Promise((resolve,reject)=>{
		const stop=()=>{clearTimeout(timer);emitter.off('message',listener);emitter.off('error',error);};
		const error=e=>{stop();reject(e);};
		const listener=m=>{if(predicate(m)){stop();resolve(m);}};
		const timer=setTimeout(()=>error(new Error('Missing #127 port boundary')),60000);
		emitter.on('message',listener).once('error',error);
	});
}
async function sessions(service,a,client,contact){
	const {dispatcher:entry}=JSON.parse(process.env.PROFILE_CONFIG);
	const times=new BigInt64Array(new SharedArrayBuffer(9*8)),slots=new Int32Array(new SharedArrayBuffer(4));
	const dispatcher=new Worker(entry,{workerData:{store127Times:times.buffer}});
	const store=client.worker,generation=client.storeGeneration,ports=[];
	const post=(m,transfers=[])=>store.postMessage({...m,storeGeneration:generation},transfers);
	const dispatch=(m,transfers=[])=>dispatcher.postMessage({...m,storeGeneration:generation},transfers);
	function peer(name){
		const c=new MessageChannel();post({type:'connect',peer:name,port:c.port2},[c.port2]);ports.push(c.port1);return c.port1;
	}
	const d=peer('profile127Dispatcher');dispatch({type:'installStore',port:d},[d]);ports.pop();
	const data=peer('profile127Data'),compute=peer(instanceId),slot=new MessageChannel();ports.push(slot.port1);
	dispatch({type:'worker',identity:{generation:1,workerInstanceId:instanceId},port:slot.port2},[slot.port2]);
	const ruleId=service.listRules().find(r=>r.sourceKinds.includes('bsl')).id,rule={id:ruleId,definitionRevision:service.rules.revisionOf(ruleId)};
	assert(Number.isSafeInteger(rule.definitionRevision));
	let bKey,previous;const output=[];
	try{
		for(const [index,mode] of ['idle','page','cancel-page'].entries()){
			const op=base+10*index, flags=new Int32Array(new SharedArrayBuffer(12));times.fill(0n);slots.fill(0);times[8]=BigInt(op);
			const arm=await contact({kind:'armB',target:store.threadId,phase:'arm-'+op,rule,key:a.key,op,flags:slots.buffer,times:times.buffer});
			const {task,registered,open,wire,compact}=arm.plan;bKey=task.project.key;
			const query=async msg=>{
				const id=++client.serial,wait=next(store,m=>m.type==='response'&&m.id===id);
				post({...msg,id,key:bKey});const reply=await wait;assert.equal(reply.error,undefined);return reply.value;
			};
			if(compact){ await query({type:'openRun',open}); }
			const admitted=next(dispatcher,m=>m.type==='admit'&&m.operationId===op);
			const request=operationId=>dispatch({type:'request',kind:'bsl',limit:1,operationId});
			request(op);await admitted;
			const nextAdmit=next(dispatcher,m=>m.type==='admit'&&m.operationId===op+1);request(op+1);
			const executing=next(slot.port1,m=>m.type==='execute'&&m.operationId===op);
			dispatch({type:'ready',task,operationId:op,measure:false,flags:flags.buffer});
			const {taskId,generation:slotGeneration,workerInstanceId}=await executing;
			const assignment={taskId,generation:slotGeneration,workerInstanceId};
			const scope={operationId:op,projectKey:bKey,targetKey:task.target.targetKey,runId:task.runId,storeGeneration:generation};
			post({type:'register',operationId:op,registration:compact?++client.registration:op,task:registered,tickets:[wire],local:[],flags:flags.buffer,
				prefetched:[],inputs:{ready:true,targetUri:task.targetUri,files:new Map([[task.targetUri,{generation:0,value:'1'}]])}});
			const settled=next(store,m=>m.type==='settled'&&m.operationId===op);
			let page;const filters=index===1?{sourceKeys:a.sources}:{severity:['error','warning','information','hint']};
			const req={action:'listIssues',limit:10,detail:'brief',filters};
			if(mode!=='idle'){
				page=service.dispatch(req.action,req,a.root,'codeStyle_getIssues');
				const deadline=Date.now()+30000;while(!Atomics.load(slots,0)&&Date.now()<deadline){ await delay(1); }
				assert.equal(Atomics.load(slots,0),1,'No real Store MCP page observed');
			}
			const pair={ruleId,definitionRevision:rule.definitionRevision,settingsRevision:'r1',status:'completed',sourceVersion:'1',
				usedInputs:[],usedRelatedUris:[],issues:[{id:'profile-b',ruleId,message:mode,location:{uri:task.targetUri,range:point}}]};
			const usage=Object.fromEntries(['ruleId','definitionRevision','settingsRevision','status','usedInputs','usedRoleUris','usedQueryReads','usedMetadataReads','usedCommonModuleFlags'].map(k=>[k,pair[k]]));
			Atomics.store(times,0,process.hrtime.bigint());
			if(mode==='cancel-page'){ Atomics.store(flags,0,1); }
			compute.postMessage({type:'result',...scope,...assignment,sourceKey:task.target.sourceKey,dataReads:true,hostReads:0,pairs:[pair]});
			data.postMessage({type:'receipt',storeGeneration:generation,receipt:{operationId:op,targetKey:task.target.targetKey,runId:task.runId,assignment,
				proofs:[{usage,dependencies:[],projections:[],retryInputs:[]}]}});
			Atomics.store(times,1,process.hrtime.bigint());
			Atomics.store(slots,0,2);Atomics.notify(slots,0);
			slot.port1.postMessage({type:'finishedAssignment',...assignment,operationId:op});
			const [end,,response]=await Promise.all([settled,nextAdmit,page]);assert.equal(end.error,undefined);
			assert(times[4]>=times[0]&&times[5]>=times[4]&&times[6]>=times[5]&&times[7]>=times[6]);
			const span=(x,y)=>Number(times[y]-times[x])/1e6;
			const report={mode,sendToAcceptanceMs:span(0,4),acceptanceToTerminalMs:span(4,5),terminalToReleaseMs:span(5,6),
				releaseToNextAdmissionMs:span(6,7),signalToReleaseMs:span(0,6),signalToReadyMs:span(0,7)};
			if(response){
				assert(response.success&&response.data.total>100000&&response.data.hasMore);
				assert(times[2]>=times[1]&&times[3]>=times[2]&&times[4]>=times[3],'B was not queued during the large A page');
				report.largePageMs=span(2,3);report.pageItems=response.data.items.length;
				const nextPage=await service.dispatch(req.action,{...req,cursor:response.data.nextCursor},a.root,'codeStyle_getIssues');
				assert(nextPage.success&&nextPage.data.total===response.data.total,'B invalidated A cursor');
			}
			const visible=await query({type:'read',method:'getIssues',args:[{projectKey:bKey,status:'current'}]});
			if(mode==='cancel-page'){assert(!visible.some(x=>x.message===mode),'Cancelled B reached Store');}
			else{assert.deepEqual(visible.map(x=>x.message),[mode]);previous=mode;}
			if(mode==='cancel-page'){ assert.deepEqual(visible.map(x=>x.message),[previous]); }
			if(compact){ post({type:'closeRun',runId:task.runId}); }
			dispatch({type:'release',operationId:op+1});output.push(report);
		}
		return output;
	}finally{
		Atomics.store(slots,0,2);Atomics.notify(slots,0);
		if(bKey){ await contact({kind:'clearB',target:store.threadId,phase:'clear-b',key:bKey}); }
		for(const p of ports){ p.close(); }await dispatcher.terminate();
	}
}
module.exports={ack,plan,sessions};
