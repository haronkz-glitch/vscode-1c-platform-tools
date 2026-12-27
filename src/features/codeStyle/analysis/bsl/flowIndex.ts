import type { BslModel, BslBody, BslToken } from './types';
import { buildVariableScopes, isNameToken as identifier, type GetVariableScopes } from './assignmentScopes';
import type { PatternSearch } from './patternCandidates';
import type { buildStatementLayout, FlowStatement } from './statementLayout';
import type { BslControlFlowFact, BslFlowSelection } from '../../contracts/bslFlow';

export { identifier };
export const methodKey = (b:BslBody) => 'method:'+b.headerStart.range.start.line+':'+b.headerStart.range.start.character;
export const self = (t:BslToken) => /^(?:этотобъект|thisobject)$/iu.test(t.text);
type Control = BslControlFlowFact['kind'];
export type Method = Extract<BslBody,{name:BslToken}>;
export type Selection<S extends BslFlowSelection['section']> = Extract<BslFlowSelection,{section:S}>;
type Entry = FlowStatement | {construct:number; ordinal:number};
/** One lazy set of lexical scopes and one body/statement topology per target. */
export function flowIndex(model:BslModel, layout:ReturnType<typeof buildStatementLayout>, check:()=>void, getScopes?:GetVariableScopes) {
	const ts = model.codeTokens, bodies = model.bodies, pos = layout.tokenIndex;
	const owners:Method[] = [], counts = new Map<string,number>();
	const byBody = new Map<number,Entry[]>(), branches = new Map<number,BslBody[]>(), totals = new Map<number,number>();
	const assigned=new Map<string,Set<string>>();
	function remember(m:Method|undefined,t:BslToken|undefined) { if (!m || !t || !identifier(t)) { return; }
		const key=methodKey(m), list=assigned.get(key)??new Set<string>(); list.add(t.text.toLowerCase()); assigned.set(key,list); }
	const tokenAt = new Map<string,number>(), startStatement = new Map<number,FlowStatement>();
	const inLoop:boolean[] = [], inTry:boolean[] = [], bodyByToken = new Int32Array(ts.length);
	const closing = new Map<number,number>(), delimiters:number[] = [];
	const add = (id:number,e:Entry) => { const a=byBody.get(id)??[]; a.push(e); byBody.set(id,a); };
	const openAt = new Map<number,number>();
	for (const [i,b] of bodies.entries()) {
		check(); const parent = b.parentIndex, start = pos.get(b.headerStart)!;
		openAt.set(start,i);
		if (b.kind==='procedure' || b.kind==='function') {
			const n=b.name.text.toLowerCase(); counts.set(n,(counts.get(n)??0)+1);
			owners[i]=b;
		} else if (parent!==null) {
			owners[i]=owners[parent];
			if (b.kind==='for') {
				remember(owners[i],ts[start+(/^(?:each|каждого)$/iu.test(ts[start+1]?.text??'')?2:1)]); }
			const list=branches.get(b.constructIndex)??[];
			if (!list.length) { add(parent,{construct:b.constructIndex,ordinal:layout.starts.get(b.constructIndex)??-1}); }
			list.push(b); branches.set(b.constructIndex,list);
		}
		inLoop[i]=b.kind==='for'||b.kind==='while'||(parent!==null && inLoop[parent]);
		inTry[i]=b.kind==='try'||(parent!==null && inTry[parent]);
	}
	const stack:number[]=[];
	for (let i=0;i<ts.length;i++) {
		check(); const t=ts[i]; tokenAt.set(t.range.start.line+':'+t.range.start.character,i);
		if (t.text==='(' || t.text==='[') { delimiters.push(i); }
		else if (t.text===')' || t.text===']') { const open=delimiters.pop(); if (open!==undefined) { closing.set(open,i); } }
		while (stack.length && bodies[stack.at(-1)!].boundary===t) { stack.pop(); }
		const id=openAt.get(i); if (id!==undefined) { stack.push(id); }
		bodyByToken[i]=stack.at(-1)??-1;
	}
	for (const st of layout.statements) { check(); startStatement.set(st.from,st); add(st.bodyId,st);
		if (ts[st.from+1]?.text==='=') { remember(owners[st.bodyId],ts[st.from]); }
		const c=bodies[st.bodyId].constructIndex; totals.set(c,(totals.get(c)??0)+1); }
	for (const entries of byBody.values()) { entries.sort((a,b)=>a.ordinal-b.ordinal); }
	for (const [id,bs] of [...branches].reverse()) {
		check(); const parent = bodies[bs[0].parentIndex!].constructIndex;
		totals.set(parent,(totals.get(parent)??0)+1+(totals.get(id)??0));
	}
	let scopes: ReturnType<GetVariableScopes> | undefined;
	const variables = () => scopes ??= (getScopes ? getScopes(model) : buildVariableScopes(model, check));
	const binding = (key: string | undefined, token: Pick<BslToken, 'text'>) => variables().binding(key, token);
	const plainMethod = (key: string) => variables().plainMethod(key);
	const usable = (m:Method|undefined, serverGuard=false) => !!m && layout.valid.has(methodKey(m)) && !(serverGuard?layout.jumps:layout.unsafe).has(methodKey(m)) && counts.get(m.name.text.toLowerCase())===1;
	const patterns: PatternSearch = { check };
	return {model,ts,bodies,layout,pos,owners,assigned,byBody,branches,totals,startStatement,tokenAt,closing,bodyByToken,inLoop,inTry,binding,plainMethod,usable,patterns};
}
export type FlowIndex = ReturnType<typeof flowIndex>;

