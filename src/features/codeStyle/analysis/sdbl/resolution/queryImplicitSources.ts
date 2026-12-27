import type { QueryMetadata } from '../queryMetadata';
import { queryImplicitTableCandidates } from '../syntax/queryBranchSyntax';
import type { QueryBranch, QuerySource } from '../syntax/types';

type ImplicitTable = Extract<QuerySource, { kind: 'table' }>;

export async function queryImplicitSources(
	branch: QueryBranch, loadKnownSchemas: QueryMetadata['loadKnownSchemas'], checkCancellation: () => void,
): Promise<{ readonly sources: readonly ImplicitTable[]; readonly uncertain: boolean }> {
	const candidates = queryImplicitTableCandidates(branch, checkCancellation);
	const sources = new Map<string, ImplicitTable>();
	let uncertain = false;
	await loadKnownSchemas(candidates.map(candidate => candidate.parts), (schema, index) => {
		const { key, source } = candidates[index];
		if (sources.has(key)) { return; }
		if (!schema) { uncertain = true; return; }
		sources.set(key, source);
	});
	return { sources: [...sources.values()], uncertain };
}
