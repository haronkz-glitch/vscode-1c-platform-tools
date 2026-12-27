import type { BslMutationFact as Fact } from '../../contracts/bslFlow';
import type { CallFacts, CallMethod } from './callFacts';
import type { BslToken } from './types';
import { createCache, createWeakCache } from '../../cache/cache';
import { appendGroup } from './orderedGroups';
import { identifier, self, methodKey, type FlowIndex, type Method, type Selection } from './flowIndex';

type Row = NonNullable<Fact['target']['rowOwner']>;
const lower=(s:string)=>s.toLowerCase();
const set=(s:readonly string[])=>new Set(s.map(lower));

// Keep a proven row after an IF only when no branch can rebind or pass the variable itself.
// Build the lexical positions once per selected method, lazily; membership is a binary range lookup.
function aliasRisks(ix: FlowIndex) {
	const { check } = ix.patterns;
	const methods = new Map<Method, Map<string, number[]>>();
	return (method: Method, name: string, from: number, end: number) => {
		let positions = methods.get(method);
		if (!positions) {
			positions = new Map();
			const boundary = ix.pos.get(method.boundary)!;
			for (let i = ix.pos.get(method.headerEnd)! + 1; i < boundary; i++) {
				check();
				const t = ix.ts[i];
				if (!identifier(t) || ix.ts[i - 1]?.text === '.' || ix.ts[i + 1]?.text === '.') { continue; }
				const key = lower(t.text), list = positions.get(key) ?? [];
				list.push(i); positions.set(key, list);
			}
			methods.set(method, positions);
		}
		const a = positions.get(name);
		if (!a) { return false; }
		let lo = 0, hi = a.length;
		while (lo < hi) { const mid = lo + ((hi - lo) >>> 1); if (a[mid] < from) { lo = mid + 1; } else { hi = mid; } }
		return lo < a.length && a[lo] < end;
	};
}

function mutationIndex(ix: FlowIndex) {
	const bodies = new Map<Method, number[]>();
	const bodyIds = new Map<BslToken, number>();
	for (const [bodyId, body] of ix.bodies.entries()) {
		ix.patterns.check();
		bodyIds.set(body.headerStart, bodyId);
		if (ix.byBody.has(bodyId) && ix.usable(ix.owners[bodyId])) { appendGroup(bodies, ix.owners[bodyId], bodyId); }
	}
	return { bodies, bodyIds, mayLose: aliasRisks(ix), facts: createCache((_: string) => createCache<string, Fact[]>()) };
}

const indexes = createWeakCache(mutationIndex);

/** Direct writable syntax only. Whether the receiver is a persistent table/column belongs to the consumer. */
export function mutations(ix: FlowIndex, s: Selection<'mutations'>, methods: CallFacts['methods'], check: () => void): Fact[] {
	const accepted = s.filter?.methodNames && set(s.filter.methodNames);
	const called = s.filter?.methodCalledNames && set(s.filter.methodCalledNames);
	const sources = set(s.rowSourceMethodNames ?? []);
	const index = indexes.getOrCompute(ix);
	const cache = index.facts.getOrCompute(JSON.stringify([...sources].sort()));
	const records: Fact[] = [];
	for (const [method, ids] of index.bodies) {
		check();
		const name = lower(method.name.text);
		if (accepted && !accepted.has(name)) { continue; }
		const def = methods.get(name)?.[0];
		if (!def?.signature || def.conditional) { continue; }
		const key = methodKey(method);
		const facts = cache.getOrCompute(key, () => methodMutations(ix, method, ids, def, sources, index, check));
		for (const fact of facts) {
			check();
			if (fact.operation !== 'call' || !called || called.has(lower(fact.methodCalled!))) { records.push(fact); }
		}
	}
	return records;
}

