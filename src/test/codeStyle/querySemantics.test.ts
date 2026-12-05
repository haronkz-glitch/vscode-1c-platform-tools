import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { analyzeQueries } from '../../features/codeStyle/analysis/sdbl/analyzeQueries';
import { analyzeQuerySemantics } from '../../features/codeStyle/analysis/sdbl/analyzeQuerySemantics';
import type { QueryFieldBinding } from '../../features/codeStyle/analysis/sdbl/sourceResolutionTypes';

const token = { isCancellationRequested: false };
function resolved(binding: QueryFieldBinding) {
	assert.notEqual(binding.kind, 'unknown');
	if (binding.kind === 'unknown') { throw new Error('Ожидалось разрешённое поле'); }
	return binding;
}
async function analyze(query: string) {
	const text = 'Процедура Тест()\nЗапрос.Текст = "' + query + '";\nКонецПроцедуры';
	const syntax = await analyzeQueries(analyzeBsl({ uri: 'file:///query.bsl', version: '1', text }, token), token);
	assert.equal(syntax.status, 'ready');
	assert.deepEqual(syntax.model.skippedPackages, [], query);
	const result = await analyzeQuerySemantics(syntax, token);
	assert.equal(result.status, 'ready');
	assert.equal(result.packages.length, 1, query);
	return result.packages[0];
}

