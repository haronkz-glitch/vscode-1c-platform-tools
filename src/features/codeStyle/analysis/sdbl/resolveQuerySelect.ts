import { isQueryPredicate, queryConditionFacts, queryDatePart, requiredQueryConditions } from './queryConditionFacts';
import { queryExpressionChildren } from './queryExpressionChildren';
import { commonColumnType, followQueryPath, queryLiteralColumnType, schemaField, type QueryPathProof } from './queryFieldPath';
import { queryImplicitSources } from './queryImplicitSources';
import type { QueryMetadata } from './queryMetadata';
import { queryNameKey, type QueryTableField } from './queryTableSchema';
import { bindField, findColumnDetail, normalize, sourceQualifier, wildcardDependencies, wildcardSources } from './resolveQueryFields';
import type { NameProblem, PossibleSourceIds, Source, Visibility } from './resolveQueryFields';
import type { QueryTempTableState } from './semanticTypes';
import { fieldKey, unwrapGroups } from './rowBounds';
import type {
	QueryColumnDetail, QueryColumns, QueryCondition, QueryConditionOperand, QueryFieldBinding, QueryJoinStep, QueryMembership, QueryNameProblem,
	QueryParameterAccess, QueryProjectedColumn,
	QueryProjection, QueryResolvedExpression, QueryScope, QuerySourceAccess,
} from './sourceResolutionTypes';
import type {
	QueryAdditionalClause, QueryBranch, QueryExpression, QueryIdentifier, QueryName, QuerySelect, QuerySource,
} from './types';

interface ResolvedSelect {
	readonly scopes: readonly QueryScope[];
	readonly branches: readonly QueryScope[];
	readonly columns: QueryColumns;
	readonly nameProblems: readonly QueryNameProblem[];
	readonly uncertainFields: ReadonlySet<QueryName>;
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

export async function resolveQuerySelect(
	query: QuerySelect,
	activeTables: ReadonlyMap<string, QueryTempTableState | undefined>,
	checkCancellation: () => void,
	nextSourceId: () => number,
	metadata?: QueryMetadata,
): Promise<ResolvedSelect> {
	const resolver = new SelectResolver(activeTables, checkCancellation, nextSourceId, metadata);
	const { branches, columns } = await resolver.select(query);
	return { scopes: resolver.scopes, branches, columns, nameProblems: [...resolver.nameProblems.values()], uncertainFields: resolver.uncertainFields };
}

class SelectResolver {
	readonly scopes: QueryScope[] = [];
	readonly nameProblems = new Map<string, QueryNameProblem>();
	readonly uncertainFields = new Set<QueryName>();
	private readonly analyzedSubqueries = new Set<QuerySelect>();
	private readonly fieldProofs = new WeakMap<QueryExpression, QueryPathProof>();
	private readonly projectionDependencies = new WeakMap<QueryExpression, PossibleSourceIds>();
	private readonly scopeByBranch?: Map<QueryBranch, QueryScope>;

	constructor(
		private readonly activeTables: ReadonlyMap<string, QueryTempTableState | undefined>,
		private readonly checkCancellation: () => void,
		private readonly nextSourceId: () => number,
		private readonly metadata?: QueryMetadata,
	) {
		if (metadata) { this.scopeByBranch = new Map(); }
	}

