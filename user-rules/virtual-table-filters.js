// @ts-check
'use strict';

//#region Манифест
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 3,
	id: 'virtual-table-filters',
	version: '1.3.1',
	minPlatformToolsVersion: '0.9.40-rev19',
	requires: ['sdbl.packages', 'sdbl.unwrapGroups', 'checkCancellation'],
	title: 'Перенос условий отбора в параметры виртуальных таблиц',
	description: 'Находит условия ГДЕ и ПО, которые можно передать в параметры виртуальных таблиц регистров с сохранением результата запроса.',
	area: 'queries',
	category: 'performance',
	sourceKinds: ['bsl'],
	defaultSeverity: 'warning',
	defaultEnabled: true,
	references: [
		{
			title: 'Стандарт 1С №657 «Обращения к виртуальным таблицам»',
			url: 'https://its.1c.ru/db/content/v8std/src/300/200/i8100657.htm',
			points: ['1', '2.1', '2.2', '2.3'],
		},
		{
			title: 'Стандарт 1С №733 «Эффективное обращение к виртуальной таблице „Остатки“»',
			url: 'https://its.1c.ru/db/content/v8std/src/300/200/i8100733.htm',
			points: [],
		},
		{
			title: 'Особенности использования детальных записей',
			url: 'https://its.1c.ru/db/content/metod8dev/src/developers/platform/metod/dcs/i8102964.htm',
			points: [],
		},
	],
};
//#endregion

//#region Документация
const documentation = `В статических запросах сохранённого модуля BSL проверяются условия ГДЕ и ПО
по виртуальным таблицам регистров накопления, сведений, бухгалтерии и расчёта.
Проверка использует схемы проекта и привязки операндов. Каждое обращение к таблице рассматривается отдельно.
Для переноса все поля условия должны однозначно относиться к одному обращению
и допускать отбор в одном параметре. Группы ИЛИ и НЕ рассматриваются целиком.

Замечание указывает таблицу, поля и параметр. Если исходный отбор нужен для сохранения
результата внешнего соединения, детализации или использования измерения текущих остатков,
оставьте его также в исходной секции. Уже заданное условие дополните через И.
При нескольких допустимых отборах с подзапросом к временной таблице выберите только один.

Проверка пропускает неподтверждённые поля, уже обязательные отборы в нужном параметре,
условия с зависимостью от другой таблицы и небезопасные для раннего отбора соединения.
Динамические тексты и неразобранные пакеты пропускаются. Дополнительных настроек нет.
Проверка не изменяет запрос и не оценивает фактический план СУБД.`;
//#endregion

//#region Изменения
const changes = '1.3.1 — правило использует sdbl.packages, sdbl.unwrapGroups API 3.';
//#endregion

//#region Модель запроса
/**
 * @typedef {import('../docs/code-style-authoring/code-style').RuleContext} Context
 * @typedef {Context['sdbl']['unwrapGroups']} Unwrap
 * @typedef {import('../docs/code-style-authoring/code-style').QueryExpression} Expression
 * @typedef {import('../docs/code-style-authoring/code-style').QueryScope} Scope
 * @typedef {import('../docs/code-style-authoring/code-style').QuerySourceAccess} Access
 * @typedef {import('../docs/code-style-authoring/code-style').QueryTableField} Column
 * @typedef {import('../docs/code-style-authoring/code-style').QueryParameterAccess} Parameter
 * @typedef {import('../docs/code-style-authoring/code-style').QueryFieldBinding} Binding
 * @typedef {import('../docs/code-style-authoring/code-style').QueryConditionFact} Fact
 * @typedef {import('../docs/code-style-authoring/code-style').QueryConditionOperand} Operand
 * @typedef {import('../docs/code-style-authoring/code-style').QueryMembership} Membership
 * @typedef {Scope['joins'][number]['join']} Join
 * @typedef {import('../docs/code-style-authoring/code-style').QueryCondition & { join?: Join }} Condition
 * @typedef {Map<string, Parameter>} Parameters
 * @typedef {Binding & { kind: 'direct', column: Column }} DirectField
 * @typedef {Omit<Fact, 'fields'> & { fields: readonly DirectField[] }} DirectFact
 * @typedef {{ condition: Condition, fact: DirectFact, operands: Map<Operand['expression'], Operand['possibleSourceIds']>,
 *   memberships: Map<Expression, Membership> }} Entry
 * @typedef {{ scopes: Map<Scope['branch'], Scope>, tempTables: Set<number>, unwrap: Unwrap, incomplete: () => void }} ScopeIndex
 * @typedef {NonNullable<ReturnType<typeof candidateFor>>} Candidate
 */

