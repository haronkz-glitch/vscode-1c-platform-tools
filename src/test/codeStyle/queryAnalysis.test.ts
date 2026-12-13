import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { analyzeQueries } from '../../features/codeStyle/analysis/sdbl/analyzeQueries';
import { extractQueryLiterals } from '../../features/codeStyle/analysis/sdbl/syntax/extractQueryLiterals';
import type { QueryPackage } from '../../features/codeStyle/analysis/sdbl/syntax/types';
import { queryModule, rangeText } from './queryNameFixture';

const token = { isCancellationRequested: false };
const uri = 'file:///query.bsl';
async function analyze(text: string) {
	const bsl = analyzeBsl({ uri, version: '1', text }, token);
	return analyzeQueries(bsl, token);
}

suite('Code Style: анализ запросов', () => {
	test('API 2: комментарии до запроса не меняют привязку диапазонов к исходному модулю', async () => {
		const text = '// SELECT 0\n'.repeat(8192) + queryModule('SELECT 42');
		const result = await analyze(text);
		assert.equal(result.status, 'ready');
		assert.equal(result.model.packages.length, 1);
		const [select] = result.model.packages[0].instructions;
		assert.equal(select.kind, 'select');
		const { range } = select.first.fields[0];
		assert.equal(range.start.line, 8193);
		assert.equal(rangeText(text, range), '42');
	});

	test('API 2: длинный проход по токенам BSL уступает управление до первого литерала запроса', async () => {
		const text = 'A = 1;\n'.repeat(1025) + queryModule('SELECT 1');
		const bsl = analyzeBsl({ uri, version: '1', text }, token);
		assert.equal(bsl.status, 'ready');
		let cancelled = false;
		setImmediate(() => { cancelled = true; });
		const error = new Error('Отмена');
		const literals = extractQueryLiterals(bsl.model, () => { if (cancelled) { throw error; } });
		await assert.rejects(literals.next(), error);
	});

	test('Секции и диапазоны первой ветви SELECT не переходят в следующую ветвь UNION', async () => {
		const text = queryModule('SELECT ALLOWED DISTINCT TOP 2 // комментарий\n' +
			'"😀" AS Label FROM Source AS S WHERE S.Code > 0 GROUP BY S.Code HAVING COUNT(*) > 1 FOR UPDATE UNION ALL SELECT 1');
		const result = await analyze(text);
		assert.equal(result.status, 'ready');
		assert.deepEqual(result.model.skippedPackages, []);
		const [select] = result.model.packages[0].instructions;
		assert.equal(select.kind, 'select');
		const { first, unions } = select;
		assert.deepEqual([first.allowed, first.distinct, first.additionalClauses[0].kind], [true, true, 'for-update']);
		assert.deepEqual([first.top?.clauseRange, first.fields[0].range, first.sources[0].range, first.where?.range,
			first.groupBy?.range, first.having?.range, first.additionalClauses[0].range].map(range => range && rangeText(text, range)),
		['TOP 2', '""😀"" AS Label', 'Source AS S', 'S.Code > 0', 'GROUP BY S.Code', 'COUNT(*) > 1', 'FOR UPDATE']);
		const { branch } = unions[0];
		assert.deepEqual([branch.allowed, branch.distinct, branch.top, branch.additionalClauses], [false, false, undefined, []]);
	});

	test('R35 S01: группировка, общая сортировка и структурированные итоги объединения', async () => {
		const text = queryModule('SELECT S.DayValue AS WhenValue, SUM(S.Amount) AS Amount INTO T FROM Source AS S\n' +
			'GROUP BY S.DayValue INDEX BY WhenValue\n' +
			'UNION ALL SELECT K.DayValue, K.Amount FROM AnotherSource AS K\n' +
			'ORDER BY WhenValue DESC, Amount\n' +
			'TOTALS SUM(Amount) AS Result BY OVERALL, WhenValue PERIODS(DAY, &Start, &Finish) AS GroupValue, ' +
			'Amount ONLY HIERARCHY');
		const result = await analyze(text);
		assert.equal(result.status, 'ready');
		assert.deepEqual(result.model.skippedPackages, []);
		const [select] = result.model.packages[0].instructions;
		assert.equal(select.kind, 'select');
		assert.equal(select.first.groupBy?.kind, 'fields');
		assert.equal(rangeText(text, select.first.groupBy.fields[0].range), 'S.DayValue');
		assert.equal(select.index?.branchIndex, 0);
		assert.equal(rangeText(text, select.index.sets[0].fields[0].range), 'WhenValue');
		assert.deepEqual(select.first.additionalClauses, []);
		assert.deepEqual(select.unions[0].branch.additionalClauses, []);
		assert.deepEqual(select.additionalClauses.map(clause => clause.kind), ['order-by', 'totals']);
		const [sort, totals] = select.additionalClauses;
		assert.deepEqual(sort.ordering?.map(({ expression, direction, range }) => [
			rangeText(text, expression.range), direction?.text, rangeText(text, range),
		]), [['WhenValue', 'DESC', 'WhenValue DESC'], ['Amount', undefined, 'Amount']]);
		assert.equal(totals.totals?.general, true);
		const [total] = totals.totals.fields;
		assert.equal(rangeText(text, total.expression.range), 'SUM(Amount)');
		assert.equal(total.alias?.text, 'Result');
		assert.equal(rangeText(text, total.alias.range), 'Result');
		const [period, hierarchy] = totals.totals.groups;
		assert.equal(period.alias?.text, 'GroupValue');
		assert.equal(period.expression.kind, 'name');
		assert.equal(period.periods?.unit.text, 'DAY');
		assert.equal(period.periods.start?.kind, 'parameter');
		assert.equal(period.periods.end?.kind, 'parameter');
		assert.equal(rangeText(text, period.periods.range), 'PERIODS(DAY, &Start, &Finish)');
		assert.equal(hierarchy.hierarchy, 'only-hierarchy');
	});

	test('R35 S01: дополнительная секция и выражение используют один объект подзапроса', async () => {
		const result = await analyze(queryModule('SELECT 1 AS Marker ORDER BY 1 IN (SELECT 1)'));
		assert.equal(result.status, 'ready');
		assert.deepEqual(result.model.skippedPackages, []);
		const [select] = result.model.packages[0].instructions;
		assert.equal(select.kind, 'select');
		const [sort] = select.additionalClauses;
		const expr = sort.ordering?.[0].expression;
		assert.equal(expr?.kind, 'membership');
		assert.equal(expr.right.kind, 'subquery');
		assert.deepEqual(sort.subqueries, [expr.right]);
		assert.strictEqual(sort.subqueries[0], expr.right);
	});

	test('ADD после поля отличается от псевдонима Add', async () => {
		const queries = [
			'SELECT TOP 1 T.A ADD Temp FROM Temp AS T',
			'SELECT T.A AS Add FROM T',
			'SELECT T.A Add FROM T',
			'SELECT T.A Add ADD Temp FROM T',
			'ВЫБРАТЬ ПЕРВЫЕ 1 Т.Код ДОБАВИТЬ ВТ ИЗ ВТ КАК Т',
		];
		for (const [index, query] of queries.entries()) {
			const result = await analyze('Procedure Test()\nQ = "' + query + '";\nEndProcedure');
			assert.equal(result.status, 'ready');
			assert.deepEqual(result.model.skippedPackages, [], query);
			const instruction = result.model.packages[0].instructions[0];
			assert.equal(instruction.kind, 'select');
			assert.equal(instruction.target?.kind, index === 0 || index === 3 || index === 4 ? 'add' : undefined, query);
			assert.equal(instruction.first.fields[0].alias?.text, index === 0 || index === 4 ? undefined : 'Add', query);
		}
	});

	test('Пакеты с ВТ сохраняют инструкции, псевдонимы, пропущенный аргумент и координаты', async () => {
		const text = [
			'Процедура Тест()',
			'А = "ВЫБРАТЬ 1 КАК Код ПОМЕСТИТЬ ВТ; ',
			'|ВЫБРАТЬ Типы.Код ИЗ ВТ КАК Типы";',
			'Б = "ВЫБРАТЬ 1 КАК Код ПОМЕСТИТЬ ВТ2 ИЗ РегистрНакопления.Товары.Обороты(&Начало, &Конец, День, );',
			'|ВЫБРАТЬ ВТ2.Код ИЗ ВТ2";',
			'КонецПроцедуры',
		].join('\n');
		const result = await analyze(text);
		assert.equal(result.status, 'ready');
		assert.equal(result.model.skippedPackages.length, 0);
		assert.deepEqual(result.model.packages.map(p => p.instructions.length), [2, 2]);
		const [first, second] = result.model.packages;
		const create = first.instructions[0], read = first.instructions[1], virtual = second.instructions[0];
		assert.equal(create.kind, 'select');
		assert.equal(create.target?.name.text, 'ВТ');
		const range = create.target!.name.range;
		assert.equal(text.split('\n')[range.start.line].slice(range.start.character, range.end.character), 'ВТ');
		assert.equal(read.kind, 'select');
		assert.equal(read.first.fields[0].expression.kind, 'name');
		if (read.first.fields[0].expression.kind === 'name') {
			assert.deepEqual(read.first.fields[0].expression.segments.map(x => x.text), ['Типы', 'Код']);
		}
		assert.equal(virtual.kind, 'select');
		const source = virtual.first.sources[0];
		assert.equal(source.kind, 'virtual-table');
		if (source.kind === 'virtual-table') {
			assert.equal(source.arguments.length, 4);
			assert.equal(source.arguments[3], null);
		}
		assert.ok(Object.isFrozen(result.model.packages[0].instructions));
	});

	test('ID-042-06-0001: поиск первого узла пропускает комментарий перед выражением', async () => {
		const text = queryModule('SELECT ( // 😀\n T.X + U.X) FROM T JOIN U ON T.X = U.X');
		const result = await analyze(text);
		assert.equal(result.status, 'ready');
		assert.deepEqual(result.model.skippedPackages, []);
		const [instruction] = result.model.packages[0].instructions;
		assert.equal(instruction.kind, 'select');
		const group = instruction.first.fields[0].expression;
		assert.equal(group.kind, 'group');
		assert.equal(rangeText(text, group.expression.range), 'T.X + U.X');
	});

	test('Ошибочный пакет изолирован; динамическая строка исключена', async () => {
		const result = await analyze('Процедура Тест()\nА = "ВЫБРАТЬ 1; ВЫБРАТЬ (";\nБ = "ВЫБРАТЬ 2";\nВ = "ВЫБРАТЬ 3" + Х;\nКонецПроцедуры');
		assert.equal(result.status, 'ready');
		assert.equal(result.model.packages.length, 1);
		assert.equal(result.model.skippedPackages.length, 1);
		assert.equal(result.model.skippedPackages[0].reason, 'parse-error');
	});

	test('Английский ADD разбирается, а APPEND TO пропускает только свой пакет', async () => {
		const add = 'SELECT TOP 999 S.Code INTO Temp FROM Catalog.Items AS S; SELECT 1 AS Code ADD Temp; ' +
			'SELECT T.Code FROM Temp AS T WHERE T.Code = &Code';
		const invalid = `A = "${add.replace('ADD Temp', 'APPEND TO Temp')}";`;
		const result = await analyze(['Procedure Test()', invalid, `B = "${add}";`, 'EndProcedure'].join('\n'));
		assert.equal(result.status, 'ready');
		assert.deepEqual(result.model.skippedPackages, [{
			reason: 'parse-error',
			range: { start: { line: 1, character: 4 }, end: { line: 1, character: invalid.length - 1 } },
		}]);
		assert.equal(result.model.packages.length, 1);
		const { instructions } = result.model.packages[0];
		assert.deepEqual(instructions.map(instruction => instruction.kind === 'select' && instruction.target?.kind),
			['into', 'add', undefined]);
		const append = instructions[1];
		assert.equal(append.kind, 'select');
		assert.equal(append.target?.name.text, 'Temp');
	});

	test('В преобразовании текста исключается только литерал из собственного вложенного выражения', async () => {
		const lines = [
			'Процедура Тест()',
			'Query.Text = StrReplace(Identity("SELECT 1 AS ExcludedEn"), "A", "B");',
			'Query.Text = СтрЗаменить(Обычный(("ВЫБРАТЬ 2 КАК Исключен")), "А", "Б");',
			'Query.Text = StrReplace("SELECT 3 AS ExcludedDirect", "A", "B");',
			'Wrapper(StrReplace(Identity("SELECT 4 AS ExcludedSibling"), "A", "B"), Новый Запрос("ВЫБРАТЬ 5 КАК Конструктор"));',
			'Query.Text = Obj.StrReplace(Identity("SELECT 6 AS Qualified"), "A", "B");',
			'Query.Text = Identity("SELECT 7 AS Argument") + Suffix;',
			'Query.Text = "SELECT 8 AS Assigned";',
			'Query.Text = "SELECT 9 AS Concatenated" + Suffix;',
			'Query = New Query("SELECT 10 AS',
			'  |EnglishConstructor");',
			'КонецПроцедуры',
		];
		const result = await analyze(lines.join('\n'));
		assert.equal(result.status, 'ready');
		assert.equal(result.model.uri, uri);
		assert.deepEqual(result.model.skippedPackages, []);
		const expected = [
			{ line: 4, endLine: 4, prefix: '"ВЫБРАТЬ 5', name: 'Конструктор' },
			{ line: 5, endLine: 5, prefix: '"SELECT 6', name: 'Qualified' },
			{ line: 6, endLine: 6, prefix: '"SELECT 7', name: 'Argument' },
			{ line: 7, endLine: 7, prefix: '"SELECT 8', name: 'Assigned' },
			{ line: 9, endLine: 10, prefix: '"SELECT 10', name: 'EnglishConstructor' },
		];
		assert.equal(result.model.packages.length, expected.length);
		for (const [index, { line, endLine, prefix, name }] of expected.entries()) {
			const pkg: QueryPackage = result.model.packages[index];
			const start = lines[line].indexOf(prefix);
			const nameStart = lines[endLine].indexOf(name);
			assert.deepEqual(pkg.range, {
				start: { line, character: start },
				end: { line: endLine, character: nameStart + name.length + 1 },
			});
			const instruction = pkg.instructions[0];
			assert.equal(instruction.kind, 'select');
			assert.deepEqual(instruction.first.fields[0].alias, { text: name, range: {
				start: { line: endLine, character: nameStart }, end: { line: endLine, character: nameStart + name.length },
			} });
		}
	});

	test('Приоритет отрицания, составной В и порядок уникальных индексов', async () => {
		const result = await analyze('Процедура Тест()\nА = "SELECT A, B INTO T FROM Source WHERE NOT A = 1 AND B = 2 OR C = 3 INDEX BY SETS ((A, B) UNIQUE, (B)); SELECT A FROM T WHERE (A, B) IN (SELECT A, B FROM T)";\nКонецПроцедуры');
		assert.equal(result.status, 'ready');
		assert.deepEqual(result.model.skippedPackages, []);
		const [create, read] = result.model.packages[0].instructions;
		assert.equal(create.kind, 'select');
		const where = create.first.where;
		assert.equal(where?.kind, 'binary');
		if (where?.kind === 'binary') {
			assert.equal(where.operator, 'or');
			assert.equal(where.left.kind, 'binary');
			if (where.left.kind === 'binary') {
				assert.equal(where.left.operator, 'and');
				assert.equal(where.left.left.kind, 'unary');
				if (where.left.left.kind === 'unary') { assert.equal(where.left.left.argument.kind, 'binary'); }
			}
		}
		assert.deepEqual(create.index?.sets.map(set => [set.unique, set.fields.map(field =>
			field.kind === 'name' ? field.segments.map(segment => segment.text).join('.') : field.kind)]),
		[[true, ['A', 'B']], [false, ['B']]]);
		assert.equal(read.kind, 'select');
		assert.equal(read.first.where?.kind, 'membership');
		if (read.first.where?.kind === 'membership') {
			assert.equal(read.first.where.left.kind, 'tuple');
			assert.equal(read.first.where.right.kind, 'subquery');
		}
	});

	test('Литералы в операторах управления не теряются и условие не считается запросом', async () => {
		const result = await analyze('Процедура Тест()\nЕсли Значение = 1 Тогда\nЗапрос.Текст = "ВЫБРАТЬ 1";\nКонецЕсли;\nДля Номер = 1 По 2 Цикл\nЗапрос.Текст = "ВЫБРАТЬ 2";\nКонецЦикла;\nЕсли Текст = "ВЫБРАТЬ 3" Тогда Текст = "ВЫБРАТЬ 4"; КонецЕсли;\nКонецПроцедуры');
		assert.equal(result.status, 'ready');
		assert.equal(result.model.packages.length, 3);
		assert.deepEqual(result.model.skippedPackages, []);
	});

	test('Глубокий пакет пропускается без потери соседнего запроса', async () => {
		const text = 'Процедура Тест()\nА = "SELECT ' + '('.repeat(5000) + '1' + ')'.repeat(5000) + '";\nБ = "SELECT 2";\nКонецПроцедуры';
		const result = await analyze(text);
		assert.equal(result.status, 'ready');
		assert.equal(result.model.packages.length, 1);
		assert.equal(result.model.skippedPackages.length, 1);
		assert.equal(result.model.skippedPackages[0].reason, 'unsupported-syntax');
	});

	test('Многострочные литералы, кавычки и позиции UTF-16', async () => {
		const text = [
			'Процедура Тест()',
			'А = "// комментарий SDBL"',
			'// комментарий BSL',
			'"ВЫБРАТЬ ""😀"" КАК Поле ИЗ Таблица";',
			'Б = "ВЫБРАТЬ',
			'|1 КАК Код ИЗ Таблица";',
			'В = "ВЫБРАТЬ 2" + "ВЫБРАТЬ 3";',
			'Г = СтрШаблон("ВЫБРАТЬ 4", 1);',
			'КонецПроцедуры',
		].join('\n');
		const result = await analyze(text);
		assert.equal(result.status, 'ready');
		assert.equal(result.model.packages.length, 2);
		assert.deepEqual(result.model.skippedPackages, []);
		const instruction = result.model.packages[0].instructions[0];
		assert.equal(instruction.kind, 'select');
		const literal = instruction.first.fields[0].expression;
		assert.equal(literal.kind, 'literal');
		if (literal.kind === 'literal' && literal.literalKind === 'string') {
			assert.equal(literal.value, '😀');
			const { start, end } = literal.range;
			assert.equal(text.split('\n')[start.line].slice(start.character, end.character), '""😀""');
		} else { assert.fail('Ожидался строковый литерал'); }
	});
});
