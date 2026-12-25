import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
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
