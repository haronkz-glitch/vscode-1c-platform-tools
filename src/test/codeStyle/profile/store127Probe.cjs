'use strict';
/* Opt-in diagnostic bundle only. Neither this observer nor its channel is present in product/simple. */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { BroadcastChannel,threadId } = require('node:worker_threads');
const { Session } = require('node:inspector');

function plugin() {
	let seen = false, dispatcherSeen=false;
	return { plugin: { name: 'task127-store-diagnostics', setup(build) {
		build.onLoad({filter:/[\\/]workers[\\/]dispatcher\.ts$/},({path:file})=>{
			let contents=fs.readFileSync(file,'utf8');
			const inject=(needle,addition)=>{assert.equal(contents.split(needle).length,2,needle);contents=contents.replace(needle,needle+'\n'+addition);};
			const sample='require('+JSON.stringify(require.resolve('./store127Cross.cjs'))+').ack';
			inject('release(message.operationId);',sample+'(message.operationId,6);');
			inject('active.set(operationId, op);',sample+'(operationId,7);');dispatcherSeen=true;return {contents,loader:'ts'};
		});
		build.onLoad({filter:/[\\/]workers[\\/]storeWorker\.ts$/},({path:file})=>{
			let contents=fs.readFileSync(file,'utf8');
			const ref='require('+JSON.stringify(__filename)+')';
			const anchor='let dispatcher: MessagePort | undefined;';
			assert.equal(contents.split(anchor).length,2,'Store diagnostic anchor moved');
			contents=contents.replace(anchor,anchor+'\n require('+JSON.stringify(__filename)+').observe(store,storeGeneration,require("../sources/freshness/inputs").recordInputs,require("../core/identity").canonicalFileUri);');
			const after=(needle,body)=>{assert.equal(contents.split(needle).length,2,'Stale #127 boundary '+needle);contents=contents.replace(needle,needle+'\n'+body);};
			after("const id = message.type === 'receipt' ? message.receipt.operationId : message.operationId;",ref+'.wire(message.type,id,message,pending.size);');
			const terminal="dispatcher?.postMessage({ type: 'terminal', operationId, storeGeneration });";
			assert.equal(contents.split(terminal).length,2,terminal);
			contents=contents.replace(terminal,ref+'.terminal(operationId); ('+ref+'.resultPort(operationId) ?? dispatcher)?.postMessage({ type: "terminal", operationId, storeGeneration });');
			after('function connect(peer: StorePeer, port: MessagePort) {','if ('+ref+'.extraPort(peer,port,receive)) return;');
			after("post({ type: 'response', id, value });",ref+'.afterControl(id);');
			after('const { id, type, key } = msg;',ref+'.control(msg,pending.size);');
			const finished=/const scan = finishScan\(store, [^;]+;/g;
			assert.equal([...contents.matchAll(finished)].length,1,'Missing fence result');
			contents=contents.replace(finished,match=>match+'\n'+ref+'.checkpoint("afterFence",{pairs:scan.pairs.length,targets:scan.actualTargets.length});');
			seen=true; return {contents,loader:'ts'};
		});
	} }, verify(){assert.ok(seen&&dispatcherSeen,'Real Store and Dispatcher must both be instrumented');} };
}

let stage = {counts:Object.create(null),checkpoints:[],accept:new Map(),latency:{n:0,totalMs:0,maxMs:0}};
function tick(name,n=1){stage.counts[name]=(stage.counts[name]??0)+n;}
function memoryNow(){const {heapTotal,heapUsed,external,arrayBuffers}=process.memoryUsage();return {heapTotal,heapUsed,external,arrayBuffers};}
function checkpoint(label,extra={}){if(stage.checkpoints.length<40){ stage.checkpoints.push({label,...memoryNow(),...extra}); }}
let cross, extraDispatcher, pageId;
function extraPort(peer,port,receive){
	if(peer!=='profile127Dispatcher'&&peer!=='profile127Data'){ return false; }
	if(peer==='profile127Dispatcher'){ extraDispatcher=port; }
	port.on('message',m=>{if(m.type!=='connected'){ receive(m,peer==='profile127Dispatcher'?'dispatcher':'data'); }});return true;
}
function resultPort(id){return cross?.op===id?extraDispatcher:undefined;}
function mark(index){if(cross){ Atomics.store(cross.times,index,process.hrtime.bigint()); }}
function afterControl(id){if(cross && id===pageId){mark(3);pageId=undefined;}}
function wire(type,id,m,pending){
	if(pending>(stage.counts.peakPending??0)){stage.counts.peakPending=pending;checkpoint('windowHighWater',{pending});}
	if(cross?.op===id && (type==='result'||type==='receipt')){ mark(4); }
	if(type==='register') {
		tick('registrations');tick('registerProjectBodies',+!!m.task?.project+(m.tickets??[]).filter(t=>!!t.project).length);
		tick('registerTargetBodies',+!!m.task?.target+(m.tickets??[]).filter(t=>!!t.target).length);
		if(stage.counts.registrations===1){ checkpoint('firstRegister',{pending}); }
	}
	if(['result','receipt','register','assigned'].includes(type)){if(stage.accept.size<128||stage.accept.has(id)){ stage.accept.set(id,performance.now()); }}
}
function terminal(id){if(cross?.op===id){ mark(5); }tick('terminal');const at=stage.accept.get(id);if(at===undefined){ return; }stage.accept.delete(id);
	const delta=performance.now()-at,b=stage.latency;b.n++;b.totalMs+=delta;b.maxMs=Math.max(b.maxMs,delta);}
function control(m,pending){
	if(cross && m.type==='inspect' && m.page && m.key===cross.key && Atomics.compareExchange(cross.flags,0,0,1)===0){
		pageId=m.id;Atomics.notify(cross.flags,0);
		if(Atomics.wait(cross.flags,0,1,15000)==='timed-out'){ throw Error('B did not reach the A page gate'); }
		mark(2);
	}
	if(m.type==='fence'){ checkpoint('beforeFence',{pending}); }
	if(m.type==='fact' && m.method==='confirmFinal') {tick('confirmations');checkpoint('confirmMessage',{pending});}
	if(m.type==='fact' && m.method==='recordScan'){
		const count=m.args?.[0]?.pairs?.length??0;if(count){tick('returnPairRows',count);checkpoint('recordScanWithRows',{pending,count});}
	}
	if(m.type==='openRun') {tick('openRunProjectBodies',+!!m.open?.project);}
}
function extract(){
	const {counts,checkpoints,latency}=stage;
	stage={counts:Object.create(null),checkpoints:[],accept:new Map(),latency:{n:0,totalMs:0,maxMs:0}};
	return {counts,checkpoints,acceptLatency:latency};
}

const hash = x=>createHash('sha256').update(x).digest('hex');
function canonical(v) {
	if(v===undefined){ return ['undefined']; }
	if(v===null||typeof v!=='object'){ return [typeof v,v]; }
	if(Array.isArray(v)){ return ['array',v.map(canonical)]; }
	if(v instanceof Set){ return ['set',[...v].map(x=>JSON.stringify(canonical(x))).sort()]; }
	return ['object',Object.keys(v).sort().map(k=>[k,canonical(v[k])])];
}
const digest = v=>hash(JSON.stringify(canonical(v)));
function contents(store,dir,phase) {
	// Normalize run-specific counters only by their relation to the current input.
	const fresh=store.freshness, records=store.results.pairs;
	const projects=new Set(), targets=new Set(), deps=new Set(), views=new Set(), positions=new Set();
	const rows=[], counts={normal:0,skipped:0,states:0,zero:0,unchecked:0,issues:0,retained:0};
	for(const [role,entries] of [['normal',fresh.entries()],['skipped',fresh.skips()]]) {
		for(const [key,b] of entries){
			const t=b.ticket, r=role==='normal'?records.get(key):undefined;
			counts[role]++;if(r){counts.states++;counts.zero+=+(r.issues.length===0);counts.unchecked+=+!!r.unchecked?.length;counts.issues+=r.issues.length;counts.retained+=r.uncheckedIssues?.length??0;}
			projects.add(t.project);targets.add(t.target);deps.add(t.dependencies);if(b.projections){ views.add(b.projections); }positions.add(b.uris);
			const logical={role,project:t.project.key,target:t.target,rule:t.ruleId,source:t.sourceVersion,settings:t.settingsRevision,
				area:t.area,category:t.category,severity:t.severity,metadataRead:t.metadataRead,
				currentProject:t.projectGeneration===store.projectGeneration(t.projectKey),currentSettings:t.settingsGeneration===store.ruleGeneration(t.projectKey,t.ruleId),
				currentSource:t.sourceGeneration===store.fileGeneration(t.target.uri),
				scope:t.sourceScopeGeneration===store.sourceScope.snapshot(t.projectKey).generation(t.target.sourceKey),
				status:r?.status,error:r?.error,checked:r?.checkedPropertyKeys,unverified:r?.unverifiedPropertyKeys,unchecked:r?.unchecked,
				stale:b.stale,hidden:!!b.hidden,confirmed:b.confirmed,observed:b.observed,
				dependencies:t.dependencies.map(d=>({...d,generation:d.generation===store.fileGeneration(d.uri)})), projections:b.projections};
			rows.push([hash(role+':'+key),digest(logical)]);
		}
	}
	rows.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
	const h=createHash('sha256'), fd=fs.openSync(path.join(dir,phase+'-basis127.ndjson'),'wx');
	try {let buffer='';for(const row of rows){const line=JSON.stringify(row)+'\n';h.update(line);buffer+=line;
		if(buffer.length>=256*1024){fs.writeSync(fd,buffer);buffer='';}}if(buffer){ fs.writeSync(fd,buffer); }
	}finally{fs.closeSync(fd);}
	return {counts,digest:h.digest('hex'),unique:{projects:projects.size,targets:targets.size,dependencies:deps.size,projections:views.size,uris:positions.size}};
}

async function collect(){
	const session=new Session();session.connect();
	try{for(let i=0;i<2;i++){await new Promise(resolve=>setImmediate(resolve));await new Promise((resolve,reject)=>session.post('HeapProfiler.collectGarbage',e=>e?reject(e):resolve()));}}
	finally{session.disconnect();}
	const memory=memoryNow();
	return {...memory,total:memory.heapUsed+memory.external};
}
const name=()=> 'code-style-profile-127-'+hash(process.env.PROFILE_DIR);

// Methods are wrapped on the real Store only AFTER both memory samples. Old baseline and new code
// use the same client routes. Returned records are never saved by the sensor.
function meter(store) {
	const result=store.results, reader=store.reader;
	const counts={reads:0,pageReads:0,snapshotReads:0,coverageReads:0,revisionReads:0,otherReads:0,fullIssues:0,fullPairs:0,indexedIssues:0,indexedPairs:0,fieldReads:0,rebuilds:0};
	const restore=[];
	const wrap=(obj,key,f)=>{
		const original=obj?.[key];if(typeof original!=='function'){ return; }
		const own=Object.hasOwn(obj,key);
		obj[key]=function(...args){return f.call(this,original,args);};
		restore.push(()=>{if(own){ obj[key]=original; }else { delete obj[key]; }});
	};
	const size=(obj,name,metric)=>wrap(obj,name,function(fn,args){const v=Reflect.apply(fn,this,args);counts[metric]+=v.length;return v;});
	if(reader){
		wrap(reader,'executeRead',function(fn,args){counts.reads++;
			const kind={'mcp.page':'pageReads','mcp.snapshot':'snapshotReads',coverageErrors:'coverageReads',resultRevision:'revisionReads'};
			counts[kind[args[0].projection]??'otherReads']++;return Reflect.apply(fn,this,args);});
		size(result,'issueRows','indexedIssues');size(result,'pairRows','indexedPairs');
		let first; for(const pair of result.pairs.values()){if(pair.issues.length){first=pair.issues[0];break;}}
		assert(first,'Empty issue calibration');
		const proto=Object.getPrototypeOf(first);
		wrap(proto,'full',function(fn,args){counts.fullIssues++;return Reflect.apply(fn,this,args);});
		wrap(proto,'field',function(fn,args){counts.fieldReads++;return Reflect.apply(fn,this,args);});
		const pair=result.pairRows({uri:first.point[0]})[0];assert(pair,'Empty pair calibration');
		wrap(Object.getPrototypeOf(pair),'full',function(fn,args){counts.fullPairs++;return Reflect.apply(fn,this,args);});
		wrap(reader,'memo',function(fn,[stamp,key,build]){
			return Reflect.apply(fn,this,[stamp,key,()=>{counts.rebuilds++;return build();}]);});
	}else{
		size(result,'getIssueTreeIssues','fullIssues');size(result,'getIssues','fullIssues');size(result,'getPairStates','fullPairs');
	}
	let bookmarked;
	return {snapshot(phase){if(reader && phase==='bookmark'){bookmarked=[...reader.orders.keys()].findLast(k=>k.includes('mcp:'));assert(bookmarked);}
		return {...counts,...(reader && {cacheEntries:reader.orders.size,cacheBytes:reader.bytes,bookmarked:bookmarked?+reader.orders.has(bookmarked):0})};},restore(){for(const undo of restore.reverse()){ undo(); }}};
}
async function contact(request){
	const port=new BroadcastChannel(name());let timer;
	try{return await new Promise((resolve,reject)=>{
		timer=setTimeout(()=>reject(new Error('No Store #127 response for '+request.phase)),300000);
		port.onmessage=({data})=>{if(data.phase===request.phase && data.kind==='sample'){ resolve(data); }
			else if(data.phase===request.phase && data.kind==='error'){ reject(new Error(data.error)); }};
		port.postMessage(request);
	});}finally{clearTimeout(timer);port.close();}
}
async function pageSeries(service,project){
	const counters=async phase=>(await contact({kind:'counter',phase})).counts;
	await counters('start');
	try{
		const summary=await service.getIssueTreeSummary('severity'), group=summary.groups.find(g=>g.rules.length);
		assert(group);
		const files=await service.getIssueTreeFiles({grouping:'severity',groupKey:group.key,ruleId:group.rules[0].ruleId});
		const file=files.find(f=>f.projectKey===project.key && f.count>0);assert(file,'No positive tree control');
		const before=await counters('snapshot');
		const issues=await service.getIssueTreeIssues(file);
		const after=await counters('snapshot');
		assert(issues.length>0 && after.fullIssues-before.fullIssues===issues.length,'Full Issue counter is not calibrated');
		const addressed=await service.getIssues({uri:file.uri,projectKey:project.key},{includeScans:false});
		const post=await counters('snapshot');
		assert(addressed.pairStates.length>0 && post.fullPairs-after.fullPairs===addressed.pairStates.length,'Full PairState counter is not calibrated');
		const pages=[], readPage=async (params)=>{
			const start=performance.now();
			const response=await service.dispatch(params.action,params,project.root,'codeStyle_getIssues');
			const ms=performance.now()-start;assert(response.success,JSON.stringify(response.error));
			assert.equal(response.data.status,'ready');
			return {ms,data:response.data};
		};
		const request={action:'listIssues',detail:'brief',limit:10,filters:{}};
		let cursor, firstCursor, secondDigest, prior=post;
		for(let i=0;i<6;i++){
			const {ms,data}=await readPage({...request,...(cursor&&{cursor})});assert(data.hasMore && data.nextCursor);
			const next=await counters('snapshot'),delta={};
			for(const [k,v] of Object.entries(next)){delta[k]=k.startsWith('cache')?v:v-prior[k];}
			assert(data.items.length>0 && data.items.length<=10);pages.push({ms,returned:data.items.length,jsonChars:JSON.stringify(data).length,...delta});
			if(next.reads>0){assert.equal(delta.pageReads,1);}
			if(next.reads>0&&i>0){assert.equal(delta.rebuilds,0);assert.equal(delta.indexedIssues,0);assert.equal(delta.indexedPairs,0);}
			if(i===0){firstCursor=data.nextCursor;}if(i===1){secondDigest=digest(data);}
			prior=next;cursor=data.nextCursor;
		}
		// One real getIssueDetails, positive and absent IDs; don't retain paths or message texts.
		let eviction;
		if(prior.cacheEntries!==undefined){
			await counters('bookmark');
			const all={ruleIds:service.listRules().map(r=>r.id),sourceKeys:project.sources,
				severity:['error','warning','information','hint'],area:['bsl','metadata','forms','queries','rights'],
				category:['style','metadata','performance','security','reliability','compatibility']};
			let peak=prior.cacheBytes, orders=0, last;
			for(let mask=1;mask<32;mask++){
				const filters=Object.fromEntries(Object.entries(all).filter((_,i)=>(mask&(1<<i))!==0));
				const {data}=await readPage({...request,filters});assert(data.items.length>0);
				last=await counters('snapshot');peak=Math.max(peak,last.cacheBytes);orders++;
				if(!last.bookmarked){ break; }
			}
			assert(last&&!last.bookmarked,'No verified order eviction; report it instead of calling this an eviction test');
			const resumed=await readPage({...request,cursor:firstCursor});
			assert.equal(digest(resumed.data),secondDigest,'Eviction changed a live cursor or the page order');
			const next=await counters('snapshot');assert.equal(next.rebuilds-last.rebuilds,1);
			eviction={orders,peakCacheBytes:peak,resumeMs:resumed.ms};
		}
		const detail=await readPage({action:'getIssueDetails',issueIds:[issues[0].id,'task-127-absent'],limit:10});
		assert.equal(detail.data.items[0].issueId,issues[0].id);assert.deepEqual(detail.data.notFoundIds,['task-127-absent']);
		return {pages,p95Ms:pages.slice(1).map(p=>p.ms).sort((a,b)=>a-b).at(-1),detailMs:detail.ms,eviction,calibratedIssues:issues.length,calibratedPairs:addressed.pairStates.length};
	}finally{await counters('stop');}
}

function observe(store,generation,recordInputs,canonicalUri){
	let counters;
	const port=new BroadcastChannel(name());port.unref();
	port.onmessage=async ({data})=>{
		if(data.target!==undefined && data.target!==threadId || !['measure','counter','synthetic','armB','clearB'].includes(data.kind)){ return; }
		try{
			if(data.kind==='armB'){
				cross={key:data.key,op:data.op,flags:new Int32Array(data.flags),times:new BigInt64Array(data.times)};
				const plan=require('./store127Cross.cjs').plan(store,canonicalUri,data.rule,data.op);
				port.postMessage({kind:'sample',phase:data.phase,plan});return;
			}
			if(data.kind==='clearB'){cross=undefined;pageId=undefined;store.removeProject(data.key);port.postMessage({kind:'sample',phase:data.phase});return;}
			if(data.kind==='synthetic'){const measurement=await require('./store127Mix.cjs').run(store,recordInputs,canonicalUri,collect,data.rare);port.postMessage({kind:'sample',phase:data.phase,measurement});return;}
			if(data.kind==='counter'){
				if(data.phase==='start'){assert(!counters);counters=meter(store);}
				const values=counters.snapshot(data.phase);if(data.phase==='stop'){counters.restore();counters=undefined;}
				port.postMessage({kind:'sample',phase:data.phase,counts:values});return;
			}
			assert(['empty','cold','hot'].includes(data.phase));
			const memory=await collect();
			const logical=contents(store,process.env.PROFILE_DIR,data.phase);
			port.postMessage({kind:'sample',phase:data.phase,generation,memory,logical,stages:extract()});
		}catch(e){port.postMessage({kind:'error',phase:data.phase,error:String(e)});}
	};
}
const sample=phase=>contact({kind:'measure',phase});
module.exports={extraPort,resultPort,afterControl,contact,wire,terminal,control,checkpoint,plugin,observe,sample,pageSeries,canonical,digest};