	async select(query: QuerySelect, outer?: Visibility, inherited?: Visibility): Promise<{
		readonly branches: readonly QueryScope[];
		readonly possibleSourceIds: PossibleSourceIds;
		readonly columns: QueryColumns;
	}> {
		this.analyzedSubqueries.add(query);
		const selections = [await this.branch(query.first, outer, inherited)];
		for (const { branch } of query.unions) { selections.push(await this.branch(branch, outer, inherited)); }
		const dependencies = selections.map(selection => selection.possibleSourceIds);
		const first = selections[0];
		const branches = selections.map(selection => selection.scope);
		const columns = selectColumns(branches);
		const projection = query.unions.length ? { ...first.scope.projection, columns } : first.scope.projection;
		const visible = query.unions.length ? noSources : first.visible;
		const resultBindings: Bindings = { fields: [], memberships: [] };
		const resultDependencies = await this.additionalClauses(query.additionalClauses, visible, projection, resultBindings);
		for (const set of query.index?.sets ?? []) {
			for (const field of set.fields) {
				resultDependencies.push(await this.resultExpression(field, { ...visible, section: 'index-by' }, projection, resultBindings));
			}
		}
		if (first.otherFieldUses && !query.unions.length) { first.otherFieldUses.push(...resultBindings.fields.filter(field => field.kind !== 'unknown')); }
		const locals = new Set(branches.flatMap(branch => branch.sources.map(source => source.id)));
		dependencies.push(resultBindings.uncertainOuter ? null : mergeDependencies(resultDependencies, locals));
		return { branches, columns, possibleSourceIds: mergeDependencies(dependencies) };
	}

	private async branch(branch: QueryBranch, outer?: Visibility, inherited?: Visibility): Promise<{
		readonly scope: QueryScope;
		readonly possibleSourceIds: PossibleSourceIds;
		readonly visible: Visibility;
		readonly otherFieldUses?: QueryFieldBinding[];
	}> {
		this.checkCancellation();
		const scopeIndex = this.scopes.length;
		const bindings: Bindings = { fields: [], memberships: [] };
		const pendingJoins: PendingJoin[] = [];
		const sources: Source[] = [];
		const dependencies: PossibleSourceIds[] = [];
		const implicit = this.metadata && await queryImplicitSources(branch, this.metadata.loadSchema, this.checkCancellation);
		for (const source of implicit?.sources.length ? implicit.sources : branch.sources) {
			await this.source(source, sources, pendingJoins, bindings, dependencies, outer ?? inherited, [], !branch.sources.length);
		}
		const visible = { sources, outer, inherited, uncertainSources: implicit?.uncertain };
		const joins: QueryScope['joins'][number][] = [];
		for (const { join, start, middle, end } of pendingJoins) {
			joins.push({
				join,
				...await this.condition(join.condition, { ...visible, section: 'join', sources: sources.slice(start, end), branchSources: sources },
					bindings, dependencies),
				...(this.metadata && { leftSourceIds: sources.slice(start, middle).map(source => source.access.id),
					rightSourceIds: sources.slice(middle, end).map(source => source.access.id) }),
			});
		}
		const projection = await this.projection(branch, visible, bindings, dependencies);
		const where = branch.where && await this.condition(branch.where, { ...visible, section: 'where' }, bindings, dependencies);
		const otherFieldStart = bindings.fields.length;
		const grouping = branch.groupBy;
		if (grouping?.kind === 'fields') {
			for (const field of grouping.fields) {
				dependencies.push(await this.bindExpression(field, { ...visible, section: 'group-by' }, bindings));
			}
		} else if (grouping?.kind === 'sets') {
			for (const set of grouping.sets) {
				for (const field of set.fields) {
					dependencies.push(await this.bindExpression(field, { ...visible, section: 'group-by' }, bindings));
				}
			}
		}
		if (branch.having) { dependencies.push(await this.bindExpression(branch.having, { ...visible, section: 'having' }, bindings)); }
		dependencies.push(...await this.additionalClauses(branch.additionalClauses, visible, projection, bindings));
		const { fields, memberships, uncertainOuter } = bindings;
		const otherFieldUses = this.metadata && fields.slice(otherFieldStart).filter(field => field.kind !== 'unknown');
		const scope = { branch, sources: sources.map(source => source.access), joins, where, projection, fields, memberships,
			...(otherFieldUses && { otherFieldUses }) };
		this.scopes.splice(scopeIndex, 0, scope);
		this.scopeByBranch?.set(branch, scope);
		const localIds = new Set(scope.sources.map(source => source.id));
		return { scope, visible, otherFieldUses, possibleSourceIds: uncertainOuter ? null : mergeDependencies(dependencies, localIds) };
	}

