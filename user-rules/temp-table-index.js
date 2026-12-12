// @ts-check
'use strict';

//#region Манифест
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 2,
	id: 'temp-table-index',
	version: '1.0.0',
	minPlatformToolsVersion: '0.9.40-rev2',
	requires: ['analyzeQuerySemantics', 'unwrapQueryGroups', 'checkCancellation'],
	title: 'Корректное индексирование временных таблиц',
	description: 'Проверяет наличие, состав и порядок полей индекса временной таблицы по условиям её использования в пакетном запросе.',
	area: 'queries',
	category: 'performance',
	sourceKinds: ['bsl'],
	defaultSeverity: 'warning',
	defaultEnabled: true,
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
};
//#endregion

//#region Документация
const documentation = `Проверяются обращения к временным таблицам внутри одного статического пакетного запроса BSL.
Для каждого чтения учитываются обязательные условия ПО и ГДЕ, а также соответствие полей
в подзапросах В. При простом чтении без таких условий индекс не требуется.

В начале одного индекса должны подряд идти все поля равенства в любом порядке.
Если есть диапазонные условия, следом нужно одно из их полей. При отсутствии равенств
оно должно стоять первым. Для ИЛИ учитываются общие поля равенств, для ПОДОБНО нужен
фиксированный префикс. Выражения с неясной зависимостью от той же таблицы пропускаются.
Замечание на имени после ПОМЕСТИТЬ различает отсутствие индекса, неверный состав и порядок полей.
Одинаковые требования к одному созданию таблицы выводятся один раз.

**minRowsForIndex** — минимальное количество записей для индексирования, целое от 1,
по умолчанию 1000. Чем выше порог, тем больше небольших таблиц можно пропустить.
Чтение пропускается только при доказанной верхней границе ниже порога на момент обращения.
При равенстве порогу или неизвестном размере проверка выполняется. Статистика СУБД
не используется. Отдельные тексты запросов между собой не связываются.`;
//#endregion

//#region Изменения
const changes = `Версия 1.0.0. Переход на API 2. Проверка совместимости перенесена на загрузку.
Скобки снимаются через unwrapQueryGroups, отмена передаётся через checkCancellation.
Сохранены порог, критерии пригодности индекса и место замечания.`;
//#endregion

//#region Параметры
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleOptions} */
const options = {
	minRowsForIndex: {
		type: 'number',
		title: 'Минимальное количество записей для индексирования',
		default: 1000,
		integer: true,
		min: 1,
	},
};
//#endregion

//#region Условия использования таблицы
/**
 * @typedef {import('../docs/code-style-authoring/code-style').RuleContext<typeof options>} Context
 * @typedef {import('../docs/code-style-authoring/code-style').QueryExpression} Expression
 * @typedef {import('../docs/code-style-authoring/code-style').QueryIdentifier} Identifier
 * @typedef {import('../docs/code-style-authoring/code-style').QueryScope} Scope
 * @typedef {import('../docs/code-style-authoring/code-style').QueryTempTableState} State
 * @typedef {Map<string, string>} Fields
 * @typedef {{ state: State, scope: Scope, equality: Fields, range: Fields }} TableUse
 * @typedef {Map<number, TableUse>} Uses
 */

/** @param {Identifier} identifier */
function normalize(identifier) {
	return identifier.text.toLowerCase();
}

/**
 * @param {Fields} fields
 * @param {Identifier} name
 */
function addField(fields, name) {
	const key = normalize(name);
	if (!fields.has(key)) { fields.set(key, name.text); }
}

/**
 * @param {Extract<Expression, { kind: 'like' }>} expression
 * @param {Context['unwrapQueryGroups']} unwrap
 */
function fixedLikePrefix(expression, unwrap) {
	const pattern = unwrap(expression.pattern);
	if (pattern.kind !== 'literal' || pattern.literalKind !== 'string' || !pattern.value) { return false; }
	const [first, second] = pattern.value;
	if (expression.escape) {
		const escape = unwrap(expression.escape);
		if (escape.kind !== 'literal' || escape.literalKind !== 'string') { return false; }
		const [marker, extra] = escape.value;
		if (!marker || extra) { return false; }
		if (first === marker) { return second !== undefined; }
	}
	return !'%_['.includes(first);
}

