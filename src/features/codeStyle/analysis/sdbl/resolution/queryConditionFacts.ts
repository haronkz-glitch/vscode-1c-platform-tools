import { createHash } from 'node:crypto';
import { createWeakCache } from '../../../cache/cache';
import { queryExpressionChildren, unwrapGroups } from '../syntax/queryExpressions';
import { querySyntaxNodes } from '../syntax/querySyntaxNodes';
import { queryNameKey } from '../queryTableSchema';
import { collectFixedFields, fieldKey } from './rowBounds';
import type { QueryDirectBindings } from './resolveQueryFields';
import type { QueryCondition, QueryConditionFact, QueryFieldBinding, QueryScope } from './sourceResolutionTypes';
import type { QueryBinaryOperator, QueryExpression, QueryName, QuerySubquery } from '../syntax/types';

const dateParts = new Map([
	['год', 'year'], ['квартал', 'quarter'], ['месяц', 'month'], ['неделя', 'week'],
	['день', 'day'], ['час', 'hour'], ['минута', 'minute'], ['секунда', 'second'],
]);
const englishDateParts = new Set(dateParts.values());
const functions = new Map([
	['естьnull', 'isnull'], ['добавитькдате', 'dateadd'],
]);
const reverseComparison: Partial<Record<QueryBinaryOperator, QueryBinaryOperator>> = {
	'=': '=', '<>': '<>', '<': '>', '>': '<', '<=': '>=', '>=': '<=',
};
type ConditionFacts = Pick<QueryCondition, 'predicate' | 'key' | 'mandatoryKeys' | 'facts' | 'subqueryCount'>;
const conditionsByTarget = new WeakMap<QueryDirectBindings, WeakMap<QueryExpression, Map<string, ConditionFacts>>>();

export function queryDatePart(expression: QueryExpression, index: number, parent: QueryExpression): string | undefined {
	if (index !== 1 || parent.kind !== 'call' || functionName(parent) !== 'dateadd' ||
		expression.kind !== 'name' || expression.segments.length !== 1) { return undefined; }
	const name = queryNameKey(expression);
	return dateParts.get(name) ?? (englishDateParts.has(name) ? name : undefined);
}

function functionName(expression: Extract<QueryExpression, { kind: 'call' }>): string {
	const name = expression.name.text.toLowerCase();
	return functions.get(name) ?? name;
}

const conditionParts = createWeakCache<QueryExpression, Pick<QueryCondition, 'required' | 'alternatives'>>();

export function queryConditionParts(expression: QueryExpression, checkCancellation: () => void) {
	checkCancellation();
	return conditionParts.getOrCompute(expression, () => {
		const required = requiredQueryConditions(expression, checkCancellation);
		return { required, alternatives: required.map(term => queryConditionAlternatives(term, checkCancellation)) };
	});
}

function requiredQueryConditions(expression: QueryExpression, checkCancellation: () => void): QueryExpression[] {
	const required: QueryExpression[] = [];
	const collect = (node: QueryExpression) => {
		checkCancellation();
		node = unwrapGroups(node, checkCancellation);
		if (node.kind === 'binary' && node.operator === 'and') { collect(node.left); collect(node.right); }
		else { required.push(node); }
	};
	collect(expression);
	return required;
}

function queryConditionAlternatives(expression: QueryExpression, checkCancellation: () => void): QueryExpression[] {
	const alternatives: QueryExpression[] = [];
	const pending = [expression];
	while (pending.length) {
		checkCancellation();
		const node = unwrapGroups(pending.pop()!, checkCancellation);
		if (node.kind === 'binary' && node.operator === 'or') { pending.push(node.right, node.left); }
		else { alternatives.push(node); }
	}
	return alternatives;
}

export function isQueryPredicate(expression: QueryExpression): boolean {
	switch (expression.kind) {
		case 'membership': case 'between': case 'like': case 'null-check': case 'reference-check': return true;
		case 'binary': return reverseComparison[expression.operator] !== undefined;
		default: return false;
	}
}

