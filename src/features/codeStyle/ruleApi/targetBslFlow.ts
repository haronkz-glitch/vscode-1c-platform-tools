import type { BslFlowResult, BslFlowSelection } from '../contracts/bslFlow';
import type { FlowIndex } from '../analysis/bsl/flowIndex';
import { controlFlow } from '../analysis/bsl/flowIndex';
import { mutations } from '../analysis/bsl/flowMutations';
import type { CallFacts } from '../analysis/bsl/callFacts';
import type { BslCallRouteServices } from './targetBslCalls';
import { flowCalls } from './flowCalls';
import { emptyBslCallsSelection } from './bslCallsSelection';

export const emptyFlow=(s:BslFlowSelection)=>s.section==='calls'?emptyBslCallsSelection(s.calls):s.section==='mutations'?!s.methodNames.length:!s.kinds.length;
export async function projectFlow(s:BslFlowSelection, ix:FlowIndex, calls:()=>CallFacts, services:BslCallRouteServices):Promise<BslFlowResult> {
	const {uri, sourceVersion}=ix.model, base={status:'ready' as const,uri,sourceVersion};
	if (s.section==='calls') { return flowCalls(ix,s,calls(),services); }
	if (s.section==='controlFlow') { return {...base,section:s.section,records:controlFlow(ix,s,services.scope.kind==='bsl' && services.scope.module.kind==='common',services.check)}; }
	return {...base,section:s.section,records:mutations(ix,s,calls().methods,services.check)};
}
