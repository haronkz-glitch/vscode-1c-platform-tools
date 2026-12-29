import type { BslModel, BslCodeBody, BslToken } from './types';
import { buildVariableScopes, isNameToken as identifier, type GetVariableScopes } from './assignmentScopes';
import { appendGroup, mergeGroups } from './orderedGroups';
import { createCache, createWeakCache } from '../../cache/cache';
import type { PatternSearch } from './patternCandidates';
import { methodKey, type buildStatementLayout, type FlowStatement } from './statementLayout';
import type { BslControlFlowFact, BslFlowSelection } from '../../contracts/bslFlow';
import { tokenStructure } from './tokenStructure';

export { identifier, methodKey };
export const protectedTry = 1;
const exceptionHandler = 2;
export const self = (t:BslToken) => /^(?:этотобъект|thisobject)$/iu.test(t.text);
type Control = BslControlFlowFact['kind'];
export type Method = Extract<BslCodeBody,{name:BslToken}>;
export type Selection<S extends BslFlowSelection['section']> = Extract<BslFlowSelection,{section:S}>;
type Entry = FlowStatement | {construct:number; ordinal:number};

function tokenBodies(model: BslModel, check: () => void) {
	const { bodies, codeTokens } = model;
	const owners = new Int32Array(codeTokens.length);
	const stack: number[] = [];
	let from = 0;
	function fill(end: number) {
		owners.fill(stack.at(-1) ?? -1, from, end);
		from = end;
	}
	function closeThrough(end: number) {
		while (stack.length && bodies[stack.at(-1)!].boundary.codeIndex <= end) {
			check();
			fill(bodies[stack.at(-1)!].boundary.codeIndex);
			stack.pop();
		}
	}
	for (const [id, body] of bodies.entries()) {
		check();
		const start = body.headerStart.codeIndex;
		closeThrough(start);
		fill(start);
		stack.push(id);
	}
	closeThrough(codeTokens.length);
	fill(codeTokens.length);
	return owners;
}

function orderBodyEntries(byBody: ReadonlyMap<number, Entry[]>, check: () => void) {
	check();
	let steps = 0;
	for (const entries of byBody.values()) {
		if (++steps % 256 === 0) { check(); }
		// Only mixed groups need reordering. Rejected methods have no statements left.
		if (!('construct' in entries[0]) || !('from' in entries[entries.length - 1])) { continue; }
		for (let i = 0; i < entries.length; i++) {
			if (++steps % 256 === 0) { check(); }
			let entry = entries[i];
			if (entry.ordinal === i) { continue; }
			let position: number;
			do {
				if (++steps % 256 === 0) { check(); }
				position = entry.ordinal;
				const displaced = entries[position];
				entries[position] = entry;
				entry = displaced;
			} while (position !== i);
		}
	}
	check();
}