function hasPredicateStructure(expression: QueryExpression, checkCancellation: () => void): boolean {
	checkCancellation();
	expression = unwrapGroups(expression, checkCancellation);
	if (isQueryPredicate(expression)) { return true; }
	if (expression.kind === 'binary' && (expression.operator === 'and' || expression.operator === 'or')) {
		return hasPredicateStructure(expression.left, checkCancellation) && hasPredicateStructure(expression.right, checkCancellation);
	}
	if (expression.kind === 'unary' && expression.operator === 'not') {
		return hasPredicateStructure(expression.argument, checkCancellation);
	}
	return expression.kind === 'literal' && expression.literalKind === 'boolean';
}

export function queryConditionFacts(condition: QueryCondition, bindings: ReadonlyMap<QueryName, QueryFieldBinding>,
	scopes: ReadonlyMap<QueryScope['branch'], QueryScope>, checkCancellation: () => void, parameterContext: boolean,
	shared?: QueryDirectBindings): ConditionFacts {
	if (!shared) { return computeConditionFacts(condition, bindings, scopes, checkCancellation, parameterContext); }
	let target = conditionsByTarget.get(shared);
	if (!target) { target = new WeakMap(); conditionsByTarget.set(shared, target); }
	let known = target.get(condition.expression);
	if (!known) { known = new Map(); target.set(condition.expression, known); }
	const key = JSON.stringify([parameterContext, condition.fields.map(field => field.kind === 'unknown' ? ['unknown'] :
		[field.kind, field.sourceId, field.name.text.toLowerCase(), field.column?.name.toLowerCase()])]);
	const cached = known.get(key);
	if (cached) {
		const rebind = (fields: readonly QueryFieldBinding[]) => fields.map(field => bindings.get(field.field) ?? field);
		return { ...cached, facts: cached.facts?.map(fact => ({ ...fact, fields: rebind(fact.fields), fixedFields: rebind(fact.fixedFields) })) };
	}
	const facts = computeConditionFacts(condition, bindings, scopes, checkCancellation, parameterContext);
	if (facts.subqueryCount === 0) { known.set(key, facts); }
	return facts;
}

function computeConditionFacts(condition: QueryCondition, bindings: ReadonlyMap<QueryName, QueryFieldBinding>,
	scopes: ReadonlyMap<QueryScope['branch'], QueryScope>, checkCancellation: () => void, parameterContext: boolean): ConditionFacts {
	const comparable = parameterContext ? new Map([...bindings].filter(([, field]) =>
		field.kind !== 'unknown' && field.column !== undefined)) : bindings;
	const normalized = createWeakCache((node: QueryExpression): string | undefined => expressionKey(node, comparable, normalize, scopes));
	const normalize = (node: QueryExpression): string | undefined => {
		checkCancellation();
		return normalized.getOrCompute(node);
	};
	const mandatory = (node: QueryExpression): Set<string> => {
		checkCancellation();
		const keys = new Set<string>();
		const required = node === condition.expression ? condition.required : requiredQueryConditions(node, checkCancellation);
		for (const term of required) {
			const key = normalize(term);
			if (key !== undefined) { keys.add(key); }
			if (term.kind === 'binary' && term.operator === 'or') {
				const left = mandatory(term.left);
				const right = mandatory(term.right);
				for (const part of left) { if (right.has(part)) { keys.add(part); } }
			}
		}
		return keys;
	};
	const facts = condition.required.map((expression): QueryConditionFact => {
		const fields: QueryFieldBinding[] = [];
		const visit = (node: QueryExpression) => {
			checkCancellation();
			if (node.kind === 'name') {
				const binding = bindings.get(node);
				if (binding) { fields.push(binding); }
			}
			for (const child of queryExpressionChildren(node)) { visit(child); }
		};
		visit(expression);
		const ids = new Set(fields.flatMap(field => field.kind === 'unknown' ? [] : [field.sourceId]));
		const fixed = new Map<string, Set<string>>();
		collectFixedFields(expression, bindings, fixed, checkCancellation);
		return {
			expression, fields, key: normalize(expression),
			nullRejectingSourceIds: [...ids].filter(id => !(truthValues(expression, id, bindings, checkCancellation) & Truth.True)),
			fixedFields: fields.filter(binding => binding.kind === 'direct' && fixed.has(fieldKey(binding.field, bindings) ?? '')),
		};
	});
	let subqueryCount = 0;
	for (const node of querySyntaxNodes(condition.expression)) {
		checkCancellation();
		if (node.kind === 'subquery') { subqueryCount++; }
	}
	const key = normalize(condition.expression);
	const mandatoryKeys = mandatory(condition.expression);
	if (key !== undefined) { mandatoryKeys.add(key); }
	return { predicate: hasPredicateStructure(condition.expression, checkCancellation), key, mandatoryKeys: [...mandatoryKeys], facts, subqueryCount };
}

