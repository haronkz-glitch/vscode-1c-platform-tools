const assert = require('node:assert/strict');
const ambiguousFieldRule = require('../../../../user-rules/query-ambiguous-field.js');
let assignment;

module.exports = async function (context) {
	if (context.settings.options.plainOnly) {
		const plain = await context.sdbl.packages({ include: { semantics: { facts: [] } } });
		assert.equal(plain.status, 'ready');
		assert.equal(plain.metadataMode, undefined);
		assert.equal(plain.nameResolutionVersion, undefined);
		return [];
	}
	if (context.settings.options.metadata) { return enhanced(context); }
	const result = await context.sdbl.packages({ include: { semantics: { facts: [] } } });
	assert.strictEqual(await context.sdbl.packages({ include: { semantics: { facts: [] } } }), result);
	assert.equal(result.status, 'ready');
	assert.equal(result.skippedPackages.length, 0);
	assert.equal(result.packages.length, 1);
	const pkg = result.packages[0].semantics;
	const syntax = await context.sdbl.packages({ include: { summary: true } });
	assert.equal(Object.hasOwn(result, 'model'), false);
	assert.equal(Object.hasOwn(pkg, 'package'), false);
	const [, addScope, readScope] = pkg.scopes;
	assert.ok(addScope && readScope);
	const before = pkg.tempTables.find(state => state.id === addScope.sources[0].tempTableStateId);
	const [a, b] = readScope.sources;
	const after = pkg.tempTables.find(state => state.id === a.tempTableStateId);
	assert.ok(before && after);
	assert.equal(before.rowUpperBound, 999);
	assert.equal(after.rowUpperBound, 1000);
	assert.equal(after.id, b.tempTableStateId);
	assert.notEqual(a.id, b.id);
	assert.equal(before.createInstructionIndex, after.createInstructionIndex);
	assert.deepEqual(after.columns.names.map(name => name.text), ['Код']);
	assert.equal(after.indexes.length, 1);
	assert.equal(after.indexes[0].fields[0].segments[0].text, 'Код');
	assert.deepEqual(after.name.range, syntax.packages[0].summary.tempTableNames[0].range);
	const lines = context.settings.options.expectedText.split('\n');
	const { start, end } = after.name.range;
	assert.equal(lines[start.line].slice(start.character, end.character), 'ВТ');
	const bindings = readScope.joins[0].fields;
	assert.deepEqual(bindings.map(binding => binding.kind), ['direct', 'direct']);
	assert.deepEqual(bindings.map(binding => binding.sourceId), [a.id, b.id]);
	const join = readScope.joins[0];
	const where = readScope.where;
	for (const [condition, expression, expected] of [
		[join, join.expression.right, [b.id]],
		[where, where.required[0].right, []],
		[where, where.required[1].right, null],
	]) {
		const operand = condition.operands.find(item => item.expression === expression);
		assert.ok(operand);
		assert.deepEqual(operand.possibleSourceIds, expected);
		assert(Object.isFrozen(condition.operands));
		assert(Object.isFrozen(operand));
		if (expected !== null) { assert(Object.isFrozen(operand.possibleSourceIds)); }
	}
	if (context.settings.options.ambiguous) {
		const ambiguous = where.required[2].left;
		assert.equal(where.fields.find(binding => binding.field === ambiguous)?.kind, 'unknown');
		const operand = where.operands.find(item => item.expression === ambiguous);
		assert.ok(operand?.possibleSourceIds);
		assert.deepEqual(new Set(operand.possibleSourceIds), new Set([a.id, b.id]));
	}
	assert(Object.isFrozen(result.packages));
	assert(Object.isFrozen(after));
	return [];
};