	private async source(
		source: QuerySource,
		sources: Source[],
		joins: PendingJoin[],
		bindings: Bindings,
		dependencies: PossibleSourceIds[],
		inherited?: Visibility,
		joinPath: readonly QueryJoinStep[] = [],
		implicit = false,
	): Promise<void> {
		this.checkCancellation();
		if (source.kind === 'join') {
			const start = sources.length;
			const nextPath = (side: QueryJoinStep['side'], outerKind: 'left' | 'right') => this.metadata
				? [{ join: source, side, nullable: source.joinKind === 'full' || source.joinKind === outerKind }, ...joinPath] : joinPath;
			await this.source(source.left, sources, joins, bindings, dependencies, inherited, nextPath('left', 'right'));
			const middle = sources.length;
			await this.source(source.right, sources, joins, bindings, dependencies, inherited, nextPath('right', 'left'));
			joins.push({ join: source, start, middle, end: sources.length });
			return;
		}

		const id = this.nextSourceId();
		const state = source.kind === 'table' && source.name.segments.length === 1
			? this.activeTables.get(normalize(source.name.segments[0])) : undefined;
		const schema = source.kind === 'table' || source.kind === 'virtual-table'
			? this.metadata?.schemas.get(queryNameKey(source.name)) : undefined;
		const access: QuerySourceAccess = { id, source, ...(state && { tempTableStateId: state.id }),
			...(schema && { schema }), ...(this.metadata && { joinPath }), ...(implicit && { implicit: true }) };
		let columns = state?.columns;
		let metadataFields: ReadonlyMap<string, QueryTableField | null> | undefined;
		if (schema) {
			metadataFields = tableFields(schema.fields);
			columns = { complete: schema.complete, names: schema.fields.map(field => ({
				text: field.name, range: source.range,
			})) };
		}
		if (source.kind === 'subquery') {
			const selection = await this.select(source.query, undefined, inherited);
			columns = source.alias || !this.metadata ? selection.columns : undefined;
			dependencies.push(selection.possibleSourceIds);
		}
		const entry: Source = {
			access, columns, qualifier: sourceQualifier(source).map(normalize),
			metadataFields, columnNames: metadataFields ?? columnNames(columns),
		};
		const parameters = source.kind === 'virtual-table' || schema?.kind === 'virtual'
			? await this.virtualParameters(entry, inherited, bindings, dependencies) : undefined;
		sources.push(parameters ? { ...entry, access: { ...access, parameters } } : entry);
	}

	private async virtualParameters(
		entry: Source,
		inherited: Visibility | undefined,
		bindings: Bindings,
		dependencies: PossibleSourceIds[],
	): Promise<QueryParameterAccess[] | undefined> {
		const { source, schema } = entry.access;
		const argumentsByPosition = source.kind === 'virtual-table' ? source.arguments : [];
		// Псевдоним и полное имя обращения доступны снаружи; в аргументе платформа видит только собственные поля.
		const argumentSource = { ...entry, qualifier: [] };
		let parameters: QueryParameterAccess[] | undefined;
		if (schema?.kind === 'virtual' && argumentsByPosition.length <= schema.parameters.length) {
			parameters = [];
			for (const [position, parameter] of schema.parameters.entries()) {
				const argument = argumentsByPosition[position] ?? null;
				if (!argument) {
					parameters.push({ ...parameter, position, argument });
					continue;
				}
				const accountName = accountFieldNames.get(parameter.kind);
				const owned = accountName ? schema.fields.filter(field => field.kind === 'standard' && field.nameEn?.toLowerCase() === accountName) : undefined;
				const fields = owned && tableFields(owned);
				const visible: Visibility = { sources: [fields ? { ...argumentSource, metadataFields: fields, columnNames: fields,
					columns: { names: [], complete: true } } : argumentSource], inherited, section: 'virtual-argument' };
				const condition = parameter.kind === 'condition' || accountName
					? await this.condition(argument, visible, bindings, dependencies, true) : undefined;
				if (!condition && argument.kind !== 'name') {
					dependencies.push(await this.bindExpression(argument, visible, bindings));
				} else if (!condition) {
					// У периодичности и других служебных аргументов та же синтаксическая форма, что у поля.
					dependencies.push(null);
				}
				parameters.push({ ...parameter, position, argument, ...(condition && { condition }) });
			}
		}
		if (!parameters) {
			for (const argument of argumentsByPosition) {
				if (argument) {
					dependencies.push(await this.bindExpression(argument, { sources: [this.metadata ? argumentSource : entry], inherited,
						section: 'virtual-argument' }, bindings));
				}
			}
		}
		return parameters;
	}

