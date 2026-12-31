// @ts-check
'use strict';

/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 3,
	id: 'query-reuse-prepared-data',
	version: '1.0.0',
	minPlatformToolsVersion: '0.9.40-rev23',
	requires: ['sdbl.packages', 'sdbl.unwrapGroups', 'checkCancellation'],
	execution: 'worker',
	title: 'Повторная выборка данных в пакетных запросах',
	description: 'Предлагает вынести повторную выборку исходных данных с одинаковым отбором во временную таблицу.',
	area: 'queries',
	category: 'style',
	sourceKinds: ['bsl'],
	defaultSeverity: 'warning',
	defaultEnabled: true,
	showSuccessBadge: false,
	references: [{
		title: 'Стандарт 1С №777 «Использование временных таблиц в запросах»',
		url: 'https://its.1c.ru/db/content/v8std/src/300/200/i8100777.htm',
		points: ['1', '2.1', '2.2', '2.3'],
	}],
};

const documentation = 'В статическом пакете запросов проверяются самостоятельные выборки одной физической таблицы с доказанно одинаковым ограничивающим отбором ГДЕ. ' +
	'При двух и более чтениях (соглашение проекта, не обязательный порог стандарта) предлагается одна подготовленная выборка во временной таблице. ' +
	'Шапка документа и табличные части проверяются раздельно. Соединения, проекции и условия потребителей должны сохранить свой смысл. ' +
	'Имя временной таблицы выбирает разработчик; автоматического исправления нет. При ручной переработке проверьте состав полей, отбор, жизненный цикл и индексы результатов ВыполнитьПакет(). ' +
	'Правило улучшает организацию запроса, не оценивает план СУБД и не гарантирует ускорения.';
const changes = '1.0.0 — проверка повторной выборки исходных данных в одном пакете SDBL.';

/**
 * @typedef {import('../docs/code-style-authoring/code-style').RuleContext} Context
 * @typedef {import('../docs/code-style-authoring/code-style').QueryPackageRecord} Package
 * @typedef {import('../docs/code-style-authoring/code-style').QueryInstruction} Instruction
 * @typedef {Extract<Instruction, {kind:'select'}>} Select
 * @typedef {import('../docs/code-style-authoring/code-style').QuerySource} Source
 * @typedef {Extract<Source,{kind:'table'}>} Table
 * @typedef {import('../docs/code-style-authoring/code-style').QueryScope} Scope
 * @typedef {import('../docs/code-style-authoring/code-style').QuerySourceAccess} Access
 * @typedef {import('../docs/code-style-authoring/code-style').QueryExpression} Expression
 * @typedef {import('../docs/code-style-authoring/code-style').QueryConditionOperand} Operand
 * @typedef {import('../docs/code-style-authoring/code-style').QueryCondition} Condition
 * @typedef {import('../docs/code-style-authoring/code-style').RangeDto} Range
 * @typedef {import('../docs/code-style-authoring/code-style').RuleIssue} Issue
 * @typedef {{ instruction: Select, source: Table }} Candidate
 * @typedef {{ name: string, range: Range, count: number }} Group
 */

const comparisons = new Map([['=', '='], ['<', '>'], ['>', '<'], ['<=', '>='], ['>=', '<=']]);

/** @param {Range} a @param {Range} b */
function sameRange(a, b) {
	return a.start.line === b.start.line && a.start.character === b.start.character &&
		a.end.line === b.end.line && a.end.character === b.end.character;
}

/** @param {Instruction} instruction @param {Context['checkCancellation']} cancel @returns {Candidate|undefined} */
function candidateFor(instruction, cancel) {
	if (instruction.kind !== 'select' || instruction.unions.length || instruction.target?.kind === 'add') { return; }
	const branch = instruction.first;
	if (branch.sources.length !== 1 || !branch.where || branch.top ||
		[...instruction.additionalClauses, ...branch.additionalClauses].some(clause =>
			clause.kind === 'for-update' || clause.subqueries.length)) { return; }
	let source = branch.sources[0];
	const pending = [source];
	while (pending.length) {
		cancel();
		const next = /** @type {Source} */ (pending.pop());
		if (next.kind === 'subquery') { return; }
		if (next.kind === 'join') {
			if (next.joinKind !== 'left' && next.joinKind !== 'inner') { return; }
			pending.push(next.right, next.left);
		}
	}
	while (source.kind === 'join') { source = source.left; }
	// A single segment is a temporary table, not a proven physical origin.
	if (source.kind === 'table' && source.name.segments.length > 1) { return { instruction, source }; }
}

/** @param {Table} source */
function potentialKey(source) {
	// Object name and arity are sufficient for the cheap gate: do not reject known
	// RU/EN differences in the type prefix or a standard table-section name.
	const parts = source.name.segments;
	return JSON.stringify([parts.length, parts[1].text.toLowerCase()]);
}