suite('Code Style: семантика запросов', () => {
	test('Пропуск синтаксического анализа сохраняет причину', async () => {
		const syntax = await analyzeQueries(analyzeBsl({ uri: 'file:///query.bsl', version: '1', text: 'Процедура Тест()' }, token), token);
		assert.equal(syntax.status, 'skipped');
		assert.deepEqual(await analyzeQuerySemantics(syntax, token), syntax);
	});

	test('Отмена цели между инструкциями прерывает семантический проход', async () => {
		const text = 'Процедура Тест()\nА = "ВЫБРАТЬ 1 КАК Код ПОМЕСТИТЬ ВТ; ВЫБРАТЬ ВТ.Код ИЗ ВТ";\nКонецПроцедуры';
		const syntax = await analyzeQueries(analyzeBsl({ uri: 'file:///query.bsl', version: '1', text }, token), token);
		let cancelled = false;
		const pending = analyzeQuerySemantics(syntax, { get isCancellationRequested() { return cancelled; } });
		setImmediate(() => { cancelled = true; });
		await assert.rejects(pending, { code: 'cancelled' });
	});

	test('Доказуемые границы и контрпримеры', async () => {
		const cases: readonly [string, number | null][] = [
			['ВЫБРАТЬ ПЕРВЫЕ 10 Т.Код ПОМЕСТИТЬ ВТ ИЗ Источник КАК Т', 10],
			['ВЫБРАТЬ 1 КАК Код ПОМЕСТИТЬ ВТ', 1],
			['SELECT 1 AS Code INTO Temp WHERE Catalog.Items.Code <> 0', null],
			['ВЫБРАТЬ Т.Код ПОМЕСТИТЬ ВТ ИЗ Справочник.Товары КАК Т ГДЕ Т.Ссылка = &Ссылка', 1],
			['ВЫБРАТЬ Т.Код ПОМЕСТИТЬ ВТ ИЗ Справочник.Товары КАК Т ГДЕ &Ссылка = Т.Ссылка', 1],
			['ВЫБРАТЬ Т.Код ПОМЕСТИТЬ ВТ ИЗ Справочник.Товары.Цены КАК Т ГДЕ Т.Ссылка = &Ссылка', null],
			['ВЫБРАТЬ Т.Код ПОМЕСТИТЬ ВТ ИЗ Справочник.Товары КАК Т ГДЕ Т.Ссылка = &Ссылка ИЛИ Т.Код = &Код', null],
			['ВЫБРАТЬ КОЛИЧЕСТВО(*) КАК Количество ПОМЕСТИТЬ ВТ ИЗ Источник КАК Т', 1],
			['ВЫБРАТЬ Т.Код, КОЛИЧЕСТВО(*) КАК Количество ПОМЕСТИТЬ ВТ ИЗ Источник КАК Т', null],
			['ВЫБРАТЬ Т.Код, Т.Имя ПОМЕСТИТЬ ВТ ИЗ Источник КАК Т ГДЕ Т.Код = &Код И Т.Имя = &Имя СГРУППИРОВАТЬ ПО Т.Код, Т.Имя', 1],
			['ВЫБРАТЬ Т.Код, Т.Имя ПОМЕСТИТЬ ВТ ИЗ Источник КАК Т ГДЕ Т.Код = &Код СГРУППИРОВАТЬ ПО Т.Код, Т.Имя', null],
			['ВЫБРАТЬ ПЕРВЫЕ 2 Т.Код ПОМЕСТИТЬ ВТ ИЗ Источник КАК Т ОБЪЕДИНИТЬ ВСЕ ВЫБРАТЬ ПЕРВЫЕ 3 Т.Код ИЗ Источник КАК Т', 5],
			['ВЫБРАТЬ ПЕРВЫЕ 2 Т.Код ПОМЕСТИТЬ ВТ ИЗ Источник КАК Т ОБЪЕДИНИТЬ ВСЕ ВЫБРАТЬ Т.Код ИЗ Источник КАК Т', null],
			['ВЫБРАТЬ ПЕРВЫЕ 9007199254740991 Т.Код ПОМЕСТИТЬ ВТ ИЗ Источник КАК Т ОБЪЕДИНИТЬ ВСЕ ВЫБРАТЬ ПЕРВЫЕ 1 Т.Код ИЗ Источник КАК Т', null],
		];
		for (const [query, expected] of cases) {
			const pkg = await analyze(query);
			assert.equal(pkg.tempTables[0].rowUpperBound, expected, query);
		}
	});

	test('Граница ВТ наследуется только для неразмножающей выборки', async () => {
		const pkg = await analyze('ВЫБРАТЬ ПЕРВЫЕ 7 Т.Код ПОМЕСТИТЬ ВТ ИЗ Источник КАК Т; ' +
			'ВЫБРАТЬ ВТ.Код ПОМЕСТИТЬ ВТ2 ИЗ ВТ; ' +
			'ВЫБРАТЬ А.Код ПОМЕСТИТЬ ВТ3 ИЗ ВТ КАК А ВНУТРЕННЕЕ СОЕДИНЕНИЕ ВТ КАК Б ПО А.Код = Б.Код');
		assert.deepEqual(pkg.tempTables.map(state => state.rowUpperBound), [7, 7, null]);
	});

	test('Уничтожение и создание начинают новую жизнь таблицы', async () => {
		const pkg = await analyze('ВЫБРАТЬ 1 КАК Старое ПОМЕСТИТЬ ВТ; УНИЧТОЖИТЬ ВТ; ' +
			'ВЫБРАТЬ 2 КАК Новое ПОМЕСТИТЬ ВТ; ВЫБРАТЬ ВТ.Новое ИЗ ВТ');
		assert.equal(pkg.tempTables.length, 2);
		const [oldState, newState] = pkg.tempTables;
		assert.notEqual(oldState.id, newState.id);
		assert.notEqual(oldState.createInstructionIndex, newState.createInstructionIndex);
		assert.deepEqual(oldState.columns.names.map(name => name.text), ['Старое']);
		assert.deepEqual(newState.columns.names.map(name => name.text), ['Новое']);
		assert.notDeepEqual(oldState.name.range, newState.name.range);
		const last = pkg.package.instructions[3];
		assert.equal(last.kind, 'select');
		assert.equal(pkg.scopes.find(scope => scope.branch === last.first)?.sources[0].tempTableStateId, newState.id);
	});

	test('Повторное помещение делает имя неопределённым до уничтожения', async () => {
		const pkg = await analyze('ВЫБРАТЬ 1 КАК Код ПОМЕСТИТЬ ВТ; ВЫБРАТЬ 2 КАК Код ПОМЕСТИТЬ вт; ' +
			'ВЫБРАТЬ 3 КАК Код ДОБАВИТЬ ВТ; ВЫБРАТЬ ВТ.Код ИЗ вт; УНИЧТОЖИТЬ ВТ; ' +
			'ВЫБРАТЬ 4 КАК Код ПОМЕСТИТЬ вт; ВЫБРАТЬ ВТ.Код ИЗ ВТ');
		assert.equal(pkg.tempTables.length, 2);
		const before = pkg.package.instructions[3], after = pkg.package.instructions[6];
		assert.equal(before.kind, 'select');
		assert.equal(after.kind, 'select');
		assert.equal(pkg.scopes.find(scope => scope.branch === before.first)?.sources[0].tempTableStateId, undefined);
		assert.equal(pkg.scopes.find(scope => scope.branch === after.first)?.sources[0].tempTableStateId, pkg.tempTables[1].id);
	});

	test('Порядок составного В и локальное перекрытие псевдонима', async () => {
		const pkg = await analyze('ВЫБРАТЬ Внешний.Код ИЗ Источник КАК Внешний ' +
			'ГДЕ (Внешний.Код, Внешний.Имя) В (ВЫБРАТЬ Внешний.Имя, Внешний.Код ИЗ Другой КАК Внешний)');
		const outer = pkg.scopes.find(scope => scope.where?.memberships.length);
		assert.ok(outer?.where);
		const membership = outer.where.memberships[0];
		const pairs = membership.branches[0].pairs;
		assert.ok(pairs);
		assert.equal(pairs.length, 2);
		assert.deepEqual(pairs.map(pair => resolved(pair.left.fields[0]).name.text), ['Код', 'Имя']);
		assert.deepEqual(pairs.map(pair => resolved(pair.right.fields[0]).name.text), ['Имя', 'Код']);
		assert.notEqual(resolved(pairs[0].left.fields[0]).sourceId, resolved(pairs[0].right.fields[0]).sourceId);
	});

	test('Разыменование и видимость источников в подзапросе условия соединения', async () => {
		const simple = await analyze('SELECT Ref.Phone FROM Document.Request.Items');
		assert.equal(simple.scopes[0].fields[0].kind, 'dereference');
		const pkg = await analyze('SELECT Z.X FROM A JOIN B ON A.X IN ' +
			'(SELECT C.X FROM C WHERE B.X = C.X AND Z.X = C.X), Z');
		const inner = pkg.scopes.find(scope => scope.where?.fields.some(binding => binding.field.segments[0].text === 'B'));
		assert.ok(inner?.where);
		const bindings = inner.where.fields;
		const outer = pkg.scopes.find(scope => scope.branch === (pkg.package.instructions[0].kind === 'select'
			? pkg.package.instructions[0].first : undefined));
		assert.ok(outer);
		const b = outer.sources.find(source => source.source.kind === 'table' && source.source.name.segments[0].text === 'B');
		assert.ok(b);
		assert.equal(resolved(bindings[0]).sourceId, b.id);
		assert.equal(bindings[2].kind, 'unknown');
		assert.equal(resolved(bindings[1]).sourceId, inner.sources[0].id);
		assert.equal(resolved(bindings[3]).sourceId, inner.sources[0].id);
	});

	test('Имена колонок объединения принадлежат первой ветви, индекс — всей инструкции', async () => {
		const pkg = await analyze('ВЫБРАТЬ 1 КАК Первая ПОМЕСТИТЬ ВТ ОБЪЕДИНИТЬ ВСЕ ВЫБРАТЬ 2 КАК Вторая ИНДЕКСИРОВАТЬ ПО Первая');
		assert.deepEqual(pkg.tempTables[0].columns.names.map(name => name.text), ['Первая']);
		assert.equal(pkg.tempTables[0].indexes.length, 1);
	});
});