	private async projection(branch: QueryBranch, visible: Visibility, bindings: Bindings, dependencies: PossibleSourceIds[]): Promise<QueryProjection> {
		const items: QueryProjectedColumn[] = [];
		const names: QueryIdentifier[] = [];
		const details: QueryColumnDetail[] = [];
		const assigned = new Set<string>();
		const repeatedAliases = new Set<string>();
		for (const { alias } of branch.fields) {
			if (!alias) { continue; }
			const key = normalize(alias);
			if (assigned.has(key)) { repeatedAliases.add(key); }
			assigned.add(key);
		}
		let ordered = true;
		let complete = true;
		let computed = 0;
		let unknownNames = false;
		const addName = (name: QueryIdentifier, alias: boolean, expanded: boolean, type?: QueryColumnDetail['type'], nameEn?: string) => {
			if (alias) {
				const key = normalize(name);
				if (repeatedAliases.has(key)) {
					complete = false;
					return name;
				}
			} else {
				const original = name.text;
				let suffix = 0;
				while (assigned.has(normalize(name))) {
					this.checkCancellation();
					name = { ...name, text: original + ++suffix };
				}
				assigned.add(normalize(name));
				if (suffix) { nameEn = undefined; }
			}
			names.push(name);
			details.push({ name: name.text, ...(nameEn && nameEn !== name.text && { nameEn }),
				...(!expanded && { declarationRange: name.range }), ...(ordered && { position: items.length }), ...(type !== undefined && { type }) });
			return name;
		};
		for (const { expression, alias } of branch.fields) {
			const { resolved, possibleSourceIds } = await this.resolvedExpression(expression, { ...visible, section: 'select' }, bindings);
			this.projectionDependencies.set(expression, possibleSourceIds);
			dependencies.push(possibleSourceIds);
			const proof = this.fieldProofs.get(expression);
			if (expression.kind === 'wildcard' && !alias && !proof?.nested) {
				const problem = expression.qualifier && this.nameProblems.get(nameLocationKey(expression.qualifier));
				if (problem) {
					ordered = false;
					unknownNames = true;
					if (problem.kind === 'ambiguous') { continue; }
				}
				const selected = wildcardSources(expression.qualifier, visible.sources);
				if (selected.length === 0) { ordered = false; unknownNames = true; }
				for (const source of selected) {
					this.checkCancellation();
					if (!source.columns?.complete) { ordered = false; }
					for (const name of wildcardColumns(source)) {
						this.checkCancellation();
						const column = source.metadataFields?.get(normalize(name));
						const detail = findColumnDetail(source.columns, normalize(name));
						const named = unknownNames ? undefined : addName(name, false, true, column?.type ?? detail?.type, column?.nameEn ?? detail?.nameEn);
						if (source.columns?.complete) {
							items.push({ ...resolved, name: named, expandedField: { sourceId: source.access.id, name, ...(column && { column }) } });
						}
					}
					if (!source.columns?.complete) { unknownNames = true; }
				}
				continue;
			}
			let name = alias;
			if (!name && !unknownNames && proof?.name) {
				name = { text: proof.name, range: expression.range };
			} else if (!name && !unknownNames && expression.kind === 'name') {
				const binding = resolved.fields[0];
				if (!this.metadata && binding?.kind === 'direct') { name = binding.name; }
				else if (!this.metadata && expression.segments.length === 1 && !this.fieldProofs.has(expression)) { name = expression.segments[0]; }
			} else if (!name && !unknownNames && expression.kind !== 'nested-fields') {
				name = { text: `Поле${++computed}`, range: expression.range };
			}
			if (name) {
				const type = proof ? proof.type : queryLiteralColumnType(expression);
				name = addName(name, alias !== undefined, false, proof?.nested ? undefined : type, alias ? undefined : proof?.nameEn);
			} else {
				complete = false;
				unknownNames = true;
			}
			items.push({ ...resolved, name });
		}
		return { items, ordered, columns: { names, complete: complete && ordered, details } };
	}