/** @param {Package} pkg @param {Context['checkCancellation']} cancel */
function potentialCandidates(pkg, cancel) {
	/** @type {Map<string, Candidate[]>} */
	const groups = new Map();
	for (const instruction of pkg.instructions) {
		cancel();
		const candidate = candidateFor(instruction, cancel);
		if (!candidate) { continue; }
		const key = JSON.stringify([potentialKey(candidate.source), candidate.instruction.first.allowed]);
		const group = groups.get(key);
		if (group) { group.push(candidate); } else { groups.set(key, [candidate]); }
	}
	/** @type {Map<number, Candidate>} */
	const candidates = new Map();
	for (const group of groups.values()) {
		if (group.length < 2) { continue; }
		for (const candidate of group) {
			cancel();
			candidates.set(candidate.instruction.instructionIndex, candidate);
		}
	}
	return candidates;
}

/** @param {Access} access */
function physicalKey(access) {
	const schema = access.schema;
	if (!schema?.complete || schema.kind === 'virtual' || access.tempTableStateId !== undefined ||
		access.source.kind !== 'table') { return undefined; }
	return JSON.stringify([schema.name.toLowerCase(), schema.kind]);
}

/** @param {Expression} node */
function independentKey(node) {
	if (node.kind === 'parameter') { return JSON.stringify(['parameter', node.name.text.toLowerCase()]); }
	if (node.kind !== 'literal') { return undefined; }
	switch (node.literalKind) {
		case 'string': case 'boolean': return JSON.stringify([node.literalKind, node.value]);
		case 'number': case 'date': case 'null': case 'undefined': return JSON.stringify([node.literalKind, node.lexeme]);
		case 'datetime': return JSON.stringify([node.literalKind, node.parts.map(part => part.lexeme)]);
		default: return undefined;
	}
}

/** @param {Operand | undefined} field @param {Operand | undefined} value
 * @param {number} sourceId @param {string} operator @param {Context['sdbl']['unwrapGroups']} unwrap */
function comparisonKey(field, value, sourceId, operator, unwrap) {
	if (field?.possibleSourceIds?.length !== 1 || field.possibleSourceIds[0] !== sourceId ||
		field.field?.kind !== 'direct' || field.field.sourceId !== sourceId || !field.field.column ||
		value?.possibleSourceIds?.length !== 0 || 'items' in value.expression || value.expression.kind === 'subquery') { return; }
	const key = independentKey(unwrap(value.expression));
	if (key !== undefined) { return JSON.stringify([field.field.column.name.toLowerCase(), operator, key]); }
}

/** @param {Expression} node @param {Map<Operand['expression'], Operand>} operands @param {number} sourceId
 * @param {Context} context @returns {boolean} */
function otherSourceOnly(node, operands, sourceId, context) {
	context.checkCancellation();
	node = context.sdbl.unwrapGroups(node);
	// Positive proof is required for each logical term, even beneath OR/NOT.
	if (node.kind === 'binary' && (node.operator === 'and' || node.operator === 'or')) {
		return otherSourceOnly(node.left, operands, sourceId, context) && otherSourceOnly(node.right, operands, sourceId, context);
	}
	if (node.kind === 'unary' && node.operator === 'not') { return otherSourceOnly(node.argument, operands, sourceId, context); }
	/** @type {readonly Operand['expression'][]} */
	let parts;
	switch (node.kind) {
		case 'binary': parts = [node.left, node.right]; break;
		case 'membership': parts = [node.left, node.right]; break;
		case 'between': parts = [node.left, node.lower, node.upper]; break;
		case 'like': parts = node.escape ? [node.left, node.pattern, node.escape] : [node.left, node.pattern]; break;
		case 'null-check': case 'reference-check': parts = [node.left]; break;
		default: return false;
	}
	let other = false;
	for (const part of parts) {
		const ids = operands.get(part)?.possibleSourceIds;
		if (!ids || ids.includes(sourceId)) { return false; }
		if (ids.length) { other = true; }
	}
	return other;
}

/** @param {Condition} where @param {number} sourceId @param {Context} context
 * @param {() => void} incomplete */
function sourceFilter(where, sourceId, context, incomplete) {
	const { checkCancellation: cancel, sdbl: { unwrapGroups: unwrap } } = context;
	if (where.subqueryCount === undefined || !where.facts || where.facts.length !== where.required.length) {
		incomplete(); return;
	}
	if (where.subqueryCount) { return; }
	const operands = new Map(where.operands.map(operand => [operand.expression, operand]));
	const keys = new Set();
	for (const term of where.required) {
		cancel();
		const node = unwrap(term);
		if (node.kind === 'binary' && comparisons.has(node.operator)) {
			const left = operands.get(node.left), right = operands.get(node.right);
			if (!left || !right) { incomplete(); return; }
			const key = comparisonKey(left, right, sourceId, node.operator, unwrap) ??
				comparisonKey(right, left, sourceId, /** @type {string} */ (comparisons.get(node.operator)), unwrap);
			if (key !== undefined) { keys.add(key); continue; }
		}
		if (!otherSourceOnly(term, operands, sourceId, context)) { return; }
	}
	if (keys.size) { return [...keys].sort(); }
}

