'use strict';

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

function checkCancellation(cancellation) {
	if (cancellation.isCancellationRequested) { throw new Error('Проверка отменена.'); }
}

function ungroup(expression) {
	while (expression?.kind === 'group') { expression = expression.expression; }
	return expression;
}

function independentValue(expression) {
	const node = ungroup(expression);
	switch (node.kind) {
		case 'literal': return node.literalKind !== 'type';
		case 'parameter': return true;
		case 'unary': return node.operator !== 'not' && independentValue(node.argument);
		case 'binary': return arithmetic.has(node.operator) && independentValue(node.left) && independentValue(node.right);
		case 'call': {
			const name = node.name.text.toLowerCase();
			const args = node.arguments;
			if (name === 'естьnull' || name === 'isnull') { return args.length === 2 && args.every(independentValue); }
			if ((name === 'добавитькдате' || name === 'dateadd') && args.length === 3) {
				const unit = ungroup(args[1]);
				return unit.kind === 'name' && unit.segments.length === 1 && dateParts.has(unit.segments[0].text.toLowerCase())
					&& independentValue(args[0]) && independentValue(args[2]);
			}
			return false;
		}
		default: return false;
	}
}

function parameterForField(column, objectKind, table, parameters) {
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
	if (name === 'субконто1' && knownSubaccountKind(parameters.get('extDimensions')?.argument, column)) {
		return 'condition';
	}
	return undefined;
}

function knownSubaccountKind(argument, column) {
	const value = ungroup(argument);
	if (value?.literalKind !== 'predefined-value' || value.name.segments.length !== 3) { return false; }
	const [kind, chart, name] = value.name.segments.map(segment => segment.text.toLowerCase());
	return (kind === 'планвидовхарактеристик' || kind === 'chartofcharacteristictypes') &&
		name !== 'пустаяссылка' && name !== 'emptyref' &&
		column.type?.typeSets?.some(type => type.toLowerCase() === `cfg:characteristic.${chart}`);
}

function simpleMembership(expression, membership, scopes, tempTables) {
	const query = expression.right.query;
	const branch = query.first;
	if (!membership || query.unions.length || query.target || query.index || query.additionalClauses.length ||
		branch.allowed || branch.distinct || branch.top || branch.where || branch.groupBy || branch.having || branch.additionalClauses.length) {
		return false;
	}
	const nested = scopes.get(branch);
	const access = nested?.sources[0];
	if (nested?.sources.length !== 1 || nested.joins.length || !tempTables.has(access.tempTableStateId)) { return false; }
	const pairs = membership.branches[0]?.pairs;
	return Boolean(pairs?.length && pairs.every(({ right }) => {
		const [binding] = right.fields;
		return right.expression.kind === 'name' && right.fields.length === 1 &&
			binding.kind === 'direct' && binding.sourceId === access.id;
	}));
}

function candidatePredicate(fact, { operands, memberships }, scopeIndex, specialAccount) {
	const fields = new Map(fact.fields.map(binding => [binding.field, binding.column]));
	let subqueries = 0;
	const field = operand => fields.get(ungroup(operand));
	const independent = operand => operands.get(operand)?.length === 0 && independentValue(operand);
	const reference = column => column && (column.name.toLowerCase() === 'регистратор' ||
		column.type?.types?.some(type => /^cfg:\w+Ref\./.test(type)) ||
		column.type?.typeSets?.some(type => /^cfg:(\w+Ref|Characteristic\.|DefinedType\.)/.test(type)));

	function eligible(expression) {
		const node = ungroup(expression);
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
						simpleMembership(node, memberships.get(node), scopeIndex.scopes, scopeIndex.tempTables);
				}
				return left.length === 1 && (right.kind === 'list'
					? operands.get(right)?.length === 0 && right.items.length > 0 && right.items.every(independentValue)
					: independent(right));
			}
			case 'between': return !specialAccount && field(node.left) && independent(node.lower) && independent(node.upper);
			case 'like': return !specialAccount && field(node.left)?.type?.types?.includes('xs:string') &&
				independent(node.pattern) && (!node.escape || independent(node.escape));
			case 'reference-check': return !specialAccount && reference(field(node.left));
			case 'null-check': return !specialAccount && Boolean(field(node.left));
			default: return false;
		}
	}

	return eligible(fact.expression) && subqueries < 2 ? subqueries : undefined;
}

