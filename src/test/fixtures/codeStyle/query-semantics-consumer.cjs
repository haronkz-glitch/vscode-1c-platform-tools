const assert = require('node:assert/strict');

module.exports = async function (context) {
	const result = await context.analyzeQuerySemantics();
	assert.strictEqual(await context.analyzeQuerySemantics(), result);
	assert.equal(result.status, 'ready');
	assert.equal(result.model.skippedPackages.length, 0);
	assert.equal(result.packages.length, 1);
	const pkg = result.packages[0];
	const [create, add, read] = pkg.package.instructions;
	const addScope = pkg.scopes.find(scope => scope.branch === add.first);
	const readScope = pkg.scopes.find(scope => scope.branch === read.first);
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
	assert.deepEqual(after.name.range, create.target.name.range);
	const lines = context.settings.options.expectedText.split('\n');
	const { start, end } = after.name.range;
	assert.equal(lines[start.line].slice(start.character, end.character), 'ВТ');
	const bindings = readScope.joins[0].fields;
	assert.deepEqual(bindings.map(binding => binding.kind), ['direct', 'direct']);
	assert.deepEqual(bindings.map(binding => binding.sourceId), [a.id, b.id]);
	if (context.settings.options.ambiguous) {
		assert.equal(readScope.where.fields[0].kind, 'unknown');
	}
	assert(Object.isFrozen(result.packages));
	assert(Object.isFrozen(after));
	return [];
};

module.exports.text = ambiguous => [
	'Процедура Тест()',
	'Запрос.Текст = "ВЫБРАТЬ ПЕРВЫЕ 999 Источник.Код КАК Код ПОМЕСТИТЬ ВТ ИЗ Справочник.Товары КАК Источник ИНДЕКСИРОВАТЬ ПО Код;',
	'|ВЫБРАТЬ ПЕРВЫЕ 1 ВТ.Код ДОБАВИТЬ ВТ ИЗ ВТ;',
	'|ВЫБРАТЬ А.Код, Б.Код ИЗ ВТ КАК А ВНУТРЕННЕЕ СОЕДИНЕНИЕ ВТ КАК Б ПО А.Код = Б.Код' +
		(ambiguous ? ' ГДЕ Код = &Код' : '') + '";',
	'КонецПроцедуры',
].join('\n');
