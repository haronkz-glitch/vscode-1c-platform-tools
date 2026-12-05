import { queryExpressionChildren } from './queryExpressionChildren';
import type { QueryTempTableState } from './semanticTypes';
import type {
	QueryColumns, QueryCondition, QueryFieldBinding, QueryMembership, QueryProjectedColumn,
	QueryProjection, QueryResolvedExpression, QueryScope, QuerySourceAccess,
} from './sourceResolutionTypes';
import type {
	QueryAdditionalClause, QueryBranch, QueryExpression, QueryIdentifier, QueryName, QuerySelect, QuerySource,
} from './types';

interface ResolvedSelect {
	readonly scopes: readonly QueryScope[];
	readonly branches: readonly QueryScope[];
	readonly columns: QueryColumns;
}

interface Source {
	readonly access: QuerySourceAccess;
	readonly qualifier: readonly string[];
	readonly columns?: QueryColumns;
	readonly columnNames?: ReadonlySet<string>;
}

interface Visibility {
	readonly sources: readonly Source[];
	readonly outer?: Visibility;
	readonly branchSources?: readonly Source[];
}

interface PendingJoin {
	readonly join: QueryScope['joins'][number]['join'];
	readonly start: number;
	readonly end: number;
}

interface Bindings {
	readonly fields: QueryFieldBinding[];
	readonly memberships: QueryMembership[];
}

const noSources: Visibility = { sources: [] };

export function resolveQuerySelect(
	query: QuerySelect,
	activeTables: ReadonlyMap<string, QueryTempTableState | undefined>,
	checkCancellation: () => void,
	nextSourceId: () => number,
): ResolvedSelect {
	const resolver = new SelectResolver(activeTables, checkCancellation, nextSourceId);
	const branches = resolver.select(query);
	return { scopes: resolver.scopes, branches, columns: branches[0].projection.columns };
}

class SelectResolver {
	readonly scopes: QueryScope[] = [];

	constructor(
		private readonly activeTables: ReadonlyMap<string, QueryTempTableState | undefined>,
		private readonly checkCancellation: () => void,
		private readonly nextSourceId: () => number,
	) {}

	select(query: QuerySelect, outer?: Visibility): QueryScope[] {
		const branches = [this.branch(query.first, outer)];
		for (const { branch } of query.unions) { branches.push(this.branch(branch, outer)); }
		this.additionalClauses(query.additionalClauses);
		for (const set of query.index?.sets ?? []) {
			for (const field of set.fields) { this.bindExpression(field, noSources, { fields: [], memberships: [] }); }
		}
		return branches;
	}

	private branch(branch: QueryBranch, outer?: Visibility): QueryScope {
		this.checkCancellation();
		const scopeIndex = this.scopes.length;
		const bindings: Bindings = { fields: [], memberships: [] };
		const pendingJoins: PendingJoin[] = [];
		const sources: Source[] = [];
		for (const source of branch.sources) { this.source(source, sources, pendingJoins, bindings); }
		const joins = pendingJoins.map(({ join, start, end }) => ({
			join,
			...this.condition(join.condition, { sources: sources.slice(start, end), outer, branchSources: sources }, bindings),
		}));
		const visible = { sources, outer };
		const projection = this.projection(branch, visible, bindings);
		const where = branch.where && this.condition(branch.where, visible, bindings);
		const grouping = branch.groupBy;
		if (grouping?.kind === 'fields') {
			for (const field of grouping.fields) { this.bindExpression(field, visible, bindings); }
		} else if (grouping?.kind === 'sets') {
			for (const set of grouping.sets) {
				for (const field of set.fields) { this.bindExpression(field, visible, bindings); }
			}
		}
		if (branch.having) { this.bindExpression(branch.having, visible, bindings); }
		this.additionalClauses(branch.additionalClauses);
		const scope = { branch, sources: sources.map(source => source.access), joins, where, projection, ...bindings };
		this.scopes.splice(scopeIndex, 0, scope);
		return scope;
	}

	private source(
		source: QuerySource,
		sources: Source[],
		joins: PendingJoin[],
		bindings: Bindings,
	): void {
		this.checkCancellation();
		if (source.kind === 'join') {
			const start = sources.length;
			this.source(source.left, sources, joins, bindings);
			this.source(source.right, sources, joins, bindings);
			joins.push({ join: source, start, end: sources.length });
			return;
		}

		const id = this.nextSourceId();
		const state = source.kind === 'table' && source.name.segments.length === 1
			? this.activeTables.get(normalize(source.name.segments[0])) : undefined;
		const access = state ? { id, source, tempTableStateId: state.id } : { id, source };
		const columns = source.kind === 'subquery'
			? this.select(source.query)[0].projection.columns : state?.columns;
		const entry: Source = {
			access, columns, qualifier: sourceQualifier(source).map(normalize),
			columnNames: columns && new Set(columns.names.map(normalize)),
		};
		sources.push(entry);
		if (source.kind === 'virtual-table') {
			for (const argument of source.arguments) {
				if (argument) { this.bindExpression(argument, { sources: [entry] }, bindings); }
			}
		}
	}