function expressionKey(expression: QueryExpression, bindings: ReadonlyMap<QueryName, QueryFieldBinding>,
	normalize: (node: QueryExpression) => string | undefined,
	scopes: ReadonlyMap<QueryScope['branch'], QueryScope>): string | undefined {
	const pack = (head: readonly unknown[], children: readonly (string | undefined)[]): string | undefined =>
		children.some(key => key === undefined) ? undefined : createHash('sha256').update(JSON.stringify([...head, ...children])).digest('base64');
	const children = () => queryExpressionChildren(expression).map(normalize);
	switch (expression.kind) {
		case 'group': return normalize(expression.expression);
		case 'name': {
			const binding = bindings.get(expression);
			const key = binding?.kind === 'direct' ? fieldKey(expression, bindings) : undefined;
			return key === undefined ? undefined : JSON.stringify(['field', key]);
		}
		case 'parameter': return JSON.stringify(['parameter', expression.name.text.toLowerCase()]);
		case 'literal': {
			switch (expression.literalKind) {
				case 'boolean': case 'string': return JSON.stringify([expression.literalKind, expression.value]);
				case 'null': case 'undefined': return JSON.stringify([expression.literalKind]);
				case 'predefined-value': return JSON.stringify([expression.literalKind, queryNameKey(expression.name)]);
				case 'datetime': return JSON.stringify([expression.literalKind, expression.parts.map(part => numberValue(part.lexeme))]);
				case 'number': return JSON.stringify([expression.literalKind, numberValue(expression.lexeme)]);
				case 'date': return JSON.stringify([expression.literalKind, expression.lexeme]);
				case 'type': return JSON.stringify([expression.literalKind, expression.type.typeKind,
					expression.type.typeKind === 'reference' ? queryNameKey(expression.type.name) : null,
					expression.type.length?.lexeme, expression.type.precision?.lexeme]);
			}
		}
		case 'binary': {
			const { operator } = expression;
			if (operator === 'and' || operator === 'or') {
				const terms: (string | undefined)[] = [];
				const flatten = (node: QueryExpression): void => {
					if (node.kind === 'group') { flatten(node.expression); }
					else if (node.kind === 'binary' && node.operator === operator) { flatten(node.left); flatten(node.right); }
					else { terms.push(normalize(node)); }
				};
				flatten(expression);
				return pack([operator], terms.sort());
			}
			const left = normalize(expression.left);
			const right = normalize(expression.right);
			const reversed = reverseComparison[operator];
			return reversed && left !== undefined && right !== undefined && left > right
				? pack([reversed], [right, left]) : pack([operator], [left, right]);
		}
		case 'unary': return pack(['unary', expression.operator], children());
		case 'between': case 'like': case 'null-check': return pack([expression.kind, expression.negated], children());
		case 'reference-check': return pack([expression.kind, queryNameKey(expression.table)], children());
		case 'call': return pack([expression.kind, functionName(expression)], expression.arguments.map((argument, i) =>
			queryDatePart(argument, i, expression) ?? normalize(argument)));
		case 'membership': {
			const right = expression.right.kind === 'subquery' ? subqueryKey(expression.right, scopes) : undefined;
			const kind = expression.left.kind === 'tuple' ? expression.left.items.length : 1;
			return pack([expression.kind, expression.negated, expression.hierarchy, kind, expression.right.kind],
				expression.right.kind === 'subquery' ? [...children(), right] : children());
		}
		default: return undefined;
	}
}

