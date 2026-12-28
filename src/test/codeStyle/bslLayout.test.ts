import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { layoutFixture } from './layoutFixture';
import { buildStatementLayout } from '../../features/codeStyle/analysis/bsl/statementLayout';

const analyze = (text: string) => analyzeBsl({ uri: 'file:///Layout.bsl', version: '1', text }, { isCancellationRequested: false });
function layout(lines: string[], eol = '\n') {
	const analysis = analyze(lines.join(eol));
	assert.equal(analysis.status, 'ready');
	const { model } = analysis, index = buildStatementLayout(model, () => {});
	const forToken = (text: string) => {
		const token = model.tokens.find(t => t.text === text);
		assert.ok(token);
		return index.statementFor(token.range);
	};
	return { ...index, forToken, model };
}
function range(line: number, start: number, end: number, lastLine = line) {
	return { start: { line, character: start }, end: { line: lastLine, character: end } };
}

suite('Code Style: подтверждённая разметка BSL внутри методов (#109)', () => {
	test('#124: границы тел, параметры, области, позиции UTF-16 и комментарии через Async', async () => {
		const snapshot = { uri: 'file:///Module.bsl', version: 'v', text: [
			'#Region Outer', '#Region', 'X = "//"; //😀', '//  Docs', '&AtClient',
			'Async Procedure Test(Val A, B = F(1, 2)) Export', 'Try', '', 'Except', 'EndTry;', 'EndProcedure',
			'#EndRegion', 'Procedure Next() X = 1; EndProcedure', '#EndRegion',
		].join('\n') };
		const project = layoutFixture(snapshot);
		const spacing = await project.bodies({ filter: { hasSpacing: true } });
		assert.ok(spacing.status === 'ready');
		assert.deepEqual(spacing.records.map(r => [r.body.kind, r.body.boundary.text, r.spacing?.nonBlankLines, r.spacing?.blankAfterHeader, r.spacing?.blankBeforeBoundary]),
			[['procedure', 'EndProcedure', 3, false, false], ['try', 'Except', 0, true, true]]);
		assert.deepEqual(spacing.records[1].body.boundary.range, range(8, 0, 6));
		const methods = await project.bodies({ filter: { kinds: ['procedure', 'function'] }, include: { layout: true } });
		assert.ok(methods.status === 'ready');
		assert.deepEqual(methods.records.map(r => ['name' in r.body && r.body.name.text, r.layout?.regions, r.layout?.parameters, r.exported, r.layout?.nonBlankLines]),
			[['Test', ['Outer', ''], ['A', 'B'], true, 3], ['Next', ['Outer'], [], false, 1]]);
		assert.deepEqual(methods.records[0].layout?.comment, { rows: [{ text: 'Docs', indent: 2, range: range(3, 4, 8) }], misplaced: false });
		const comments = await project.tokens({ filter: { kinds: ['comment'] } });
		assert.ok(comments.status === 'ready');
		assert.deepEqual(comments.tokens.map(t => ({ range: t.range, length: t.text.length })), [{ range: range(2, 10, 14), length: 4 }, { range: range(3, 0, 8), length: 8 }]);
	});

	test('#124: промежутки и номера до выбора групп выравнивания', async () => {
		const result = await layoutFixture({ uri: 'file:///Module.bsl', version: 'v', text: [
			'\tO.A \t= F(', '    1);', 'Work();', 'O.B=2;', 'O.C=3; O.D=4;', 'O.Insert(Key, 3);',
			'Q.SetParameter("A",\tValue);', 'Q.Insert("B", 7);',
		].join('\n') }).alignment();
		assert.ok(result.status === 'ready');
		assert.deepEqual(result.records.map(r => [r.ordinal, r.receiver, r.kind, r.endLine]), [
			[0, 'o', 'assignment', 1], [2, 'o', 'assignment', 3], [4, 'q', 'setParameter', 6], [5, 'q', 'insert', 7],
		]);
		const [point] = result.records;
		assert.deepEqual([point.indent, point.prefixColumn, point.gap, point.pointRange], [4, 7, ' \t', range(0, 6, 7)]);
	});

	type Point = [ordinal: number, line: number, text?: string, endLine?: number];
	async function assertPoints(lines: string[], expected: Point[]) {
		const result = await layoutFixture({ uri: 'file:///Module.bsl', version: '1', text: lines.join('\n') }).alignment();
		assert.ok(result.status === 'ready');
		assert.deepEqual(result.records.map(r => [r.ordinal, r.pointRange, r.endLine]),
			expected.map(([ordinal, line, text = '=', endLine = line]) => {
				const start = lines[line].indexOf(text);
				assert.ok(start >= 0, text);
				return [ordinal, range(line, start, start + text.length), endLine];
			}), lines.join('\n'));
	}

	test('ID-021-03-0009 — Разрывы групп и операторы с общими строками', async () => {
		const before = ['O.A= 1; // Конечный комментарий', 'O.B\t= 2;'];
		const after = ['O.A\t\t\t= 3;', 'O.LongName\t= 4;'];
		for (const [gap, next] of [
			['', 2], ['// Самостоятельный комментарий', 2], ['Действие();', 3],
			['O.Insert("Ключ",Значение);', 3], ['#Область Участок', 2],
		] as const) {
			const end = gap.startsWith('#') ? ['#КонецОбласти'] : [];
			const between: Point[] = gap.startsWith('O.') ? [[2, 2, 'Значение']] : [];
			await assertPoints([...before, gap, ...after, ...end], [[0, 0], [1, 1], ...between, [next, 3], [next + 1, 4]]);
		}
		await assertPoints(['O.A= 1;', 'O.B= F(', '    2); O.C= 3;', 'O.D= 4;'], [[0, 0], [1, 3]]);
		await assertPoints(['Procedure Check()', '  Goto ~Label;', '~Label:', '  O.A=1;', '  O.LongName\t=2;', 'EndProcedure'],
			[[1, 3], [2, 4]]);
	});

	test('ID-021-03-0010 — Комментарии, литералы, условия и продолжения выражений', async () => {
		await assertPoints([
			'// O.A= 1;',
			'// O.B= 2;',
			'Запрос.Текст\t\t= "ВЫБРАТЬ ""O.A = 1;"" КАК Поле',
			'|O.A = 1;',
			'|O.B = 2;";',
			'Запрос.Количество\t= 2;',
			'Локальная =',
			'    O.A = 1;',
			'    O.B= 2;',
			'If O.A = 1 Then',
			'O.B= 2;',
			'EndIf;',
			'O.A= 1; O.B= 2;',
			'If Ready Then O.A= 1;',
			'O.B= 2;',
			'EndIf;',
			'O.A\t= 1;',
			'O.B\t= 2;',
			'O.C = 3',
		], [[0, 2, '=', 4], [1, 5], [3, 8], [4, 10], [5, 14], [6, 16], [7, 17]]);
		for (const directive of [
			['#If Client Then', '    O.A = 1;', '    O.LongProperty = 2;', '#Else',
				'    O.A = 3;', '    O.LongProperty = 4;', '#EndIf'],
			['#Region Expression', '    O.A = 1;', '    O.LongProperty = 2;', '#EndRegion'],
		]) {
			const inside: Point[] = directive.length === 7 ? [[0, 3], [1, 6]] : [[0, 3]];
			await assertPoints(['HasValue =', ...directive, '    O.A= 5;', '    O.LongProperty\t= 6;'],
				[...inside, [inside.length, directive.length + 1], [inside.length + 1, directive.length + 2]]);
		}
	});

	test('ID-021-03-0019 — Перенос точки выравнивания исключает оператор и разделяет группы', async () => {
		const scenarios = [
			{
				before: ['O.A\t= 1;', 'O.B\t= 2;'],
				skipped: [['O.', '    LongProperty= 3;'], ['O.LongProperty', '= 3;']],
				after: ['O.A\t\t\t= 4;', 'O.LongName\t= 5;'],
			},
			{
				before: ['Q.SetParameter("A",\t1);', 'Q.SetParameter("B",\t2);'],
				skipped: [['Q.SetParameter("A",', '    3);'], ['Q.SetParameter(', '    "A", 3);'], ['Q.SetParameter("A"', '    , 3);']],
				after: ['Q.SetParameter("A",\t\t\t4);', 'Q.SetParameter("Length",\t5);'],
			},
			{
				before: ['R.Insert("A",\t1);', 'R.Insert("B",\t2);'],
				skipped: [['R.Insert("A",', '    3);']],
				after: ['R.Insert("A",\t\t4);', 'R.Insert("Long",\t5);'],
			},
		];
		for (const { before, skipped, after } of scenarios) {
			for (const lines of skipped) {
				const points: Point[] = before[0].startsWith('O.') ? [[0, 0], [1, 1], [3, 4], [4, 5]]
					: [[0, 0, '1'], [1, 1, '2'], [3, 4, '4'], [4, 5, '5']];
				await assertPoints([...before, ...lines, ...after], points);
			}
		}
	});

	const procedure = 'Процедура Проверка()', endProcedure = 'КонецПроцедуры';
	const statements = ['\tДействие1();', '\tДействие2();', '\tДействие3();', '\tДействие4();'];
	type Spacing = [header: number, endToken: string, end: number, boundary: string, count: number, after: boolean, before: boolean];
	async function assertSpacing(lines: string[], expected: Spacing[], eol = '\n') {
		const text = lines.join(eol);
		const result = await layoutFixture({ uri: 'file:///Module.bsl', version: '1', text }).bodies({ filter: { hasSpacing: true } });
		assert.ok(result.status === 'ready');
		function tokenAt(line: number, token: string) {
			const character = lines[line].lastIndexOf(token);
			assert.ok(character >= 0, token);
			return range(line, character, character + token.length);
		}
		assert.deepEqual(result.records.map(r => [r.body.headerEnd.range, r.body.boundary.range, r.body.boundary.text,
			r.spacing?.nonBlankLines, r.spacing?.blankAfterHeader, r.spacing?.blankBeforeBoundary]),
			expected.map(([header, token, end, boundary, count, after, before]) =>
				[tokenAt(header, token), tokenAt(end, boundary), boundary, count, after, before]), text);
	}

	test('Физические строки комментария и вызова входят в длину, а разделители через комментарий не прилегают к краям', async () => {
		await assertSpacing([
			procedure, '\t// КонецПроцедуры', '', '\tДействие(', '\t\t1);', '', '\t// Если Условие Тогда', endProcedure,
		], [
			[0, ')', 7, endProcedure, 4, false, false],
		]);
		await assertSpacing([procedure, '\tПервое(); Второе();', '', '\t// Содержимое', ' \t', '\tТретье();', endProcedure], [[0, ')', 6, endProcedure, 3, false, false]]);
	});

	test('Продолжения строкового литерала и комментарий между ними учитываются без ложных токенов', async () => {
		await assertSpacing([
			procedure, '\tТекст = "КонецПроцедуры ""кавычки"" //', '\t// комментарий с кавычкой: "', ' \t',
			'\t|', '\t|EndIf #Delete";', endProcedure,
		], [
			[0, ')', 6, endProcedure, 4, false, false],
		]);
		await assertSpacing([
			procedure, '\tЕслиГотово = Объект.Если;', '\tТекст = "Тогда" "Except //";', "\tДатаСобытия = '20261128';",
			endProcedure,
		], [[0, ')', 4, endProcedure, 3, false, false]]);
	});

	test('Ключевое слово в имени метки не создаёт границу блока', async () => {
		await assertSpacing(['Procedure Test()', '\tGoto ~EndIf;', '', '~EndIf: Action();', '', 'EndProcedure'], [
			[0, ')', 5, 'EndProcedure', 2, false, true],
		]);
	});

	test('Многострочные заголовки закрываются на Экспорт и Цикл, пустые строки заголовков разрешены', async () => {
		await assertSpacing([
			'&НаСервере', 'Асинх Процедура Проверка(', '', '\tПараметр = 1)', '\tЭкспорт', '', ...statements.slice(0, 2), endProcedure,
		], [[4, 'Экспорт', 8, endProcedure, 2, true, false]]);
		await assertSpacing([
			'Для Каждого Элемент Из Получить(', '', '\tАргументы[0]) Цикл // описание', '', statements[0], 'КонецЦикла;',
		], [[2, 'Цикл', 5, 'КонецЦикла', 1, true, false]]);
	});

	test('Экспорт переменной модуля не мешает проверке следующих методов', async () => {
		await assertSpacing(['Перем Кэш Экспорт;', procedure, ...statements, endProcedure], [
			[1, ')', 6, endProcedure, 4, false, false],
		]);
	});

	test('Исходные позиции UTF-16 сохраняются с BOM, табуляцией, LF и CRLF без последнего переноса', async () => {
		const lines = ['\uFEFF\tAsync Function Test(Text = "😀") Export // описание', '', '\tReturn Text;', ' \tEndFunction'];
		for (const eol of ['\n', '\r\n']) {
			await assertSpacing(lines, [[0, 'Export', 3, 'EndFunction', 1, true, false]], eol);
		}
	});

	test('Целые блоки в альтернативах препроцессора анализируются независимо, директивы входят в длину тела', async () => {
		await assertSpacing([
			'#Область Пример', '#Если Клиент Тогда', '&НаКлиенте', procedure, '', statements[0], endProcedure,
			'#ИначеЕсли Сервер Тогда', 'Function Test()', '#If Server Then', ...statements.slice(0, 2), '#EndIf', 'EndFunction',
			'#Иначе', 'If Ready Then', statements[0], 'EndIf;', '#КонецЕсли', '#КонецОбласти',
		], [
			[3, ')', 6, endProcedure, 1, true, false],
			[8, ')', 13, 'EndFunction', 4, false, false],
			[15, 'Then', 17, 'EndIf', 1, false, false],
		]);
	});

	test('Однострочные и смешанные тела не требуют разворачивания, соседнее тело всё равно проверяется', async () => {
		await assertSpacing([
			'Если Готово Тогда Первое(); КонецЕсли;', 'Если Еще Тогда Второе();', '', statements[0], '', 'КонецЕсли;',
			'While Ready Do', '', '\tДействие(); EndDo;', 'If Ready Then // описание', '', statements[0], '', 'EndIf; // конец',
		], [
			[9, 'Then', 13, 'EndIf', 1, true, true],
		]);
	});

	test('A1: завершённые команды, не строки/объявления/метки/заголовки', () => {
		const subject = layout([
			'Если Вне Тогда Н = "вне"; КонецЕсли;', 'Процедура Работать()', 'Если Условие Тогда',
			'Перем А, Б; ; ;', '~Метка: А = (', '   Б[0] +', '   ФункцияЗначения(1,2));',
			'Вызов(А[1], Новый Массив).Сделать();', 'Возврат;', 'Продолжить; Прервать;',
			'ВызватьИсключение "Если; //"; Перейти ~Метка;', 'Д = \'20260101\';',
			'Т = "Если; //', ' |Иначе;""//""";', 'Работа()', 'КонецЕсли;', 'КонецПроцедуры',
			'Function Flat()', ...Array<string>(30).fill('Go();'), 'EndFunction',
		]);
		assert.deepEqual(subject.blocks().map(b => [b.kind, b.ordinaryCount, b.parentId, b.branchCount]), [['if', 10, null, 1]]);
		assert.equal(subject.forToken('"вне"'), undefined);
		assert.deepEqual(subject.forToken('ФункцияЗначения')?.anchor, range(4, 8, 9));
		assert.deepEqual(subject.forToken('Работа')?.range, range(14, 0, 8));
		assert.equal(subject.forToken('Условие'), undefined);
	});

	test('A2: constructIndex, непосредственные дети и суммарные ветви в порядке исходника', () => {
		const records = layout(['Procedure Test()', 'For Each X In Xs Do',
			'B(); B(); B(); B(); B();', 'Если У Тогда A(); A();',
			'ИначеЕсли К Тогда A(); A();', 'Иначе A(); A(); КонецЕсли;', 'EndDo;',
			'Try', 'For I = 1 To 2 Do EndDo;', 'Except',
			'While X Do Continue; EndDo;', 'EndTry;', 'EndProcedure']).blocks();
		assert.deepEqual(records.map(b => [b.id, b.parentId, b.kind, b.ordinaryCount, b.branchCount, b.childIds]), [
			[1, null, 'for', 5, 1, [2]], [2, 1, 'if', 6, 3, []], [5, null, 'try', 0, 2, [6, 8]],
			[6, 5, 'for', 0, 1, []], [8, 5, 'while', 1, 1, []],
		]);
		assert.deepEqual(records[1].keywordRange, range(3, 0, 4));
	});

	test('A3: группы до/в начале блока, общий диапазон у ребёнка, blank lines, UTF-16 и EOL', () => {
		for (const eol of ['\n', '\r\n']) {
			const subject = layout(['Procedure Test()', '// 😀', '//', '// текст', 'If Ready Then',
				'', '  // общий', '  While Ready Do // свой 😀', '    A();', '  EndDo;',
				'EndIf;', '//', '//', 'Try', '', '// Только bodyStart', '', '  Q = "query";', 'Except', '// чужая', 'EndTry;', 'EndProcedure'], eol);
			const [outer, inner, attempt] = subject.blocks();
			assert.deepEqual(outer.comments, [
				{ range: range(1, 0, 8, 3), lineCount: 3, hasText: true, placement: 'before' },
				{ range: range(6, 2, 10), lineCount: 1, hasText: true, placement: 'bodyStart' },
			]);
			assert.deepEqual(inner.comments.map(c => [c.placement, c.range]), [
				['before', outer.comments[1].range], ['inline', range(7, 17, 27)],
			]);
			assert.deepEqual(attempt.comments.map(c => [c.placement, c.lineCount, c.hasText]), [['before', 2, false], ['bodyStart', 1, true]]);
			assert.deepEqual(subject.forToken('"query"')?.comments, []);
		}
	});

	test('A3: кандидаты не проходят через соседнюю команду, ветвь, директиву, метод, другую группу', () => {
		const records = layout(['Procedure First()', '// другой метод', 'EndProcedure', 'Procedure Test()',
			'B(); // перед If', 'If X', 'Then // заголовок', 'Else', '// другая ветвь', 'EndIf;',
			'If Y Then A(); // к команде', 'EndIf;', 'If Z Then', '// первый', '', '// второй', 'A(); EndIf;',
			'// другой', '#Region X', 'While X Do', '// до директивы', '#EndRegion', 'A(); EndDo;',
			'If P Then', '// до аннотации', '&AtClient', 'A(); EndIf;', 'EndProcedure']).blocks();
		assert.deepEqual(records.map(b => b.comments.map(c => [c.placement, c.range.start.line])), [[['inline', 6]], [], [], [], []]);
		const empty = layout(['Procedure Test()', 'Try', '', '// пустое тело', '', 'Except', 'EndTry;', 'EndProcedure']).blocks()[0];
		assert.deepEqual(empty.comments.map(c => c.placement), ['bodyStart']);
	});

	test('A3: кандидат перед оператором, метка на той же строке, inline только к своему оператору/аргументу', () => {
		const subject = layout(['Function Test()', ' // метка', '  ~L: Return "метка";', 'X = // о запросе',
			'   "новый";', 'A = "первый"; B = "второй"; // второй', 'F("чужой", // к первому аргументу',
			'   "следующий");', 'G( // весь вызов', '  A, "общий");',
			'H(X // к аргументу X', ' , "иной");', 'EndFunction']);
		const c = (s: string) => subject.forToken(s)?.comments.map(r => [r.placement, r.range.start.line]);
		assert.deepEqual(c('"метка"'), [['before', 1]]);
		assert.deepEqual(subject.forToken('"метка"')?.anchor, range(2, 6, 12));
		assert.deepEqual(c('"новый"'), [['inline', 3]]);
		assert.deepEqual(c('"первый"'), []);
		assert.deepEqual(c('"второй"'), [['inline', 5]]);
		assert.deepEqual(c('"чужой"'), [['inline', 6]]);
		assert.deepEqual(c('"следующий"'), []);
		assert.deepEqual(c('"общий"'), [['inline', 8]]);
		assert.deepEqual(c('"иной"'), []);
	});

	test('A4: неполные методы целиком исключены, соседний метод и условные полные команды сохранены', () => {
		for (const bad of [
			['Call(1', 'Other();'], ['Call(1; 2);'], ['Call([1)];'], ['A(); B]);'], ['A = ', '#Region Split', '1;', '#EndRegion'],
			['Call(', '&AtClient', '1);'], ['X =', 'If Z Then EndIf;'], ['One()', 'Two();'], ['X = Old', 'Y.Text = "other";'],
		]) {
			const subject = layout(['Procedure Bad()', 'If B Then', 'A = "bad";', ...bad, 'EndIf;', 'EndProcedure',
				'#Если Клиент Тогда', 'Процедура Хороший()', 'Если В Тогда', '#If Test Then', 'X = "good";',
				'#Else', 'X = 2;', '#EndIf', 'КонецЕсли;', 'КонецПроцедуры', '#КонецЕсли']);
			assert.deepEqual(subject.blocks().map(b => [b.kind, b.ordinaryCount, b.hasDirectConditionalBoundary]), [['if', 2, true]]);
			assert.equal(subject.forToken('"bad"'), undefined);
			assert.ok(subject.forToken('"good"'));
		}
		const continued = layout(['Procedure X()', 'If Y Then', 'X = New', 'Object();', 'B = F()', 'And (Ready());',
			'Return G();', 'EndIf;', 'EndProcedure']);
		assert.equal(continued.blocks()[0].ordinaryCount, 3);
		assert.deepEqual(analyze('Procedure X()\nIf X Then'), { status: 'skipped', reason: 'incomplete' });
		assert.deepEqual(analyze('#Вставка'), { status: 'skipped', reason: 'unsupported-preprocessor' });
	});

	test('A4: незаконченный логический оператор не образует шестую команду; имена свойств допустимы', () => {
		for (const op of ['And', 'Or', 'Not', 'И', 'Или', 'Не']) {
			for (const semicolon of [';', '']) {
				const subject = layout(['Procedure Broken()', 'If B Then', 'F(); F(); F(); F(); F();',
					'A = B ' + op + semicolon, 'EndIf;', 'EndProcedure', 'Procedure Valid()', 'If X Then',
					'Y = Data.' + op + semicolon, 'EndIf;', 'EndProcedure']);
				assert.deepEqual(subject.blocks().map(b => [b.keywordRange.start.line, b.ordinaryCount]), [[7, 1]]);
			}
		}
		const valid = layout(['Procedure Valid()', 'If B Then', 'A = X And Not Y;', 'A = X Or Y;', 'А = Б И Не В;',
			'А = Б Или В;', 'A = Data.And;', 'A = F()', 'EndIf;', 'EndProcedure']);
		assert.equal(valid.blocks()[0].ordinaryCount, 6);
	});

	test('Отмена прерывает индексирование, проекцию блоков и поиск оператора', () => {
		const { model } = layout(['Procedure X()', 'If X Then F(); EndIf;', 'EndProcedure']);
		let left = 3;
		const check = () => { if (--left <= 0) { throw new Error('отмена'); } };
		assert.throws(() => buildStatementLayout(model, check), /отмена/);
		left = 1000; const index = buildStatementLayout(model, check);
		left = 1; assert.throws(() => index.blocks(), /отмена/);
		left = 1; assert.throws(() => index.statementFor(model.bodies[1].headerStart.range), /отмена/);
	});
});
