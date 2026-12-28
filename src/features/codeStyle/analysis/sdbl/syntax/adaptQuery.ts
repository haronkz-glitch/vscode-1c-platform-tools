import type { Node } from 'web-tree-sitter';
import { createCache } from '../../../cache/cache';
import type { RangeDto } from '../../../contracts/diagnostics';
import type { QueryLiteral } from './extractQueryLiterals';
import type {
	QueryAdditionalClause, QueryAggregate, QueryBinaryOperator, QueryBranch, QueryExpression, QueryField,
	QueryGrouping, QueryIdentifier, QueryInstruction, QueryName, QueryPackage, QueryPackageSkipReason,
	QueryParameter, QuerySelect, QuerySource, QuerySubquery, QueryTotalsData, QueryTotalsGroup,
} from './types';

const unsupported = Symbol('unsupported-syntax');
// shortcut: cap nesting for the recursive adapter and snapshot freezer, remove when both traverse iteratively.
const maxAdaptationDepth = 1024;

export function adaptQuery(
	root: Node,
	literal: QueryLiteral,
	checkCancellation: () => void,
): QueryPackage | QueryPackageSkipReason {
	const reason = validateTree(root, literal.text, checkCancellation);
	if (reason) { return reason; }
	try {
		return new QueryAdapter(literal, checkCancellation).package(root);
	} catch (error) {
		if (error === unsupported) { return 'unsupported-syntax'; }
		throw error;
	}
}

function validateTree(root: Node, text: string, checkCancellation: () => void): QueryPackageSkipReason | undefined {
	if (root.type !== 'source_file') { return 'parse-error'; }
	let end = 0;
	let tooDeep = false;
	const adaptationDepth = [0];
	const cursor = root.walk();
	try {
		while (true) {
			checkCancellation();
			const node = cursor.currentNode;
			if (node.isError || node.isMissing) { return 'parse-error'; }
			if (!tooDeep) {
				const depth = cursor.currentDepth;
				const type = node.type;
				// Sibling joins become nested left operands in the public model.
				const joins = type === 'table_source' || type === 'join_clause' ? children(node, 'join_clause').length : 0;
				adaptationDepth[depth + 1] = adaptationDepth[depth] + 1 + joins;
				tooDeep = adaptationDepth[depth + 1] > maxAdaptationDepth;
			}
			if (cursor.gotoFirstChild()) { continue; }
			const start = node.startIndex;
			if (start < end) { return 'parse-error'; }
			const nextEnd = node.endIndex;
			if (nextEnd > text.length || /\S/u.test(text.slice(end, start))) {
				return 'parse-error';
			}
			end = nextEnd;
			while (!cursor.gotoNextSibling()) {
				if (!cursor.gotoParent()) {
					if (/\S/u.test(text.slice(end))) { return 'parse-error'; }
					return tooDeep ? 'unsupported-syntax' : undefined;
				}
			}
		}
	} finally {
		cursor.delete();
	}
}

function children(node: Node, type?: string): Node[] {
	return node.namedChildren.filter(child => !child.isExtra && (type === undefined || child.type === type));
}

function child(node: Node, type?: string): Node | undefined {
	return node.namedChildren.find(child => !child.isExtra && (type === undefined || child.type === type));
}

function required(node: Node | null | undefined): Node {
	if (!node) { throw unsupported; }
	return node;
}

function field(node: Node, name: string): Node {
	return required(node.childForFieldName(name));
}

const additionalClauseKinds: Readonly<Record<string, QueryAdditionalClause['kind'] | undefined>> = {
	order_by_clause: 'order-by',
	auto_order_clause: 'auto-order',
	totals_clause: 'totals',
	for_update_clause: 'for-update',
};

const aggregateNames: Readonly<Record<string, QueryAggregate | undefined>> = {
	сумма: 'sum', sum: 'sum',
	среднее: 'average', avg: 'average', average: 'average',
	минимум: 'min', min: 'min', minimum: 'min',
	максимум: 'max', max: 'max', maximum: 'max',
	количество: 'count', count: 'count',
};