	private projection(branch: QueryBranch, visible: Visibility, bindings: Bindings): QueryProjection {
		const items: QueryProjectedColumn[] = [];
		const names = new Map<string, QueryIdentifier>();
		let ordered = true;
		let complete = true;
		const addName = (name: QueryIdentifier) => {
			const key = normalize(name);
			if (names.has(key)) { complete = false; } else { names.set(key, name); }
		};
		for (const { expression, alias } of branch.fields) {
			const resolved = this.resolvedExpression(expression, visible, bindings);
			if (expression.kind === 'wildcard' && !alias) {
				const selected = wildcardSources(expression.qualifier, visible.sources);
				if (selected.length === 0) { ordered = false; }
				for (const source of selected) {
					this.checkCancellation();
					if (!source.columns?.complete) { ordered = false; }
					for (const name of source.columns?.names ?? []) {
						this.checkCancellation();
						addName(name);
						if (source.columns?.complete) {
							items.push({ ...resolved, name, expandedField: { sourceId: source.access.id, name } });
						}
					}
				}
				continue;
			}
			let name = alias;
			if (!name && expression.kind === 'name') {
				const binding = resolved.fields[0];
				if (binding?.kind === 'direct') { name = binding.name; }
				else if (expression.segments.length === 1) { name = expression.segments[0]; }
			}
			if (name) { addName(name); } else { complete = false; }
			items.push({ ...resolved, name });
		}
		return { items, ordered, columns: { names: Array.from(names.values()), complete: complete && ordered } };
	}

	private condition(expression: QueryExpression, visible: Visibility, bindings: Bindings): QueryCondition {
		const start = bindings.memberships.length;
		const resolved = this.resolvedExpression(expression, visible, bindings);
		const required: QueryExpression[] = [];
		const collect = (node: QueryExpression) => {
			this.checkCancellation();
			if (node.kind === 'group') { collect(node.expression); }
			else if (node.kind === 'binary' && node.operator === 'and') { collect(node.left); collect(node.right); }
			else { required.push(node); }
		};
		collect(expression);
		return { ...resolved, required, memberships: bindings.memberships.slice(start) };
	}

	private resolvedExpression(expression: QueryExpression, visible: Visibility, bindings: Bindings): QueryResolvedExpression {
		const start = bindings.fields.length;
		this.bindExpression(expression, visible, bindings);
		return { expression, fields: bindings.fields.slice(start) };
	}

	private bindExpression(expression: QueryExpression, visible: Visibility, bindings: Bindings): void {
		this.checkCancellation();
		if (expression.kind === 'name') {
			bindings.fields.push(bindField(expression, visible));
			return;
		}
		if (isSubqueryMembership(expression)) {
			const operands = queryExpressionChildren(expression).map(operand => this.resolvedExpression(operand, visible, bindings));
			const branches = this.select(expression.right.query, visible).map(({ branch, projection }) => ({
				branch,
				pairs: projection.ordered && projection.items.length === operands.length
					? operands.map((left, index) => ({ left, right: projection.items[index] })) : null,
			}));
			bindings.memberships.push({ expression, branches });
			return;
		}
		if (expression.kind === 'nested-fields') {
			this.bindExpression(expression.table, visible, bindings);
			for (const field of expression.fields) { this.bindExpression(field.expression, noSources, bindings); }
			return;
		}
		for (const operand of queryExpressionChildren(expression)) { this.bindExpression(operand, visible, bindings); }
	}

	private additionalClauses(clauses: readonly QueryAdditionalClause[]): void {
		for (const clause of clauses) {
			for (const subquery of clause.subqueries) { this.select(subquery.query); }
		}
	}
}

function isSubqueryMembership(expression: QueryExpression): expression is QueryMembership['expression'] {
	return expression.kind === 'membership' && expression.right.kind === 'subquery';
}

function normalize(identifier: QueryIdentifier): string {
	return identifier.text.toLowerCase();
}

function sourceQualifier(source: QuerySourceAccess['source']): readonly QueryIdentifier[] {
	if (source.alias) { return [source.alias]; }
	switch (source.kind) {
		case 'table': case 'virtual-table': return source.name.segments;
		case 'parameter': return [source.parameter.name];
		case 'subquery': return [];
	}
}

function bindField(field: QueryName, visible: Visibility): QueryFieldBinding {
	const path = field.segments.map(normalize);
	let source: Source | undefined;
	let width = 0;
	let hiddenQualifier = false;
	if (path.length > 1) {
		for (let scope: Visibility | undefined = visible; scope; scope = scope.outer) {
			const match = findQualifier(path, scope.sources, false);
			if (match.width > 0) { ({ source, width } = match); break; }
			if (scope.branchSources && findQualifier(path, scope.branchSources, false).width > 0) { hiddenQualifier = true; }
		}
	}
	if (width === 0 && !hiddenQualifier) { source = unqualifiedSource(path[0], visible.sources); }
	const name = field.segments[width];
	if (!source || (source.columns?.complete && !source.columnNames?.has(path[width]))) {
		return { field, kind: 'unknown' };
	}
	return { field, kind: field.segments.length === width + 1 ? 'direct' : 'dereference', sourceId: source.access.id, name };
}

function unqualifiedSource(name: string, sources: readonly Source[]): Source | undefined {
	let candidate: Source | undefined;
	for (const source of sources) {
		if (!source.columnNames?.has(name) && source.columns?.complete) { continue; }
		if (candidate) { return undefined; }
		candidate = source;
	}
	return sources.length === 1 || candidate?.columnNames?.has(name) ? candidate : undefined;
}

function findQualifier(path: readonly string[], sources: readonly Source[], exact: boolean): { source?: Source; width: number } {
	let source: Source | undefined;
	let width = 0;
	for (const entry of sources) {
		const qualifier = entry.qualifier;
		if (qualifier.length === 0 || qualifier.length < width) { continue; }
		if (exact ? qualifier.length !== path.length : qualifier.length >= path.length) { continue; }
		if (!qualifier.every((part, index) => part === path[index])) { continue; }
		source = qualifier.length === width ? undefined : entry;
		width = qualifier.length;
	}
	return { source, width };
}

function wildcardSources(qualifier: QueryName | undefined, sources: readonly Source[]): readonly Source[] {
	if (!qualifier) { return sources; }
	const { source } = findQualifier(qualifier.segments.map(normalize), sources, true);
	return source ? [source] : [];
}