function methodMutations(ix: FlowIndex, method: Method, ids: readonly number[], def: CallMethod,
	sources: ReadonlySet<string>, { bodyIds, mayLose }: ReturnType<typeof mutationIndex>, check: () => void): Fact[] {
	const result: Fact[] = [], { ts } = ix;
	const inherited = new Map<number, Map<string, Row>>();
	const key = methodKey(method);
	for (const bodyId of ids) {
		check();
		const b = ix.bodies[bodyId], items = ix.byBody.get(bodyId)!;
		const bind=(t:BslToken)=>ix.binding(key,t);
		const aliases = inherited.get(bodyId)??new Map<string,Row>();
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
			check(); if (!('from' in item)) {
				if (!aliases.size) { continue; }
				const branches = ix.branches.get(item.construct) ?? [];
				if (branches[0]?.kind !== 'if') { aliases.clear(); continue; }
				const incoming = new Map(aliases);
				for (const branch of branches) {
					const from = ix.pos.get(branch.headerStart)!, end = ix.pos.get(branch.headerEnd)! + 1;
					for (const name of incoming.keys()) { if (mayLose(method, name, from, end)) { incoming.delete(name); } }
					inherited.set(bodyIds.get(branch.headerStart)!, new Map(incoming));
				}
				const from = ix.pos.get(branches[0].headerStart)!, end = ix.pos.get(branches.at(-1)!.boundary)!;
				for (const name of aliases.keys()) { if (mayLose(method, name, from, end)) { aliases.delete(name); } }
				continue;
			}
			const {from,end}=item, first=ts[from]; const skipped=new Set<number>();
			function emit(t:BslToken,target:Fact['target'],operation:Fact['operation'],methodCalled?:string) {
				result.push({methodKey:key,methodName:method.name.text,methodKind:method.kind,...{parameterCount:def.signature!.parameterCount,
					requiredParameterCount:def.signature!.requiredParameterCount},...(def.explicitSide && {methodAnnotated:true as const}),
					...(def.exported && {methodExported:true as const}),location:{uri:ix.model.uri,range:t.range},target,operation,...(methodCalled && {methodCalled})});
			}
			const r=root(from);
			let equals=-1;
			for (let i=from;i<end;i++) { check(); if (ts[i].text==='=') { equals=i; break; } i=ix.closing.get(i)??i; }
			// A direct self-assignment is a proven no-op; indirect equal-looking expressions are not.
			const rhs=equals>=0?root(equals+1):undefined;
			const sameMember=r && rhs && equals===r.next && rhs.next===end && lower(r.member.text)===lower(rhs.member.text)
				&& r.binding==='none' && rhs.binding==='none';
			const identical=sameMember || equals>from && equals-from===end-equals-1 &&
				ts.slice(from,equals).every((t,j)=>lower(t.text)===lower(ts[equals+1+j].text) && (identifier(t)||t.text==='.'));
			if (r && equals===r.next && !identical) {
				emit(r.member,{rootKind:r.explicit?'self':'bare',rootName:r.member.text,binding:r.binding},'assign');
			} else if (r && equals>=r.next+2 && ts[equals-2]?.text==='.' && identifier(ts[equals-1]) && !identical) {
				const alias = equals===from+3;
				const owner = alias ? aliases.get(lower(first.text)) : source(from,equals-2);
				if (owner) {
					const m=owner.sourceMethodName, chain=equals>from+3 && !!m;
					if (chain) { skipped.add(r.next+1); }
					emit(ts[equals-1],{rootKind:'row',rootName:alias?first.text:owner.name,
						binding:alias && lower(first.text)===lower(owner.name) && bind(first)==='none'?'unknown':alias?bind(first):'none',memberName:ts[equals-1].text,rowOwner:owner},'assign',
						chain ? m : undefined);
				}
			}
			for (let i=from;i<end;i++) {
				check(); if (ts[i-1]?.text==='.' || /^(?:новый|new)$/iu.test(ts[i-1]?.text??'')) { continue; }
				const c=root(i); if (!c) { continue; }
				const at=c.next+1, t=ts[at];
				if (ts[c.next]?.text!=='.' || !identifier(t)||ts[at+1]?.text!=='(' || skipped.has(at)) { continue; }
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