const tables = new Map([
	['accumulationRegister', new Set(['остатки', 'обороты', 'остаткииобороты'])],
	['informationRegister', new Set(['срезпервых', 'срезпоследних'])],
	['accountingRegister', new Set(['остатки', 'обороты', 'остаткииобороты', 'оборотыдткт', 'движенияссубконто'])],
	['calculationRegister', new Set(['фактическийпериоддействия'])],
]);
const aggregateTables = new Set(['остатки', 'обороты', 'остаткииобороты', 'оборотыдткт']);
const accounts = new Map([['счет', 'account'], ['корсчет', 'corAccount'], ['счетдт', 'accountDr'], ['счеткт', 'accountCr']]);
const filterParameters = new Set(['condition', ...accounts.values()]);
const comparisons = new Set(['=', '<>', '<', '>', '<=', '>=']);
const arithmetic = new Set(['+', '-', '*', '/']);
const dateParts = new Set([
	'год', 'квартал', 'месяц', 'неделя', 'день', 'час', 'минута', 'секунда',
	'year', 'quarter', 'month', 'week', 'day', 'hour', 'minute', 'second',
]);
//#endregion

//#region Допустимые значения и параметры
/**
 * @param {Expression} expression
 * @param {Unwrap} unwrap
 * @returns {boolean}
 */
function independentValue(expression, unwrap) {
	const node = unwrap(expression);
	switch (node.kind) {
		case 'literal': return node.literalKind !== 'type';
		case 'parameter': return true;
		case 'unary': return node.operator !== 'not' && independentValue(node.argument, unwrap);
		case 'binary': return arithmetic.has(node.operator) && independentValue(node.left, unwrap) && independentValue(node.right, unwrap);
		case 'call': {
			const name = node.name.text.toLowerCase();
			const args = node.arguments;
			if (name === 'естьnull' || name === 'isnull') { return args.length === 2 && args.every(arg => independentValue(arg, unwrap)); }
			if ((name === 'добавитькдате' || name === 'dateadd') && args.length === 3) {
				const unit = unwrap(args[1]);
				return unit.kind === 'name' && unit.segments.length === 1 && dateParts.has(unit.segments[0].text.toLowerCase())
					&& independentValue(args[0], unwrap) && independentValue(args[2], unwrap);
			}
			return false;
		}
		default: return false;
	}
}

/**
 * @param {Column} column
 * @param {string} objectKind
 * @param {string} table
 * @param {Parameters} parameters
 * @param {ScopeIndex} index
 */
function parameterForField(column, objectKind, table, parameters, index) {
	const name = column.name.toLowerCase();
	if (column.kind === 'dimension' && (!column.source || column.source.toLowerCase() === name)) {
		return table !== 'оборотыдткт' || column.balance === true ? 'condition' : undefined;
	}
	if (column.kind !== 'standard') { return undefined; }
	if (table === 'фактическийпериоддействия' || table === 'движенияссубконто') {
		if (name === 'регистратор' || (table === 'движенияссубконто' && accounts.has(name))) { return 'condition'; }
	}
	if (objectKind !== 'accountingRegister' || !aggregateTables.has(table)) { return undefined; }
	if (accounts.has(name)) { return accounts.get(name); }
	if (name === 'субконто1' && knownSubaccountKind(parameters.get('extDimensions')?.argument, column, index)) {
		return 'condition';
	}
	return undefined;
}

/**
 * @param {Parameter['argument'] | undefined} argument
 * @param {Column} column
 * @param {ScopeIndex} index
 */
function knownSubaccountKind(argument, column, { unwrap, incomplete }) {
	const value = unwrap(argument);
	if (value?.kind !== 'literal' || value.literalKind !== 'predefined-value' || value.name.segments.length !== 3) { return false; }
	const [kind, chart, name] = value.name.segments.map(segment => segment.text.toLowerCase());
	if (kind !== 'планвидовхарактеристик' && kind !== 'chartofcharacteristictypes' || name === 'пустаяссылка' || name === 'emptyref') { return false; }
	const entries = column.valueType?.declaration.entries;
	if (!entries?.length && !column.valueType?.complete) { incomplete(); }
	return entries?.some(({ definition }) => definition?.kind === 'characteristic' && definition.name.toLowerCase() === chart) === true;
}
//#endregion