class QueryAdapter {
	private readonly subqueries = createCache<number, QuerySubquery>();

	constructor(
		private readonly literal: QueryLiteral,
		private readonly checkCancellation: () => void,
	) {}

	package(root: Node): QueryPackage {
		const elements = children(root);
		const packageNode = elements.length === 1 && elements[0].type === 'query_package' ? elements[0] : undefined;
		const statements = packageNode ? children(packageNode) : elements;
		if (!statements.length) { throw unsupported; }
		return { range: this.literal.range, instructions: statements.map((node, i) => this.instruction(node, i)) };
	}

	private instruction(node: Node, instructionIndex: number): QueryInstruction {
		this.checkCancellation();
		if (node.type === 'destroy_statement') {
			return { instructionIndex, kind: 'destroy', range: this.range(node), name: this.identifier(field(node, 'name')) };
		}
		if (node.type === 'query') { return { instructionIndex, ...this.select(node) }; }
		throw unsupported;
	}

	private select(node: Node): QuerySelect {
		this.checkCancellation();
		const first = required(child(node, 'select_section'));
		const sections = [first];
		const unions: QuerySelect['unions'][number][] = [];
		const additionalClauses: QueryAdditionalClause[] = [];
		for (const item of children(node)) {
			switch (item.type) {
				case 'select_section': break;
				case 'union_clause': {
					const section = required(child(item, 'select_section'));
					sections.push(section);
					unions.push({
						kind: child(item, 'ALL_KEYWORD') ? 'union-all' : 'union',
						range: this.range(item),
						branch: this.branch(section),
					});
					break;
				}
				default: additionalClauses.push(this.additionalClause(item));
			}
		}
		let target: QuerySelect['target'];
		let index: QuerySelect['index'];
		for (const [branchIndex, section] of sections.entries()) {
			const destination = child(section, 'into_clause') ?? child(section, 'add_clause');
			if (destination) {
				if (target) { throw unsupported; }
				target = {
					kind: destination.type === 'into_clause' ? 'into' : 'add',
					range: this.range(destination),
					name: this.identifier(field(destination, 'name')),
					branchIndex,
				};
			}
			const indexes = child(section, 'index_by_clause');
			if (indexes) {
				if (index) { throw unsupported; }
				const sets = children(indexes, 'index_set');
				index = {
					range: this.range(indexes),
					branchIndex,
					sets: (sets.length ? sets : [indexes]).map(set => {
						const fields = required(child(set, 'expression_list'));
						const unique = child(set, 'UNIQUE_KEYWORD');
						return {
							range: set === indexes ? this.range(fields, unique ?? fields) : this.range(set),
							fields: this.expressionList(fields),
							unique: Boolean(unique),
						};
					}),
				};
			}
		}
		return { kind: 'select', range: this.range(node), first: this.branch(first), unions, target, index, additionalClauses };
	}

	private branch(node: Node): QueryBranch {
		this.checkCancellation();
		let allowed = false;
		let distinct = false;
		let top: Node | undefined;
		let fieldList: Node | undefined;
		let from: Node | undefined;
		let where: Node | undefined;
		let groupBy: Node | undefined;
		let having: Node | undefined;
		const additionalClauses: QueryAdditionalClause[] = [];
		for (const section of children(node)) {
			switch (section.type) {
				case 'SELECT_KEYWORD': case 'into_clause': case 'add_clause': case 'index_by_clause': break;
				case 'ALLOWED_KEYWORD': allowed = true; break;
				case 'DISTINCT_KEYWORD': distinct = true; break;
				case 'top_clause': top ??= section; break;
				case 'field_list': fieldList ??= section; break;
				case 'from_clause': from ??= section; break;
				case 'where_clause': where ??= section; break;
				case 'group_by_clause': groupBy ??= section; break;
				case 'having_clause': having ??= section; break;
				default: additionalClauses.push(this.additionalClause(section));
			}
		}
		return {
			range: this.range(node),
			allowed,
			distinct,
			top: top ? { ...this.lexeme(field(top, 'count')), clauseRange: this.range(top) } : undefined,
			fields: children(required(fieldList)).map(item => this.projectedField(item)),
			sources: from ? children(required(child(from, 'source_list'))).map(source => this.tableSource(source)) : [],
			where: where ? this.expression(required(child(where, 'query_expression'))) : undefined,
			groupBy: groupBy ? this.grouping(groupBy) : undefined,
			having: having ? this.expression(required(child(having, 'query_expression'))) : undefined,
			additionalClauses,
		};
	}

