import { isQueryPredicate, queryConditionFacts, queryDatePart, requiredQueryConditions } from './queryConditionFacts';
import { queryExpressionChildren } from './queryExpressionChildren';
import { queryNameKey, type QueryTableField, type QueryTableSchema } from './queryTableSchema';
import { bindField, normalize, sourceQualifier, wildcardDependencies, wildcardSources } from './resolveQueryFields';
import type { PossibleSourceIds, Source, Visibility } from './resolveQueryFields';
import type { QueryTempTableState } from './semanticTypes';
import type {
	QueryColumns, QueryCondition, QueryConditionOperand, QueryFieldBinding, QueryJoinStep, QueryMembership, QueryParameterAccess, QueryProjectedColumn,
	QueryProjection, QueryResolvedExpression, QueryScope, QuerySourceAccess,
} from './sourceResolutionTypes';
import type {
	QueryAdditionalClause, QueryBranch, QueryExpression, QueryIdentifier, QuerySelect, QuerySource,
} from './types';

interface ResolvedSelect {
	readonly scopes: readonly QueryScope[];
	readonly branches: readonly QueryScope[];
	readonly columns: QueryColumns;
}

interface PendingJoin {
	readonly join: QueryScope['joins'][number]['join'];
	readonly start: number;
	readonly middle: number;
	readonly end: number;
}

interface Bindings {
	readonly fields: QueryFieldBinding[];
	readonly memberships: QueryMembership[];
	uncertainOuter?: boolean;
}

interface ResolvedOperand {
	readonly resolved: QueryResolvedExpression;
	readonly possibleSourceIds: PossibleSourceIds;
}

const noSources: Visibility = { sources: [] };
const accountFieldNames = new Map([
	['account', 'account'], ['corAccount', 'balancedaccount'], ['accountDr', 'accountdr'], ['accountCr', 'accountcr'],
]);

export function resolveQuerySelect(
	query: QuerySelect,
	activeTables: ReadonlyMap<string, QueryTempTableState | undefined>,
	checkCancellation: () => void,
	nextSourceId: () => number,
	schemas?: ReadonlyMap<string, QueryTableSchema | undefined>,
): ResolvedSelect {
	const resolver = new SelectResolver(activeTables, checkCancellation, nextSourceId, schemas);
	const { branches } = resolver.select(query);
	return { scopes: resolver.scopes, branches, columns: branches[0].projection.columns };
}

class SelectResolver {
	readonly scopes: QueryScope[] = [];
	private readonly scopeByBranch?: Map<QueryBranch, QueryScope>;

	constructor(
		private readonly activeTables: ReadonlyMap<string, QueryTempTableState | undefined>,
		private readonly checkCancellation: () => void,
		private readonly nextSourceId: () => number,
		private readonly schemas?: ReadonlyMap<string, QueryTableSchema | undefined>,
	) {
		if (schemas) { this.scopeByBranch = new Map(); }
	}

	select(query: QuerySelect, outer?: Visibility, inherited?: Visibility): {
		readonly branches: readonly QueryScope[];
		readonly possibleSourceIds: PossibleSourceIds;
	} {
		const selections = [this.branch(query.first, outer, inherited)];
		for (const { branch } of query.unions) { selections.push(this.branch(branch, outer, inherited)); }
		const dependencies = selections.map(selection => selection.possibleSourceIds);
		dependencies.push(this.additionalClauses(query.additionalClauses));
		for (const set of query.index?.sets ?? []) {
			for (const field of set.fields) {
				dependencies.push(this.bindExpression(field, noSources, { fields: [], memberships: [] }));
			}
		}
		return { branches: selections.map(selection => selection.scope), possibleSourceIds: mergeDependencies(dependencies) };
	}