//#region Условия отбора
/**
 * @param {Membership | undefined} membership
 * @param {ScopeIndex} index
 */
function simpleMembership(membership, { scopes, tempTables }) {
	if (!membership) { return false; }
	const query = membership.expression.right.query;
	const branch = query.first;
	if (query.unions.length || query.target || query.index || query.additionalClauses.length ||
		branch.allowed || branch.distinct || branch.top || branch.where || branch.groupBy || branch.having || branch.additionalClauses.length) {
		return false;
	}
	const nested = scopes.get(branch);
	if (nested?.sources.length !== 1 || nested.joins.length) { return false; }
	const [access] = nested.sources;
	if (access.tempTableStateId === undefined || !tempTables.has(access.tempTableStateId)) { return false; }
	const pairs = membership.branches[0]?.pairs;
	return Boolean(pairs?.length && pairs.every(({ right }) => {
		const [binding] = right.fields;
		return right.expression.kind === 'name' && right.fields.length === 1 &&
			binding.kind === 'direct' && binding.sourceId === access.id;
	}));
}

/**
 * @param {Column | undefined} column
 * @param {(type: import('../docs/code-style-authoring/code-style').MetadataTypeAlternative) => boolean} matches
 * @param {ScopeIndex['incomplete']} incomplete
 */
function matchesType(column, matches, incomplete) {
	if (column?.valueType?.alternatives.some(matches)) { return true; }
	if (column && !column.valueType?.complete) { incomplete(); }
	return false;
}

/**
 * @param {Entry} entry
 * @param {ScopeIndex} scopeIndex
 * @param {boolean} specialAccount
 */
function candidatePredicate({ fact, operands, memberships }, scopeIndex, specialAccount) {
	const { unwrap, incomplete } = scopeIndex;
	/** @type {Map<Expression, Column>} */
	const fields = new Map(fact.fields.map(binding => [binding.field, binding.column]));
	let subqueries = 0;
	/** @param {Expression} operand */
	const field = operand => fields.get(unwrap(operand));
	/** @param {Expression} operand */
	const independent = operand => operands.get(operand)?.length === 0 && independentValue(operand, unwrap);
	/** @param {Column | undefined} column */
	const reference = column => matchesType(column, type => type.kind === 'reference', incomplete);

	/**
	 * @param {Expression} expression
	 * @returns {boolean}
	 */
	function eligible(expression) {
		const node = unwrap(expression);
		switch (node.kind) {
			case 'unary': return node.operator === 'not' && eligible(node.argument);
			case 'binary': {
				if (node.operator === 'and' || node.operator === 'or') { return eligible(node.left) && eligible(node.right); }
				if (!comparisons.has(node.operator) || (specialAccount && node.operator !== '=' && node.operator !== '<>')) { return false; }
				return Boolean((field(node.left) && (field(node.right) || independent(node.right))) ||
					(field(node.right) && independent(node.left)));
			}
			case 'membership': {
				const left = node.left.kind === 'tuple' ? node.left.items : [node.left];
				if (!left.length || !left.every(item => field(item)) ||
					(node.hierarchy && (left.length !== 1 || !reference(field(left[0]))))) { return false; }
				const { right } = node;
				if (right.kind === 'subquery') {
					subqueries++;
					return !node.hierarchy && operands.get(right)?.length === 0 &&
						simpleMembership(memberships.get(node), scopeIndex);
				}
				return left.length === 1 && (right.kind === 'list'
					? operands.get(right)?.length === 0 && right.items.length > 0 && right.items.every(item => independentValue(item, unwrap))
					: independent(right));
			}
			case 'between': return !specialAccount && !!field(node.left) && independent(node.lower) && independent(node.upper);
			case 'like': {
				const column = field(node.left);
				return !specialAccount && independent(node.pattern) && (!node.escape || independent(node.escape)) &&
					matchesType(column, type => type.name === 'xs:string', incomplete);
			}
			case 'reference-check': return !specialAccount && reference(field(node.left));
			case 'null-check': return !specialAccount && Boolean(field(node.left));
			default: return false;
		}
	}

	return eligible(fact.expression) && subqueries < 2 ? subqueries : undefined;
}

