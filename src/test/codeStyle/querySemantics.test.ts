import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { analyzeQueries } from '../../features/codeStyle/analysis/sdbl/analyzeQueries';
import { analyzeQuerySemantics } from '../../features/codeStyle/analysis/sdbl/analyzeQuerySemantics';
import type { QueryCondition, QueryFieldBinding } from '../../features/codeStyle/analysis/sdbl/sourceResolutionTypes';

const token = { isCancellationRequested: false };
function resolved(binding: QueryFieldBinding) {
	assert.notEqual(binding.kind, 'unknown');
	if (binding.kind === 'unknown') { throw new Error('Ожидалось разрешённое поле'); }
	return binding;
}
async function analyze(query: string) {
	const text = 'Процедура Тест()\nЗапрос.Текст = "' + query.replaceAll('"', '""') + '";\nКонецПроцедуры';
	const syntax = await analyzeQueries(analyzeBsl({ uri: 'file:///query.bsl', version: '1', text }, token), token);
	assert.equal(syntax.status, 'ready');
	assert.deepEqual(syntax.model.skippedPackages, [], query);
	const result = await analyzeQuerySemantics(syntax, token);
	assert.equal(result.status, 'ready');
	assert.equal(result.packages.length, 1, query);
	return result.packages[0];
}