function joinAction(access, join, fact) {
	const path = access.joinPath;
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

function candidateFor(access, table, parameters, entry, scopeIndex) {
	const { condition, fact } = entry;
	const fieldParameter = ({ column }) => parameterForField(column, access.schema.objectKind, table, parameters);
	const kind = fieldParameter(fact.fields[0]);
	const parameter = parameters.get(kind);
	if (!parameter || fact.fields.some(binding => fieldParameter(binding) !== kind)) { return undefined; }

	const action = joinAction(access, condition.join, fact);
	if (!action || (parameter.argument && (!parameter.condition?.predicate ||
		(fact.key && parameter.condition.mandatoryKeys.includes(fact.key))))) { return undefined; }

	const subqueries = candidatePredicate(fact, entry, scopeIndex, kind !== 'condition');
	if (subqueries === undefined || (subqueries && access.parameters.some(item => filterParameters.has(item.kind) &&
		item.argument && (!item.condition?.predicate || item.condition.subqueryCount !== 0)))) { return undefined; }
	return { fact, condition, parameter, action, subqueries, sections: new Set([condition.join ? 'ПО' : 'ГДЕ']) };
}

function compareRanges(left, right) {
	return left.start.line - right.start.line || left.start.character - right.start.character;
}

function preserveDetail(access, table, parameters, scope, candidates, conditions) {
	if (!aggregateTables.has(table)) { return; }
	const projected = new Set();
	const outside = new Set();
	const joins = new Set();
	function addBindings(target, fields) {
		for (const binding of fields) {
			if (binding.sourceId === access.id && binding.column) { target.add(binding.column.name.toLowerCase()); }
		}
	}
	for (const item of scope.projection.items) {
		addBindings(projected, item.fields);
		if (item.expandedField?.sourceId === access.id && item.expandedField.column) {
			projected.add(item.expandedField.column.name.toLowerCase());
		}
	}
	addBindings(outside, scope.otherFieldUses);
	const potentiallyRemoved = new Set(candidates.filter(candidate => candidate.action === 'move').map(candidate => candidate.fact));
	for (const { join, facts } of conditions) {
		for (const fact of facts) {
			if (potentiallyRemoved.has(fact)) { continue; }
			addBindings(outside, fact.fields);
			if (join) { addBindings(joins, fact.fields); }
		}
	}
	const currentBalances = table === 'остатки' && parameters.has('period') && !parameters.get('period').argument;
	for (const candidate of candidates) {
		if (candidate.action === 'copy') { continue; }
		const fixed = new Set(candidate.fact.fixedFields.map(binding => binding.column?.name.toLowerCase()));
		if (candidate.fact.fields.some(({ column }) => {
			const name = column.name.toLowerCase();
			if (projected.has(name)) { return false; }
			if (currentBalances && candidate.condition.join && column.kind === 'dimension' && !joins.has(name)) { return true; }
			return !outside.has(name) && !fixed.has(name);
		})) { candidate.action = 'copy'; }
	}
}

function reconcileDuplicates(candidates, conditions) {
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
		for (const fact of condition.facts) {
			const candidate = fact.key && found.get(fact.key);
			if (candidate && candidate.fact !== fact) {
				candidate.action = 'copy';
				candidate.sections.add(condition.join ? 'ПО' : 'ГДЕ');
			}
		}
	}
	return unique;
}

function issuesFor(access, candidates, uri) {
	const table = access.source.name.segments.map(segment => segment.text).join('.');
	const alias = access.source.alias?.text;
	const label = `«${table}»${alias ? ` (псевдоним «${alias}»)` : ''}`;
	const english = table.toLowerCase() === access.schema.nameEn?.toLowerCase();
	const parameterName = ({ parameter }) => `«${(english && parameter.nameEn) || parameter.name}»`;
	const sections = ({ sections }) => ['ГДЕ', 'ПО'].filter(name => sections.has(name)).join(' и ');
	const fieldNames = ({ fact }) => [...new Set(fact.fields.map(binding => `«${binding.name.text}»`))];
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

function filterEntries(conditions, cancellation) {
	const bySource = new Map();
	for (const condition of conditions) {
		const operands = new Map(condition.operands.map(item => [item.expression, item.possibleSourceIds]));
		const memberships = new Map(condition.memberships.map(item => [item.expression, item]));
		for (const fact of condition.facts) {
			checkCancellation(cancellation);
			const sourceId = fact.fields[0]?.sourceId;
			if (sourceId === undefined || fact.fields.some(binding =>
				binding.kind !== 'direct' || binding.sourceId !== sourceId || !binding.column)) { continue; }
			const entries = bySource.get(sourceId);
			const entry = { condition, fact, operands, memberships };
			if (entries) { entries.push(entry); } else { bySource.set(sourceId, [entry]); }
		}
	}
	return bySource;
}

function checkPackage(queryPackage, uri, cancellation) {
	const scopes = new Map(queryPackage.scopes.map(scope => [scope.branch, scope]));
	const tempTables = new Set(queryPackage.tempTables.filter(state => state.columns.complete).map(state => state.id));
	const scopeIndex = { scopes, tempTables };
	const issues = [];
	for (const scope of queryPackage.scopes) {
		checkCancellation(cancellation);
		const conditions = scope.where ? [...scope.joins, scope.where] : scope.joins;
		if (!conditions.length) { continue; }
		const entries = filterEntries(conditions, cancellation);
		for (const access of scope.sources) {
			checkCancellation(cancellation);
			const schema = access.schema;
			if (schema?.kind !== 'virtual' || !access.parameters || !entries.has(access.id)) { continue; }
			const table = schema.name.split('.').at(-1).toLowerCase();
			if (!tables.get(schema.objectKind)?.has(table)) { continue; }
			const parameters = new Map(access.parameters.map(parameter => [parameter.kind, parameter]));
			if (parameters.get('top')?.argument) { continue; }
			const candidates = [];
			for (const entry of entries.get(access.id)) {
				checkCancellation(cancellation);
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

async function check(context) {
	const { cancellation } = context;
	checkCancellation(cancellation);
	const compatibilityError = 'Для virtual-table-filters требуется версия Code Style с анализом схем таблиц запросов (context.analyzeQuerySemantics({ metadata: true })).';
	if (typeof context.analyzeQuerySemantics !== 'function') { throw new Error(compatibilityError); }
	const result = await context.analyzeQuerySemantics({ metadata: true });
	checkCancellation(cancellation);
	if (result.status === 'skipped') { return { status: 'skipped' }; }
	if (result.metadataMode !== 'query-tables') { throw new Error(compatibilityError); }
	const issues = result.packages.flatMap(queryPackage => checkPackage(queryPackage, result.model.uri, cancellation));
	return issues.sort((a, b) => compareRanges(a.location.range, b.location.range));
}

module.exports = {
	apiVersion: 1,
	rule: {
		id: 'virtual-table-filters',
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
		check,
	},
};
