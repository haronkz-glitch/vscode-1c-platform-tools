import { queryExpressionChildren } from '../syntax/queryExpressions';
import { isQueryTableObjectKind, queryTableNameKey, type ReadQuerySchema } from '../queryTableSchema';
import type { QueryBranch, QueryExpression, QueryName, QuerySource } from '../syntax/types';

type ImplicitTable = Extract<QuerySource, { kind: 'table' }>;

export async function queryImplicitSources(
	branch: QueryBranch, loadSchema: ReadQuerySchema, checkCancellation: () => void,
): Promise<{ readonly sources: readonly ImplicitTable[]; readonly uncertain: boolean }> {
	if (branch.sources.length) { return { sources: [], uncertain: false }; }
	const sources = new Map<string, ImplicitTable>();
	let uncertain = false;
	const fields = [
		...branch.fields.map(field => field.expression), ...(branch.where ? [branch.where] : []),
		...(branch.groupBy?.kind === 'fields' ? branch.groupBy.fields : branch.groupBy?.sets.flatMap(set => set.fields) ?? []),
		...(branch.having ? [branch.having] : []),
	];
	const include = async (name: QueryName, wildcard: boolean) => {
		const width = 2;
		if (name.segments.length < width || (!wildcard && name.segments.length === width) || !isQueryTableObjectKind(name.segments[0].text)) { return; }
		const segments = name.segments.slice(0, width);
		const parts = segments.map(segment => segment.text);
		const key = queryTableNameKey(parts);
		if (sources.has(key)) { return; }
		const schema = await loadSchema(parts);
		if (!schema) { uncertain = true; return; }
		const range = { start: segments[0].range.start, end: segments[width - 1].range.end };
		sources.set(key, { kind: 'table', name: { kind: 'name', segments, range }, range });
	};
	const visit = async (expression: QueryExpression): Promise<void> => {
		checkCancellation();
		if (expression.kind === 'name') { await include(expression, false); return; }
		if (expression.kind === 'wildcard' && expression.qualifier) { await include(expression.qualifier, true); return; }
		if (expression.kind === 'nested-fields') { await include(expression.table, false); return; }
		for (const child of queryExpressionChildren(expression)) { await visit(child); }
	};
	for (const field of fields) { await visit(field); }
	return { sources: [...sources.values()], uncertain };
}