async function enhanced(context) {
	const plain = () => context.sdbl.packages({ include: { semantics: { facts: [] } } });
	const metadata = () => context.sdbl.packages({ include: { semantics: { metadata: true } } });
	const metadataFirst = context.settings.options.metadataFirst;
	const initial = metadataFirst ? await metadata() : undefined;
	const syntax = await context.sdbl.packages({ include: { summary: true } });
	const first = initial ?? await plain();
	const legacy = await plain();
	const result = await metadata();
	assert.strictEqual(first, metadataFirst ? result : legacy);
	assert.equal(legacy.status, 'ready');
	assert.equal(legacy.metadataMode, undefined);
	assert.strictEqual(await plain(), legacy);
	assert.equal(result.status, 'ready');
	assert.equal(result.metadataMode, 'query-tables');
	assert.equal(result.nameResolutionVersion, 1);
	assert.strictEqual(await metadata(), result);
	assert.strictEqual(result.packages[0].range, syntax.packages[0].range);
	assert.strictEqual(legacy.packages[0].range, syntax.packages[0].range);
	assert.strictEqual(legacy.packages[0].semantics.scopes[0].branch, result.packages[0].semantics.scopes[0].branch);
	assert.notStrictEqual(legacy.packages, result.packages);
	assert.equal(syntax.skippedPackages.length, 0);
	assert.equal(result.packages.length, 1);
	const pkg = result.packages[0].semantics;
	const { phase } = context.settings.options;
	if (phase === 'first') {
		assignment = { syntax, result };
	} else if (phase === 'neighbor') {
		assert.strictEqual(syntax, assignment.syntax);
		assert.strictEqual(result, assignment.result);
	} else if (phase === 'next') {
		assert.notStrictEqual(syntax, assignment.syntax);
		assert.notStrictEqual(result, assignment.result);
		assert.equal(result.uri, context.target.uri);
		assignment = undefined;
		return [];
	}
	const [scope] = pkg.scopes;
	const [left, right] = scope.sources;
	assert.notEqual(left.id, right.id);
	assert.strictEqual(left.schema, right.schema);
	assert.equal(left.schema.objectKind, 'accumulationRegister');
	assert.equal(right.schema.complete, true);
	assert.deepEqual(right.parameters.map(({ name, position, argument }) => [name, position, argument?.kind]),
		[['Период', 0, undefined], ['Условие', 1, 'binary']]);
	assert.strictEqual(right.parameters[1].argument, right.source.arguments[1]);
	const [join] = scope.joins;
	assert.strictEqual(right.joinPath[0].join, join.join);
	assert.equal(right.joinPath[0].nullable, true);
	assert.deepEqual(join.leftSourceIds, [left.id]);
	assert.deepEqual(join.rightSourceIds, [right.id]);
	const [equality, alternatives] = scope.where.facts;
	assert.strictEqual(equality.expression, scope.where.required[0]);
	assert.strictEqual(alternatives.expression, scope.where.required[1]);
	assert.equal(alternatives.expression.operator, 'or');
	assert.equal(equality.fields[0].column.name, 'Склад');
	assert.equal(equality.fields[0].sourceId, right.id);
	assert.deepEqual(equality.nullRejectingSourceIds, [right.id]);
	assert.deepEqual(alternatives.nullRejectingSourceIds, [right.id]);
	assert.ok(right.parameters[1].condition.mandatoryKeys.includes(equality.key));
	const [problem] = pkg.nameProblems;
	assert.equal(pkg.nameProblems.length, 1);
	assert.equal(problem.kind, 'ambiguous');
	assert.equal(problem.reason, 'multiple-field-sources');
	assert.equal(problem.section, 'select');
	assert.equal(problem.displayName, 'Склад');
	assert.deepEqual(problem.candidates.map(({ sourceId }) => sourceId), [left.id, right.id]);
	assert.deepEqual(problem.range, scope.branch.fields[2].expression.range);
	assert.strictEqual(scope.fields.find(binding => binding.field === scope.branch.fields[2].expression).kind, 'unknown');
	for (const part of [result, scope, right.schema.fields, right.parameters, scope.where.facts, alternatives.nullRejectingSourceIds,
		pkg.nameProblems, problem, problem.candidates]) {
		assert.ok(Object.isFrozen(part));
	}
	return ambiguousFieldRule.check(context);
}

module.exports.metadataText = [
	'Процедура Тест()',
	'Запрос.Текст = "ВЫБРАТЬ А.Склад, Б.Склад, Склад ИЗ РегистрНакопления.Товары.Остатки() КАК А',
	'|ЛЕВОЕ СОЕДИНЕНИЕ РегистрНакопления.Товары.Остатки(, &Склад = Склад) КАК Б ПО А.Номенклатура = Б.Номенклатура',
	'|ГДЕ Б.Склад = &СКЛАД И (Б.Склад = &А ИЛИ Б.Склад = &Б)";',
	'КонецПроцедуры',
].join('\n');

module.exports.expectedRange = { start: { line: 1, character: 42 }, end: { line: 1, character: 47 } };

module.exports.text = ambiguous => [
	'Процедура Тест()',
	'Запрос.Текст = "ВЫБРАТЬ ПЕРВЫЕ 999 Источник.Код КАК Код ПОМЕСТИТЬ ВТ ИЗ Справочник.Товары КАК Источник ИНДЕКСИРОВАТЬ ПО Код;',
	'|ВЫБРАТЬ ПЕРВЫЕ 1 ВТ.Код ДОБАВИТЬ ВТ ИЗ ВТ;',
	'|ВЫБРАТЬ А.Код, Б.Код ИЗ ВТ КАК А ВНУТРЕННЕЕ СОЕДИНЕНИЕ ВТ КАК Б ПО А.Код = Б.Код' +
		' ГДЕ А.Код = &Код И А.Код = Скрытый.Код' + (ambiguous ? ' И Код = &Код' : '') + '";',
	'КонецПроцедуры',
].join('\n');
