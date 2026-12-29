import { createWeakCache } from '../../../cache/cache';
import { isQueryPredicate, queryConditionFacts, queryConditionParts, queryDatePart } from './queryConditionFacts';
import { queryExpressionChildren, unwrapGroups } from '../syntax/queryExpressions';
import { queryProjectionAliases } from '../syntax/queryBranchSyntax';
import { queryLiteralColumnType, queryPathType, unknownQueryType, type QueryPathProof } from '../values/queryFieldPath';
import { mergeQueryColumnTypes } from '../values/queryColumnValues';
import type { QueryColumnOrigin, QueryExpressionBinding, QueryMemberAccess, QuerySelectFact } from '../values/queryValueFacts';
import { QueryValues } from '../values/queryValues';
import { queryImplicitSources } from './queryImplicitSources';
import type { QueryMetadata, QueryTypeInput } from '../queryMetadata';
import { queryNameKey, type QueryTableField, type QueryTableSchema } from '../queryTableSchema';
import { bindField, normalize, prepareRoot, sourceQualifier, wildcardDependencies, wildcardSources } from './resolveQueryFields';
import { findColumnDetail } from '../values/queryColumnIndex';
import type { NameProblem, PossibleSourceIds, Source, Visibility } from './resolveQueryFields';
import type { QuerySemanticFact, QueryTempTableState } from '../semanticTypes';
import { fieldKey } from './rowBounds';
import type {
	QueryColumnDetail, QueryColumns, QueryCondition, QueryConditionOperand, QueryFieldBinding, QueryJoinStep, QueryMembership, QueryNameProblem,
	QueryParameterAccess, QueryProjectedColumn,
	QueryProjection, QueryResolvedExpression, QueryScope, QuerySourceAccess,
} from './sourceResolutionTypes';
import type {
	QueryAdditionalClause, QueryBranch, QueryExpression, QueryIdentifier, QueryName, QuerySelect, QuerySource,
} from '../syntax/types';

interface ResolvedSelect {
	readonly scopes: readonly QueryScope[];
	readonly branches: readonly QueryScope[];
	readonly columns: QueryColumns;
	readonly nameProblems: readonly QueryNameProblem[];
	readonly uncertainFields: ReadonlySet<QueryName>;
	readonly memberAccesses?: readonly QueryMemberAccess[];
	readonly memberAccessesIncomplete?: true;
	readonly expressionBindings?: readonly QueryExpressionBinding[];
	readonly selects?: readonly QuerySelectFact[];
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
	facts: ReadonlySet<QuerySemanticFact> = new Set(),
): Promise<ResolvedSelect> {
	const resolver = new SelectResolver(activeTables, checkCancellation, nextSourceId, facts, metadata);
	const { branches, columns } = await resolver.select(query);
	const { scopes, nameProblems, uncertainFields, values, selects } = resolver;
	return { scopes, branches, columns, nameProblems: facts.has('nameProblems') ? [...nameProblems.values()] : [], uncertainFields,
		...(facts.has('memberAccesses') && { memberAccesses: [...values?.accesses.values() ?? []],
			...(resolver.memberAccessesIncomplete && { memberAccessesIncomplete: true }) }),
		...(facts.has('expressionBindings') && { expressionBindings: [...values?.bindings.values() ?? []] }),
		...(facts.has('selects') && { selects }) };
}

class SelectResolver {
	readonly scopes: QueryScope[] = [];
	readonly selects: QuerySelectFact[] = [];
	readonly values?: QueryValues;
	readonly nameProblems = new Map<string, QueryNameProblem>();
	readonly uncertainFields = new Set<QueryName>();
	memberAccessesIncomplete = false;
	private readonly analyzedSubqueries = new Set<QuerySelect>();
	private readonly fieldProofs = new WeakMap<QueryExpression, QueryPathProof>();
	private readonly projectionDependencies = new WeakMap<QueryExpression, PossibleSourceIds>();
	private readonly scopeByBranch?: Map<QueryBranch, QueryScope>;