	private grouping(node: Node): QueryGrouping {
		const range = this.range(node);
		const sets = children(node, 'grouping_set');
		if (sets.length) {
			return {
				kind: 'sets', range,
				sets: sets.map(set => {
					const fields = child(set, 'expression_list');
					return { range: this.range(set), fields: fields ? this.expressionList(fields) : [] };
				}),
			};
		}
		return { kind: 'fields', range, fields: this.expressionList(required(child(node, 'expression_list'))) };
	}

	private additionalClause(node: Node): QueryAdditionalClause {
		const kind = additionalClauseKinds[node.type];
		if (!kind) { throw unsupported; }
		const orderingList = child(node, 'ordering_list');
		const ordering = orderingList && children(orderingList, 'ordering_item').map(item => {
			const direction = item.childForFieldName('direction');
			return {
				range: this.range(item),
				expression: this.expression(field(item, 'value')),
				direction: direction ? this.identifier(direction) : undefined,
			};
		});
		const totals = kind === 'totals' ? this.totals(node) : undefined;
		const subqueries: QuerySubquery[] = [];
		const collect = (item: Node) => {
			this.checkCancellation();
			if (item.type === 'subquery_expression' || item.type === 'nested_query_source') {
				subqueries.push(this.subquery(item));
				return;
			}
			children(item).forEach(collect);
		};
		collect(node);
		return { kind, range: this.range(node), subqueries, ...(ordering && { ordering }), ...(totals && { totals }) };
	}

	private totals(node: Node): QueryTotalsData {
		const fields = child(node, 'totals_field_list');
		const groups = child(node, 'totals_group_list');
		return {
			general: Boolean(child(node, 'GENERAL_KEYWORD')),
			fields: fields ? children(fields, 'totals_field').map(item => this.projectedField(item)) : [],
			groups: groups ? children(groups, 'totals_group').map(item => this.totalsGroup(item)) : [],
		};
	}

	private totalsGroup(node: Node): QueryTotalsGroup {
		const item = this.projectedField(node);
		if (child(node, 'HIERARCHY_KEYWORD')) {
			return { ...item, hierarchy: child(node, 'ONLY_KEYWORD') ? 'only-hierarchy' : 'hierarchy' };
		}
		const periods = child(node, 'totals_periods_clause');
		if (!periods) { return item; }
		const start = periods.childForFieldName('start');
		const end = periods.childForFieldName('end');
		return {
			...item,
			periods: {
				range: this.range(periods),
				unit: this.identifier(field(periods, 'period')),
				start: start ? this.expression(required(child(start))) : undefined,
				end: end ? this.expression(required(child(end))) : undefined,
			},
		};
	}

	private projectedField(node: Node): QueryField {
		const range = this.range(node);
		if (node.type === 'wildcard') { return { range, expression: this.expression(node) }; }
		if (node.type !== 'field' && node.type !== 'nested_field' && node.type !== 'totals_field' && node.type !== 'totals_group') {
			throw unsupported;
		}
		const alias = child(node, 'field_alias');
		return {
			range,
			expression: this.expression(field(node, 'value')),
			alias: alias ? this.identifier(required(child(alias, 'identifier'))) : undefined,
		};
	}

	private tableSource(node: Node): QuerySource {
		if (node.type !== 'table_source') { throw unsupported; }
		return this.sourceWithJoins(node, 'name');
	}

