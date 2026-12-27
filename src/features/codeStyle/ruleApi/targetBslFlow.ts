import { memberAccesses, type MemberAccessIndex } from '../analysis/bsl/memberAccesses';
import type { BslModuleInfo } from '../analysis/bsl/types';
import type { MetadataApi } from '../contracts/metadata';
import type { BslFlowResult, BslFlowSelection, BslMemberAccessesResult } from '../contracts/bslFlow';
import type { FlowIndex } from '../analysis/bsl/flowIndex';
import { controlFlow } from '../analysis/bsl/flowIndex';
import { branchTails } from '../analysis/bsl/branchTails';
import { mutations } from '../analysis/bsl/flowMutations';
import { localPatterns } from '../analysis/bsl/localPatterns';
import type { LocalValueFacts } from '../analysis/bsl/localValueFacts';
import type { QueryAnalysisResult } from '../analysis/sdbl/syntax/types';
import type { CallFacts } from '../analysis/bsl/callFacts';
import type { BslCallRouteServices } from './targetBslCalls';
import { flowCalls } from './flowCalls';
import { emptyBslCallsSelection } from './bslCallsSelection';

export function emptyFlow(s:BslFlowSelection) {
	if (s.section === 'branchTails' || s.section === 'memberAccesses') { return false; }
	if (s.section === 'calls') { return emptyBslCallsSelection(s.calls); }
	if (s.section === 'mutations') { return !s.methodNames.length; }
	if (s.section === 'localPatterns' && s.filter) {
		const dimensions = Object.values(s.filter);
		if (!dimensions.length || dimensions.some(values => !values.length)) { return true; }
	}
	return !s.kinds.length;
}

export async function projectMemberAccesses(index: MemberAccessIndex, module: BslModuleInfo, metadata: Readonly<MetadataApi>,
	check: () => void): Promise<BslMemberAccessesResult> {
	const { uri, sourceVersion } = index.model;
	const result = await memberAccesses(index, module, metadata, check);
	return { status: 'ready', section: 'memberAccesses', uri, sourceVersion, ...result };
}

export async function projectFlow(s:Exclude<BslFlowSelection, {section:'memberAccesses'}>, ix:FlowIndex, calls:()=>CallFacts, services:BslCallRouteServices,
	getLocalFacts?: () => LocalValueFacts, getQueryAnalysis?: () => Promise<QueryAnalysisResult>):Promise<BslFlowResult> {
	const {uri, sourceVersion}=ix.model, base={status:'ready' as const,uri,sourceVersion};
	if (s.section==='calls') { return flowCalls(ix,s,calls(),services); }
	if (s.section==='controlFlow') { return {...base,section:s.section,records:controlFlow(ix,s,services.scope.kind==='bsl' && services.scope.module.kind==='common',services.check)}; }
	if (s.section==='branchTails') { return {...base,section:s.section,records:branchTails(ix,services.check)}; }
	if (s.section==='localPatterns') {
		if (!getLocalFacts) { throw new TypeError('Не задан индекс локальных фактов BSL.'); }
		return {...base,section:s.section,...await localPatterns(ix,s,getLocalFacts,getQueryAnalysis,services.check)};
	}
	return {...base,section:s.section,records:mutations(ix,s,calls().methods,services.check)};
}