	private async condition(
		expression: QueryExpression,
		visible: Visibility,
		bindings: Bindings,
		dependencies: PossibleSourceIds[],
		parameterContext = false,
	): Promise<QueryCondition> {
		const start = bindings.memberships.length;
		const operands: QueryConditionOperand[] = [];
		const { resolved, possibleSourceIds } = await this.resolvedExpression(expression, visible, bindings, operands);
		dependencies.push(possibleSourceIds);
		const condition = { ...resolved, required: requiredQueryConditions(expression, this.checkCancellation),
			memberships: bindings.memberships.slice(start), operands };
		return this.scopeByBranch
			? { ...condition, ...queryConditionFacts(condition, this.scopeByBranch, this.checkCancellation, parameterContext) } : condition;
	}

	private async resolvedExpression(
		expression: QueryExpression,
		visible: Visibility,
		bindings: Bindings,
		operands?: QueryConditionOperand[],
	): Promise<ResolvedOperand> {
		const start = bindings.fields.length;
		const possibleSourceIds = await this.bindExpression(expression, visible, bindings, operands);
		return { resolved: { expression, fields: bindings.fields.slice(start) }, possibleSourceIds };
	}

	private async bindExpression(
		expression: QueryExpression,
		visible: Visibility,
		bindings: Bindings,
		operands?: QueryConditionOperand[],
	): Promise<PossibleSourceIds> {
		this.checkCancellation();
		if (expression.kind === 'name') {
			const { binding, possibleSourceIds, uncertainOuter, problem, proof } = await bindField(expression, visible, this.metadata?.loadSchema);
			if (problem && this.metadata) {
				this.uncertainFields.add(expression);
				this.addNameProblem(expression, visible.section ?? 'select', problem);
			} else if (proof) {
				this.fieldProofs.set(expression, proof);
			}
			bindings.fields.push(binding);
			if (uncertainOuter) { bindings.uncertainOuter = true; }
			return possibleSourceIds;
		}
		if (expression.kind === 'wildcard') {
			if (expression.qualifier && this.metadata) {
				const [source] = wildcardSources(expression.qualifier, visible.sources);
				const first = source && wildcardColumns(source)[0];
				if (first) {
					const qualified = { ...expression.qualifier, segments: [...expression.qualifier.segments, first] };
					const resolved = await bindField(qualified, visible, this.metadata.loadSchema);
					if (resolved.problem) { this.addNameProblem(expression.qualifier, visible.section ?? 'select', resolved.problem); }
					if (resolved.problem?.kind === 'ambiguous') { return resolved.possibleSourceIds; }
				} else if (!source) {
					const resolved = await bindField(expression.qualifier, visible, this.metadata.loadSchema);
					if (resolved.proof?.nested) {
						if (resolved.problem) {
							this.addNameProblem(expression.qualifier, visible.section ?? 'select', resolved.problem);
						} else {
							this.fieldProofs.set(expression, resolved.proof);
						}
						return resolved.possibleSourceIds;
					}
					this.addNameProblem(expression.qualifier, visible.section ?? 'select', resolved.problem ?? { kind: 'indeterminate' });
				}
			}
			return wildcardDependencies(expression.qualifier, visible);
		}
		if (expression.kind === 'nested-fields' && this.metadata) {
			const resolved = await bindField(expression.table, visible, this.metadata.loadSchema);
			const { binding, problem, proof } = resolved;
			if (problem) { this.addNameProblem(expression.table, visible.section ?? 'select', problem); }
			bindings.fields.push(binding);
			if (problem?.kind === 'ambiguous') { return resolved.possibleSourceIds; }
			const source = binding.kind === 'unknown' ? undefined : lookupSource(visible, binding.sourceId);
			let local: Visibility = { ...noSources, section: visible.section, nested: true, uncertainSources: true };
			if (source && proof?.nested) {
				if (!problem) { this.fieldProofs.set(expression, proof); }
				const fields = tableFields(proof.nested.fields);
				const nested: Source = { ...source, qualifier: [], nestedSchema: proof.nested, metadataFields: fields,
					columnNames: fields, columns: { names: [], complete: proof.nested.complete } };
				local = { sources: [nested], section: visible.section, nested: true };
			} else if (!problem) {
				this.addNameProblem(expression.table, visible.section ?? 'select', { kind: 'indeterminate' });
			}
			const nestedBindings: Bindings = { fields: [], memberships: [] };
			const dependencies: PossibleSourceIds[] = [resolved.possibleSourceIds];
			for (const field of expression.fields) { dependencies.push(await this.bindExpression(field.expression, local, nestedBindings, operands)); }
			return mergeDependencies(dependencies);
		}
		if (expression.kind === 'dereference' && this.metadata) {
			const dependencies = await this.bindExpression(expression.value, visible, bindings, operands);
			const { fields } = expression;
			const base = unwrapGroups(expression.value, this.checkCancellation);
			const start = fields[0].range.start;
			const end = fields[fields.length - 1].range.end;
			const suffix: QueryName = { kind: 'name', segments: fields, range: { start, end } };
			if (base.kind === 'name' && this.nameProblems.get(nameLocationKey(base))?.kind === 'ambiguous') { return dependencies; }
			if (base.kind === 'cast' && base.targetType.typeKind === 'reference') {
				const inner = unwrapGroups(base.value, this.checkCancellation);
				if (inner.kind === 'name' && this.nameProblems.get(nameLocationKey(inner))?.kind === 'ambiguous') { return dependencies; }
				const schema = await this.metadata.loadSchema(base.targetType.name.segments.map(segment => segment.text));
				let path = schemaField(schema, normalize(fields[0]));
				if (fields.length > 1) {
					path = await followQueryPath(path, fields.slice(1).map(normalize), this.metadata.loadSchema);
				}
				if (path.state === 'confirmed') {
					this.fieldProofs.set(expression, { state: 'confirmed', type: path.type });
				} else {
					this.addNameProblem(suffix, visible.section ?? 'select', { kind: path.state === 'impossible' ? 'not-found' : 'indeterminate' });
				}
			} else {
				this.addNameProblem(suffix, visible.section ?? 'select', { kind: 'indeterminate' });
			}
			return dependencies;
		}
		if (expression.kind === 'membership') {
			return this.bindMembership(expression, visible, bindings, operands);
		}
		const children = queryExpressionChildren(expression);
		const dependencies: PossibleSourceIds[] = [];
		for (const [index, child] of children.entries()) {
			dependencies.push(this.metadata && queryDatePart(child, index, expression) ? [] : await this.bindExpression(
				child, expression.kind === 'nested-fields' && child !== expression.table ? noSources : visible, bindings, operands,
			));
		}
		if (operands && isQueryPredicate(expression)) {
			children.forEach((child, index) => operands.push({ expression: child, possibleSourceIds: dependencies[index] }));
		}
		return mergeDependencies(dependencies);
	}