/** One lazy set of lexical scopes and one body/statement topology per target. */
export function flowIndex(model:BslModel, layout:ReturnType<typeof buildStatementLayout>, check:()=>void, getScopes?:GetVariableScopes) {
	const ts = model.codeTokens, bodies = model.bodies;
	const owners:Method[] = [], counts = new Map<string,number>();
	const byBody = new Map<number,Entry[]>(), branches = new Map<number,number[]>();
	const assigned=new Map<string,Set<string>>();
	function remember(m:Method|undefined,t:BslToken|undefined) { if (!m || !t || !identifier(t)) { return; }
		const key=methodKey(m), list=assigned.get(key)??new Set<string>(); list.add(t.text.toLowerCase()); assigned.set(key,list); }
	const assignmentByStart = new Map<number,FlowStatement>();
	const loopEntry: (number | undefined)[] = [], exceptionContext: number[] = [];
	for (const [i,b] of bodies.entries()) {
		check(); const parent = b.parentIndex, start = b.headerStart.codeIndex;
		if (b.kind==='procedure' || b.kind==='function') {
			const n=b.name.text.toLowerCase(); counts.set(n,(counts.get(n)??0)+1);
			owners[i]=b;
		} else if (parent!==null) {
			owners[i]=owners[parent];
			if (b.kind==='for') {
				remember(owners[i],ts[start+(/^(?:each|каждого)$/iu.test(ts[start+1]?.text??'')?2:1)]); }
			if (i === b.constructIndex) { appendGroup(byBody, parent, { construct: i, ordinal: layout.starts.get(i) ?? -1 }); }
			appendGroup(branches, b.constructIndex, i);
		}
		loopEntry[i] = b.kind === 'for' || b.kind === 'while' ? b.headerEnd.codeIndex
			: parent === null ? undefined : loopEntry[parent];
		const inherited = parent === null ? 0 : exceptionContext[parent];
		exceptionContext[i] = inherited | (b.kind === 'try' ? protectedTry : b.kind === 'except' ? exceptionHandler : 0);
	}
	for (const st of layout.statements) {
		check();
		appendGroup(byBody, st.bodyId, st);
		if (ts[st.from + 1]?.text === '=') {
			assignmentByStart.set(st.from, st);
			remember(owners[st.bodyId], ts[st.from]);
		}
	}
	orderBodyEntries(byBody, check);
	let scopes: ReturnType<GetVariableScopes> | undefined;
	const variables = () => scopes ??= (getScopes ? getScopes(model) : buildVariableScopes(model, check));
	const binding = (key: string | undefined, token: Pick<BslToken, 'text'>) => variables().binding(key, token);
	const plainMethod = (key: string) => variables().plainMethod(key);
	const usable = (m:Method|undefined, serverGuard=false) => !!m && layout.valid.has(methodKey(m)) && !(serverGuard?layout.jumps:layout.unsafe).has(methodKey(m)) && counts.get(m.name.text.toLowerCase())===1;
	const patterns: PatternSearch = { check };
	let bodyByToken: Int32Array | undefined, closing: ReadonlyMap<number, number> | undefined;
	return {model,ts,bodies,layout,owners,assigned,byBody,branches,assignmentByStart,
		get closing() { return closing ??= tokenStructure(model, check).closing; },
		get bodyByToken() { return bodyByToken ??= tokenBodies(model, check); },
		loopEntry,exceptionContext,binding,plainMethod,usable,patterns};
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
function controlTotals(ix: FlowIndex) {
	const totals = new Map<number, number>();
	for (let id = ix.bodies.length - 1; id >= 0; id--) {
		ix.patterns.check();
		const body = ix.bodies[id], method = ix.owners[id];
		if (!method || body === method) { continue; }
		const key = body.constructIndex, size = ix.byBody.get(id)?.length ?? 0;
		const count = (totals.get(key) ?? 0) + size;
		if (size) { totals.set(key, count); }
		// At the first branch all siblings and descendants have contributed.
		if (id !== key || !count) { continue; }
		const parent = ix.bodies[body.parentIndex!];
		if (parent !== method) {
			totals.set(parent.constructIndex, (totals.get(parent.constructIndex) ?? 0) + count);
		}
	}
	return totals;
}

function controlIndex(ix: FlowIndex) {
	const groups = new Map<Control, number[]>(), top = new Map<Control, number[]>();
	for (const id of ix.branches.keys()) {
		ix.patterns.check();
		const method = ix.owners[id];
		if (!ix.usable(method)) { continue; }
		const first = ix.bodies[id], kind = first.kind as Control;
		appendGroup(groups, kind, id);
		if (ix.bodies[first.parentIndex!] === method) { appendGroup(top, kind, id); }
	}
	const totals = groups.size ? controlTotals(ix) : undefined;
	return { groups, top, totals, records: createCache<number, BslControlFlowFact>() };
}

const controls = createWeakCache(controlIndex);

function controlTail(ix: FlowIndex, bodyId: number, ordinal: number, implicitLocal: boolean,
	check: () => void): BslControlFlowFact['tail'] {
	const items = ix.byBody.get(bodyId)!;
	const next = items[ordinal + 1];
	if (!next) { return { kind: 'method-end' }; }
	if (ordinal + 2 !== items.length || !('from' in next)) { return { kind: 'other' }; }
	const prior = new Set<string>();
	for (let i = 0; i < ordinal; i++) {
		check();
		const e = items[i];
		if ('from' in e && identifier(ix.ts[e.from]) && ix.ts[e.from + 1]?.text === '=') {
			prior.add(ix.ts[e.from].text.toLowerCase());
		}
	}
	return simpleReturn(ix, next, prior, implicitLocal);
}

export function controlFlow(ix: FlowIndex, s: Selection<'controlFlow'>, implicitLocal: boolean, check: () => void): BslControlFlowFact[] {
	const index = controls.getOrCompute(ix);
	const groups = s.filter?.topLevel ? index.top : index.groups;
	const ids = mergeGroups(groups, s.filter?.kinds ?? [...groups.keys()], (a, b) => a - b, check);
	return ids.map(id => {
		check();
		return index.records.getOrCompute(id, () => {
			const bs = ix.branches.get(id)!, first = ix.bodies[id], parent = first.parentIndex!;
			const method = ix.owners[id], topLevel = ix.bodies[parent] === method;
			return {
				methodKey: methodKey(method), methodName: method.name.text, methodKind: method.kind,
				kind: first.kind as Control, topLevel, keywordRange: first.headerStart.range,
				branches: bs.map(bodyId => {
					check();
					const { kind } = ix.bodies[bodyId];
					return kind === 'if' ? 'then' : kind === 'for' || kind === 'while' ? 'body' :
						kind as 'elsif' | 'else' | 'except' | 'try';
				}),
				bodyOperatorCount: index.totals?.get(id) ?? 0,
				tail: topLevel ? controlTail(ix, parent, ix.layout.starts.get(id)!, implicitLocal, check) : { kind: 'unknown' },
			};
		});
	});
}