/** @param {Candidate} candidate @param {Scope} scope @param {Context} context @param {() => void} incomplete */
function confirmedGroup(candidate, scope, context, incomplete) {
	const matches = scope.sources.filter(access => access.source === candidate.source);
	if (matches.length !== 1 || !scope.where) { incomplete(); return; }
	const [root] = matches;
	if (root.tempTableStateId !== undefined || root.schema?.kind === 'virtual') { return; }
	const table = physicalKey(root);
	if (!table || !root.joinPath) { incomplete(); return; }
	if (root.implicit || root.joinPath.some(step => step.nullable) || scope.memberships.length) { return; }
	for (const access of scope.sources) {
		context.checkCancellation();
		if (root === access || access.source.kind !== 'table' || access.tempTableStateId !== undefined) { continue; }
		const other = physicalKey(access);
		if (other === table) { return; }
		if (!other && potentialKeyIfPhysical(access.source) === potentialKey(candidate.source)) {
			incomplete(); return;
		}
	}
	const filter = sourceFilter(scope.where, root.id, context, incomplete);
	if (filter) { return JSON.stringify([table, candidate.instruction.first.allowed, filter]); }
}

/** @param {Table} source */
function potentialKeyIfPhysical(source) {
	return source.name.segments.length > 1 ? potentialKey(source) : undefined;
}

/** @param {Package} pkg @param {Map<number, Candidate>} candidates @param {string} uri
 * @param {Context} context @param {() => void} incomplete @returns {Issue[]} */
function checkPackage(pkg, candidates, uri, context, incomplete) {
	if (!pkg.semantics) { incomplete(); return []; }
	const scopes = new Map(pkg.semantics.scopes.map(scope => [scope.branch, scope]));
	/** @type {Map<string, Group>} */
	const groups = new Map();
	let matched = 0;
	for (const instruction of pkg.instructions) {
		context.checkCancellation();
		const previous = candidates.get(instruction.instructionIndex);
		if (!previous) { continue; }
		const candidate = candidateFor(instruction, context.checkCancellation);
		if (!candidate || !sameRange(instruction.range, previous.instruction.range) ||
			!sameRange(candidate.source.range, previous.source.range)) { incomplete(); continue; }
		matched++;
		const scope = scopes.get(candidate.instruction.first);
		if (!scope) { incomplete(); continue; }
		const key = confirmedGroup(candidate, scope, context, incomplete);
		if (key === undefined) { continue; }
		const group = groups.get(key);
		const { name } = candidate.source;
		if (group) {
			group.count++;
			if (group.count === 2) {
				group.range = name.range;
				group.name = name.segments.map(segment => segment.text).join('.');
			}
		} else {
			groups.set(key, { name: name.segments.map(segment => segment.text).join('.'), range: name.range, count: 1 });
		}
	}
	if (matched !== candidates.size) { incomplete(); }
	const issues = [];
	for (const group of groups.values()) {
		context.checkCancellation();
		if (group.count < 2) { continue; }
		issues.push({
			message: 'Таблица «' + group.name + '» читается повторно с одинаковым исходным отбором. Количество чтений: ' + group.count + '. ' +
				'Вынесите общую выборку во временную таблицу или переиспользуйте существующую подходящую.',
			location: { uri, range: group.range },
		});
	}
	return issues;
}

/** @param {Context} context @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>} */
async function check(context) {
	const cancel = context.checkCancellation;
	cancel();
	const syntax = await context.sdbl.packages();
	cancel();
	if (syntax.status === 'skipped') { return { status: 'skipped' }; }
	let partial = syntax.skippedPackages.length > 0;
	const incomplete = () => { partial = true; };
	/** @type {Issue[]} */
	const issues = [];
	const candidates = new Map();
	for (const pkg of syntax.packages) {
		cancel();
		const entries = potentialCandidates(pkg, cancel);
		if (entries.size) { candidates.set(pkg.packageIndex, { range: pkg.range, entries }); }
	}
	if (candidates.size) {
		const semantic = await context.sdbl.packages({ include: { semantics: { facts: ['conditions'] } } });
		cancel();
		if (semantic.status === 'skipped') { return { status: 'skipped' }; }
		if (semantic.uri !== syntax.uri || semantic.sourceVersion !== syntax.sourceVersion) { incomplete(); }
		else {
			partial ||= semantic.skippedPackages.length > 0;
			let matched = 0;
			for (const pkg of semantic.packages) {
				cancel();
				const candidate = candidates.get(pkg.packageIndex);
				if (!candidate) { continue; }
				if (!sameRange(pkg.range, candidate.range)) { incomplete(); continue; }
				matched++;
				issues.push(...checkPackage(pkg, candidate.entries, semantic.uri, context, incomplete));
			}
			if (matched !== candidates.size) { incomplete(); }
		}
	}
	issues.sort((a, b) => {
		cancel();
		return a.location.range.start.line - b.location.range.start.line ||
			a.location.range.start.character - b.location.range.start.character;
	});
	return partial ? { issues, unchecked: [{ code: 'query-reuse-incomplete',
		reason: 'Часть пакетов не разобрана или отсутствуют подтверждённые сведения об исходной выборке.' }] } : issues;
}

module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition} */ (
	{ ...manifest, documentation, changes, check }
);