/**
 * @param {import('../docs/code-style-authoring/code-style').QueryMembership} membership
 * @param {Uses} uses
 * @param {Context} context
 */
function collectProjection(membership, uses, { checkCancellation, unwrapQueryGroups }) {
	for (const { branch, pairs } of membership.branches) {
		for (const { right } of pairs ?? []) {
			checkCancellation();
			let field = right.expandedField;
			if (!field) {
				const projected = unwrapQueryGroups(right.expression);
				if (projected.kind !== 'name') { continue; }
				const binding = right.fields.find(item => item.field === projected && item.kind === 'direct');
				if (binding?.kind !== 'direct') { continue; }
				field = binding;
			}
			const use = uses.get(field.sourceId);
			if (use?.scope.branch === branch) { addField(use.equality, field.name); }
		}
	}
}

/**
 * @param {import('../docs/code-style-authoring/code-style').QueryCondition} condition
 * @param {Scope} scope
 * @param {Uses} uses
 * @param {Context} context
 */
function collectCondition(condition, scope, uses, context) {
	const { checkCancellation, unwrapQueryGroups } = context;
	/** @type {Map<Expression, import('../docs/code-style-authoring/code-style').QueryFieldBinding>} */
	const bindings = new Map();
	for (const field of condition.fields) {
		checkCancellation();
		bindings.set(field.field, field);
	}
	/** @typedef {import('../docs/code-style-authoring/code-style').QueryConditionOperand} Operand */
	/** @type {Map<Operand['expression'], Operand['possibleSourceIds']>} */
	const possibleSources = new Map();
	for (const { expression, possibleSourceIds } of condition.operands) {
		checkCancellation();
		possibleSources.set(expression, possibleSourceIds);
	}
	/** @type {Map<Expression, import('../docs/code-style-authoring/code-style').QueryMembership>} */
	const memberships = new Map(condition.memberships.map(item => [item.expression, item]));

	/**
	 * @param {Expression} expression
	 * @param {Operand['expression']} opposite
	 */
	function eligibleField(expression, opposite) {
		const field = bindings.get(unwrapQueryGroups(expression));
		if (field?.kind !== 'direct') { return undefined; }
		const use = uses.get(field.sourceId);
		if (use?.scope !== scope || possibleSources.get(opposite)?.includes(field.sourceId) !== false) { return undefined; }
		return { use, name: field.name };
	}

	/**
	 * @param {Expression} left
	 * @param {Expression} right
	 */
	function comparisonFields(left, right) {
		return [eligibleField(left, right), eligibleField(right, left)].filter(field => field !== undefined);
	}

	/** @param {Expression} expression */
	function disjunctionFields(expression) {
		const pending = [expression];
		/** @type {ReturnType<typeof comparisonFields> | undefined} */
		let common;
		while (pending.length) {
			checkCancellation();
			const node = unwrapQueryGroups(pending.pop());
			if (node?.kind !== 'binary') { return []; }
			if (node.operator === 'or') {
				pending.push(node.right, node.left);
				continue;
			}
			if (node.operator !== '=') { return []; }
			const fields = comparisonFields(node.left, node.right);
			common = common ? common.filter(field => fields.some(other =>
				other.use === field.use && normalize(other.name) === normalize(field.name))) : fields;
			if (!common.length) { return []; }
		}
		return common ?? [];
	}

	for (const expression of condition.required) {
		checkCancellation();
		let fields;
		/** @type {'equality' | 'range'} */
		let group = 'equality';
		switch (expression.kind) {
			case 'binary':
				switch (expression.operator) {
					case '=': fields = comparisonFields(expression.left, expression.right); break;
					case 'or':
						fields = disjunctionFields(expression);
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
				if (expression.negated || !fixedLikePrefix(expression, unwrapQueryGroups)) { continue; }
				group = 'range';
				fields = [eligibleField(expression.left, expression.pattern)];
				break;
			case 'membership': {
				if (expression.negated || expression.hierarchy) { continue; }
				const left = expression.left.kind === 'tuple' ? expression.left.items : [expression.left];
				fields = left.map(operand => eligibleField(operand, expression.right));
				const membership = memberships.get(expression);
				if (membership) { collectProjection(membership, uses, context); }
				break;
			}
			default: continue;
		}
		for (const field of fields) {
			if (field) { addField(field.use[group], field.name); }
		}
	}
}
//#endregion

//#region Пригодность индекса
/**
 * @param {import('../docs/code-style-authoring/code-style').QueryIndexSet} index
 */
function indexColumns(index) {
	return index.fields.map(field =>
		field.kind === 'name' && field.segments.length === 1 ? normalize(field.segments[0]) : undefined);
}

/**
 * @typedef {ReturnType<typeof indexColumns>[]} Indexes
 * @typedef {'missing' | 'composition' | 'order'} IndexProblem
 * @param {Indexes} indexes
 * @param {Fields} equality
 * @param {Fields} range
 * @returns {IndexProblem | undefined}
 */
function indexProblem(indexes, equality, range) {
	if (!indexes.length) { return 'missing'; }
	const equalityFields = [...equality.keys()];
	let hasRequiredFields = false;
	for (const index of indexes) {
		const prefix = new Set(index.slice(0, equality.size));
		const next = index[equality.size];
		if (equalityFields.every(field => prefix.has(field)) &&
			(!range.size || next !== undefined && range.has(next))) { return undefined; }
		if (!hasRequiredFields) {
			const fields = new Set(index);
			hasRequiredFields = equalityFields.every(field => fields.has(field)) &&
				(!range.size || index.some(field => field !== undefined && range.has(field)));
		}
	}
	return hasRequiredFields ? 'order' : 'composition';
}

/**
 * @param {string} table
 * @param {IndexProblem} problem
 * @param {Fields} equality
 * @param {Fields} range
 */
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
//#endregion

//#region Проверка
/**
 * @param {import('../docs/code-style-authoring/code-style').QuerySemanticPackage} queryPackage
 * @param {string} uri
 * @param {Context} context
 * @param {import('../docs/code-style-authoring/code-style').RuleIssue[]} issues
 */
function checkPackage({ scopes, tempTables }, uri, context, issues) {
	const { checkCancellation } = context;
	const { minRowsForIndex } = context.settings.options;
	/** @type {Map<number, State>} */
	const states = new Map();
	for (const state of tempTables) {
		checkCancellation();
		if (state.rowUpperBound === null || state.rowUpperBound >= minRowsForIndex) { states.set(state.id, state); }
	}
	if (!states.size) { return; }
	/** @type {Uses} */
	const uses = new Map();
	for (const scope of scopes) {
		checkCancellation();
		for (const source of scope.sources) {
			if (source.tempTableStateId === undefined) { continue; }
			const state = states.get(source.tempTableStateId);
			if (state) {
				uses.set(source.id, { state, scope, equality: new Map(), range: new Map() });
			}
		}
	}
	if (!uses.size) { return; }
	for (const scope of scopes) {
		checkCancellation();
		for (const join of scope.joins) { collectCondition(join, scope, uses, context); }
		if (scope.where) { collectCondition(scope.where, scope, uses, context); }
	}

	const seen = new Set();
	/** @type {Map<State['indexes'], Indexes>} */
	const indexesByState = new Map();
	for (const { state, equality, range } of uses.values()) {
		checkCancellation();
		for (const field of equality.keys()) { range.delete(field); }
		if (!equality.size && !range.size) { continue; }
		const key = JSON.stringify([state.createInstructionIndex, [...equality.keys()].sort(), [...range.keys()].sort()]);
		if (seen.has(key)) { continue; }
		seen.add(key);
		let indexes = indexesByState.get(state.indexes);
		if (!indexes) {
			indexes = state.indexes.map(indexColumns);
			indexesByState.set(state.indexes, indexes);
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

/**
 * @param {Context} context
 * @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>}
 */
async function check(context) {
	const { checkCancellation } = context;
	checkCancellation();
	const result = await context.analyzeQuerySemantics();
	checkCancellation();
	if (result.status === 'skipped') { return { status: 'skipped' }; }

	/** @type {import('../docs/code-style-authoring/code-style').RuleIssue[]} */
	const issues = [];
	for (const queryPackage of result.packages) {
		checkCancellation();
		checkPackage(queryPackage, result.model.uri, context, issues);
	}
	return issues;
}
//#endregion

//#region Экспорт
module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition<typeof options>} */ (
	{ ...manifest, documentation, changes, options, check }
);
//#endregion