	constructor(
		private readonly activeTables: ReadonlyMap<string, QueryTempTableState | undefined>,
		private readonly checkCancellation: () => void,
		private readonly nextSourceId: () => number,
		private readonly facts: ReadonlySet<QuerySemanticFact>,
		private readonly metadata?: QueryMetadata,
	) {
		if (facts.has('conditions')) { this.scopeByBranch = new Map(); }
		if (metadata) { this.values = new QueryValues(metadata, checkCancellation,
			facts.has('memberAccesses'), facts.has('memberAccesses') || facts.has('expressionBindings') || facts.has('selects')); }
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
		const columns = selectColumns(branches, this.metadata);
		if (this.facts.has('selects')) { this.selects.push({ select: query, columns }); }
		const projection = query.unions.length ? { ...first.scope.projection, columns } : first.scope.projection;
		const visible = query.unions.length ? { ...noSources, branch: query.first } : first.visible;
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
		const implicit = this.metadata && !branch.sources.length
			? await queryImplicitSources(branch, this.metadata.loadKnownSchemas, this.checkCancellation) : undefined;
		for (const source of implicit?.sources.length ? implicit.sources : branch.sources) {
			await this.source(source, sources, pendingJoins, bindings, dependencies, outer ?? inherited, [], !branch.sources.length, branch);
		}
		const accesses = sources.map(source => source.access);
		const visible = { sources, accesses, outer, inherited, branch, uncertainSources: implicit?.uncertain };
		const joins: QueryScope['joins'][number][] = [];
		for (const { join, start, middle, end } of pendingJoins) {
			joins.push({
				join,
				...await this.condition(join.condition, { ...visible, section: 'join', join,
					sources: sources.slice(start, end), accesses: undefined, branchSources: sources }, bindings, dependencies),
				...(this.metadata && { leftSourceIds: sources.slice(start, middle).map(source => source.access.id),
					rightSourceIds: sources.slice(middle, end).map(source => source.access.id) }),
			});
		}
		const buildWhere = () => branch.where && this.condition(branch.where, { ...visible, section: 'where' }, bindings, dependencies);
		let where = this.values ? await buildWhere() : undefined;
		this.values?.setWhere(branch, where);
		const projection = await this.projection(branch, visible, bindings, dependencies);
		if (!this.values) { where = await buildWhere(); }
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
		const otherFieldUses = this.facts.has('conditions') ? fields.slice(otherFieldStart).filter(field => field.kind !== 'unknown') : undefined;
		const scope = { branch, sources: accesses, joins, where, projection, fields, memberships,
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
		branch?: QueryBranch,
	): Promise<void> {
		this.checkCancellation();
		if (source.kind === 'join') {
			const start = sources.length;
			const nextPath = (side: QueryJoinStep['side'], outerKind: 'left' | 'right') => this.metadata
				? [{ join: source, side, nullable: source.joinKind === 'full' || source.joinKind === outerKind }, ...joinPath] : joinPath;
			await this.source(source.left, sources, joins, bindings, dependencies, inherited, nextPath('left', 'right'), implicit, branch);
			const middle = sources.length;
			await this.source(source.right, sources, joins, bindings, dependencies, inherited, nextPath('right', 'left'), implicit, branch);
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
			metadataFields = indexes.getOrCompute(this.metadata!.directBindings).getOrCompute(schema.fields);
			columns = new TableColumns(schema, source.range);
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
			? await this.virtualParameters(entry, inherited, bindings, dependencies, branch) : undefined;
		sources.push(parameters ? { ...entry, access: { ...access, parameters } } : entry);
	}

	private async virtualParameters(
		entry: Source,
		inherited: Visibility | undefined,
		bindings: Bindings,
		dependencies: PossibleSourceIds[],
		branch?: QueryBranch,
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
					columns: { names: [], complete: true } } : argumentSource], inherited, branch, section: 'virtual-argument' };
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
						section: 'virtual-argument', branch }, bindings));
				}
			}
		}
		return parameters;
	}

	private async projection(branch: QueryBranch, visible: Visibility, bindings: Bindings, dependencies: PossibleSourceIds[]): Promise<QueryProjection> {
		const { values, metadata } = this;
		const items: QueryProjectedColumn[] = [];
		const names: QueryIdentifier[] = [];
		const details: QueryColumnDetail[] = [];
		const aliases = queryProjectionAliases(branch, this.checkCancellation);
		let assigned: Set<string> | undefined;
		let nextSuffix: Map<string, number> | undefined;
		const select = { ...visible, section: 'select' } as const;
		const batches = new Map<QueryName, { first: QueryTypeInput; inputs: QueryTypeInput[] }>();
		if (metadata?.prepareTypes) {
			let inputs: QueryTypeInput[] | undefined;
			for (const { expression } of branch.fields) {
				if (expression.kind !== 'name') { inputs = undefined; continue; }
				this.checkCancellation();
				const root = prepareRoot(expression, select, metadata);
				if (!root) { inputs = undefined; }
				else if (expression.segments.length > root.width + 1 && root.proof.schema && root.proof.field) {
					inputs ??= [];
					const first = { schema: root.proof.schema, field: root.proof.field };
					inputs.push(first);
					batches.set(expression, { first, inputs });
				}
			}
		}
		let ordered = true;
		let complete = true;
		let computed = 0;
		let unknownNames = false;
		const addName = (name: QueryIdentifier, alias: boolean, expanded: boolean, type?: QueryColumnDetail['type'], nameEn?: string,
			origin?: QueryColumnOrigin) => {
			const key = normalize(name);
			if (alias) {
				if (aliases.repeated.has(key)) {
					complete = false;
					return name;
				}
			} else {
				assigned ??= new Set(aliases.assigned);
				if (!assigned.has(key)) {
					assigned.add(key);
				} else {
					for (let suffix = nextSuffix?.get(key) ?? 1; ; suffix++) {
						this.checkCancellation();
						const text = name.text + suffix;
						const candidate = text.toLowerCase();
						if (assigned.has(candidate)) { continue; }
						assigned.add(candidate);
						name = { ...name, text };
						nameEn = undefined;
						if (suffix > 1) { (nextSuffix ??= new Map()).set(key, suffix + 1); }
						break;
					}
				}
			}
			names.push(name);
			details.push({ name: name.text, ...(nameEn && nameEn !== name.text && { nameEn }),
				...(!expanded && { declarationRange: name.range }), ...(ordered && { position: items.length }), ...(type !== undefined && { type }),
				...(origin && { valueType: origin.type, origins: [origin] }) });
			return name;
		};
		for (const { expression, alias } of branch.fields) {
			// Start at the first miss: a preceding hit can still read a later root in its own tail.
			const batch = expression.kind === 'name' && batches.get(expression);
			if (batch) { metadata?.prepareTypes?.(batch.first, () => batch.inputs); }
			const { resolved, possibleSourceIds } = await this.resolvedExpression(expression, select, bindings);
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
					for (const name of wildcardCache.getOrCompute(source)) {
						this.checkCancellation();
						const column = source.metadataFields?.get(normalize(name));
						const detail = findColumnDetail(source.columns, normalize(name));
						const read = values && (() => values.expanded(source, name, visible));
						const origin = this.facts.has('selects') && read ? await read() : undefined;
						const named = unknownNames ? undefined : addName(name, false, true, column?.type ?? detail?.type, column?.nameEn ?? detail?.nameEn, origin);
						if (named && read && !origin) { metadata?.columns.defer(details[details.length - 1], async () => {
							const value = await read();
							return { name: named.text, valueType: value.type, origins: [value] };
						}); }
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
				const binding = this.facts.has('selects') ? await values?.get(expression) : undefined;
				const type = proof ? proof.type : queryLiteralColumnType(expression);
				const count = details.length;
				const origin = (binding: QueryExpressionBinding, name: string): QueryColumnOrigin => ({
					expression, branch, sourceId: binding.sourceId, path: binding.path, type: binding.allowedType,
					projection: { name, origins: binding.origins },
				});
				name = addName(name, alias !== undefined, false, proof?.nested ? undefined : type, alias ? undefined : proof?.nameEn,
					binding && origin(binding, name.text));
				if (values && !binding && details.length > count) {
					const column = details[count];
					metadata?.columns.defer(column, async () => {
						const value = await values.get(expression);
						return value && { name: column.name, valueType: value.allowedType, origins: [origin(value, column.name)] };
					});
				}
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
		const parts = queryConditionParts(expression, this.checkCancellation);
		const byName = new Map(resolved.fields.map(field => [field.field, field]));
		const withFields = await Promise.all(operands.map(async operand => {
			if ('items' in operand.expression || operand.expression.kind === 'subquery') { return operand; }
			const node = unwrapGroups(operand.expression, this.checkCancellation);
			const field = node.kind === 'name' && byName.get(node);
			const original = this.facts.has('expressionBindings') ? this.values?.bindings.get(operand.expression) : undefined;
			const binding = original && await this.values?.conditionOperand(original, expression);
			return { ...operand, ...(field && { field }), ...(binding && { binding }) };
		}));
		this.checkCancellation();
		const condition = { ...resolved, ...parts,
			memberships: bindings.memberships.slice(start), operands: withFields };
		return this.scopeByBranch
			? { ...condition, ...queryConditionFacts(condition, byName, this.scopeByBranch, this.checkCancellation, parameterContext,
				this.metadata?.directBindings) } : condition;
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
		const expressions = this.facts.has('expressionBindings');
		if (expression.kind === 'name') {
			const typedPath = expressions || this.facts.has('memberAccesses');
			const resolution = await bindField(expression, visible, this.metadata, typedPath);
			if (resolution.unresolvedPath) { this.memberAccessesIncomplete = true; }
			const { binding, possibleSourceIds, uncertainOuter, problem, proof } = resolution;
			if (problem && this.metadata) {
				this.uncertainFields.add(expression);
				this.addNameProblem(expression, visible.section ?? 'select', problem);
			} else if (proof) {
				this.fieldProofs.set(expression, proof);
			}
			this.values?.deferField(expression, visible, resolution, typedPath);
			if (expressions || this.facts.has('memberAccesses') && resolution.basis?.path) { await this.values?.get(expression); }
			const typedOperand = operands !== undefined && this.facts.has('conditions') && resolution.basis?.source.access.schema?.kind === 'virtual';
			const valueType = (typedOperand || expressions) && binding.kind !== 'unknown' && binding.column && this.metadata && resolution.basis &&
				await queryPathType(resolution.basis.root, this.metadata);
			bindings.fields.push(valueType && binding.column ?
				{ ...binding, column: { ...binding.column, valueType } } : binding);
			if (uncertainOuter) { bindings.uncertainOuter = true; }
			return possibleSourceIds;
		}
		if (expression.kind === 'wildcard') {
			if (expression.qualifier && this.metadata) {
				const [source] = wildcardSources(expression.qualifier, visible.sources);
				const first = source && wildcardCache.getOrCompute(source)[0];
				if (first) {
					const qualified = { ...expression.qualifier, segments: [...expression.qualifier.segments, first] };
					const resolved = await bindField(qualified, visible, this.metadata, false);
					if (resolved.problem) { this.addNameProblem(expression.qualifier, visible.section ?? 'select', resolved.problem); }
					if (resolved.problem?.kind === 'ambiguous') { return resolved.possibleSourceIds; }
				} else if (!source) {
					const resolved = await bindField(expression.qualifier, visible, this.metadata, false);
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
			const resolved = await bindField(expression.table, visible, this.metadata, false);
			const { binding, problem, proof } = resolved;
			if (problem) { this.addNameProblem(expression.table, visible.section ?? 'select', problem); }
			bindings.fields.push(binding);
			this.values?.deferField(expression.table, visible, resolved, false);
			if (expressions) { await this.values?.get(expression.table); }
			if (problem?.kind === 'ambiguous') { return resolved.possibleSourceIds; }
			const source = binding.kind === 'unknown' ? undefined : lookupSource(visible, binding.sourceId);
			let local: Visibility = { ...noSources, branch: visible.branch, section: visible.section, nested: true, uncertainSources: true };
			if (source && proof?.nested) {
				if (!problem) { this.fieldProofs.set(expression, proof); }
				const fields = indexes.getOrCompute(this.metadata.directBindings).getOrCompute(proof.nested.fields);
				const pathPrefix = this.values?.bindings.get(expression.table)?.path ?? [proof.nested.name.split('.').at(-1)!];
				const nested: Source = { ...source, qualifier: [], nestedSchema: proof.nested, pathPrefix, metadataFields: fields,
					columnNames: fields, columns: { names: [], complete: proof.nested.complete } };
				local = { sources: [nested], branch: visible.branch, section: visible.section, nested: true };
			} else if (!problem) {
				this.addNameProblem(expression.table, visible.section ?? 'select', { kind: 'indeterminate' });
			}
			const nestedBindings: Bindings = { fields: [], memberships: [] };
			const dependencies: PossibleSourceIds[] = [resolved.possibleSourceIds];
			for (const field of expression.fields) { dependencies.push(await this.bindExpression(field.expression, local, nestedBindings, operands)); }
			return mergeDependencies(dependencies);
		}
		if (expression.kind === 'dereference' && this.values) {
			const dependencies = await this.bindExpression(expression.value, visible, bindings, operands);
			const { fields } = expression;
			const suffix: QueryName = { kind: 'name', segments: fields,
				range: { start: fields[0].range.start, end: fields[fields.length - 1].range.end } };
			const path = await this.values.dereference(expression, visible, expressions || this.facts.has('memberAccesses'));
			if (path?.state === 'confirmed') { this.fieldProofs.set(expression, { state: 'confirmed', type: path.type }); }
			else if (this.values.bindings.get(expression.value)?.incomplete?.key !== 'ambiguous') {
				if (!path) { this.memberAccessesIncomplete = true; }
				this.addNameProblem(suffix, visible.section ?? 'select', { kind: path?.state === 'impossible' ? 'not-found' : 'indeterminate' });
			}
			return dependencies;
		}
		if (expression.kind === 'case' && this.values) {
			const dependencies: PossibleSourceIds[] = [];
			if (expression.value) { dependencies.push(await this.bindExpression(expression.value, visible, bindings, operands)); }
			const guards = [...visible.guards ?? []];
			for (const branch of expression.branches) {
				dependencies.push(await this.bindExpression(branch.condition, { ...visible, guards }, bindings, operands));
				const resultGuards = expression.value ? guards : [...guards, { expression: branch.condition }];
				dependencies.push(await this.bindExpression(branch.result, { ...visible, guards: resultGuards }, bindings, operands));
				if (!expression.value) { guards.push({ expression: branch.condition, negated: true }); }
			}
			if (expression.otherwise) {
				dependencies.push(await this.bindExpression(expression.otherwise, { ...visible, guards }, bindings, operands));
			}
			this.values.deferDerived(expression, visible);
			if (expressions) { await this.values.get(expression); }
			return mergeDependencies(dependencies);
		}
		if (expression.kind === 'membership') {
			const result = await this.bindMembership(expression, visible, bindings, operands);
			this.values?.deferDerived(expression, visible);
			if (expressions) { await this.values?.get(expression); }
			return result;
		}
		const children = queryExpressionChildren(expression);
		const dependencies: PossibleSourceIds[] = [];
		for (const [index, child] of children.entries()) {
			dependencies.push(this.metadata && queryDatePart(child, index, expression) ? [] : await this.bindExpression(
				child, expression.kind === 'nested-fields' && child !== expression.table ? noSources : visible, bindings, operands,
			));
		}
		if (operands && isQueryPredicate(expression)) {
			children.forEach((child, index) => operands.push(this.conditionOperand(child, dependencies[index])));
		}
		this.values?.deferDerived(expression, visible);
		if (expressions) { await this.values?.get(expression); }
		return mergeDependencies(dependencies);
	}

	private conditionOperand(expression: QueryConditionOperand['expression'], possibleSourceIds: PossibleSourceIds): QueryConditionOperand {
		const binding = !this.facts.has('expressionBindings') || 'items' in expression || expression.kind === 'subquery'
			? undefined : this.values?.bindings.get(expression);
		return { expression, possibleSourceIds, ...(binding && { binding }) };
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
			operands.push(this.conditionOperand(left, leftSources), this.conditionOperand(right, rightDependencies));
			if (left.kind === 'tuple') {
				items.forEach((item, index) => operands.push(this.conditionOperand(item, leftDependencies[index])));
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
				if (this.facts.has('expressionBindings')) {
					const value = await this.metadata?.columns.read(detail);
					await this.values?.projectionAlias(name, visible, value?.valueType ?? unknownQueryType, value?.origins ?? []);
				}
				const item = detail.position !== undefined ? projection.items[detail.position]
					: projection.items.find(item => item.name?.text === detail.name);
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
			const typed = this.facts.has('expressionBindings') || this.facts.has('memberAccesses');
			const resolved = await bindField(name, visible, this.metadata, typed);
			this.values?.deferField(name, visible, resolved, typed);
			if (this.facts.has('expressionBindings') || this.facts.has('memberAccesses') && resolved.basis?.path) { await this.values?.get(name); }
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

class TableColumns implements QueryColumns {
	readonly complete: boolean;

	constructor(private readonly schema: QueryTableSchema, private readonly range: QuerySource['range']) {
		this.complete = schema.complete;
	}

	get names(): readonly QueryIdentifier[] {
		return this.schema.fields.map(field => ({ text: field.name, range: this.range }));
	}
}

function columnNames(columns: QueryColumns | undefined): ReadonlySet<string> | undefined {
	if (!columns) { return undefined; }
	return new Set([...columns.names.map(normalize), ...columns.details?.flatMap(detail => detail.nameEn?.toLowerCase() ?? []) ?? []]);
}

const wildcardCache = createWeakCache(wildcardColumns);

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

function selectColumns(branches: readonly QueryScope[], metadata?: QueryMetadata): QueryColumns {
	const [first, ...rest] = branches.map(branch => branch.projection.columns);
	return mergeQueryColumnTypes(first, rest, false, metadata?.columns);
}

const indexes = createWeakCache((_: QueryMetadata['directBindings']) => createWeakCache(tableFields));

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
