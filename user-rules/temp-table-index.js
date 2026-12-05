'use strict';

function checkCancellation(cancellation) {
	if (cancellation.isCancellationRequested) { throw new Error('Проверка отменена.'); }
}

function ungroup(expression) {
	while (expression?.kind === 'group') { expression = expression.expression; }
	return expression;
}

function comparePosition(left, right) {
	return left.line - right.line || left.character - right.character;
}

function hasFieldIn(expression, positions) {
	let start = 0;
	let end = positions.length;
	while (start < end) {
		const middle = Math.floor((start + end) / 2);
		if (comparePosition(positions[middle], expression.range.start) < 0) { start = middle + 1; }
		else { end = middle; }
	}
	return start < positions.length && comparePosition(positions[start], expression.range.end) < 0;
}

function directField(expression, bindings) {
	const field = bindings.get(ungroup(expression));
	return field?.kind === 'direct' ? field : undefined;
}

function fixedLikePrefix(expression) {
	const pattern = ungroup(expression.pattern);
	if (pattern?.literalKind !== 'string' || !pattern.value) { return false; }
	const [first, second] = pattern.value;
	if (expression.escape) {
		const escape = ungroup(expression.escape);
		if (escape?.literalKind !== 'string') { return false; }
		const [marker, extra] = escape.value;
		if (!marker || extra) { return false; }
		if (first === marker) { return second !== undefined; }
	}
	return !'%_['.includes(first);
}

function disjunctionFields(expression, equalityFields, cancellation) {
	const pending = [expression];
	let common;
	while (pending.length) {
		checkCancellation(cancellation);
		const node = ungroup(pending.pop());
		if (node.kind === 'binary' && node.operator === 'or') {
			pending.push(node.right, node.left);
			continue;
		}
		if (node.kind !== 'binary' || node.operator !== '=') { return []; }
		const fields = equalityFields(node);
		common = common ? common.filter(field => fields.some(other =>
			other.sourceId === field.sourceId && normalize(other.name) === normalize(field.name))) : fields;
		if (!common.length) { return []; }
	}
	return common;
}

function normalize(identifier) {
	return identifier.text.toLowerCase();
}

function addField(fields, name) {
	const key = normalize(name);
	if (!fields.has(key)) { fields.set(key, name.text); }
}

function collectCondition(condition, scope, uses, cancellation) {
	const bindings = new Map();
	const unknown = [];
	for (const field of condition.fields) {
		checkCancellation(cancellation);
		bindings.set(field.field, field);
		if (field.kind === 'unknown') { unknown.push(field.field.range.start); }
	}
	unknown.sort(comparePosition);
	const memberships = new Map(condition.memberships.map(item => [item.expression, item]));

	function eligibleField(expression, operands) {
		const field = directField(expression, bindings);
		const use = field && uses.get(field.sourceId);
		if (use?.scope !== scope || operands.some(operand =>
			hasFieldIn(operand, use.fieldPositions) || hasFieldIn(operand, unknown))) { return undefined; }
		return field;
	}

	function comparisonFields(left, right) {
		return [eligibleField(left, [right]), eligibleField(right, [left])].filter(Boolean);
	}

	for (const expression of condition.required) {
		checkCancellation(cancellation);
		let fields;
		let group = 'equality';
		switch (expression.kind) {
			case 'binary':
				switch (expression.operator) {
					case '=': fields = comparisonFields(expression.left, expression.right); break;
					case 'or':
						fields = disjunctionFields(expression, node => comparisonFields(node.left, node.right), cancellation);
						break;
					case '>': case '>=': case '<': case '<=':
						group = 'range';
						fields = comparisonFields(expression.left, expression.right);
						break;
					default: continue;
				}
				break;
			case 'between':
				if (expression.negated) { continue; }
				group = 'range';
				fields = [
					...comparisonFields(expression.left, expression.lower),
					...comparisonFields(expression.left, expression.upper),
				];
				break;
			case 'like':
				if (expression.negated || !fixedLikePrefix(expression)) { continue; }
				group = 'range';
				fields = [eligibleField(expression.left, [])];
				break;
			case 'membership': {
				if (expression.negated || expression.hierarchy) { continue; }
				const left = expression.left.kind === 'tuple' ? expression.left.items : [expression.left];
				fields = left.map(operand => eligibleField(operand, [expression.right]));
				for (const { branch, pairs } of memberships.get(expression)?.branches ?? []) {
					for (const { right } of pairs ?? []) {
						checkCancellation(cancellation);
						const projected = ungroup(right.expression);
						const field = right.expandedField ?? (projected.kind === 'name'
							? right.fields.find(binding => binding.field === projected && binding.kind === 'direct') : undefined);
						const use = field && uses.get(field.sourceId);
						if (use?.scope.branch === branch) { addField(use.equality, field.name); }
					}
				}
				break;
			}
			default: continue;
		}
		for (const field of fields) {
			if (field) { addField(uses.get(field.sourceId)[group], field.name); }
		}
	}
}