function numberValue(lexeme: string): string {
	const [whole, fraction] = lexeme.split('.');
	const integer = whole.replace(/^0+(?=\d)/u, '');
	const remainder = fraction?.replace(/0+$/u, '');
	return remainder ? `${integer}.${remainder}` : integer;
}

function subqueryKey(subquery: QuerySubquery, scopes: ReadonlyMap<QueryScope['branch'], QueryScope>): string | undefined {
	const { first, unions, target, index, additionalClauses } = subquery.query;
	if (unions.length || target || index || additionalClauses.length || first.allowed || first.top || first.where ||
		first.having || first.groupBy || first.additionalClauses.length) { return undefined; }
	const scope = scopes.get(first);
	const source = scope?.sources.length === 1 && first.sources[0]?.kind === 'table' ? scope.sources[0] : undefined;
	if (!scope?.projection.ordered || source?.tempTableStateId === undefined) { return undefined; }
	const columns: string[] = [];
	for (const item of scope.projection.items) {
		const field = item.fields.length === 1 ? item.fields[0] : undefined;
		if (item.expression.kind !== 'name' || field?.kind !== 'direct' || field.sourceId !== source.id) { return undefined; }
		columns.push(field.name.text.toLowerCase());
	}
	return JSON.stringify([source.tempTableStateId, first.distinct, columns]);
}

const enum Truth { True = 1, False = 2, Unknown = 4, Any = 7 }

function truthValues(expression: QueryExpression, sourceId: number, bindings: ReadonlyMap<QueryName, QueryFieldBinding>,
	checkCancellation: () => void): number {
	checkCancellation();
	const missing = (node: QueryExpression): boolean => {
		node = unwrapGroups(node, checkCancellation);
		if (node.kind === 'name') {
			const binding = bindings.get(node);
			return binding?.kind === 'direct' && binding.sourceId === sourceId;
		}
		if (node.kind === 'literal') { return node.literalKind === 'null'; }
		if (node.kind === 'call' && functionName(node) === 'isnull' && node.arguments.length === 2) {
			return node.arguments.every(missing);
		}
		return false;
	};
	const evaluate = (node: QueryExpression) => truthValues(node, sourceId, bindings, checkCancellation);
	const negate = (values: number) => (values & Truth.True ? Truth.False : 0) |
		(values & Truth.False ? Truth.True : 0) | (values & Truth.Unknown);
	switch (expression.kind) {
		case 'group': return evaluate(expression.expression);
		case 'unary': if (expression.operator === 'not') { return negate(evaluate(expression.argument)); } break;
		case 'literal': if (expression.literalKind === 'boolean') { return expression.value ? Truth.True : Truth.False; } break;
		case 'binary': {
			const { operator, left, right } = expression;
			if (operator === 'and' || operator === 'or') {
				const values = [Truth.True, Truth.False, Truth.Unknown];
				const decisive = operator === 'and' ? Truth.False : Truth.True;
				const a = evaluate(left);
				const b = evaluate(right);
				let result = 0;
				for (const x of values) {
					for (const y of values) {
						if ((a & x) && (b & y)) { result |= x === decisive || y === decisive ? decisive : Math.max(x, y); }
					}
				}
				return result;
			}
			if (reverseComparison[operator] && (missing(left) || missing(right))) { return Truth.Unknown; }
			break;
		}
		case 'between': if (missing(expression.left)) { return Truth.Unknown; } break;
		case 'like': if (missing(expression.left) || missing(expression.pattern)) { return Truth.Unknown; } break;
		case 'reference-check': if (missing(expression.left)) { return Truth.False | Truth.Unknown; } break;
		case 'null-check': if (missing(expression.left)) { return expression.negated ? Truth.False : Truth.True; } break;
		case 'membership': {
			const left = expression.left.kind === 'tuple' ? expression.left.items : [expression.left];
			if (!left.some(missing)) { break; }
			const values = left.length === 1 && expression.right.kind === 'list' &&
				expression.right.items.some(item => unwrapGroups(item, checkCancellation).kind === 'literal')
				? Truth.Unknown : Truth.False | Truth.Unknown;
			return expression.negated ? negate(values) : values;
		}
	}
	return missing(expression) ? Truth.Unknown : Truth.Any;
}