	private branch(branch: QueryBranch, outer?: Visibility, inherited?: Visibility): {
		readonly scope: QueryScope;
		readonly possibleSourceIds: PossibleSourceIds;
	} {
		this.checkCancellation();
		const scopeIndex = this.scopes.length;
		const bindings: Bindings = { fields: [], memberships: [] };
		const pendingJoins: PendingJoin[] = [];
		const sources: Source[] = [];
		const dependencies: PossibleSourceIds[] = [];
		for (const source of branch.sources) { this.source(source, sources, pendingJoins, bindings, dependencies, outer ?? inherited); }
		const visible = { sources, outer, inherited };
		const joins = pendingJoins.map(({ join, start, middle, end }) => ({
			join,
			...this.condition(join.condition, { ...visible, sources: sources.slice(start, end), branchSources: sources }, bindings, dependencies),
			...(this.schemas && { leftSourceIds: sources.slice(start, middle).map(source => source.access.id),
				rightSourceIds: sources.slice(middle, end).map(source => source.access.id) }),
		}));
		const projection = this.projection(branch, visible, bindings, dependencies);
		const where = branch.where && this.condition(branch.where, visible, bindings, dependencies);
		const otherFieldStart = bindings.fields.length;
		const grouping = branch.groupBy;
		if (grouping?.kind === 'fields') {
			for (const field of grouping.fields) { dependencies.push(this.bindExpression(field, visible, bindings)); }
		} else if (grouping?.kind === 'sets') {
			for (const set of grouping.sets) {
				for (const field of set.fields) { dependencies.push(this.bindExpression(field, visible, bindings)); }
			}
		}
		if (branch.having) { dependencies.push(this.bindExpression(branch.having, visible, bindings)); }
		dependencies.push(this.additionalClauses(branch.additionalClauses));
		const { fields, memberships, uncertainOuter } = bindings;
		const scope = { branch, sources: sources.map(source => source.access), joins, where, projection, fields, memberships,
			...(this.schemas && { otherFieldUses: fields.slice(otherFieldStart).filter(field => field.kind !== 'unknown') }) };
		this.scopes.splice(scopeIndex, 0, scope);
		this.scopeByBranch?.set(branch, scope);
		const localIds = new Set(scope.sources.map(source => source.id));
		return { scope, possibleSourceIds: uncertainOuter ? null : mergeDependencies(dependencies, localIds) };
	}

	private source(
		source: QuerySource,
		sources: Source[],
		joins: PendingJoin[],
		bindings: Bindings,
		dependencies: PossibleSourceIds[],
		inherited?: Visibility,
		joinPath: readonly QueryJoinStep[] = [],
	): void {
		this.checkCancellation();
		if (source.kind === 'join') {
			const start = sources.length;
			const nextPath = (side: QueryJoinStep['side'], outerKind: 'left' | 'right') => this.schemas
				? [{ join: source, side, nullable: source.joinKind === 'full' || source.joinKind === outerKind }, ...joinPath] : joinPath;
			this.source(source.left, sources, joins, bindings, dependencies, inherited, nextPath('left', 'right'));
			const middle = sources.length;
			this.source(source.right, sources, joins, bindings, dependencies, inherited, nextPath('right', 'left'));
			joins.push({ join: source, start, middle, end: sources.length });
			return;
		}

		const id = this.nextSourceId();
		const state = source.kind === 'table' && source.name.segments.length === 1
			? this.activeTables.get(normalize(source.name.segments[0])) : undefined;
		const schema = source.kind === 'table' || source.kind === 'virtual-table'
			? this.schemas?.get(queryNameKey(source.name)) : undefined;
		const access: QuerySourceAccess = { id, source, ...(state && { tempTableStateId: state.id }),
			...(schema && { schema }), ...(this.schemas && { joinPath }) };
		let columns = state?.columns;
		let metadataFields: ReadonlyMap<string, QueryTableField | null> | undefined;
		if (schema) {
			metadataFields = tableFields(schema.fields);
			const english = schema.nameEn !== undefined && source.kind !== 'parameter' && source.kind !== 'subquery' &&
				queryNameKey(source.name) === schema.nameEn.toLowerCase();
			columns = { complete: schema.complete, names: schema.fields.map(field => ({
				text: english ? field.nameEn ?? field.name : field.name, range: source.range,
			})) };
		}
		if (source.kind === 'subquery') {
			const selection = this.select(source.query, undefined, inherited);
			columns = selection.branches[0].projection.columns;
			dependencies.push(selection.possibleSourceIds);
		}
		const entry: Source = {
			access, columns, qualifier: sourceQualifier(source).map(normalize),
			metadataFields, columnNames: metadataFields ? new Set(metadataFields.keys()) : columns && new Set(columns.names.map(normalize)),
		};
		const argumentsByPosition = source.kind === 'virtual-table' ? source.arguments : [];
		// Псевдоним и полное имя обращения доступны снаружи; в аргументе платформа видит только собственные поля.
		const argumentSource = { ...entry, qualifier: [] };
		const parameters = schema?.kind === 'virtual' && argumentsByPosition.length <= schema.parameters.length
			? schema.parameters.map((parameter, position): QueryParameterAccess => {
				const argument = argumentsByPosition[position] ?? null;
				const accountName = accountFieldNames.get(parameter.kind);
				const owned = accountName ? schema.fields.filter(field => field.kind === 'standard' && field.nameEn?.toLowerCase() === accountName) : undefined;
				const fields = owned && tableFields(owned);
				const visible = { sources: [fields ? { ...argumentSource, metadataFields: fields, columnNames: new Set(fields.keys()),
					columns: { names: [], complete: true } } : argumentSource], inherited };
				const condition = argument && (parameter.kind === 'condition' || accountName)
					? this.condition(argument, visible, bindings, dependencies, true) : undefined;
				if (argument && !condition) { dependencies.push(this.bindExpression(argument, visible, bindings)); }
				return { ...parameter, position, argument, ...(condition && { condition }) };
			}) : undefined;
		if (!parameters) {
			for (const argument of argumentsByPosition) {
				if (argument) { dependencies.push(this.bindExpression(argument, { sources: [entry], inherited }, bindings)); }
			}
		}
		sources.push(parameters ? { ...entry, access: { ...access, parameters } } : entry);
	}