/**
 * @param {Access} access
 * @param {Join | undefined} join
 * @param {Fact} fact
 * @returns {'copy' | 'move' | undefined}
 */
function joinAction(access, join, fact) {
	const path = access.joinPath;
	if (!path) { return undefined; }
	let lower = path;
	if (join) {
		const index = path.findIndex(step => step.join === join);
		if (index < 0) { return undefined; }
		const { side } = path[index];
		if (join.joinKind === 'full' || (join.joinKind === 'left' && side === 'left') ||
			(join.joinKind === 'right' && side === 'right')) { return undefined; }
		lower = path.slice(0, index);
		if (lower.some(step => step.join.joinKind === 'full')) { return undefined; }
	}
	if (!lower.some(step => step.nullable)) { return 'move'; }
	return fact.nullRejectingSourceIds.includes(access.id) ? 'copy' : undefined;
}

/**
 * @param {Access} access
 * @param {string} table
 * @param {Parameters} parameters
 * @param {Entry} entry
 * @param {ScopeIndex} scopeIndex
 */
function candidateFor(access, table, parameters, entry, scopeIndex) {
	const { condition, fact } = entry;
	if (!access.schema || !access.parameters) { return undefined; }
	const { objectKind } = access.schema;
	/** @param {DirectField} binding */
	const fieldParameter = ({ column }) => parameterForField(column, objectKind, table, parameters, scopeIndex);
	const kind = fieldParameter(fact.fields[0]);
	if (!kind) { return undefined; }
	const parameter = parameters.get(kind);
	if (!parameter || fact.fields.some((binding, i) => i > 0 && fieldParameter(binding) !== kind)) { return undefined; }

	const action = joinAction(access, condition.join, fact);
	if (!action || (parameter.argument && (!parameter.condition?.predicate ||
		(fact.key && parameter.condition.mandatoryKeys?.includes(fact.key))))) { return undefined; }

	const subqueries = candidatePredicate(entry, scopeIndex, kind !== 'condition');
	if (subqueries === undefined || (subqueries && access.parameters.some(item => filterParameters.has(item.kind) &&
		item.argument && (!item.condition?.predicate || item.condition.subqueryCount !== 0)))) { return undefined; }
	return { fact, condition, parameter, action, subqueries, sections: new Set([condition.join ? 'ПО' : 'ГДЕ']) };
}
//#endregion

//#region Детализация и повторные условия
/**
 * @param {Access} access
 * @param {string} table
 * @param {Parameters} parameters
 * @param {Scope} scope
 * @param {Candidate[]} candidates
 * @param {readonly Condition[]} conditions
 */
function preserveDetail(access, table, parameters, scope, candidates, conditions) {
	if (!aggregateTables.has(table)) { return; }
	/** @type {Set<string>} */
	const projected = new Set();
	/** @type {Set<string>} */
	const outside = new Set();
	/** @type {Set<string>} */
	const joins = new Set();
	/**
	 * @param {Set<string>} target
	 * @param {readonly Binding[]} fields
	 */
	function addBindings(target, fields) {
		for (const binding of fields) {
			if (binding.kind !== 'unknown' && binding.sourceId === access.id && binding.column) { target.add(binding.column.name.toLowerCase()); }
		}
	}
	for (const item of scope.projection.items) {
		addBindings(projected, item.fields);
		if (item.expandedField?.sourceId === access.id && item.expandedField.column) {
			projected.add(item.expandedField.column.name.toLowerCase());
		}
	}
	addBindings(outside, scope.otherFieldUses ?? []);
	/** @type {Set<Fact>} */
	const potentiallyRemoved = new Set(candidates.filter(candidate => candidate.action === 'move').map(candidate => candidate.fact));
	for (const { join, facts } of conditions) {
		for (const fact of facts ?? []) {
			if (potentiallyRemoved.has(fact)) { continue; }
			addBindings(outside, fact.fields);
			if (join) { addBindings(joins, fact.fields); }
		}
	}
	const currentBalances = table === 'остатки' && parameters.has('period') && !parameters.get('period')?.argument;
	for (const candidate of candidates) {
		if (candidate.action === 'copy') { continue; }
		const fixed = new Set(candidate.fact.fixedFields.map(binding =>
			binding.kind !== 'unknown' && binding.column?.name.toLowerCase()));
		if (candidate.fact.fields.some(({ column }) => {
			const name = column.name.toLowerCase();
			if (projected.has(name)) { return false; }
			if (currentBalances && candidate.condition.join && column.kind === 'dimension' && !joins.has(name)) { return true; }
			return !outside.has(name) && !fixed.has(name);
		})) { candidate.action = 'copy'; }
	}
}

