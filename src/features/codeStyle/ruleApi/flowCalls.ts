import type { BslFlowCallsResult, BslFlowCallsSelection } from '../contracts/bslCalls';
import type { FlowCall } from '../contracts/bslFlow';
import type { BslToken } from '../analysis/bsl/types';
import type { CallFacts,CallSite } from '../analysis/bsl/callFacts';
import { identifier, protectedTry, self, type FlowIndex } from '../analysis/bsl/flowIndex';
import type {FlowStatement} from '../analysis/bsl/statementLayout';
import {dynamicBareNamesPossible, platformFormMember} from '../analysis/forms/platformFormContext';
import {projectBslCalls,type BslCallRouteServices} from './targetBslCalls';
import type { NormalizedCallsSelection } from './bslCallsSelection';
import type {MetadataObjectIdentity} from '../contracts/targets';

const lower=(s:string)=>s.toLowerCase();
type FlowSelection = NormalizedCallsSelection<BslFlowCallsSelection>;
type Candidate={site:CallSite; st?:FlowStatement; from:number; path?:BslToken[]; literal?:string; run?:Candidate};
type Arg=NonNullable<FlowCall['flowArguments']>[number];
function literal(t: BslToken, literalString: string | undefined): Arg['literal'] {
	if (literalString !== undefined) { return { kind: 'string', value: literalString }; }
	if (/^(?:ложь|истина|true|false)$/iu.test(t.text)) { return {kind:'boolean',value:/^(?:true|истина)$/iu.test(t.text)}; }
	if (/^(?:неопределено|undefined)$/iu.test(t.text)) { return {kind:'undefined'}; }
}
function originObject(o:MetadataObjectIdentity) {
	const p=o.provenance; return !p || (!p.issues.length && p.sources.length===1 && p.sources[0].sourceKey===o.sourceKey && p.sources[0].targetKey===o.targetKey);
}
const managerOps = [
	{kind:'Catalog',root:/^(?:справочники|catalogs)$/iu,op:/^(?:найтипокоду|findbycode|найтипонаименованию|findbydescription|пустаяссылка|emptyref)$/iu},
	{kind:'Document',root:/^(?:документы|documents)$/iu,op:/^(?:найтипономеру|findbynumber|пустаяссылка|emptyref)$/iu},
];
function argument(ix: FlowIndex, arg: CallSite['args'][number] | undefined): BslToken[] | undefined {
	if (arg && arg.end - arg.from <= 3) { return ix.ts.slice(arg.from, arg.end); }
}
function candidates(ix:FlowIndex,s:FlowSelection,facts:CallFacts,check:()=>void) {
	const run=s.flow.assignmentRun, opts=s.filter, sets=(v:readonly string[]|undefined)=>v && new Set(v.map(lower));
	const receivers=sets(opts?.receiverNames), callees=sets(opts?.calleeNames), callers=sets(opts?.callerMethods);
	const out:Candidate[]=[], group:Candidate[]=[];
	function finish() {
		if (group.length>=(run?.minLength??1) && new Set(group.map(c=>c.literal)).size>=(run?.minDistinctLiteralValues??1)) {
			for (const c of group) { c.run=group[0]; out.push(c); }
		} group.length=0;
	}
	for (const site of facts.calls) {
		check(); if (site.neutralExcluded || callees && !callees.has(lower(site.callee)) || callers && !callers.has(lower(site.method)) ||
			receivers && (!site.receiver || !receivers.has(lower(site.receiver)))) { continue; }
		const i=site.calleeToken.codeIndex;
		const b = ix.bodyByToken[i];
		if (b < 0 || !ix.usable(ix.owners[b], site.availabilityPath === 'server')
			|| s.flow.excludeLoops && ix.loopEntry[b] !== undefined
			|| s.flow.excludeProtectedTryBody && (ix.exceptionContext[b] & protectedTry)) { continue; }
		const from=i-(site.receiver?2:0)-2, st=ix.assignmentByStart.get(from);
		const whole=st && identifier(ix.ts[from]) && !site.computed && ix.closing.get(i+1)===st.end-1 ? st : undefined;
		const c:Candidate={site,from,st:whole}; if (!run) { out.push(c); continue; }
		if (!whole) { continue; }
		if (run.literalStringArgumentIndex!==undefined) { c.literal=site.args.find(a=>a.index===run.literalStringArgumentIndex)?.literalString; if (c.literal===undefined) { continue; } }
		if (run.referenceArgumentIndex!==undefined) { const p=argument(ix,site.args.find(a=>a.index===run.referenceArgumentIndex));
			if (!p || !identifier(p[0]) || !(p.length===1 || p.length===3 && p[1].text==='.' && identifier(p[2]))) { continue; } c.path=p; }
		const prev=group.at(-1);
		if (prev && (prev.st!.segment!==whole.segment || prev.st!.bodyId!==whole.bodyId || prev.st!.ordinal+1!==whole.ordinal || lower(prev.site.callee)!==lower(site.callee) ||
			lower(prev.site.receiver??'')!==lower(site.receiver??'') || prev.path?.map(t=>lower(t.text)).join('.')!==c.path?.map(t=>lower(t.text)).join('.'))) { finish(); }
		group.push(c);
	}
	finish(); return out;
}
type Origin={path:BslToken[]; st:FlowStatement; init?:FlowStatement; variable?:BslToken};
/** Resolve origins only at a run boundary, never infer ByRef stability in a generic API. */
function origin(ix:FlowIndex,c:Candidate):Origin|undefined {
	const st=c.st!, path=c.path; if (!path?.length) { return; }
	if (path.length===3) { return {path,st}; }
	const items=ix.byBody.get(st.bodyId)!;
	for (let n=st.ordinal-1;n>=0;n--) {
		const p=items[n]; if (!p || !('from' in p) || p.segment!==st.segment) { break; }
		const t=ix.ts[p.from]; if (identifier(t) && ix.ts[p.from+1]?.text==='=' && lower(t.text)===lower(path[0].text)) {
			return {path:ix.ts.slice(p.from+2,p.end),st,init:p,variable:t};
		}
		if (ix.ts.slice(p.from,p.end).some(t=>t.text==='(' || lower(t.text)===lower(path[0].text)) || ix.ts[p.from+1]?.text!=='=') { break; }
	}
	// An earlier local assignment whose value escaped is not proof of an owner attribute.
	return {path,st};
}
export async function flowCalls(ix:FlowIndex,s:FlowSelection,facts:CallFacts,services:BslCallRouteServices): Promise<BslFlowCallsResult> {
	const {check,metadata,scope}=services, base={uri:ix.model.uri,sourceVersion:ix.model.sourceVersion};
	const selected=candidates(ix,s,facts,check);
	const sites = selected.map(c => c.site);
	check();
	const projected = await projectBslCalls(s, facts, services, sites);
	check();
	if (projected.status!=='ready') { return projected; }
	if (!projected.records.length) { return { ...projected, ...base }; }
	const byKey=new Map(selected.map(c=>[c.site.key,c]));
	const origins=new Map<Candidate,Origin|undefined>(), roots=new Set<string>();
	for (const rec of projected.records) {
		check(); const c=byKey.get(rec.key)!; if (!c.st) { continue; }
		roots.add(ix.ts[c.from].text);
		if (!c.run || !c.path || origins.has(c.run)) { continue; }
		const o=origin(ix,c.run); origins.set(c.run,o);
		if (o) { roots.add(o.path[0].text); if (o.path.length>=3) { roots.add(o.path[2].text); } if(o.variable) { roots.add(o.variable.text); } }
	}
	const names=[...roots].sort(), form=names.length && scope.kind==='form' ? await services.readFormContext(names) : undefined;
	const owner=names.length && scope.kind==='bsl' && scope.module.kind==='other' ? await metadata.owner() : undefined;
	const obj=owner && owner.status==='ready' && owner.complete && (owner.moduleKind==='object'||owner.moduleKind==='manager') && originObject(owner.object) ? owner.object : undefined;
	const fields=obj ? await metadata.members(obj,{select:'types',names}) : undefined;
	const members=new Map(fields?.status==='ready'?fields.fields.map(f=>[lower(f.name),f]):[]);
	const formAbsent=(name:string)=>{
		const p=form?.projection; return !!p?.own && p.rootsComplete && !(form?.dynamic && dynamicBareNamesPossible(p.compatibilityMode)) &&
			!p.attributes.some(a=>lower(a.name)===lower(name)) && !platformFormMember(name,'server',p.compatibilityMode,false) &&
			!/^(?:items|элементы|commands|команды|этаформа|thisform|thisobject|этотобъект|объект|object)$/iu.test(name);
	};
	function absent(name:string) {
		if (scope.kind==='form') { return formAbsent(name); } if (scope.module.kind==='common') { return true; }
		const f=members.get(lower(name)); return !!f?.complete && !!f.alternatives.length && f.alternatives.every(a=>a.state==='absent') &&
			!/^(?:дополнительныесвойства|additionalproperties|обменданными|dataexchange|движения|registerrecords|thisobject|этотобъект)$/iu.test(name);
	}
	function binding(st:FlowStatement,t:BslToken) { const b=ix.binding(st.methodKey,t); return b==='none' ? absent(t.text)?'local':members.get(lower(t.text))?.alternatives.some(a=>a.state==='present')?'context':'unknown' : b; }
	const resolved=new Map<string,ReturnType<typeof metadata.resolveType>>();
	async function prove(o:Origin):Promise<Arg['referenceIdentity']> {
		const p=o.path,k=o.st.methodKey, first=p[0]; if (!first || !identifier(first) || o.variable && binding(o.st,o.variable)!=='local') { return; }
		const norm=lower(first.text); let key:string|undefined;
		if (o.init && p.length>=7 && p[1].text==='.' && identifier(p[2]) && p[3].text==='.' && identifier(p[4]) && p[5].text==='(' &&
			ix.closing.get(o.init.from+2+5)===o.init.end-1 && ix.binding(k,first)==='none' && !ix.assigned.get(k)?.has(norm) && absent(first.text)) {
			const mgr=managerOps.find(m=>m.root.test(norm)&&m.op.test(p[4].text));
			if (!mgr) { return; }
			const id=mgr.kind+':'+lower(p[2].text); let task=resolved.get(id);
			if (!task) { task=metadata.resolveType({object:{kind:mgr.kind,name:p[2].text},representation:'reference'}); resolved.set(id,task); }
			const r=await task; check(); const a=r.status==='ready' && r.complete && r.type.complete && r.type.alternatives.length===1 ? r.type.alternatives[0]:undefined;
			if (a?.kind==='reference' && a.object?.kind===mgr.kind && lower(a.object.name)===lower(p[2].text) && originObject(a.object)) { key=a.object.targetKey; }
		} else if (obj && owner && owner.status==='ready' && owner.moduleKind==='object' && (p.length===1 || p.length===3 && self(first) && p[1].text==='.') && ix.binding(k,first)==='none') {
			const member=p.at(-1)!, f=members.get(lower(member.text));
			if (f?.complete && f.alternatives.length && f.alternatives.every(a=>a.state==='present' && a.member && a.member.owner?.sourceKey===obj.sourceKey && a.member.owner.targetKey===obj.targetKey &&
				(!a.member.originObject || a.member.originObject.sourceKey===obj.sourceKey && a.member.originObject.targetKey===obj.targetKey) && a.member.type.complete &&
				['attribute','standardAttribute'].includes(a.member.kind) && a.member.type.alternatives.length && a.member.type.alternatives.every(t=>t.kind==='reference'))) {
				key=obj.sourceKey+':'+obj.targetKey+':'+lower(member.text);
			}
		}
		if (key) { return {key:k+':'+(o.init?.from??'own')+':'+key, proof:'known-reference',runStartOrdinal:o.st.ordinal,...(o.variable && {bindingName:o.variable.text})}; }
	}
	const proofs=new Map<Candidate,Arg['referenceIdentity']>();
	for (const [run,o] of origins) { check(); if (o) { proofs.set(run,await prove(o)); } }
	const records:FlowCall[]=projected.records.map(rec=>{
		check(); const c=byKey.get(rec.key)!, st=c.st, t=ix.ts[c.from];
		let position = 0, steps = 0;
		const args = rec.arguments?.map(a => {
			if (++steps % 256 === 0) { check(); }
			// Both lists follow slot order, but empty arguments leave gaps in the indices.
			while (c.site.args[position].index < a.index) {
				if (++steps % 256 === 0) { check(); }
				position++;
			}
			const { from, end } = c.site.args[position++];
			const lit = end - from === 1 ? literal(ix.ts[from], a.literalString) : undefined;
			const ref=c.run && a.index===s.flow.assignmentRun?.referenceArgumentIndex ? proofs.get(c.run) : undefined;
			return { index: a.index, ...(lit && { literal: lit }), ...(ref && { referenceIdentity: ref }) };
		});
		return {...rec,...(args && {flowArguments:args}),...(st && {statement:{methodKey:st.methodKey,bodyId:st.bodyId,ordinal:st.ordinal,
			range:{start:t.range.start,end:ix.ts[st.end-1].range.end},wholeRhs:true,target:{name:t.text,binding:binding(st,t)}}})};
	});
	check();
	return {...projected,...base,records};
}