	private sourceWithJoins(node: Node, fieldName: 'name' | 'source'): QuerySource {
		this.checkCancellation();
		const description = field(node, fieldName);
		const aliasNode = child(node, 'source_alias');
		const alias = aliasNode ? this.identifier(required(child(aliasNode, 'identifier'))) : undefined;
		const range = this.range(description, aliasNode);
		let source: QuerySource;
		switch (description.type) {
			case 'identifier': case 'dotted_identifier':
				source = { kind: 'table', name: this.name(description), alias, range };
				break;
			case 'virtual_table_source':
				source = {
					kind: 'virtual-table', alias, range,
					name: this.name(field(description, 'name')),
					arguments: this.virtualArguments(required(child(description, 'virtual_table_parameters'))),
				};
				break;
			case 'parameter':
				source = { kind: 'parameter', parameter: this.parameter(description), alias, range };
				break;
			case 'nested_query_source':
				source = { ...this.subquery(description), alias, range };
				break;
			default: throw unsupported;
		}
		for (const join of children(node, 'join_clause')) {
			const right = this.sourceWithJoins(join, 'source');
			source = {
				kind: 'join',
				range: { start: source.range.start, end: this.range(join).end },
				joinKind: this.joinKind(join),
				left: source, right,
				condition: this.expression(field(join, 'condition')),
			};
		}
		return source;
	}

	private joinKind(node: Node): Extract<QuerySource, { kind: 'join' }>['joinKind'] {
		const kind = node.childForFieldName('kind');
		if (!kind || child(kind, 'INNER_KEYWORD')) { return 'inner'; }
		if (child(kind, 'LEFT_KEYWORD')) { return 'left'; }
		if (child(kind, 'RIGHT_KEYWORD')) { return 'right'; }
		if (child(kind, 'FULL_KEYWORD')) { return 'full'; }
		throw unsupported;
	}

	private virtualArguments(node: Node): (QueryExpression | null)[] {
		const argumentsInOrder: (QueryExpression | null)[] = [];
		let value: QueryExpression | null = null;
		for (const item of node.children) {
			this.checkCancellation();
			if (item.isExtra || item.type === '(' || item.type === ')') { continue; }
			if (item.type === ',') {
				argumentsInOrder.push(value);
				value = null;
				continue;
			}
			if (value) { throw unsupported; }
			value = this.expression(item);
		}
		if (value || argumentsInOrder.length) { argumentsInOrder.push(value); }
		return argumentsInOrder;
	}

	private subquery(node: Node): QuerySubquery {
		return this.subqueries.getOrCompute(node.id, () => ({
			kind: 'subquery', range: this.range(node), query: this.select(required(child(node, 'query'))),
		}));
	}

	private expressionList(node: Node): QueryExpression[] {
		return children(node).map(item => this.expression(item));
	}