	private projection(branch: QueryBranch, visible: Visibility, bindings: Bindings, dependencies: PossibleSourceIds[]): QueryProjection {
		const items: QueryProjectedColumn[] = [];
		const names = new Map<string, QueryIdentifier>();
		let ordered = true;
		let complete = true;
		const addName = (name: QueryIdentifier) => {
			const key = normalize(name);
			if (names.has(key)) { complete = false; } else { names.set(key, name); }
		};
		for (const { expression, alias } of branch.fields) {
			const { resolved, possibleSourceIds } = this.resolvedExpression(expression, visible, bindings);
			dependencies.push(possibleSourceIds);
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
							const column = source.metadataFields?.get(normalize(name));
							items.push({ ...resolved, name, expandedField: { sourceId: source.access.id, name, ...(column && { column }) } });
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

	private condition(
		expression: QueryExpression,
		visible: Visibility,
		bindings: Bindings,
		dependencies: PossibleSourceIds[],
		parameterContext = false,
	): QueryCondition {
		const start = bindings.memberships.length;
		const operands: QueryConditionOperand[] = [];
		const { resolved, possibleSourceIds } = this.resolvedExpression(expression, visible, bindings, operands);
		dependencies.push(possibleSourceIds);
		const condition = { ...resolved, required: requiredQueryConditions(expression, this.checkCancellation),
			memberships: bindings.memberships.slice(start), operands };
		return this.scopeByBranch
			? { ...condition, ...queryConditionFacts(condition, this.scopeByBranch, this.checkCancellation, parameterContext) } : condition;
	}

	private resolvedExpression(
		expression: QueryExpression,
		visible: Visibility,
		bindings: Bindings,
		operands?: QueryConditionOperand[],
	): ResolvedOperand {
		const start = bindings.fields.length;
		const possibleSourceIds = this.bindExpression(expression, visible, bindings, operands);
		return { resolved: { expression, fields: bindings.fields.slice(start) }, possibleSourceIds };
	}

	private bindExpression(
		expression: QueryExpression,
		visible: Visibility,
		bindings: Bindings,
		operands?: QueryConditionOperand[],
	): PossibleSourceIds {
		this.checkCancellation();
		if (expression.kind === 'name') {
			const { binding, possibleSourceIds, uncertainOuter } = bindField(expression, visible);
			bindings.fields.push(binding);
			if (uncertainOuter) { bindings.uncertainOuter = true; }
			return possibleSourceIds;
		}
		if (expression.kind === 'wildcard') {
			return wildcardDependencies(expression.qualifier, visible);
		}
		if (expression.kind === 'membership') {
			return this.bindMembership(expression, visible, bindings, operands);
		}
		const children = queryExpressionChildren(expression);
		const dependencies = children.map((child, index) => this.schemas && queryDatePart(child, index, expression) ? [] : this.bindExpression(
			child, expression.kind === 'nested-fields' && child !== expression.table ? noSources : visible, bindings, operands,
		));
		if (operands && isQueryPredicate(expression)) {
			children.forEach((child, index) => operands.push({ expression: child, possibleSourceIds: dependencies[index] }));
		}
		return mergeDependencies(dependencies);
	}

	private bindMembership(
		expression: Extract<QueryExpression, { kind: 'membership' }>,
		visible: Visibility,
		bindings: Bindings,
		operands?: QueryConditionOperand[],
	): PossibleSourceIds {
		const { left, right } = expression;
		const items = left.kind === 'tuple' ? left.items : [left];
		let leftDependencies: PossibleSourceIds[];
		let rightDependencies: PossibleSourceIds;
		if (right.kind === 'subquery') {
			const projections = items.map(item => this.resolvedExpression(item, visible, bindings, operands));
			leftDependencies = projections.map(item => item.possibleSourceIds);
			const selection = this.select(right.query, visible);
			rightDependencies = selection.possibleSourceIds;
			const branches = selection.branches.map(({ branch, projection }) => ({
				branch,
				pairs: projection.ordered && projection.items.length === projections.length
					? projections.map(({ resolved }, index) => ({ left: resolved, right: projection.items[index] })) : null,
			}));
			bindings.memberships.push({ expression: expression as QueryMembership['expression'], branches });
		} else {
			leftDependencies = items.map(item => this.bindExpression(item, visible, bindings, operands));
			const values = right.kind === 'list' ? right.items : [right];
			rightDependencies = mergeDependencies(values.map(value => this.bindExpression(value, visible, bindings, operands)));
		}
		const leftSources = mergeDependencies(leftDependencies);
		if (operands) {
			operands.push({ expression: left, possibleSourceIds: leftSources }, { expression: right, possibleSourceIds: rightDependencies });
			if (left.kind === 'tuple') {
				items.forEach((item, index) => operands.push({ expression: item, possibleSourceIds: leftDependencies[index] }));
			}
		}
		return mergeDependencies([leftSources, rightDependencies]);
	}

	private additionalClauses(clauses: readonly QueryAdditionalClause[]): PossibleSourceIds {
		for (const clause of clauses) {
			this.checkCancellation();
			for (const subquery of clause.subqueries) { this.select(subquery.query); }
		}
		// Модель секций сохраняет подзапросы без остальных ссылок на поля.
		return clauses.some(clause => clause.kind !== 'auto-order') ? null : [];
	}
}

function tableFields(fields: readonly QueryTableField[]): ReadonlyMap<string, QueryTableField | null> {
	const result = new Map<string, QueryTableField | null>();
	for (const field of fields) {
		for (const name of new Set([field.name, field.nameEn ?? field.name].map(name => name.toLowerCase()))) {
			result.set(name, result.has(name) ? null : field);
		}
	}
	return result;
}

function mergeDependencies(dependencies: readonly PossibleSourceIds[], excluded?: ReadonlySet<number>): PossibleSourceIds {
	if (!excluded && dependencies.length === 1) { return dependencies[0]; }
	const result = new Set<number>();
	for (const ids of dependencies) {
		if (ids === null) { return null; }
		for (const id of ids) {
			if (!excluded?.has(id)) { result.add(id); }
		}
	}
	return [...result];
}