/**
 * @param {Candidate[]} candidates
 * @param {readonly Condition[]} conditions
 */
function reconcileDuplicates(candidates, conditions) {
	/** @type {Map<string, Candidate>} */
	const found = new Map();
	const unique = [];
	for (const candidate of candidates) {
		const { key } = candidate.fact;
		const previous = key && found.get(key);
		if (previous) {
			previous.action = 'copy';
			continue;
		}
		if (key) { found.set(key, candidate); }
		unique.push(candidate);
	}
	for (const condition of conditions) {
		for (const fact of condition.facts ?? []) {
			const candidate = fact.key && found.get(fact.key);
			if (candidate && candidate.fact !== fact) {
				candidate.action = 'copy';
				candidate.sections.add(condition.join ? 'ПО' : 'ГДЕ');
			}
		}
	}
	return unique;
}
//#endregion

//#region Сообщения
/**
 * @param {import('../docs/code-style-authoring/code-style').RangeDto} left
 * @param {import('../docs/code-style-authoring/code-style').RangeDto} right
 */
function compareRanges(left, right) {
	return left.start.line - right.start.line || left.start.character - right.start.character;
}

/**
 * @param {Access} access
 * @param {Candidate[]} candidates
 * @param {string} uri
 */
function issuesFor(access, candidates, uri) {
	if (access.source.kind !== 'table' && access.source.kind !== 'virtual-table') { return []; }
	const table = access.source.name.segments.map(segment => segment.text).join('.');
	const alias = access.source.alias?.text;
	const label = `«${table}»${alias ? ` (псевдоним «${alias}»)` : ''}`;
	const english = table.toLowerCase() === access.schema?.nameEn?.toLowerCase();
	/** @param {Candidate} candidate */
	const parameterName = ({ parameter }) => `«${(english && parameter.nameEn) || parameter.name}»`;
	/** @param {Candidate} candidate */
	const sections = ({ sections }) => ['ГДЕ', 'ПО'].filter(name => sections.has(name)).join(' и ');
	/** @param {Candidate} candidate */
	const fieldNames = ({ fact }) => [...new Set(fact.fields.map(binding => `«${binding.name.text}»`))];
	/** @param {Candidate} candidate */
	const location = ({ fact }) => ({ uri, range: fact.expression.range });
	const alternatives = candidates.filter(candidate => candidate.subqueries);
	const issues = [];
	for (const candidate of candidates) {
		if (candidate.subqueries && alternatives.length > 1) { continue; }
		const fields = fieldNames(candidate);
		const fieldLabel = fields.length === 1 ? 'полю' : 'полям';
		const filter = `условие по ${fieldLabel} ${fields.join(', ')} в параметр ${parameterName(candidate)} виртуальной таблицы ${label}`;
		const message = candidate.action === 'copy'
			? `Добавьте ${filter}, сохранив исходное условие в ${sections(candidate)}.`
			: `Передайте ${filter}.`;
		const combine = candidate.parameter.argument ? ' Объедините его с заданным условием параметра через И.' : '';
		issues.push({ message: message + combine, location: location(candidate) });
	}
	if (alternatives.length > 1) {
		const parameters = [...new Set(alternatives.map(parameterName))].join(', ');
		const choices = alternatives.map(candidate => {
			const { line, character } = candidate.fact.expression.range.start;
			const keep = candidate.action === 'copy' ? ` с сохранением условия в ${sections(candidate)}` : '';
			const combine = candidate.parameter.argument ? ' через И с заданным условием' : '';
			return `${fieldNames(candidate).join(', ')} (${line + 1}:${character + 1}) → ${parameterName(candidate)}${combine}${keep}`;
		});
		issues.push({
			message: `Выберите один наиболее эффективный отбор с подзапросом для параметра ${parameters} виртуальной таблицы ${label}. Кандидаты — ${choices.join(', ')}. Остальные условия оставьте снаружи.`,
			location: location(alternatives[0]),
		});
	}
	return issues;
}
//#endregion

