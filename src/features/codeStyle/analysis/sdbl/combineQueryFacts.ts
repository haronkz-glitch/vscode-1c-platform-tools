import { freezeSnapshot } from '../../core/freezeSnapshot';
import type { QuerySemanticAnalysisResult, QuerySemanticFact, QuerySemanticPackage } from './semanticTypes';
import type { QueryCondition, QueryScope } from './resolution/sourceResolutionTypes';

type Ready = Extract<QuerySemanticAnalysisResult, { status: 'ready' }>;

// Разрешение имён уже выполнено для остальных фактов. Меняется только выдача проблем.
export function withoutNameProblems(result: Ready): Ready {
	const { status, model, metadataMode, packages } = result;
	return freezeSnapshot({ status, model, metadataMode, packages: packages.map(({ nameProblems: _problems, ...pkg }) => pkg) });
}

/** Single-fact models share syntax nodes. Their scopes use the same source IDs and instruction order. */
export function combineQueryFacts(results: ReadonlyMap<QuerySemanticFact, QuerySemanticAnalysisResult>): QuerySemanticAnalysisResult {
	const base = results.get('conditions') ?? results.get('selects') ?? results.get('expressionBindings') ?? results.values().next().value;
	if (!base) { throw new Error('Отсутствуют запрошенные факты запроса.'); }
	if (base.status === 'skipped') { return base; }
	const packages = (fact: QuerySemanticFact) => (results.get(fact) as Ready | undefined)?.packages;
	const namePackages = packages('nameProblems');
	const accessPackages = packages('memberAccesses');
	const expressionPackages = packages('expressionBindings');
	const selectPackages = packages('selects');
	return freezeSnapshot({ ...base, ...(namePackages && { nameResolutionVersion: 1 as const }),
		packages: base.packages.map((pkg, i): QuerySemanticPackage => {
			const expressionScopes = expressionPackages?.[i].scopes;
			const selectScopes = selectPackages?.[i].scopes;
			const bindings = expressionScopes && expressionScopes !== pkg.scopes && new Map(expressionScopes.map(scope => [scope.branch, scope]));
			const projections = selectScopes && selectScopes !== pkg.scopes && new Map(selectScopes.map(scope => [scope.branch, scope]));
			return {
				...pkg,
				...(namePackages && { nameProblems: namePackages[i].nameProblems }),
				...(accessPackages && { memberAccesses: accessPackages[i].memberAccesses,
					...(accessPackages[i].memberAccessesIncomplete && { memberAccessesIncomplete: true }) }),
				...(expressionPackages && { expressionBindings: expressionPackages[i].expressionBindings }),
				...(selectPackages && { selects: selectPackages[i].selects, tempTables: selectPackages[i].tempTables }),
				...(bindings || projections ? { scopes: pkg.scopes.map(scope => combineScope(scope,
					expressionScopes === pkg.scopes ? scope : bindings ? bindings.get(scope.branch) : undefined,
					selectScopes === pkg.scopes ? scope : projections ? projections.get(scope.branch) : undefined)) } : {}),
			};
		}),
	});
}

function combineScope(scope: QueryScope, expressions?: QueryScope, columns?: QueryScope): QueryScope {
	const projection = columns && expressions ? { ...columns.projection, items: expressions.projection.items } :
		(columns ?? expressions ?? scope).projection;
	if (!expressions || expressions === scope) { return projection === scope.projection ? scope : { ...scope, projection }; }
	const joined = new Map(expressions.joins.map(join => [join.join, join]));
	const sources = new Map(expressions.sources.map(source => [source.id, source]));
	const fields = new Map(expressions.fields.map(field => [field.field, field]));
	return { ...scope, fields: expressions.fields, memberships: expressions.memberships, projection,
		...(scope.otherFieldUses && { otherFieldUses: scope.otherFieldUses.map(field => fields.get(field.field) ?? field) }),
		...(scope.where && { where: combineCondition(scope.where, expressions.where) }),
		joins: scope.joins.map(join => ({ ...join, ...combineCondition(join, joined.get(join.join)) })),
		sources: scope.sources.map(source => ({ ...source, ...(source.parameters && {
			parameters: source.parameters.map((parameter, j) => ({ ...parameter, ...(parameter.condition && {
				condition: combineCondition(parameter.condition, sources.get(source.id)?.parameters?.[j]?.condition),
			}) })),
		}) })),
	};
}

function combineCondition(condition: QueryCondition, expressions?: QueryCondition): QueryCondition {
	if (!expressions) { return condition; }
	const fields = new Map(expressions.fields.map(field => [field.field, field]));
	return { ...condition, fields: expressions.fields, operands: expressions.operands, memberships: expressions.memberships,
		...(condition.facts && { facts: condition.facts.map(fact => ({ ...fact,
			fields: fact.fields.map(field => fields.get(field.field) ?? field),
			fixedFields: fact.fixedFields.map(field => fields.get(field.field) ?? field),
		})) }),
	};
}
