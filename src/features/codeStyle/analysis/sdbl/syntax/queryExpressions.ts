import type { QueryExpression } from './types';

/** Возвращает операнды выражения на текущем уровне выборки. */
export function queryExpressionChildren(expression: QueryExpression): readonly QueryExpression[] {
	switch (expression.kind) {
		case 'group': return [expression.expression];
		case 'unary': case 'aggregate': return [expression.argument];
		case 'binary': return [expression.left, expression.right];
		case 'membership': {
			const left = expression.left.kind === 'tuple' ? expression.left.items : [expression.left];
			if (expression.right.kind === 'subquery') { return left; }
			return [...left, ...(expression.right.kind === 'list' ? expression.right.items : [expression.right])];
		}
		case 'between': return [expression.left, expression.lower, expression.upper];
		case 'like': return expression.escape ? [expression.left, expression.pattern, expression.escape] : [expression.left, expression.pattern];
		case 'null-check': case 'reference-check': return [expression.left];
		case 'call': return expression.arguments;
		case 'case': return [
			...(expression.value ? [expression.value] : []),
			...expression.branches.flatMap(branch => [branch.condition, branch.result]),
			...(expression.otherwise ? [expression.otherwise] : []),
		];
		case 'cast': case 'dereference': return [expression.value];
		case 'nested-fields': return [expression.table, ...expression.fields.map(field => field.expression)];
		case 'name': case 'parameter': case 'literal': case 'wildcard': case 'empty-table': return [];
	}
}

export function unwrapGroups(expression: QueryExpression, checkCancellation: () => void): QueryExpression {
	while (expression.kind === 'group') {
		checkCancellation();
		expression = expression.expression;
	}
	return expression;
}