//#region Проверка
/**
 * @param {Fact} fact
 * @returns {fact is DirectFact}
 */
function singleSourceFact(fact) {
	const [first] = fact.fields;
	return first?.kind === 'direct' && fact.fields.every(binding =>
		binding.kind === 'direct' && binding.sourceId === first.sourceId && !!binding.column);
}

/**
 * @param {readonly Condition[]} conditions
 * @param {Context['checkCancellation']} checkCancellation
 */
function filterEntries(conditions, checkCancellation) {
	/** @type {Map<number, Entry[]>} */
	const bySource = new Map();
	for (const condition of conditions) {
		const operands = new Map(condition.operands.map(item => [item.expression, item.possibleSourceIds]));
		const memberships = new Map(condition.memberships.map(item => [item.expression, item]));
		for (const fact of condition.facts ?? []) {
			checkCancellation();
			if (!singleSourceFact(fact)) { continue; }
			const sourceId = fact.fields[0].sourceId;
			const entries = bySource.get(sourceId);
			const entry = { condition, fact, operands, memberships };
			if (entries) { entries.push(entry); } else { bySource.set(sourceId, [entry]); }
		}
	}
	return bySource;
}

/**
 * @param {import('../docs/code-style-authoring/code-style').QueryPackageFacts} queryPackage
 * @param {string} uri
 * @param {Context} context
 * @param {ScopeIndex['incomplete']} incomplete
 */
function checkPackage(queryPackage, uri, { checkCancellation, sdbl: { unwrapGroups } }, incomplete) {
	const scopes = new Map(queryPackage.scopes.map(scope => [scope.branch, scope]));
	const tempTables = new Set(queryPackage.tempTables.filter(state => state.columns.complete).map(state => state.id));
	const scopeIndex = { scopes, tempTables, unwrap: unwrapGroups, incomplete };
	const issues = [];
	for (const scope of queryPackage.scopes) {
		checkCancellation();
		const conditions = scope.where ? [...scope.joins, scope.where] : scope.joins;
		if (!conditions.length) { continue; }
		let entries;
		for (const access of scope.sources) {
			checkCancellation();
			const schema = access.schema;
			if ((access.source.kind === 'virtual-table' || schema?.kind === 'virtual') && (!schema?.complete || !access.parameters)) { incomplete(); }
			if (schema?.kind !== 'virtual' || !access.parameters) { continue; }
			entries ??= filterEntries(conditions, checkCancellation);
			const sourceEntries = entries.get(access.id);
			if (!sourceEntries) { continue; }
			const table = schema.name.slice(schema.name.lastIndexOf('.') + 1).toLowerCase();
			if (!tables.get(schema.objectKind)?.has(table)) { continue; }
			const parameters = new Map(access.parameters.map(parameter => [parameter.kind, parameter]));
			if (parameters.get('top')?.argument) { continue; }
			const candidates = [];
			for (const entry of sourceEntries) {
				checkCancellation();
				const candidate = candidateFor(access, table, parameters, entry, scopeIndex);
				if (candidate) { candidates.push(candidate); }
			}
			if (!candidates.length) { continue; }
			candidates.sort((a, b) => compareRanges(a.fact.expression.range, b.fact.expression.range));
			const unique = reconcileDuplicates(candidates, conditions);
			preserveDetail(access, table, parameters, scope, unique, conditions);
			issues.push(...issuesFor(access, unique, uri));
		}
	}
	return issues;
}

/**
 * @param {Context} context
 * @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>}
 */
async function check(context) {
	const { checkCancellation } = context;
	checkCancellation();
	const result = await context.sdbl.packages({ include: { semantics: { facts: ['conditions'] } } });
	checkCancellation();
	if (result.status === 'skipped') { return { status: 'skipped' }; }
	let incomplete = false;
	const issues = result.packages.flatMap(queryPackage => checkPackage(queryPackage.semantics, result.uri, context, () => { incomplete = true; }));
	issues.sort((a, b) => compareRanges(a.location.range, b.location.range));
	return incomplete ? { issues, unchecked: [{ code: 'query-conditions-incomplete', reason: 'Схема виртуальной таблицы или тип поля условия не подтверждены.' }] } : issues;
}
//#endregion

//#region Экспорт
module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition} */ (
	{ ...manifest, documentation, changes, check }
);
//#endregion