function simpleReturn(ix:FlowIndex,st:FlowStatement,prior:ReadonlySet<string>,implicitLocal:boolean): BslControlFlowFact['tail'] {
	const {ts} = ix, tokens=ts.slice(st.from,st.end), [keyword,t] = tokens;
	if (!/^(?:возврат|return)$/iu.test(keyword.text)) { return {kind:'other'}; }
	if (!t) { return {kind:'sole-bare-return'}; }
	let valueKind: 'literal'|'parameter'|'initialized-local'|'unknown'='unknown';
	if (tokens.length===2 && (t.kind==='date' || t.kind==='string' || /^(?:истина|ложь|true|false|неопределено|undefined|null)$/iu.test(t.text)) ||
		/^[+-]?\d+(?:\.\d+)?$/u.test(tokens.slice(1).map(x=>x.text).join('')) && tokens.slice(1).every(x=>/^(?:[.+-]|\d+)$/u.test(x.text))) { valueKind='literal'; }
	else if (tokens.length===2 && identifier(t)) {
		const b=ix.binding(st.methodKey,t); if (b==='parameter') { valueKind='parameter'; }
		else if ((b==='local'|| b==='none' && implicitLocal) && prior.has(t.text.toLowerCase())) { valueKind='initialized-local'; }
	}
	return {kind:'sole-value-return',range:{start:t.range.start,end:tokens.at(-1)!.range.end},valueKind};
}
export function controlFlow(ix:FlowIndex, s:Selection<'controlFlow'>, implicitLocal:boolean, check:()=>void): BslControlFlowFact[] {
	const result:BslControlFlowFact[]=[];
	for (const [bodyId,items] of ix.byBody) {
		check(); const method=ix.owners[bodyId]; if (!ix.usable(method)) { continue; }
		const topLevel=ix.bodies[bodyId]===method; if (s.topLevel && !topLevel) { continue; }
		const prior=new Set<string>();
		for (let i=0;i<items.length;i++) {
			check(); const e=items[i];
			if ('from' in e) {
				if (identifier(ix.ts[e.from]) && ix.ts[e.from+1]?.text==='=') { prior.add(ix.ts[e.from].text.toLowerCase()); }
				continue;
			}
			const bs=ix.branches.get(e.construct)!, first=bs[0], kind=first.kind as Control;
			if (!s.kinds.includes(kind)) { continue; }
			const next=items[i+1];
			const tail:BslControlFlowFact['tail'] = !topLevel ? {kind:'unknown'} : !next ? {kind:'method-end'} :
				i+2===items.length && 'from' in next ? simpleReturn(ix,next,prior,implicitLocal) : {kind:'other'};
			result.push({methodKey:methodKey(method),methodName:method.name.text,methodKind:method.kind,kind,topLevel,
				keywordRange:first.headerStart.range,branches:bs.map(b=>b.kind==='if'?'then':b.kind==='for'||b.kind==='while'?'body':b.kind as 'elsif'|'else'|'except'|'try'),
				bodyOperatorCount:ix.totals.get(e.construct)??0,tail});
		}
	}
	return result;
}
