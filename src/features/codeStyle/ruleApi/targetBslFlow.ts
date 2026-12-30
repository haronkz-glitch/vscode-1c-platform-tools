import { mergeGroups } from '../analysis/bsl/orderedGroups';
import { memberAccesses, type MemberPosition } from '../analysis/bsl/memberAccesses';
import type { BslToken } from '../analysis/bsl/types';
import type { BslFlowResult, BslFlowSelection, BslMemberAccessesResult, BslMemberAccessesSelection } from '../contracts/bslFlow';
import type { FlowIndex } from '../analysis/bsl/flowIndex';
import { controlFlow } from '../analysis/bsl/flowIndex';
import { branchTails } from '../analysis/bsl/branchTails';
import { mutations } from '../analysis/bsl/flowMutations';
import { localPatterns } from '../analysis/bsl/localPatterns';
import type { LocalValueFacts } from '../analysis/bsl/localValueFacts';
import type { QueryAnalysisResult } from '../analysis/sdbl/syntax/types';
import type { CallFacts } from '../analysis/bsl/callFacts';
import type { BslCallRouteServices } from './targetBslCalls';
import { createWeakCache } from '../cache/cache';
import { freezeSnapshot } from '../core/freezeSnapshot';

export function emptyFlow(s: BslFlowSelection) {
	if (s.section === 'pathAssignments') { return s.filter?.methodNames?.length === 0 || s.filter?.memberNames?.length === 0; }
	if (s.section === 'branchTails') { return false; }
	if (s.section === 'mutations') { return s.filter?.methodNames?.length === 0; }
	if (s.section === 'controlFlow') { return s.filter?.kinds?.length === 0; }
	return Object.values(s.filter ?? {}).some(values => !values.length);
}

const tails = createWeakCache((ix: FlowIndex): BslFlowResult<'branchTails'> => freezeSnapshot({
	status: 'ready', section: 'branchTails', uri: ix.model.uri, sourceVersion: ix.model.sourceVersion,
	records: branchTails(ix, ix.patterns.check),
}));

export { memberAccesses as computeMemberAccesses };
type MemberFacts = Awaited<ReturnType<typeof memberAccesses>>;

function memberRecord(tokens: readonly BslToken[], position: MemberPosition, check: () => void) {
	const { start, receiverEnd, name, range, access, alternatives } = position;
	let receiverText = tokens[start].text;
	for (let index = start + 1; index < receiverEnd; index++) {
		check();
		const previous = tokens[index - 1].range.end;
		const current = tokens[index].range.start;
		if (previous.line !== current.line || previous.character !== current.character) { receiverText += ' '; }
		receiverText += tokens[index].text;
	}
	const receiverRange = { start: tokens[start].range.start, end: tokens[receiverEnd - 1].range.end };
	return freezeSnapshot({ access, range, receiverRange, receiverText, name, alternatives });
}

export function projectMemberAccesses(facts: MemberFacts, { filter }: BslMemberAccessesSelection,
	check: () => void): BslMemberAccessesResult {
	const { uri, sourceVersion, codeTokens } = facts.model;
	const compare = (a: MemberPosition, b: MemberPosition) => a.position - b.position;
	const positions = filter?.names ? mergeGroups(facts.byName, filter.names, compare, check) :
		filter?.access ? mergeGroups(facts.byAccess, filter.access, compare, check) : facts.positions;
	const records = [];
	for (const position of positions) {
		check();
		if (filter?.access && !filter.access.includes(position.access)) { continue; }
		records.push(position.record ??= memberRecord(codeTokens, position, check));
	}
	return freezeSnapshot({ status: 'ready', uri, sourceVersion, records, incomplete: facts.incomplete });
}

export async function projectFlow(s:Exclude<BslFlowSelection,{section:'pathAssignments'}>, ix:FlowIndex, calls:()=>CallFacts, services:BslCallRouteServices,
	getLocalFacts?: () => LocalValueFacts, getQueryAnalysis?: () => Promise<QueryAnalysisResult>):Promise<BslFlowResult> {
	const {uri, sourceVersion}=ix.model, base={status:'ready' as const,uri,sourceVersion};
	if (s.section==='controlFlow') { return {...base,section:s.section,records:controlFlow(ix,s,services.scope.kind==='bsl' && services.scope.module.kind==='common',services.check)}; }
	if (s.section==='branchTails') { return tails.getOrCompute(ix); }
	if (s.section==='localPatterns') {
		if (!getLocalFacts) { throw new TypeError('Не задан индекс локальных фактов BSL.'); }
		return {...base,section:s.section,...await localPatterns(ix,s,getLocalFacts,getQueryAnalysis,services.check)};
	}
	return {...base,section:s.section,records:mutations(ix,s,calls().methods,services.check)};
}