	private async bindMembership(
		expression: Extract<QueryExpression, { kind: 'membership' }>,
		visible: Visibility,
		bindings: Bindings,
		operands?: QueryConditionOperand[],
	): Promise<PossibleSourceIds> {
		const { left, right } = expression;
		const items = left.kind === 'tuple' ? left.items : [left];
		let leftDependencies: PossibleSourceIds[];
		let rightDependencies: PossibleSourceIds;
		if (right.kind === 'subquery') {
			const projections: ResolvedOperand[] = [];
			for (const item of items) { projections.push(await this.resolvedExpression(item, visible, bindings, operands)); }
			leftDependencies = projections.map(item => item.possibleSourceIds);
			const selection = await this.select(right.query, visible);
			rightDependencies = selection.possibleSourceIds;
			const branches = selection.branches.map(({ branch, projection }) => ({
				branch,
				pairs: projection.ordered && projection.items.length === projections.length
					? projections.map(({ resolved }, index) => ({ left: resolved, right: projection.items[index] })) : null,
			}));
			bindings.memberships.push({ expression: expression as QueryMembership['expression'], branches });
		} else {
			leftDependencies = [];
			for (const item of items) { leftDependencies.push(await this.bindExpression(item, visible, bindings, operands)); }
			const values = right.kind === 'list' ? right.items : [right];
			const valueDependencies: PossibleSourceIds[] = [];
			for (const value of values) { valueDependencies.push(await this.bindExpression(value, visible, bindings, operands)); }
			rightDependencies = mergeDependencies(valueDependencies);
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

	private async additionalClauses(clauses: readonly QueryAdditionalClause[], visible: Visibility,
		projection: QueryProjection, bindings: Bindings): Promise<PossibleSourceIds[]> {
		const dependencies: PossibleSourceIds[] = [];
		for (const clause of clauses) {
			this.checkCancellation();
			if (clause.ordering) {
				for (const { expression } of clause.ordering) {
					dependencies.push(await this.resultExpression(expression, { ...visible, section: 'order-by' }, projection, bindings));
				}
			} else if (clause.totals) {
				const context = { ...visible, section: 'totals' as const };
				for (const { expression } of clause.totals.fields) {
					const value = unwrapGroups(expression, this.checkCancellation);
					dependencies.push(await this.resultExpression(value.kind === 'aggregate' ? value.argument : value, context, projection, bindings));
				}
				for (const { expression, periods } of clause.totals.groups) {
					dependencies.push(await this.resultExpression(expression, context, projection, bindings));
					for (const bound of [periods?.start, periods?.end]) {
						if (bound) { dependencies.push(await this.bindExpression(bound, { ...noSources, section: 'totals' }, bindings)); }
					}
				}
			} else if (clause.kind !== 'auto-order') {
				dependencies.push(null);
			}
			for (const subquery of clause.subqueries) {
				if (!this.analyzedSubqueries.has(subquery.query)) {
					await this.select(subquery.query);
					dependencies.push(null);
				}
			}
		}
		return dependencies;
	}

	private async resultExpression(expression: QueryExpression, visible: Visibility, projection: QueryProjection,
		bindings: Bindings): Promise<PossibleSourceIds> {
		const name = unwrapGroups(expression, this.checkCancellation);
		if (name.kind === 'name' && name.segments.length === 1) {
			const detail = findColumnDetail(projection.columns, normalize(name.segments[0]));
			if (detail) {
				const item = projection.items.find(item => item.name?.text === detail.name);
				if (item?.expandedField) {
					bindings.fields.push({ kind: 'direct', field: name, ...item.expandedField, name: name.segments[0] });
					return [item.expandedField.sourceId];
				}
				if (item) {
					for (const field of item.fields) {
						if (field.kind !== 'unknown') { bindings.fields.push(field); }
					}
					return this.projectionDependencies.get(item.expression) ?? null;
				}
				return null;
			}
			if (!projection.columns.complete) {
				if (this.metadata) { this.addNameProblem(name, visible.section ?? 'select', { kind: 'indeterminate' }); }
				return null;
			}
		}
		if (visible.section === 'index-by' && name.kind === 'name' && this.metadata) {
			const resolved = await bindField(name, visible, this.metadata.loadSchema);
			if (resolved.problem) { this.addNameProblem(name, visible.section, resolved.problem); }
			const key = fieldKey(name, new Map([[name, resolved.binding]]));
			if (key !== undefined && projection.items.some(item => projectedFieldKey(item) === key)) {
				bindings.fields.push(resolved.binding);
				return resolved.possibleSourceIds;
			}
			if (!resolved.problem) {
				this.addNameProblem(name, visible.section, { kind: projection.columns.complete ? 'not-found' : 'indeterminate' });
			}
			return null;
		}
		return this.bindExpression(expression, visible, bindings);
	}

	private addNameProblem(name: QueryName, section: QueryNameProblem['section'], problem: NameProblem): void {
		const key = nameLocationKey(name);
		const previous = this.nameProblems.get(key);
		if (!previous || (previous.kind !== 'ambiguous' && problem.kind === 'ambiguous')) {
			this.nameProblems.set(key, { ...problem, range: name.range, displayName: name.segments.map(part => part.text).join('.'), section });
		}
	}
}

function nameLocationKey(name: QueryName): string {
	const { start, end } = name.range;
	return `${start.line}:${start.character}:${end.line}:${end.character}`;
}

function lookupSource(visible: Visibility, id: number): Source | undefined {
	for (let scope: Visibility | undefined = visible; scope; scope = scope.outer) {
		const found = scope.sources.find(source => source.access.id === id);
		if (found) { return found; }
	}
	return undefined;
}

function projectedFieldKey(item: QueryProjectedColumn): string | undefined {
	const expanded = item.expandedField;
	if (expanded) { return `${expanded.sourceId}:${(expanded.column?.name ?? expanded.name.text).toLowerCase()}`; }
	return fieldKey(item.expression, new Map(item.fields.map(field => [field.field, field])));
}

function columnNames(columns: QueryColumns | undefined): ReadonlySet<string> | undefined {
	if (!columns) { return undefined; }
	return new Set([...columns.names.map(normalize), ...columns.details?.flatMap(detail => detail.nameEn?.toLowerCase() ?? []) ?? []]);
}

function wildcardColumns(source: Source): readonly QueryIdentifier[] {
	const schema = source.access.schema;
	const names = source.columns?.names ?? [];
	if (!schema) { return names; }
	const selected = names.filter(name => {
		const field = source.metadataFields?.get(normalize(name));
		return field?.nameEn?.toLowerCase() !== 'presentation' && name.text.toLowerCase() !== 'представление';
	});
	const predefined = (name: QueryIdentifier) => ['predefined', 'predefineddataname', 'предопределенный', 'имяпредопределенныхданных']
		.includes(normalize(name));
	const fields = schema.objectKind.toLowerCase() === 'catalog' && schema.kind === 'main'
		? [...selected.filter(name => !predefined(name)), ...selected.filter(predefined)] : selected;
	return [...fields, ...(schema.nestedTables ?? []).map(table => ({
		text: table.name.split('.').at(-1) ?? table.name, range: source.access.source.range,
	}))];
}

function selectColumns(branches: readonly QueryScope[]): QueryColumns {
	const [first, ...rest] = branches.map(branch => branch.projection.columns);
	return mergeQueryColumnTypes(first, rest);
}

export function mergeQueryColumnTypes(columns: QueryColumns, others: readonly QueryColumns[]): QueryColumns {
	if (!others.length || !columns.details) { return columns; }
	return {
		...columns,
		details: columns.details.map(({ type, ...detail }) => {
			const { position } = detail;
			if (type === undefined || position === undefined) { return detail; }
			const types = [type, ...others.map(other => other.details?.find(column => column.position === position)?.type)];
			const common = commonColumnType(types);
			return common === undefined ? detail : { ...detail, type: common };
		}),
	};
}

function tableFields(fields: readonly QueryTableField[]): ReadonlyMap<string, QueryTableField | null> {
	const result = new Map<string, QueryTableField | null>();
	for (const field of fields) {
		const name = field.name.toLowerCase();
		const nameEn = field.nameEn?.toLowerCase() ?? name;
		result.set(name, result.has(name) ? null : field);
		if (nameEn !== name) { result.set(nameEn, result.has(nameEn) ? null : field); }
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