function indexColumns(fields) {
	return fields.map(field =>
		field.kind === 'name' && field.segments.length === 1 ? normalize(field.segments[0]) : undefined);
}

function indexProblem(indexes, equality, range) {
	if (!indexes.length) { return 'missing'; }
	const equalityFields = [...equality.keys()];
	let hasRequiredFields = false;
	for (const index of indexes) {
		const prefix = new Set(index.slice(0, equality.size));
		if (equalityFields.every(field => prefix.has(field)) &&
			(!range.size || range.has(index[equality.size]))) { return undefined; }
		if (!hasRequiredFields) {
			const fields = new Set(index);
			hasRequiredFields = equalityFields.every(field => fields.has(field)) &&
				(!range.size || index.some(field => range.has(field)));
		}
	}
	return hasRequiredFields ? 'order' : 'composition';
}

function issueMessage(table, problem, equality, range) {
	const equalityFields = [...equality.values()].join(', ');
	const rangeFields = [...range.values()].join(', ');
	const rangeRequirement = range.size > 1 ? `одно из полей ${rangeFields}` : rangeFields;
	const required = [equalityFields, rangeRequirement].filter(Boolean).join(' и ');
	const prefix = `Временная таблица ${table}: `;
	switch (problem) {
		case 'missing': return prefix + `отсутствует индекс с необходимыми полями: ${required}.`;
		case 'composition': return prefix + `ни один индекс не содержит необходимый набор полей: ${required}.`;
		case 'order': {
			const order = [];
			if (equality.size === 1) { order.push(`Поле ${equalityFields} должно стоять первым.`); }
			if (equality.size > 1) { order.push(`Поля ${equalityFields} должны идти подряд в начале индекса в любом порядке.`); }
			if (range.size) {
				const place = equality.size ? 'Сразу после полей равенства' : 'В начале индекса';
				const field = range.size === 1 ? `поле ${rangeFields}` : rangeRequirement;
				order.push(`${place} должно стоять ${field}.`);
			}
			return prefix + 'неправильный порядок полей индекса. ' + order.join(' ');
		}
	}
}

