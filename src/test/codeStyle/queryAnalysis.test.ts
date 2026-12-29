import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { analyzeQueries } from '../../features/codeStyle/analysis/sdbl/analyzeQueries';
import { extractQueryLiterals } from '../../features/codeStyle/analysis/sdbl/syntax/extractQueryLiterals';
import type { QueryPackage } from '../../features/codeStyle/analysis/sdbl/syntax/types';
import { ready115 } from './task115QueryFixture';
import { querySyntaxFacts } from '../../features/codeStyle/analysis/sdbl/syntax/querySyntaxFacts';
import { queryLiteral, queryModule, rangeText } from './queryNameFixture';

const token = { isCancellationRequested: false };
const uri = 'file:///query.bsl';
async function analyze(text: string) {
	const bsl = analyzeBsl({ uri, version: '1', text }, token);
	return analyzeQueries(bsl, token);
}

suite('Code Style: анализ запросов', () => {
	const sub = '(SELECT X FROM V)';
	const join = 'SELECT T.X FROM T JOIN U ON ';
	const joinRanges = (pkg: QueryPackage, text: string) => querySyntaxFacts(pkg, () => {}).syntax
		.joinConditionSubqueries.map(range => rangeText(text, range));

	async function assertJoinSyntax(query: string, expected: string[]) {
		const text = queryModule(query);
		const result = await ready115(text);
		assert.deepEqual(joinRanges(result.model.packages[0], text), expected, query);
	}

	async function assertNames(query: string, expected: string[], count = 1) {
		const text = count === 1 ? queryModule(query) : query;
		const result = await ready115(text, count);
		const names = result.model.packages.flatMap(pkg => {
			const facts = querySyntaxFacts(pkg, () => {}).syntax;
			return [...facts.tempTableNames, ...facts.subqueryAliases].map(name => {
				assert.equal(rangeText(text, name.range), name.text);
				return name.text;
			});
		});
		assert.deepEqual(names, expected, query);
	}

	test('A2: логические группы, tuple, CASE, разные JOIN', async () => {
		const conditions = [
			`(T.X = 1 OR NOT (T.X IN ${sub})) AND U.X > 2`,
			`T.X NOT IN ${sub}`,
			'T.X IN HIERARCHY (SELECT X FROM V)',
			'(T.X, U.X) IN (SELECT X, Y FROM V)',
			`CASE WHEN T.X IN ${sub} THEN 1 ELSE 2 END = U.X`,
		];
		for (const condition of conditions) {
			const expected = condition.includes('SELECT X, Y') ? '(SELECT X, Y FROM V)' : sub;
			await assertJoinSyntax(join + condition, [expected]);
		}
		await assertJoinSyntax(join + `T.X IN ${sub} AND U.X IN (SELECT X FROM W)`, [sub, '(SELECT X FROM W)']);
		await assertJoinSyntax(join + `T.X IN ${sub} LEFT JOIN Z ON Z.X IN (SELECT X FROM W)`, [sub, '(SELECT X FROM W)']);
	});

	test('A3: разрешённые выражения и источники, но ВТ внутри ON не исключение', async () => {
		for (const q of [
			join + 'T.X = U.X',
			join + 'T.X IN (1, 2)',
			'SELECT T.X FROM T JOIN (SELECT X FROM V WHERE X IN (SELECT X FROM W)) AS U ON T.X = U.X',
			'SELECT T.X FROM T JOIN InformationRegister.Prices.SliceLast(&Date, X IN (SELECT X FROM V)) AS U ON T.X = U.X',
			'SELECT T.X FROM T JOIN U ON T.X = U.X JOIN Z ON U.X = Z.X',
			'SELECT X FROM T WHERE X IN (SELECT X FROM V)',
			'SELECT X FROM T GROUP BY X HAVING X IN (SELECT X FROM V)',
			'SELECT CASE WHEN X IN (SELECT X FROM V) THEN 1 ELSE 2 END FROM T',
			'SELECT X FROM T ORDER BY X IN (SELECT X FROM V)',
			'SELECT X FROM T TOTALS BY X IN (SELECT X FROM V)',
		]) { await assertJoinSyntax(q, []); }
		const list = queryModule(join + 'T.X IN (&List)');
		const result = await ready115(list);
		assert.deepEqual(joinRanges(result.model.packages[0], list), []);
		const instruction = result.model.packages[0].instructions[0];
		assert.equal(instruction.kind, 'select');
		const source = instruction.first.sources[0];
		assert.equal(source.kind, 'join');
		assert.equal(source.condition.kind, 'membership');
		assert.equal(source.condition.right.kind, 'list');
		assert.equal(source.condition.right.items[0].kind, 'parameter');
		await assertJoinSyntax('SELECT X INTO ВТ_X FROM V; ' + join + 'T.X IN (SELECT X FROM ВТ_X)', ['(SELECT X FROM ВТ_X)']);
	});

	test('A4: границы собственного ON и shared DTO сортировки/итогов', async () => {
		const inWhere = '(SELECT X FROM V WHERE X IN (SELECT X FROM W))';
		const nested = `(SELECT T.X FROM T JOIN U ON T.X IN ${sub})`;
		await assertJoinSyntax(join + 'T.X IN ' + inWhere, [inWhere]);
		await assertJoinSyntax(join + 'T.X IN ' + nested, [nested, sub]);
		for (const q of [
			'SELECT X FROM Outer WHERE X IN ' + nested,
			'SELECT X FROM ' + nested + ' AS Alias',
			'SELECT X FROM InformationRegister.Prices.SliceLast(&Date, X IN ' + nested + ')',
			'SELECT X FROM Outer ORDER BY X IN ' + nested,
			'SELECT X FROM Outer TOTALS BY X IN ' + nested,
		]) { await assertJoinSyntax(q, [sub]); }
		const text = queryModule('SELECT X FROM Outer ORDER BY X IN ' + nested + ' TOTALS BY X IN ' + nested);
		const result = await ready115(text);
		const select = result.model.packages[0].instructions[0];
		assert.equal(select.kind, 'select');
		const [sort, totals] = select.additionalClauses;
		const order = sort.ordering?.[0].expression;
		const group = totals.totals?.groups[0].expression;
		assert.ok(order?.kind === 'membership' && group?.kind === 'membership');
		assert.strictEqual(sort.subqueries[0], order.right);
		assert.strictEqual(totals.subqueries[0], group.right);
		assert.deepEqual(joinRanges(result.model.packages[0], text), [sub, sub]);
	});

	test('B3: только объявления, не чтение, DROP/ADD или обычный псевдоним', async () => {
		for (const q of [
			'SELECT TOP 1 X ADD Wrong FROM Wrong AS Bad; DROP Wrong',
			'ВЫБРАТЬ 1 ДОБАВИТЬ Ошибка; УНИЧТОЖИТЬ Ошибка',
			'SELECT X AS Bad FROM Wrong AS Bad WHERE X IN (SELECT X FROM Bad)',
			'SELECT X FROM Catalog.Items AS Bad, &Table AS Bad2, InformationRegister.Prices.SliceLast() AS Bad3',
			'SELECT X FROM (SELECT X FROM T)',
		]) { await assertNames(q, []); }
		await assertNames('SELECT X FROM T WHERE X IN (SELECT X FROM (SELECT X FROM V) AS Bad)', ['Bad']);
	});

	test('B4: пакеты, UNION, вложения, shared subquery и независимые области', async () => {
		const q = 'SELECT X INTO Bad FROM (SELECT X FROM T) AS Alias UNION ALL SELECT X FROM (SELECT X FROM U) Alias;' +
			' DROP Bad; SELECT X FROM V UNION SELECT X FROM (SELECT X FROM X) AS Bad';
		const text = ['Procedure Test()', 'Q = ' + queryLiteral(q) + ';',
			'Q2 = ' + queryLiteral('SELECT X FROM V ORDER BY X IN (SELECT X FROM (SELECT X FROM T) AS Alias) ' +
				'TOTALS BY X IN (SELECT X FROM (SELECT X FROM V) AS Alias)') + ';', 'EndProcedure'].join('\n');
		await assertNames(text, ['Bad','Alias','Alias','Bad','Alias','Alias'], 2);
		await assertNames('SELECT X FROM InformationRegister.Prices.SliceLast(&Date, X IN ' +
			'(SELECT X FROM (SELECT X FROM U) AS Bad)) AS Prices', ['Bad']);
		await assertNames('SELECT X FROM T UNION ALL SELECT X INTO Bad FROM U', ['Bad']);
	});

	test('#124: общий узел в ПО и вне ПО, глубокие группы, отмена обхода и повтор', async () => {
		const text = queryModule(join + 'T.X IN (SELECT X FROM Catalog.Items AS T)');
		const result = await ready115(text);
		const original = result.model.packages[0], [select] = original.instructions;
		assert.equal(select.kind, 'select');
		const [source] = select.first.sources;
		assert.equal(source.kind, 'join');
		assert.equal(source.condition.kind, 'membership');
		assert.equal(source.condition.right.kind, 'subquery');
		let deep: unknown = source.condition;
		for (let n = 0; n < 15000; n++) { deep = { kind: 'group', expression: deep }; }
		const branch = { ...select.first, sources: [{ ...source, condition: deep }], where: source.condition } as typeof select.first;
		const pkg = { ...original, instructions: [{ ...select, first: branch }] };
		let checks = 0;
		const cancelled = new Error('cancelled');
		assert.throws(() => querySyntaxFacts(pkg, () => { if (++checks === 500) { throw cancelled; } }), cancelled);
		const facts = querySyntaxFacts(pkg, () => {});
		assert.equal(facts.syntax.sourceCount, 3);
		assert.deepEqual(facts.syntax.joinConditionSubqueries, [source.condition.right.range]);
		assert.deepEqual(facts.tableNames, [['Catalog', 'Items']]);
		assert.strictEqual(querySyntaxFacts(pkg, () => {}), facts);
	});

	test('#124: источники и параметры выражений, 15 000 групп вокруг подзапроса', async () => {
		const text = queryModule('SELECT &Value INTO Bad FROM (SELECT X FROM &Table AS T) AS Alias, ' +
			'InformationRegister.Prices.SliceLast(&Date) AS Prices');
		const result = await ready115(text);
		const pkg = result.model.packages[0], [select] = pkg.instructions;
		assert.equal(select.kind, 'select');
		const [source, prices] = select.first.sources;
		let deep: unknown = source;
		for (let n = 0; n < 15000; n++) { deep = { kind: 'group', expression: deep }; }
		const wrapped = { ...select, first: { ...select.first, sources: [deep, prices] } } as typeof select;
		const facts = querySyntaxFacts({ ...pkg, instructions: [wrapped] }, () => {});
		assert.equal(facts.syntax.sourceCount, 2);
		assert.deepEqual(facts.tableNames, [['InformationRegister', 'Prices', 'SliceLast']]);
		assert.deepEqual(facts.syntax.tempTableNames.map(n => n.text), ['Bad']);
		assert.deepEqual(facts.syntax.subqueryAliases.map(n => n.text), ['Alias']);
	});

	test('Два пакета сохраняют инструкции, имя поля и пустой аргумент виртуальной таблицы', async () => {
		const text = 'Процедура Тест()\nА = "ВЫБРАТЬ 1 КАК Код ПОМЕСТИТЬ ВТ; ВЫБРАТЬ Типы.Код ИЗ ВТ КАК Типы";\n' +
			'Б = "ВЫБРАТЬ 1 КАК Код ПОМЕСТИТЬ ВТ2 ИЗ РегистрНакопления.Товары.Обороты(&Начало, &Конец, День, ); ВЫБРАТЬ ВТ2.Код ИЗ ВТ2";\nКонецПроцедуры';
		const analysis = await analyze(text);
		assert.equal(analysis.status, 'ready');
		assert.deepEqual(analysis.model.skippedPackages, []);
		assert.deepEqual(analysis.model.packages.map(item => item.instructions.length), [2, 2]);
		const read = analysis.model.packages[0].instructions[1];
		assert.equal(read.kind, 'select');
		const field = read.first.fields[0].expression;
		assert.equal(field.kind, 'name');
		if (field.kind === 'name') { assert.deepEqual(field.segments.map(item => item.text), ['Типы', 'Код']); }
		const create = analysis.model.packages[1].instructions[0];
		assert.equal(create.kind, 'select');
		const source = create.first.sources[0];
		assert.equal(source.kind, 'virtual-table');
		if (source.kind === 'virtual-table') { assert.equal(source.arguments.length, 4); assert.equal(source.arguments[3], null); }
	});

	test('API 3: комментарии до запроса не меняют привязку диапазонов к исходному модулю', async () => {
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

	test('API 3: длинный проход по токенам BSL уступает управление до первого литерала запроса', async () => {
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
			'Д = "" "// комментарий',
			'|DROP ВТ";',
			'Е = "SELECT\u0301 1";',
			'Ж = """" "УНИЧТОЖИТЬ ВТ";',
			'КонецПроцедуры',
		].join('\n');
		const result = await analyze(text);
		assert.equal(result.status, 'ready');
		assert.deepEqual(result.model.packages.map(pkg => pkg.instructions.map(item =>
			item.kind === 'select' ? item.first.fields[0].alias?.text : item.kind)), [['Поле'], ['Код'], ['destroy']]);
		assert.deepEqual(result.model.skippedPackages, []);
		const destroy = result.model.packages[2].instructions[0];
		assert.equal(destroy.kind, 'destroy');
		assert.equal(destroy.name.text, 'ВТ');
		assert.deepEqual(destroy.name.range, { start: { line: 9, character: 6 }, end: { line: 9, character: 8 } });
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
