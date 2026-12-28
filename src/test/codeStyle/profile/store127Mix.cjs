'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {randomBytes}=require('node:crypto');
const {Worker}=require('node:worker_threads');
const ids=Array.from({length:180},(_,i)=>'fixture-rule-'+i);

async function run(store,proof,canonical,collect,rare){
	const dir=path.join(process.cwd(),'store127-synthetic'),root=dir.toLowerCase();
	const project={key:root,root,candidate:true,excludedRoots:[],layout:{others:[],extensions:[],testExtensions:[],processors:[],reports:[],testProcessors:[],externals:[],subProjects:[]}};
	const sourceKey=root+'|configuration|designer|'+root;
	store.setRuleRevisions(root,Object.fromEntries(ids.map(id=>[id,'r1'])));
	const point={start:{line:0,character:0},end:{line:0,character:1}};
	const before=await collect();
	const ingress=[];
	for(const seq of [1,2,3,4]){
		const runId='bench-'+seq,projectSnapshot=store.constructor.projectSnapshot(project);
		const start=performance.now();
		for(let i=0;i<(seq===4?1:24);i++){
			const uri=canonical(pathToFileURL(path.join(root,i+'.bsl')).href),target={uri,targetKey:sourceKey+'|bsl|'+i,sourceKey,projectKey:root,sourceKind:'bsl',sourceRoot:root,format:'designer',sourceVersion:'v'};
			const entries=ids.map((id,r)=>{
				const part=i+':'+r,dependency=canonical(pathToFileURL(path.join(root,(rare?'dep-'+part:'shared')+'.xml')).href);
				const dependencies=[{uri:dependency,version:'d',generation:0,usages:[{reason:'direct'}]}];
				const raw=store.ticket({project:projectSnapshot,projectKey:root,target,runId,sequence:seq,ruleId:id,ruleDefinitionRevision:1,
					area:'bsl',category:'style',severity:'warning',settingsRevision:'r1',sourceVersion:'v',dependencies,cancellation:{isCancellationRequested:false}});
				const inputs={ready:true,targetUri:uri,files:new Map([[uri,{generation:0,value:'v'}],[dependency,{generation:0,value:'d'}]])};
				const issues=Array.from({length:r%6},(_,j)=>({id:part+':'+j,ruleId:id,projectKey:root,targetKey:target.targetKey,sourceKey,sourceKind:'bsl',
					sourceVersion:'v',area:'bsl',category:'style',severity:'warning',message:rare||seq===4?part+':'+j+':'+(seq===4?'edit':'new'):'shared',
					location:{uri,range:point},...(rare&&{profileId:'p'+part,profileLabel:'p'+part,relatedLocations:[{uri,range:point},{uri,range:point}],
					anchor:'a'+j,propertyFindings:[{propertyKey:'mode',message:'mode'}],propertyDifferences:[{propertyKey:'mode',message:'mode',actual:false,expected:'false'}],fix:{kind:'fix'}})}));
				return {ticket:{...raw,inputProof:proof(raw,target,inputs)},status:'completed',issues,...(rare&&{checkedPropertyKeys:['mode']})};
			});
			const applied=await store.commitTarget(entries);assert.equal(applied.filter(p=>p.applied&&p.status==='completed').length,ids.length);
		}
		const elapsed=performance.now()-start;
		const count=store.getIssueTreeSummary('severity').total;
		assert.equal(count,24*450);
		ingress.push({sequence:seq,targets:seq===4?1:24,pairs:ids.length*(seq===4?1:24),issues:count,ms:elapsed,memory:await collect()});
	}
	const history=await churnHistory(store,root,sourceKey,collect);
	store.removeProject(root);
	assert.equal(store.getIssueTreeSummary('severity').total,0);
	return {fixture:rare?'unique-rich':'repeated',rules:ids.length,before,ingress,history,cleared:await collect()};
}
// Two full turnovers, one active entry survives; inspect live owner references, not rebuilt snapshots.
async function churnHistory(store,root,source,collect){
	const targetKeys=Array.from({length:8},(_,i)=>source+'|bsl|'+i),rules=ids.slice(0,40);
	const pairs=targetKeys.flatMap(targetKey=>rules.map((ruleId,i)=>({ruleId,targetKey,sourceKey:source,status:'completed',issues:i%6})));
	const scan={runId:'history-active',projectKey:root,requested:{mode:'full',projectRoot:root},actualTargets:targetKeys,
		selectedRules:rules.map(id=>({id,sourceKinds:['bsl'],area:'bsl',category:'style',severity:'warning'})),status:'running',complete:false,errors:[],pairs:[],issues:0};
	const table=store.results.scans instanceof Map?store.results.scans:store.results.scans.entries;
	const before=await collect(), samples=[];
	assert(store.recordScan(scan));
	for(let i=1;i<=200;i++){
		const changed=i===99||i===100;
		const row={...scan,runId:'history-'+i,status:'completed',complete:true,pairs:changed?[{...pairs[0],issues:77},...pairs.slice(1)]:pairs};
		assert(store.recordScan(row));
		if(![1,2,99,100,101,199,200].includes(i)){ continue; }
		assert(table.has(scan.runId)&&table.size===Math.min(100,i+1));
		const owners=new Set(), sequences=new Set();for(const entry of table.values()){
			const list=entry.blocks??entry.pairs;sequences.add(list);
			if(entry.blocks){ for(const block of entry.blocks){ owners.add(block); } }else { for(const item of entry.pairs){ owners.add(item); } }
		}
		const previous=table.get('history-'+(i-1));
		if(i===99){ assert.equal((previous.view?previous.view():previous).pairs[0].issues,pairs[0].issues); }
		if(i===101){ assert.equal((previous.view?previous.view():previous).pairs[0].issues,77); }
		const physical={owners:owners.size,sequences:sequences.size};owners.clear();sequences.clear();
		samples.push({finals:i,headers:table.size,...physical,memory:await collect()});
	}
	assert(!table.has('history-99')&&!table.has('history-100'));
	return {before,samples};
}
async function sessions(contact){
	const {worker}=JSON.parse(process.env.PROFILE_CONFIG), output=[];
	for(const rare of [false,true]){
		const thread=new Worker(worker,{workerData:{role:'store',storeGeneration:1,cursorKey:randomBytes(32)}});
		try{
			const ready=new Promise((resolve,reject)=>{thread.on('error',reject);thread.on('exit',code=>reject(new Error('Store exited: '+code)));thread.on('message',m=>{
				if(m.type==='response'&&m.id===1){if(m.error){ reject(new Error(m.error)); }else { resolve(); }}
			});});
			thread.postMessage({type:'fact',key:'',storeGeneration:1,method:'registry',args:[1,new Map(ids.map(id=>[id,1]))]});
			thread.postMessage({type:'read',id:1,key:'',storeGeneration:1,method:'getIssues',args:[{status:'current'}]});
			await ready;
			const result=await contact({kind:'synthetic',target:thread.threadId,phase:'synthetic',rare});
			output.push(result.measurement);
		}finally{await thread.terminate();}
	}
	return output;
}
module.exports={run,sessions};
