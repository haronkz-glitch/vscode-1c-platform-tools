import { createWeakCache } from '../../../cache/cache';
import { isQueryTableObjectKind, queryTableNameKey } from '../queryTableSchema';
import { queryExpressionChildren } from './queryExpressions';
import type { QueryBranch, QueryName, QuerySource } from './types';

interface ProjectionAliases {
	readonly assigned: ReadonlySet<string>;
	readonly repeated: ReadonlySet<string>;
}

interface ImplicitTableCandidate {
	readonly source: Extract<QuerySource, { kind: 'table' }>;
	readonly parts: readonly string[];
	readonly key: string;
}

const aliases = createWeakCache<QueryBranch, ProjectionAliases>();
const implicitTables = createWeakCache<QueryBranch, readonly ImplicitTableCandidate[]>();

export function queryProjectionAliases(branch: QueryBranch, check: () => void): ProjectionAliases {
	check();
	return aliases.getOrCompute(branch, () => {
		const assigned = new Set<string>();
		const repeated = new Set<string>();
		for (const { alias } of branch.fields) {
			check();
			if (!alias) { continue; }
			const key = alias.text.toLowerCase();
			if (assigned.has(key)) { repeated.add(key); }
			assigned.add(key);
		}
		return { assigned, repeated };
	});
}

export function queryImplicitTableCandidates(branch: QueryBranch, check: () => void): readonly ImplicitTableCandidate[] {
	check();
	return implicitTables.getOrCompute(branch, () => {
		const candidates: ImplicitTableCandidate[] = [];
		const include = (name: QueryName, wildcard: boolean) => {
			const width = 2;
			if (name.segments.length < width || (!wildcard && name.segments.length === width) || !isQueryTableObjectKind(name.segments[0].text)) { return; }
			const segments = name.segments.slice(0, width);
			const parts = segments.map(segment => segment.text);
			const range = { start: segments[0].range.start, end: segments[width - 1].range.end };
			candidates.push({ source: { kind: 'table', name: { kind: 'name', segments, range }, range }, parts, key: queryTableNameKey(parts) });
		};
		const pending = [
			...branch.fields.map(field => field.expression), ...(branch.where ? [branch.where] : []),
			...(branch.groupBy?.kind === 'fields' ? branch.groupBy.fields : branch.groupBy?.sets.flatMap(set => set.fields) ?? []),
			...(branch.having ? [branch.having] : []),
		].reverse();
		while (pending.length) {
			check();
			const expression = pending.pop()!;
			if (expression.kind === 'name') { include(expression, false); continue; }
			if (expression.kind === 'wildcard' && expression.qualifier) { include(expression.qualifier, true); continue; }
			if (expression.kind === 'nested-fields') { include(expression.table, false); continue; }
			const children = queryExpressionChildren(expression);
			for (let i = children.length - 1; i >= 0; i--) { pending.push(children[i]); }
		}
		return candidates;
	});
}