function checkPackage({ scopes, tempTables }, uri, minRows, cancellation, issues) {
	const states = new Map();
	for (const state of tempTables) {
		checkCancellation(cancellation);
		if (state.rowUpperBound === null || state.rowUpperBound >= minRows) { states.set(state.id, state); }
	}
	if (!states.size) { return; }
	const uses = new Map();
	for (const scope of scopes) {
		checkCancellation(cancellation);
		for (const source of scope.sources) {
			const state = states.get(source.tempTableStateId);
			if (state) {
				uses.set(source.id, { state, scope, equality: new Map(), range: new Map(), fieldPositions: [] });
			}
		}
	}
	if (!uses.size) { return; }
	// Учитываем ссылки на ту же строку и внутри коррелированных подзапросов.
	for (const scope of scopes) {
		for (const field of scope.fields) {
			checkCancellation(cancellation);
			uses.get(field.sourceId)?.fieldPositions.push(field.field.range.start);
		}
	}
	for (const use of uses.values()) { use.fieldPositions.sort(comparePosition); }
	for (const scope of scopes) {
		checkCancellation(cancellation);
		for (const join of scope.joins) { collectCondition(join, scope, uses, cancellation); }
		if (scope.where) { collectCondition(scope.where, scope, uses, cancellation); }
	}

	const seen = new Set();
	const indexesByState = new Map();
	for (const { state, equality, range } of uses.values()) {
		checkCancellation(cancellation);
		for (const field of equality.keys()) { range.delete(field); }
		if (!equality.size && !range.size) { continue; }
		const key = JSON.stringify([state.createInstructionIndex, [...equality.keys()].sort(), [...range.keys()].sort()]);
		if (seen.has(key)) { continue; }
		seen.add(key);
		let indexes = indexesByState.get(state.id);
		if (!indexes) {
			indexes = state.indexes.map(index => indexColumns(index.fields));
			indexesByState.set(state.id, indexes);
		}
		const problem = indexProblem(indexes, equality, range);
		if (problem) {
			issues.push({
				message: issueMessage(state.name.text, problem, equality, range),
				location: { uri, range: state.name.range },
			});
		}
	}
}

async function check(context) {
	const { cancellation } = context;
	checkCancellation(cancellation);
	if (typeof context.analyzeQuerySemantics !== 'function') {
		throw new Error('Для temp-table-index требуется версия Code Style с анализом семантики запросов (context.analyzeQuerySemantics).');
	}
	const result = await context.analyzeQuerySemantics();
	checkCancellation(cancellation);
	if (result.status === 'skipped') { return { status: 'skipped' }; }

	const { minRowsForIndex } = context.settings.options;
	const issues = [];
	for (const queryPackage of result.packages) {
		checkCancellation(cancellation);
		checkPackage(queryPackage, result.model.uri, minRowsForIndex, cancellation, issues);
	}
	return issues;
}

module.exports = {
	apiVersion: 1,
	rule: {
		id: 'temp-table-index',
		title: 'Корректное индексирование временных таблиц',
		description: 'Проверяет наличие, состав и порядок полей индекса временной таблицы по условиям её использования в пакетном запросе.',
		area: 'queries',
		category: 'performance',
		sourceKinds: ['bsl'],
		defaultSeverity: 'warning',
		defaultEnabled: true,
		options: {
			minRowsForIndex: {
				type: 'number',
				title: 'Минимальное количество записей для индексирования',
				default: 1000,
				integer: true,
				min: 1,
			},
		},
		references: [
			{
				title: 'Стандарт 1С №777 «Использование временных таблиц»',
				url: 'https://its.1c.ru/db/content/v8std/src/300/200/i8100777.htm',
				points: ['3', '3.1.1', '3.1.2', '3.2', '3.3'],
			},
			{
				title: 'Стандарт 1С №658 «Эффективные условия запросов»',
				url: 'https://its.1c.ru/db/content/v8std/src/300/200/i8100658.htm',
				points: ['1', '1.1', '2.1', '2.2', '3', '4', '5', '6'],
			},
			{
				title: 'Стандарт 1С №652 «Несоответствие индексов и условий запроса»',
				url: 'https://its.1c.kz/db/content/v8std/src/300/200/i8100652.htm',
				points: ['1.1', '1.2', '2', '3'],
			},
			{
				title: 'Стандарт 1С №726 «Особенности использования в запросах оператора ПОДОБНО»',
				url: 'https://its.1c.ru/db/content/v8std/src/300/100/i8100726.htm',
				points: ['2', '3'],
			},
		],
		check,
	},
};
