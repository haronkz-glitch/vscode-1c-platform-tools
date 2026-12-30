import type { BslPathAssignment, BslPathAssignmentsSelection, BslPathContext, BslPathMethod } from '../../contracts/bslFlow';
import type { CallFacts, CallScopeIndex } from './callFacts';
import type { GetVariableScopes } from './assignmentScopes';
import { localFormRoute } from './callRouting';
import { isNameToken } from './assignmentScopes';
import type { BslModel, BslToken } from './types';
import { methodKey, type buildStatementLayout } from './statementLayout';
import { freezeSnapshot } from '../../core/freezeSnapshot';

type Layout = ReturnType<typeof buildStatementLayout>;
const folded = (names: readonly string[] | undefined) => names && new Set(names.map(n => n.toLowerCase()));

/** Project identifiers separated by dots from the existing token ranges. No expression evaluation. */
function pathAt(ts: readonly BslToken[], start: number, limit: number) {
	if (start >= limit || !isNameToken(ts[start])) { return; }
	const names = [ts[start].text];
	let end = start + 1;
	while (end + 1 < limit && ts[end].text === '.' && isNameToken(ts[end + 1])) {
		names.push(ts[end + 1].text); end += 2;
	}
	return { names, end };
}

function wholePath(ts: readonly BslToken[], start: number, end: number) {
	const p = pathAt(ts,start,end);
	return p?.end === end ? p.names : undefined;
}