function operand(condition: QueryCondition, expression: QueryCondition['operands'][number]['expression']) {
	const entry = condition.operands.find(item => item.expression === expression);
	assert.ok(entry, `Ожидался операнд ${expression.kind} из дерева условия`);
	return entry;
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

	test('Одинаковые фиксированные значения в ИЛИ и независимый ЕСТЬNULL ограничивают число строк', async () => {
		const cases: readonly [string, number | null][] = [
			['Справочник.Товары КАК Т ГДЕ ((&Ссылка = Т.Ссылка И Т.Код > 0) ИЛИ ((Т.Ссылка = (&Ссылка) И Т.Код < 5) ИЛИ (Т.Ссылка = &Ссылка И Т.Код = 10)))', 1],
			['Справочник.Товары КАК Т ГДЕ Т.Ссылка = &А ИЛИ Т.Ссылка = &Б', null],
			['Источник КАК Т ГДЕ Т.Код = "A""B" ИЛИ "A""B" = Т.Код СГРУППИРОВАТЬ ПО Т.Код', 1],
			['Источник КАК Т ГДЕ Т.Код = "abc" ИЛИ Т.Код = "ABC" СГРУППИРОВАТЬ ПО Т.Код', null],
			['Источник КАК Т ГДЕ Т.Код = "42" ИЛИ Т.Код = 42 СГРУППИРОВАТЬ ПО Т.Код', null],
			['Источник КАК Т ГДЕ Т.Код = &Код ИЛИ Т.Имя = &Имя СГРУППИРОВАТЬ ПО Т.Код', null],
			['Источник КАК Т ГДЕ Т.Код = &Код + (2 * 3) СГРУППИРОВАТЬ ПО Т.Код', 1],
			['Источник КАК Т ГДЕ ЕСТЬNULL(&Код, &Резерв) = Т.Код СГРУППИРОВАТЬ ПО Т.Код', 1],
			['Источник КАК Т ГДЕ Т.Код = ЕСТЬNULL(&Код, Т.Резерв) СГРУППИРОВАТЬ ПО Т.Код', null],
			['Источник КАК Т ГДЕ Т.Код = ЕСТЬNULL(&Код, &Резерв) СГРУППИРОВАТЬ ПО Т.Код, Т.Имя', null],
		];
		for (const [clause, expected] of cases) {
			const pkg = await analyze(`ВЫБРАТЬ Т.Код ПОМЕСТИТЬ ВТ ИЗ ${clause}`);
			assert.equal(pkg.tempTables[0].rowUpperBound, expected, clause);
		}
		const pkg = await analyze('SELECT T.Code INTO Temp FROM Document.Items AS T WHERE T.Ref = ISNULL(&Ref, &Fallback)');
		assert.equal(pkg.tempTables[0].rowUpperBound, 1);
	});

	test('Операнд сохраняет исходный узел, точные зависимости и неизменяемые записи', async () => {
		const pkg = await analyze('SELECT S.Code INTO Temp FROM Source AS S; SELECT A.Code FROM Temp AS A ' +
			'JOIN Temp AS B ON A.Code = B.Code WHERE A.Code = (B.Code + B.Code + &Delta) AND A.Code = &Code');
		const [, scope] = pkg.scopes;
		const [a, b] = scope.sources;
		assert.notEqual(a.id, b.id);
		assert.equal(a.tempTableStateId, b.tempTableStateId);
		const [join] = scope.joins;
		assert.equal(join.expression.kind, 'binary');
		assert.deepEqual(join.required, [join.expression]);
		assert.deepEqual(operand(join, join.expression.left).possibleSourceIds, [a.id]);
		assert.deepEqual(operand(join, join.expression.right).possibleSourceIds, [b.id]);
		const { where } = scope;
		assert.ok(where);
		assert.equal(where.expression.kind, 'binary');
		const { left, right } = where.expression;
		assert.equal(left.kind, 'binary');
		assert.equal(right.kind, 'binary');
		assert.equal(left.right.kind, 'group');
		assert.deepEqual(where.required, [left, right]);
		const grouped = operand(where, left.right);
		const parameter = operand(where, right.right);
		assert.deepEqual(grouped.possibleSourceIds, [b.id]);
		assert.deepEqual(parameter.possibleSourceIds, []);
		assert.ok(Object.isFrozen(where.operands));
		assert.ok(Object.isFrozen(grouped));
		assert.ok(Object.isFrozen(grouped.possibleSourceIds));
		assert.ok(Object.isFrozen(parameter.possibleSourceIds));
	});

	for (const [description, projection, tempCandidate] of [
		['полная схема исключает ВТ без искомой колонки', 'S.Code', false],
		['полная схема включает ВТ с искомой колонкой', 'S.Code, S.Other', true],
		['неполная схема оставляет ВТ среди кандидатов', 'S.Code, S.*', true],
	] as const) {
		test(`При неоднозначном поле ${description}`, async () => {
			const pkg = await analyze(`SELECT ${projection} INTO Temp FROM Source AS S; ` +
				'SELECT T.Code FROM Temp AS T, Source1 AS S1, Source2 AS S2 WHERE T.Code = Other');
			const [, scope] = pkg.scopes;
			const [t, s1, s2] = scope.sources;
			const { where } = scope;
			assert.ok(where);
			assert.equal(where.expression.kind, 'binary');
			assert.equal(resolved(where.fields[0]).sourceId, t.id);
			assert.equal(where.fields[1].kind, 'unknown');
			const possible = operand(where, where.expression.right).possibleSourceIds;
			assert.ok(possible);
			const expected = tempCandidate ? [t.id, s1.id, s2.id] : [s1.id, s2.id];
			assert.equal(possible.length, expected.length);
			assert.deepEqual(new Set(possible), new Set(expected));
		});
	}

	test('Неразрешённое имя без кандидатов и список операндов В', async () => {
		const pkg = await analyze('SELECT S.Code INTO Temp FROM Source AS S; ' +
			'SELECT T.Code FROM Temp AS T WHERE T.Code = Other AND T.Code IN (1, &Code, T.Code)');
		const [, scope] = pkg.scopes;
		const { where } = scope;
		assert.ok(where);
		assert.equal(where.expression.kind, 'binary');
		const { left, right } = where.expression;
		assert.equal(left.kind, 'binary');
		assert.equal(where.fields.find(binding => binding.field === left.right)?.kind, 'unknown');
		assert.equal(operand(where, left.right).possibleSourceIds, null);
		assert.equal(right.kind, 'membership');
		assert.equal(right.right.kind, 'list');
		assert.deepEqual(operand(where, right.right).possibleSourceIds, [scope.sources[0].id]);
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
		const { left, right } = membership.expression;
		assert.equal(left.kind, 'tuple');
		assert.deepEqual(operand(outer.where, left).possibleSourceIds, [outer.sources[0].id]);
		for (const item of left.items) {
			assert.deepEqual(operand(outer.where, item).possibleSourceIds, [outer.sources[0].id]);
		}
		assert.deepEqual(operand(outer.where, right).possibleSourceIds, []);
	});

	test('Корреляция В учитывает вторую ветвь UNION ALL и вложенную выборку', async () => {
		for (const correlated of [false, true]) {
			const pkg = await analyze('SELECT T.Code FROM Source AS T WHERE T.Code IN ' +
				'(SELECT U.Code FROM Source1 AS U UNION ALL SELECT V.Code FROM Source2 AS V WHERE V.Code IN ' +
				`(SELECT N.Code FROM Source3 AS N WHERE N.Code = ${correlated ? 'T' : 'V'}.Code))`);
			const outer = pkg.scopes.find(scope => scope.where?.expression.kind === 'membership' &&
				scope.where.expression.right.kind === 'subquery' && scope.where.expression.right.query.unions.length === 1);
			assert.ok(outer?.where);
			const { expression } = outer.where;
			assert.equal(expression.kind, 'membership');
			assert.equal(expression.right.kind, 'subquery');
			assert.deepEqual(operand(outer.where, expression.right).possibleSourceIds, correlated ? [outer.sources[0].id] : []);
		}
	});

	test('Корреляция В учитывает проекцию и условия даже без позиционных пар', async () => {
		for (const [subquery, hasPairs, dependency] of [
			['SELECT T.Code AS Code FROM Source1 AS U', true, 'external'],
			['SELECT U.* FROM Source1 AS U WHERE U.Code = T.Code', false, 'external'],
			['SELECT U.* FROM Source1 AS U WHERE U.Code = &Code', false, 'independent'],
			['SELECT U.Code FROM Source1 AS U ORDER BY T.Code', true, 'unknown'],
		] as const) {
			const pkg = await analyze(`SELECT T.Code FROM Source AS T WHERE T.Code IN (${subquery})`);
			const outer = pkg.scopes[0];
			const { where } = outer;
			assert.ok(where);
			const [membership] = where.memberships;
			assert.equal(membership.branches[0].pairs !== null, hasPairs, subquery);
			const expected = dependency === 'unknown' ? null : dependency === 'external' ? [outer.sources[0].id] : [];
			assert.deepEqual(operand(where, membership.expression.right).possibleSourceIds, expected, subquery);
		}
	});

	test('Однозначная локальная привязка исключает внешнего кандидата подзапроса', async () => {
		for (const ambiguous of [false, true]) {
			const secondSource = ambiguous ? ', AnotherSource AS J' : '';
			const pkg = await analyze('SELECT O.Code FROM OuterSource AS O WHERE O.Code IN ' +
				`(SELECT Code FROM InnerSource AS I${secondSource} WHERE Code = &Code)`);
			const [outer, inner] = pkg.scopes;
			const { where } = inner;
			assert.ok(where);
			const { expression } = where;
			assert.equal(expression.kind, 'binary');
			const localIds = inner.sources.map(source => source.id);
			const outerId = outer.sources[0].id;
			const possible = operand(where, expression.left).possibleSourceIds;
			assert.ok(possible);
			assert.equal(where.fields[0].kind, ambiguous ? 'unknown' : 'direct');
			assert.deepEqual(new Set(possible), new Set(ambiguous ? [...localIds, outerId] : localIds));
			assert.ok(outer.where);
			const [membership] = outer.where.memberships;
			assert.deepEqual(operand(outer.where, membership.expression.right).possibleSourceIds, ambiguous ? [outerId] : []);
		}
	});

	test('ПО учитывает видимый псевдоним и не замещает скрытый источник кандидатом', async () => {
		const pkg = await analyze('SELECT Z.X FROM A JOIN B ON A.X = B.X AND A.Y = Z.Y, Z');
		const scope = pkg.scopes[0];
		const [join] = scope.joins;
		assert.equal(join.expression.kind, 'binary');
		const { left, right } = join.expression;
		assert.equal(left.kind, 'binary');
		assert.equal(right.kind, 'binary');
		assert.deepEqual(operand(join, left.right).possibleSourceIds, [scope.sources[1].id]);
		assert.equal(operand(join, right.right).possibleSourceIds, null);
	});

	test('Скрытый локальный псевдоним в ПО не перекрывает видимый внешний', async () => {
		const pkg = await analyze('SELECT T.Code FROM Source AS T WHERE T.Code IN ' +
			'(SELECT A.Code FROM A JOIN B ON A.Code = T.Code, Other AS T)');
		const [outer, inner] = pkg.scopes;
		const outerId = outer.sources[0].id;
		const [join] = inner.joins;
		assert.equal(join.expression.kind, 'binary');
		assert.equal(resolved(join.fields[1]).sourceId, outerId);
		assert.deepEqual(operand(join, join.expression.right).possibleSourceIds, [outerId]);
		assert.ok(outer.where);
		const [membership] = outer.where.memberships;
		assert.deepEqual(operand(outer.where, membership.expression.right).possibleSourceIds, [outerId]);
	});

	test('В сохраняет области привязок вложенного ИЗ и аргументов виртуальной таблицы', async () => {
		for (const makeSubquery of [
			(field: string) => `SELECT D.Code FROM (SELECT ${field} AS Code FROM Source2 AS V) AS D`,
			(field: string) => `SELECT V.Code FROM РегистрНакопления.Товары.Остатки(&Период, ${field} = &Code) AS V`,
		]) {
			for (const qualified of ['V', 'T']) {
				const name = `${qualified}.Code`;
				const pkg = await analyze(`SELECT T.Code FROM Source AS T WHERE T.Code IN (${makeSubquery(name)})`);
				const [outer] = pkg.scopes;
				const inner = pkg.scopes.find(scope => scope.sources.some(({ source }) => source.alias?.text === 'V'));
				assert.ok(inner);
				const binding = inner.fields.find(field => field.field.segments.map(segment => segment.text).join('.') === name);
				assert.ok(binding);
				assert.equal(binding.kind, qualified === 'V' ? 'direct' : 'dereference');
				assert.equal(resolved(binding).sourceId, inner.sources[0].id);
				assert.ok(outer.where);
				const [membership] = outer.where.memberships;
				assert.deepEqual(operand(outer.where, membership.expression.right).possibleSourceIds, qualified === 'V' ? [] : null);
			}
		}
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
		const condition = outer.joins[0];
		assert.equal(condition.expression.kind, 'membership');
		assert.equal(operand(condition, condition.expression.right).possibleSourceIds, null);
	});

	test('Имена колонок объединения принадлежат первой ветви, индекс — всей инструкции', async () => {
		const pkg = await analyze('ВЫБРАТЬ 1 КАК Первая ПОМЕСТИТЬ ВТ ОБЪЕДИНИТЬ ВСЕ ВЫБРАТЬ 2 КАК Вторая ИНДЕКСИРОВАТЬ ПО Первая');
		assert.deepEqual(pkg.tempTables[0].columns.names.map(name => name.text), ['Первая']);
		assert.equal(pkg.tempTables[0].indexes.length, 1);
	});
});
