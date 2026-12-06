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
	uncertainFields: ReadonlySet<QueryName>,
): number | null {
	// ИТОГИ могут добавить строки к общему результату после применения ограничений ветвей.
	if (query.additionalClauses.some(clause => clause.kind === 'totals')) { return null; }
	return sumRowUpperBounds(branches.map(scope => {
		checkCancellation();
		const lexeme = scope.branch.top?.lexeme;
		const top = lexeme && /^[0-9]+$/u.test(lexeme) ? Number(lexeme) : NaN;
		if (top === 0) { return 0; }
		const proven = proveBranchUpperBound(scope, getTempTableUpperBound, checkCancellation, uncertainFields);
		if (!Number.isSafeInteger(top)) { return proven; }
		return proven === null ? top : Math.min(proven, top);
	}));
}

function proveBranchUpperBound(
	scope: QueryScope,
	getTempTableUpperBound: (id: number) => number | null,
	checkCancellation: () => void,
	uncertainFields: ReadonlySet<QueryName>,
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
		if (scope.sources.length === 0 && scope.fields.length === 0 && !(projection & ExpressionContent.RowValue)) { return 1; }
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
			if (!uncertainFields.has(binding.field)) { bindings.set(binding.field, binding); }
		}
		const fixed: FixedFields = new Map();
		collectFixedFields(scope.where.expression, bindings, fixed, checkCancellation);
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

// Поле может быть фиксировано, даже если значение нельзя сопоставить со значением из другой ветви.
type FixedFields = Map<string, Set<string>>;

export function collectFixedFields(
	expression: QueryExpression,
	bindings: ReadonlyMap<QueryName, QueryFieldBinding>,
	fixed: FixedFields,
	checkCancellation: () => void,
): void {
	checkCancellation();
	expression = unwrapGroups(expression, checkCancellation);
	if (expression.kind !== 'binary') { return; }
	switch (expression.operator) {
		case 'and':
			collectFixedFields(expression.left, bindings, fixed, checkCancellation);
			collectFixedFields(expression.right, bindings, fixed, checkCancellation);
			break;
		case 'or': {
			const left: FixedFields = new Map();
			const right: FixedFields = new Map();
			collectFixedFields(expression.left, bindings, left, checkCancellation);
			collectFixedFields(expression.right, bindings, right, checkCancellation);
			for (const [field, values] of left) {
				checkCancellation();
				const rightValues = right.get(field);
				if (!rightValues) { continue; }
				for (const value of values) {
					checkCancellation();
					if (rightValues.has(value)) { addFixedValue(fixed, field, value); }
				}
			}
			break;
		}
		case '=': {
			const left = unwrapGroups(expression.left, checkCancellation);
			const right = unwrapGroups(expression.right, checkCancellation);
			for (const [field, value] of [[left, right], [right, left]] as const) {
				const key = fieldKey(field, bindings);
				if (key === undefined || expressionContent(value, checkCancellation) !== ExpressionContent.Constant) { continue; }
				const parts: (string | boolean)[] = [];
				const comparable = appendComparableValue(value, parts, checkCancellation);
				addFixedValue(fixed, key, comparable ? JSON.stringify(parts) : undefined);
			}
			break;
		}
	}
}

function addFixedValue(fixed: FixedFields, field: string, value: string | undefined): void {
	let values = fixed.get(field);
	if (!values) {
		values = new Set();
		fixed.set(field, values);
	}
	if (value !== undefined) { values.add(value); }
}

function appendComparableValue(
	expression: QueryExpression,
	parts: (string | boolean)[],
	checkCancellation: () => void,
): boolean {
	checkCancellation();
	expression = unwrapGroups(expression, checkCancellation);
	switch (expression.kind) {
		case 'literal':
			parts.push(expression.literalKind, expression.literalKind === 'string' || expression.literalKind === 'boolean'
				? expression.value : expression.lexeme);
			return true;
		case 'parameter':
			parts.push(expression.kind, expression.name.text);
			return true;
		case 'unary': case 'binary':
			parts.push(expression.kind, expression.operator);
			break;
		case 'call':
			if (!isNullReplacement(expression)) { return false; }
			parts.push('isnull');
			break;
		default: return false;
	}
	return queryExpressionChildren(expression).every(child => appendComparableValue(child, parts, checkCancellation));
}

export function fieldKey(expression: QueryExpression, bindings: ReadonlyMap<QueryName, QueryFieldBinding>): string | undefined {
	const binding = expression.kind === 'name' ? bindings.get(expression) : undefined;
	if (!binding || binding.kind === 'unknown') { return undefined; }
	const { field, name, sourceId } = binding;
	const start = field.segments.indexOf(name);
	if (start === -1) { return undefined; }
	const path = field.segments.slice(start).map((part, index) =>
		(index === 0 && binding.column ? binding.column.name : part.text).toLowerCase());
	return `${sourceId}:${path.join('.')}`;
}

export function unwrapGroups(expression: QueryExpression, checkCancellation: () => void): QueryExpression {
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

function isNullReplacement(expression: Extract<QueryExpression, { kind: 'call' }>): boolean {
	const name = expression.name.text.toLowerCase();
	return expression.arguments.length === 2 && (name === 'isnull' || name === 'естьnull');
}

function expressionContent(expression: QueryExpression, checkCancellation: () => void): ExpressionContent {
	checkCancellation();
	switch (expression.kind) {
		case 'aggregate': return ExpressionContent.Aggregate;
		case 'name': case 'wildcard': case 'nested-fields': case 'empty-table': return ExpressionContent.RowValue;
	}
	// Для доказательства постоянства значения вызова нужны сведения о функции.
	let content = expression.kind === 'call' && !isNullReplacement(expression)
		? ExpressionContent.FunctionCall : ExpressionContent.Constant;
	if (expression.kind === 'membership' && expression.right.kind === 'subquery') {
		content |= ExpressionContent.RowValue;
	}
	for (const child of queryExpressionChildren(expression)) {
		content |= expressionContent(child, checkCancellation);
	}
	return content;
}