	private expression(wrapper: Node): QueryExpression {
		this.checkCancellation();
		const node = wrapper.type === 'query_expression' ? required(child(wrapper)) : wrapper;
		const range = this.range(node);
		switch (node.type) {
			case 'identifier': case 'dotted_identifier': return this.name(node);
			case 'parameter': return this.parameter(node);
			case 'number': case 'date': case 'null': case 'undefined':
				return { kind: 'literal', literalKind: node.type, ...this.lexeme(node) };
			case 'boolean':
				return { kind: 'literal', literalKind: 'boolean', ...this.lexeme(node), value: Boolean(child(node, 'TRUE_KEYWORD')) };
			case 'string':
				return {
					kind: 'literal', literalKind: 'string', ...this.lexeme(node),
					value: this.text(required(child(node, 'string_content'))).replace(/""/g, '"'),
				};
			case 'date_time_literal':
				return { kind: 'literal', literalKind: 'datetime', ...this.lexeme(node), parts: children(node, 'number').map(part => this.lexeme(part)) };
			case 'type_literal':
				return { kind: 'literal', literalKind: 'type', ...this.lexeme(node), type: this.type(field(node, 'type')) };
			case 'predefined_value_literal':
				return { kind: 'literal', literalKind: 'predefined-value', ...this.lexeme(node), name: this.name(field(node, 'value')) };
			case 'wildcard': return { kind: 'wildcard', range };
			case 'parenthesized_expression':
				return { kind: 'group', range, expression: this.expression(required(child(node, 'query_expression'))) };
			case 'unary_expression': {
				const operatorNode = field(node, 'operator');
				const operator = operatorNode.type === 'not_operator' ? 'not' : this.text(operatorNode);
				if (operator !== 'not' && operator !== '+' && operator !== '-') { throw unsupported; }
				return {
					kind: 'unary', range, operator, operatorRange: this.range(operatorNode),
					argument: this.expression(field(node, 'argument')),
				};
			}
			case 'binary_expression': {
				const operator = field(node, 'operator');
				return {
					kind: 'binary', range, operator: this.binaryOperator(operator), operatorRange: this.range(operator),
					left: this.expression(field(node, 'left')), right: this.expression(field(node, 'right')),
				};
			}
			case 'membership_expression': return this.membership(node);
			case 'between_expression': {
				const negation = node.childForFieldName('not');
				const operator = required(child(node, 'BETWEEN_KEYWORD'));
				return {
					kind: 'between', range, operatorRange: this.range(negation ?? operator, operator), negated: Boolean(negation),
					left: this.expression(field(node, 'left')), lower: this.expression(field(node, 'lower')),
					upper: this.expression(field(node, 'upper')),
				};
			}
			case 'like_expression': {
				const negation = node.childForFieldName('not');
				const operator = required(child(node, 'LIKE_KEYWORD'));
				const escape = node.childForFieldName('escape');
				return {
					kind: 'like', range, operatorRange: this.range(negation ?? operator, operator), negated: Boolean(negation),
					left: this.expression(field(node, 'left')), pattern: this.expression(field(node, 'pattern')),
					escape: escape ? this.expression(escape) : undefined,
				};
			}
			case 'null_check_expression':
				return {
					kind: 'null-check', range, left: this.expression(field(node, 'left')),
					operatorRange: this.range(required(child(node, 'IS_KEYWORD')), required(child(node, 'NULL_KEYWORD'))),
					negated: Boolean(node.childForFieldName('not')),
				};
			case 'reference_check_expression':
				return {
					kind: 'reference-check', range, left: this.expression(field(node, 'left')),
					operatorRange: this.range(required(child(node, 'REFERENCE_KEYWORD'))), table: this.name(field(node, 'table')),
				};
			case 'function_call': {
				const args = child(required(child(node, 'function_arguments')), 'expression_list');
				return { kind: 'call', range, name: this.identifier(field(node, 'name')), arguments: args ? this.expressionList(args) : [] };
			}
			case 'aggregate_function': return this.aggregate(node);
			case 'case_expression': {
				const value = node.childForFieldName('value');
				const otherwise = child(node, 'case_else_clause');
				return {
					kind: 'case', range, value: value ? this.expression(value) : undefined,
					branches: children(node, 'case_when_clause').map(branch => ({
						range: this.range(branch),
						condition: this.expression(field(branch, 'condition')),
						result: this.expression(field(branch, 'result')),
					})),
					otherwise: otherwise ? this.expression(field(otherwise, 'result')) : undefined,
				};
			}
			case 'cast_expression':
				return {
					kind: 'cast', range, value: this.expression(field(node, 'value')),
					targetType: this.type(field(node, 'type')),
				};
			case 'cast_dereference':
				return {
					kind: 'dereference', range, value: this.expression(required(child(node, 'cast_expression'))),
					fields: node.childrenForFieldName('field').map(part => this.identifier(part)),
				};
			case 'nested_table_field_expression': {
				const table = this.name(field(node, 'table'));
				const group = field(node, 'group');
				if (group.type === 'wildcard' || child(group, 'wildcard')) {
					return { kind: 'wildcard', range, qualifier: table };
				}
				return { kind: 'nested-fields', range, table, fields: children(field(group, 'fields')).map(item => this.projectedField(item)) };
			}
			case 'empty_table_expression':
				return { kind: 'empty-table', range, fields: children(field(node, 'fields')).map(item => this.identifier(item)) };
			default: throw unsupported;
		}
	}

