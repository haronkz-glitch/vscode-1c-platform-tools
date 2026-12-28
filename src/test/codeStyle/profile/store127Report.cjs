'use strict';
// Read-only report: paths are local arguments, not written to the report.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {digest}=require('./store127Probe.cjs');
const reference=require('../../../../docs/code-style-issue-126-measurements.json');
const gold=reference.profiles.find(p=>p.task===126);
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const stats=a=>{const sorted=[...a].sort((x,y)=>x-y),n=sorted.length;return {n,min:sorted[0],median:n%2?sorted[n>>1]:(sorted[n/2-1]+sorted[n/2])/2,max:sorted[n-1]};};
const phases=['cold','hot'];
function suite(dirs,diagnostic){
	const baselines=dirs.map(dir=>({dir,meta:read(path.join(dir,'profile.json'))}));
	for(const {meta} of baselines){
		assert.equal(!!meta.store127Diagnostic,diagnostic,'Never mix diagnostic and ordinary timing');
		assert.deepEqual(meta.passes.map(p=>p.id),phases);
		assert.deepEqual(meta.parameters,reference.parameters);
		assert.equal(meta.corpusSha256,reference.corpusSha256Before);assert.equal(meta.corpusAfterSha256,meta.corpusSha256);
		assert.equal(meta.rulesSha256,gold.rulesSha256);assert.equal(meta.settingsSha256,reference.settingsSha256);
		for(const {result:r} of meta.passes){
			assert.deepEqual({targets:r.targets,pairs:r.pairs.count,issues:r.issues.count,issueGroups:r.issues.groups,unchecked:r.unchecked,errors:r.errors},gold.counts);
			assert.equal(r.status,gold.status);assert.deepEqual({targets:r.targetsSha256,pairs:r.pairs.canonicalSha256,issues:r.issues.canonicalSha256,
				unchecked:r.uncheckedSha256,errors:r.errorsSha256},gold.canonicalSha256);
		}
	}
	return baselines;
}
function compareGroups(a,b){
	for(const phase of phases){
		const ordered=dir=>read(path.join(dir,phase+'-groups.json')).map(x=>JSON.stringify(x)).sort();
		const left=ordered(a), right=ordered(b);
		assert.equal(left.length,right.length);
		const first=left.findIndex((v,i)=>v!==right[i]);assert.equal(first,-1,'Group mismatch at anonymized index '+first);
	}
}
function observed(dir,phase){
	const sample=read(path.join(dir,phase+'-store127.json'));
	const empty=read(path.join(dir,'empty-store127.json'));
	assert.equal(empty.logical.counts.normal+empty.logical.counts.skipped,0,'Warm empty baseline');
	assert.equal(empty.generation,sample.generation,'The measured Store restarted');
	assert.ok(sample.logical.counts.normal>0 && sample.logical.counts.issues>0,'No positive control');
	return {...sample,increment:sample.memory.total-empty.memory.total};
}
function summary(def){
	const ordinary=[suite(def.before,false),suite(def.after,false)],diagnostics=[suite(def.memoryBefore,true),suite(def.memoryAfter,true)];
	assert(ordinary.every(x=>x.length===2),'Two ordinary sessions per version');assert(diagnostics.every(x=>x.length>=3),'Three independent diagnostic sessions per version');
	assert.notEqual(ordinary[0][0].meta.revision,ordinary[1][0].meta.revision,'Compare different revisions');
	ordinary.forEach((runs,i)=>{for(const sample of [...runs,...diagnostics[i]]){assert.equal(sample.meta.revision,runs[0].meta.revision);
		assert.deepEqual(sample.meta.environment,ordinary[0][0].meta.environment);compareGroups(ordinary[0][0].dir,sample.dir);}});
	const result={timings:[],memory:[],cross:diagnostics.map(runs=>runs.map(({dir})=>read(path.join(dir,'cross-store127.json')))),mix:diagnostics.map(runs=>runs.map(({dir})=>read(path.join(dir,'mix-store127.json')))),pages:diagnostics.map(runs=>runs.map(({dir})=>read(path.join(dir,'pages-store127.json'))))};
	for(const phase of phases){
		for(const [i,runs] of ordinary.entries()){
			const passes=runs.map(({meta})=>meta.passes.find(p=>p.id===phase));
			result.timings.push({phase,variant:i?'after':'before',sessions:passes.map(p=>({ms:p.elapsedMs,firstMs:p.firstMs,loopP95:p.loopP95Ms,loopMax:p.loopMaxMs,
				rssPeak:p.peakRss,cpuProcessMs:p.hostProcessCpuMs,cpuRolesMs:p.cpuMs}))});
		}
		const memory=diagnostics.map(runs=>runs.map(({dir})=>observed(dir,phase)));
		for(const sample of memory.flat()){assert.equal(sample.logical.digest,memory[0][0].logical.digest,'Basis/usage/state changed in '+phase+'; compare anonymized *-basis127.ndjson');}
		const [a,b]=memory.map(runs=>stats(runs.map(s=>s.increment)));
		result.memory.push({phase,before:a,after:b,nonOverlapping:b.max<a.min,savedMedian:a.median-b.median,owners:memory.map(runs=>runs.map(s=>s.logical.unique)),
			breakdown:memory.map(runs=>runs.map(s=>s.memory)),stages:memory.map(runs=>runs.map(s=>s.stages))});
	}
	return result;
}
if(require.main===module){
	assert.equal(process.argv.length,3,'node store127Report.cjs <local-series.json>');
	// Positive control: changing only a dependency must change the logical digest.
	const state={status:'completed',dependencies:[{uri:'fixture',version:'1',usages:[{reason:'direct'}]}]};
	assert.notEqual(digest(state),digest({...state,dependencies:[{...state.dependencies[0],version:'2'}]}));
	console.log(JSON.stringify(summary(read(process.argv[2])),null,2));
}
module.exports={summary,stats};