/** Internal index shared by the target; cheap initial selection does not build scopes or calls. */
export function createPathAssignments(model: BslModel, layout: Layout, check: () => void) {
	const ts = model.codeTokens;
	const bodies = model.bodies.filter(body => 'name' in body);
	const methodNames = new Map(bodies.map(b => [methodKey(b), b.name.text.toLowerCase()]));
	// Keep the existing statement spans. Only a selected statement becomes a public record.
	const positions:{statement:Layout['statements'][number];lhs:NonNullable<ReturnType<typeof pathAt>>}[]=[];
	for (const statement of layout.statements) {
		check();
		const lhs=pathAt(ts,statement.from,statement.end);
		if (lhs && lhs.end<statement.end && ts[lhs.end].text==='=') { positions.push({statement,lhs}); }
	}
	const record=({statement:s,lhs}:typeof positions[number]):BslPathAssignment=>({
		methodKey:s.methodKey,bodyId:s.bodyId,ordinal:s.ordinal,target:lhs.names,index:s.from,
		value:wholePath(ts,lhs.end+1,s.end),
		location:{uri:model.uri,range:{start:ts[s.from].range.start,end:ts[lhs.end-1].range.end}},
	});
	const complete = bodies.every(b => layout.valid.has(methodKey(b)));

	function context(caller: CallScopeIndex, facts: CallFacts, scopes: ReturnType<GetVariableScopes>, prefixMembers?: readonly string[]): BslPathContext {
		const moduleNames = new Set([...scopes.declarations.filter(d => d.kind==='module-variable'),...scopes.assignments.filter(a=>a.scope.key==='module')].map(d=>d.token.text.toLowerCase()));
		const methodGroups = new Map<string,BslPathMethod[]>();
		const methods:BslPathMethod[] = [], useNames = folded(prefixMembers);
		const uses:BslPathContext['uses'][number][] = [];
		const iteratorGroups = new Map<string,Set<string>>();
		for (const d of scopes.declarations) {
			check();
			if (d.kind !== 'iterator') { continue; }
			const group = iteratorGroups.get(d.scope.key) ?? new Set<string>();
			group.add(d.token.text.toLowerCase()); iteratorGroups.set(d.scope.key,group);
		}
		for (const b of bodies) {
			check();
			const key = methodKey(b), scope = caller.scope(b);
			const method:BslPathMethod = {
				key,name:b.name.text,kind:b.kind,bodyId:b.constructIndex,parameters:[...scope.params],
				shadows:[...new Set([...scope.declared,...scope.bareWrites])],iterators:[...iteratorGroups.get(key)??[]],
				noContext:scope.method.noContext,side:scope.method.side,exported:scope.method.exported,
				certain:!!scope.method.signature && !scope.method.conditional && scope.method.side!=='unknown'
					&& scopes.plainMethod(key) && layout.valid.has(key) && !layout.unsafe.has(key),
			};
			methods.push(method);
			const name=method.name.toLowerCase(), group=methodGroups.get(name)??[];
			group.push(method); methodGroups.set(name,group);
			if (useNames?.size) {
				for (let at=b.headerEnd.codeIndex+1;at<b.boundary.codeIndex;at++) {
					check();
					if (ts[at-1]?.text==='.') { continue; }
					const p=pathAt(ts,at,b.boundary.codeIndex);
					if (!p || p.names.length<2 || !useNames.has(p.names[1].toLowerCase())) { continue; }
					uses.push({methodKey:key,path:p.names,index:at,range:{start:ts[at].range.start,end:ts[p.end-1].range.end}});
				}
			}
		}
		const calls:BslPathContext['calls'][number][]=[];
		let methodIndex=0, routeComplete=true;
		for (const [siteIndex,call] of facts.calls.entries()) {
			check();
			if (call.neutralExcluded) { continue; }
			const index=call.calleeToken.codeIndex;
			while (methodIndex<bodies.length && index>bodies[methodIndex].boundary.codeIndex) { methodIndex++; }
			const method=methods[methodIndex], candidates=methodGroups.get(call.callee.toLowerCase());
			const bare=call.callee.toLowerCase();
			const scope=method && caller.scope(bodies[methodIndex]);
			const shadow=scope && (scope.params.has(bare)||scope.declared.has(bare)||scope.bareWrites.has(bare)||!scope.method.noContext&&moduleNames.has(bare));
			const definitions=facts.methods.get(bare), signature=definitions?.length===1?definitions[0].signature:undefined;
			const localCall=!call.receiver && !call.computed && !!candidates?.length;
			const callee=localCall && !shadow && candidates.length===1 && candidates[0].certain &&
				method?.certain && signature && call.argumentCount>=signature.requiredParameterCount &&
				call.argumentCount<=signature.parameterCount && call.args.length===call.argumentCount &&
				localFormRoute(call,definitions).transfer!=='unknown' ? candidates[0] : undefined;
			if (localCall && !callee) { routeComplete=false; }
			const local=callee && definitions?.[0], next=facts.calls[siteIndex+1]?.calleeToken.codeIndex;
			if (!method) { continue; }
			calls.push({callerKey:method.key,calleeKey:callee?.key,range:call.calleeRange,index,
				end:caller.index.pairs.get(index+1)??index,
				arguments:call.args.map(arg=>({index:arg.index,path:wholePath(ts,arg.from,arg.end),byValue:!!local?.byValue.has(arg.index),...(next!==undefined && next<arg.from && {afterCall:true as const})}))});
		}
		return {complete:complete && routeComplete && facts.complete && scopes.complete && methods.every(m=>m.certain) &&
			[...methodGroups.values()].every(g=>g.length===1),moduleNames:[...moduleNames],methods,bareAssignments:positions.filter(p=>{check();return p.lhs.names.length===1;}).map(record),calls,uses};
	}

	return {
		select(s:BslPathAssignmentsSelection, getContext:()=>BslPathContext) {
			const names=folded(s.filter?.methodNames), wanted=folded(s.filter?.memberNames);
			const selected=positions.filter(p=>{check();return (!names || names.has(methodNames.get(p.statement.methodKey)!)) &&
				(!wanted || p.lhs.names.length>1 && wanted.has(p.lhs.names.at(-1)!.toLowerCase()));}).map(record);
			return freezeSnapshot({status:'ready' as const,section:s.section,uri:model.uri,sourceVersion:model.sourceVersion,
				records:selected,complete,...(selected.length && s.include?.context && {context:getContext()})});
		},
		context,
	};
}