	private membership(node: Node): QueryExpression {
		const left = field(node, 'left');
		const right = field(node, 'right');
		const negation = node.childForFieldName('not');
		const operator = required(child(node, 'IN_KEYWORD'));
		const hierarchy = child(node, 'HIERARCHY_KEYWORD');
		return {
			kind: 'membership', range: this.range(node), operatorRange: this.range(negation ?? operator, hierarchy ?? operator),
			left: left.type === 'group_inclusion_tuple'
				? { kind: 'tuple', range: this.range(left), items: this.expressionList(left) } : this.expression(left),
			right: right.type === 'subquery_expression' ? this.subquery(right)
				: right.type === 'value_list'
					? { kind: 'list', range: this.range(right), items: this.expressionList(required(child(right, 'expression_list'))) }
					: this.expression(right),
			negated: Boolean(negation), hierarchy: Boolean(hierarchy),
		};
	}

	private binaryOperator(node: Node): QueryBinaryOperator {
		if (node.type === 'AND_KEYWORD') { return 'and'; }
		if (node.type === 'OR_KEYWORD') { return 'or'; }
		const symbol = this.text(node);
		switch (symbol) {
			case '=': case '<>': case '<=': case '>=': case '<': case '>':
			case '+': case '-': case '*': case '/': return symbol;
			default: throw unsupported;
		}
	}

	private aggregate(node: Node): QueryExpression {
		const name = field(node, 'name');
		// The aggregate token can include comments and the opening parenthesis.
		const text = this.text(name).split(/[\s(/]/u, 1)[0];
		const aggregate = aggregateNames[text.toLowerCase()];
		if (!aggregate) { throw unsupported; }
		const argument = this.expression(field(node, 'argument'));
		return {
			kind: 'aggregate', range: this.range(node), aggregate, argument,
			name: { text, range: this.literal.rangeAt(name.startIndex, name.startIndex + text.length) },
			distinct: Boolean(child(node, 'DISTINCT_KEYWORD')),
			wildcard: argument.kind === 'wildcard',
		};
	}

	private type(node: Node): Extract<QueryExpression, { kind: 'cast' }>['targetType'] {
		const nameNode = required(child(node));
		const range = this.range(node);
		const typeKind = {
			BOOLEAN_TYPE_KEYWORD: 'boolean', DATE_TYPE_KEYWORD: 'date',
			NUMBER_TYPE_KEYWORD: 'number', STRING_TYPE_KEYWORD: 'string',
		} as const;
		if (nameNode.type === 'identifier' || nameNode.type === 'dotted_identifier') {
			return { range, name: this.name(nameNode), typeKind: 'reference' };
		}
		if (!(nameNode.type in typeKind)) { throw unsupported; }
		const length = node.childForFieldName('length');
		const precision = node.childForFieldName('precision');
		return {
			range, name: { kind: 'name', range: this.range(nameNode), segments: [this.identifier(nameNode)] },
			typeKind: typeKind[nameNode.type as keyof typeof typeKind],
			length: length ? this.lexeme(length) : undefined,
			precision: precision ? this.lexeme(precision) : undefined,
		};
	}

	private parameter(node: Node): QueryParameter {
		return { kind: 'parameter', range: this.range(node), name: this.identifier(required(child(node, 'identifier'))) };
	}

	private name(node: Node): QueryName {
		if (node.type !== 'identifier' && node.type !== 'dotted_identifier') { throw unsupported; }
		const parts = node.type === 'identifier' ? [node] : children(node, 'identifier');
		return { kind: 'name', range: this.range(node), segments: parts.map(part => this.identifier(part)) };
	}

	private identifier(node: Node): QueryIdentifier {
		return { text: this.text(node), range: this.range(node) };
	}

	private lexeme(node: Node): { lexeme: string; range: RangeDto } {
		return { lexeme: this.text(node), range: this.range(node) };
	}

	private text(node: Node): string {
		return this.literal.text.slice(node.startIndex, node.endIndex);
	}

	private range(start: Node, end = start): RangeDto {
		return this.literal.rangeAt(start.startIndex, end.endIndex);
	}
}
