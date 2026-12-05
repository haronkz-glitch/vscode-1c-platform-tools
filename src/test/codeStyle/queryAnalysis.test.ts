import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { analyzeQueries } from '../../features/codeStyle/analysis/sdbl/analyzeQueries';

const token = { isCancellationRequested: false };
async function analyze(text: string) {
	const bsl = analyzeBsl({ uri: 'file:///query.bsl', version: '1', text }, token);
	return analyzeQueries(bsl, token);
}

suite('Code Style: анализ запросов', () => {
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

	test('Ошибочный пакет изолирован; динамическая строка исключена', async () => {
		const result = await analyze('Процедура Тест()\nА = "ВЫБРАТЬ 1; ВЫБРАТЬ (";\nБ = "ВЫБРАТЬ 2";\nВ = "ВЫБРАТЬ 3" + Х;\nКонецПроцедуры');
		assert.equal(result.status, 'ready');
		assert.equal(result.model.packages.length, 1);
		assert.equal(result.model.skippedPackages.length, 1);
		assert.equal(result.model.skippedPackages[0].reason, 'parse-error');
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
