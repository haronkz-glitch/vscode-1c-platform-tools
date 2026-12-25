import type { BslMutationFact as Fact } from '../../contracts/bslFlow';
import type { CallFacts } from './callFacts';
import type { BslToken } from './types';
import { identifier, self, type FlowIndex, type Selection } from './flowIndex';

type Row = NonNullable<Fact['target']['rowOwner']>;
const lower=(s:string)=>s.toLowerCase();
const set=(s:readonly string[])=>new Set(s.map(lower));

/** Direct writable syntax only. Whether the receiver is a persistent table/column belongs to the consumer. */
export function mutations(ix:FlowIndex,s:Selection<'mutations'>, methods:CallFacts['methods'],check:()=>void): Fact[] {
	const accepted=set(s.methodNames), called=s.methodCalledNames && set(s.methodCalledNames), sources=set(s.rowSourceMethodNames??[]);
	const result:Fact[]=[], {ts}=ix;
	for (const [bodyId,items] of ix.byBody) {
		check(); const b=ix.bodies[bodyId], method=ix.owners[bodyId];
		if (!ix.usable(method) || !accepted.has(lower(method.name.text))) { continue; }
		const key='method:'+method.headerStart.range.start.line+':'+method.headerStart.range.start.character;
		const def=methods.get(lower(method.name.text))?.[0];
		if (!def?.signature || def.conditional || def.explicitSide || method.headerEnd.keyword==='export') { continue; }
		const bind=(t:BslToken)=>ix.binding(key,t);
		const aliases = new Map<string,Row>();
		function root(i:number) {
			if (!identifier(ts[i])) { return; }
			const explicit=self(ts[i]);
			if (explicit && (bind(ts[i])!=='none'||ts[i+1]?.text!=='.'||!identifier(ts[i+2]))) { return; }
			const member=ts[i+(explicit?2:0)];
			return {member,explicit,next:i+(explicit?3:1),binding:explicit?'none' as const:bind(member)};
		}
		function source(i:number,end:number) {
			const r=root(i); if (!r || r.binding!=='none') { return; }
			const n=r.next, row:Row={name:r.member.text,explicitSelf:r.explicit,binding:'none'};
			if (ts[n]?.text==='[' && ix.closing.get(n)===end-1 && n+1<end-1) { return row; }
			if (ts[n]?.text==='.' && identifier(ts[n+1]) && sources.has(lower(ts[n+1].text)) &&
				ts[n+2]?.text==='(' && ix.closing.get(n+2)===end-1) { return {...row,sourceMethodName:ts[n+1].text}; }
		}
		if (b.kind==='for') {
			const i=ix.pos.get(b.headerStart)!, stop=ix.pos.get(b.headerEnd)!;
			const r=root(i+4);
			if (/^(?:each|каждого)$/iu.test(ts[i+1]?.text) && identifier(ts[i+2]) && /^(?:из|in)$/iu.test(ts[i+3]?.text)
				&& r && r.next===stop && r.binding==='none' && ['none','local'].includes(bind(ts[i+2]))) {
				aliases.set(lower(ts[i+2].text),{name:r.member.text,explicitSelf:r.explicit,binding:'none'});
			}
		}
		for (const item of items) {
			check(); if (!('from' in item)) { aliases.clear(); continue; }
			const {from,end}=item, first=ts[from]; const skipped=new Set<number>();
			function emit(t:BslToken,target:Fact['target'],operation:Fact['operation'],methodCalled?:string) {
				result.push({methodKey:key,methodName:method.name.text,methodKind:method.kind,...{parameterCount:def!.signature!.parameterCount,
					requiredParameterCount:def!.signature!.requiredParameterCount},location:{uri:ix.model.uri,range:t.range},target,operation,...(methodCalled && {methodCalled})});
			}
			const r=root(from);
			let equals=-1;
			for (let i=from;i<end;i++) { check(); if (ts[i].text==='=') { equals=i; break; } i=ix.closing.get(i)??i; }
			// A direct self-assignment is a proven no-op; indirect equal-looking expressions are not.
			const identical=equals>from && equals-from===end-equals-1 &&
				ts.slice(from,equals).every((t,j)=>lower(t.text)===lower(ts[equals+1+j].text) && (identifier(t)||t.text==='.'));
			if (r && equals===r.next && !identical) {
				emit(r.member,{rootKind:r.explicit?'self':'bare',rootName:r.member.text,binding:r.binding},'assign');
			} else if (r && equals>=r.next+2 && ts[equals-2]?.text==='.' && identifier(ts[equals-1]) && !identical) {
				const owner = equals===from+3 ? aliases.get(lower(first.text)) : source(from,equals-2);
				if (owner) {
					const m=owner.sourceMethodName, chain=equals>from+3 && !!m;
					if (chain) { skipped.add(r.next+1); }
					emit(ts[equals-1],{rootKind:'row',rootName:first.text,binding:bind(first),memberName:ts[equals-1].text,rowOwner:owner},'assign',
						chain && (!called||called.has(lower(m!))) ? m : undefined);
				}
			}
			for (let i=from;i<end;i++) {
				check(); if (ts[i-1]?.text==='.' || /^(?:новый|new)$/iu.test(ts[i-1]?.text??'')) { continue; }
				const c=root(i); if (!c) { continue; }
				const at=c.next+1, t=ts[at];
				if (ts[c.next]?.text!=='.' || !identifier(t)||ts[at+1]?.text!=='(' || skipped.has(at) || called && !called.has(lower(t.text))) { continue; }
				emit(t,{rootKind:c.explicit?'self':'bare',rootName:c.member.text,binding:c.binding},'call',t.text);
			}
			// A write to an alias or an escape as an argument invalidates it. Reading its field does not.
			for (let i=from;i<end;i++) {
				check(); const t=ts[i]; if (!identifier(t) || ts[i-1]?.text==='.') { continue; }
				if (ts[i+1]?.text!=='.') { aliases.delete(lower(t.text)); }
			}
			if (equals===from+1 && identifier(first) && ['none','local'].includes(bind(first))) {
				const row=source(equals+1,end); if (row) { aliases.set(lower(first.text),row); }
			}
		}
	}
	return result.sort((a,b)=>a.location.range.start.line-b.location.range.start.line || a.location.range.start.character-b.location.range.start.character);
}
