import { queryExpressionChildren } from './queryExpressionChildren';
import type { QueryFieldBinding, QueryScope } from './sourceResolutionTypes';
import type { QueryExpression, QueryName, QuerySelect } from './types';

const mainTableKinds = new Set(['catalog', 'document', 'справочник', 'документ']);

export function sumRowUpperBounds(bounds: readonly (number | null)[]): number | null {
	let total = 0;
	for (const bound of bounds) {
		if (bound === null) { return null; }
		total += bound;
		if (!Number.isSafeInteger(total)) { return null; }
	}
	return total;
}

export function computeQueryRowUpperBound(
	query: QuerySelect,
	branches: readonly QueryScope[],
	getTempTableUpperBound: (id: number) => number | null,
	checkCancellation: () => void,
): number | null {
	// ИТОГИ могут добавить строки к общему результату после применения ограничений ветвей.
	if (query.additionalClauses.some(clause => clause.kind === 'totals')) { return null; }
	return sumRowUpperBounds(branches.map(scope => {
		checkCancellation();
		const lexeme = scope.branch.top?.lexeme;
		const top = lexeme && /^[0-9]+$/u.test(lexeme) ? Number(lexeme) : NaN;
		if (top === 0) { return 0; }
		const proven = proveBranchUpperBound(scope, getTempTableUpperBound, checkCancellation);
		if (!Number.isSafeInteger(top)) { return proven; }
		return proven === null ? top : Math.min(proven, top);
	}));
}

function proveBranchUpperBound(
	scope: QueryScope,
	getTempTableUpperBound: (id: number) => number | null,
	checkCancellation: () => void,
): number | null {
	const { branch } = scope;
	if (branch.groupBy?.kind === 'sets' || branch.additionalClauses.some(clause => clause.kind === 'totals')) { return null; }
	if (!branch.groupBy) {
		let projection = ExpressionContent.Constant;
		for (const field of branch.fields) {
			projection |= expressionContent(field.expression, checkCancellation);
		}
		const having = branch.having ? expressionContent(branch.having, checkCancellation) : ExpressionContent.Constant;
		if ((projection | having) & ExpressionContent.Aggregate) {
			return projection & ExpressionContent.RowValue ? null : 1;
		}
		if (branch.sources.length === 0 && scope.fields.length === 0 && !(projection & ExpressionContent.RowValue)) { return 1; }
		// Условие ИМЕЮЩИЕ может применяться к общей группе даже при пустом входе.
		if (branch.having) { return null; }
	}

	const source = branch.sources.length === 1 && branch.sources[0].kind !== 'join' ? scope.sources[0] : undefined;
	const inherited = source?.tempTableStateId === undefined ? null : getTempTableUpperBound(source.tempTableStateId);
	if (inherited === 0 || inherited === 1) { return inherited; }

	const groupFields = branch.groupBy?.fields;
	const table = source?.source.kind === 'table' ? source.source.name.segments : undefined;
	const mainTableId = table?.length === 2 && mainTableKinds.has(table[0].text.toLowerCase()) ? source?.id : undefined;
	if (scope.where && (mainTableId !== undefined || groupFields?.length)) {
		const bindings = new Map<QueryName, QueryFieldBinding>();
		for (const binding of scope.fields) {
			checkCancellation();
			bindings.set(binding.field, binding);
		}
		const fixed = new Set<string>();
		for (const condition of scope.where.required) {
			checkCancellation();
			if (condition.kind !== 'binary' || condition.operator !== '=') { continue; }
			const left = unwrapGroups(condition.left, checkCancellation);
			const right = unwrapGroups(condition.right, checkCancellation);
			const leftKey = fieldKey(left, bindings);
			const rightKey = fieldKey(right, bindings);
			if (leftKey !== undefined && expressionContent(right, checkCancellation) === ExpressionContent.Constant) {
				fixed.add(leftKey);
			}
			if (rightKey !== undefined && expressionContent(left, checkCancellation) === ExpressionContent.Constant) {
				fixed.add(rightKey);
			}
		}
		if (mainTableId !== undefined && (fixed.has(`${mainTableId}:ref`) || fixed.has(`${mainTableId}:ссылка`))) {
			return 1;
		}
		if (groupFields?.length && groupFields.every(field => {
			checkCancellation();
			const key = fieldKey(unwrapGroups(field, checkCancellation), bindings);
			return key !== undefined && fixed.has(key);
		})) { return 1; }
	}
	return inherited;
}

function fieldKey(expression: QueryExpression, bindings: ReadonlyMap<QueryName, QueryFieldBinding>): string | undefined {
	const binding = expression.kind === 'name' ? bindings.get(expression) : undefined;
	if (!binding || binding.kind === 'unknown') { return undefined; }
	const { field, name, sourceId } = binding;
	const start = field.segments.indexOf(name);
	if (start === -1) { return undefined; }
	const path = field.segments.slice(start).map(part => part.text.toLowerCase());
	return `${sourceId}:${path.join('.')}`;
}

function unwrapGroups(expression: QueryExpression, checkCancellation: () => void): QueryExpression {
	while (expression.kind === 'group') {
		checkCancellation();
		expression = expression.expression;
	}
	return expression;
}

const enum ExpressionContent {
	Constant = 0,
	RowValue = 1,
	Aggregate = 2,
	FunctionCall = 4,
}

function expressionContent(expression: QueryExpression, checkCancellation: () => void): ExpressionContent {
	checkCancellation();
	switch (expression.kind) {
		case 'aggregate': return ExpressionContent.Aggregate;
		case 'name': case 'wildcard': case 'nested-fields': case 'empty-table': return ExpressionContent.RowValue;
	}
	// Для доказательства постоянства значения вызова нужны сведения о функции.
	let content = expression.kind === 'call' ? ExpressionContent.FunctionCall : ExpressionContent.Constant;
	if (expression.kind === 'membership' && expression.right.kind === 'subquery') {
		content |= ExpressionContent.RowValue;
	}
	for (const child of queryExpressionChildren(expression)) {
		content |= expressionContent(child, checkCancellation);
	}
	return content;
}
