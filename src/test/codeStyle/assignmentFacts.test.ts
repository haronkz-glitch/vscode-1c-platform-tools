import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { assignmentFacts } from '../../features/codeStyle/analysis/bsl/assignmentFacts';

const analyze = (text: string) => analyzeBsl({ uri: 'file:///Form/Module.bsl', version: '1', text }, { isCancellationRequested: false });
const facts = (...lines: string[]) => assignmentFacts(analyze(lines.join('\n')));
suite('Code Style: общие факты присваивания BSL (#100)', () => {
	test('only a bare LHS at statement boundaries; header defaults, guards, qualifiers and subscripts do not write it', () => {
		const r = facts('&НаКлиенте', 'Асинх Процедура Тест(Знач Имя = 1)',
			'Если Имя = 2 Тогда', 'ПараметрыВыбора = Новый', '  Массив;', 'Иначе',
			'Объект.ПараметрыВыбора = Новый Массив(); Элементы[0] = 1;', 'КонецЕсли;',
			'Для i = 1 По 2 Цикл Exit(); КонецЦикла;',
			'Пока X = 2 Цикл След = Истина; КонецЦикла;',
			'Call("fake = true", X = 0); // Fake = 1;',
			'~Метка: Р = ((New FixedStructure(New Structure("Имя", X))));', 'КонецПроцедуры');
		assert.ok(r.complete);
		assert.deepEqual(r.assignments.map(f => [f.name, f.methodName, f.context, f.rhsType]),
			[['ПараметрыВыбора', 'Тест', 'client', 'Array'], ['След', 'Тест', 'client', 'Boolean'],
				['Р', 'Тест', 'client', 'FixedStructure']]);
		assert.deepEqual(r.assignments[0].range, { start: { line: 3, character: 0 }, end: { line: 3, character: 15 } });
	});
	test('type evidence must cover the whole RHS; compound, dynamic or chained results are unknown', () => {
		const r = facts('Procedure Fill()',
			'A = New Array; B = (Новый Структура("X", Начало)); C = True; D = -1.25; E = "text"; F = \'20260201\';',
			'G = New Array().Get(1); H = New("Array"); I = GetType(); J = Obj.Type; K = X + New Array;',
			'L = New UnknownType(); M = ((Новый ФиксированнаяСтруктура())); N = (New Array) = (New Structure);',
			'O = "line', '|line"; P = True Or False;', 'EndProcedure');
		assert.deepEqual(r.assignments.map(f => f.rhsType), ['Array', 'Structure', 'Boolean', 'Number', 'String', 'Date',
			undefined, undefined, undefined, undefined, undefined, undefined, 'FixedStructure', undefined, 'String', undefined]);
		assert.ok(r.assignments.every(f => f.rhsCertain === (f.rhsType !== undefined)));
	});
	test('parameter/module/local lookup is exact, independent of case and local to its method', () => {
		const r = facts('Var A, Б Export;', '&AtClient', 'Function One(Val Name=Get(1,2), // default', 'Второй=0) Export',
			'Var Лок, X;', 'nAmE = New Array; ВТОРОЙ = 1; x = 2; б = 3; У = 4;', 'EndFunction',
			'Procedure Two()', 'Name = New Array; x = 1; a = 1;', 'EndProcedure',
			'&НаСервереБезКонтекста', 'Процедура Три()', 'Имя = 0;', 'КонецПроцедуры', 'Вне = 0;');
		assert.deepEqual(r.assignments.map(f => f.explicitBinding),
			['parameter', 'parameter', 'local-variable', 'none', 'none', 'none', 'none', 'module-variable', 'none', 'unknown']);
		assert.deepEqual(r.assignments.map(f => f.context), [...Array(5).fill('client'),
			'server', 'server', 'server', 'no-context', 'unknown']);
		assert.equal(r.assignments.at(-1)?.methodName, undefined);
	});
	test('module variables without a directive belong to the server; client declarations do not shadow on the server', () => {
		const r = facts('Var ChoiceParameters;', '&AtClient', 'Var ClientSlot;', '&AtClient', 'Procedure A()',
			'ChoiceParameters = New Array; ClientSlot = 1;', 'EndProcedure', 'Procedure B()', 'ChoiceParameters = 1; ClientSlot = 1;', 'EndProcedure');
		assert.deepEqual(r.assignments.map(f => f.explicitBinding), ['none', 'module-variable', 'module-variable', 'none']);
	});
	test('command-only combined annotation is unknown in a form; no-context cannot see module variables', () => {
		const r = facts('Var ModuleSlot;', '&AtClientAtServer', 'Procedure A()', 'Parameters = New Array;', 'EndProcedure',
			'&НаКлиентеНаСервереБезКонтекста', 'Процедура Б(Параметр)', 'Перем Своя;',
			'ModuleSlot = 1; Своя = 1; Параметр = 1;', 'КонецПроцедуры');
		assert.deepEqual(r.assignments.map(f => [f.context, f.explicitBinding]),
			[['unknown', 'unknown'], ['no-context', 'none'], ['no-context', 'local-variable'], ['no-context', 'parameter']]);
	});
	test('conditional/unsupported declarations are not definite; unaffected targets still resolve', () => {
		const r = facts('#If FeatureFlag Then', 'Var A;', '#EndIf',
			'&НеизвестнаяАннотация', 'Procedure First()', 'B = New Array;', 'EndProcedure',
			'&AtServer', 'Procedure Second()', 'a = New Array; B = 1;', 'EndProcedure');
		assert.deepEqual(r.assignments.map(f => [f.name, f.explicitBinding, f.context]),
			[['B', 'unknown', 'unknown'], ['a', 'unknown', 'server'], ['B', 'none', 'server']]);
	});
	test('invalid or incomplete expressions do not create facts; a missing optional module is empty, skipped is partial', () => {
		const r = facts('Procedure F()', 'X = ; Y = (Z]; A = Obj.; B, C = 1; D = 1 +; E = 1;', 'EndProcedure');
		assert.equal(r.complete, false);
		assert.deepEqual(r.assignments.map(f => f.name), ['E']);
		const brokenCall = facts('Procedure F()', 'Call(0; Parameters = 1;); Safe = 2;', 'EndProcedure');
		const danglingArguments = facts('Procedure F()', 'ChoiceParameters = New Array(1 +); Parameters = Get(A +);',
			'Parameters = Get(A and, B); Good = New Array(1);', 'EndProcedure');
		assert.equal(danglingArguments.complete, false);
		assert.deepEqual(danglingArguments.assignments.map(f => f.name), ['Good']);
		assert.equal(brokenCall.complete, false);
		assert.deepEqual(brokenCall.assignments.map(f => f.name), ['Safe']);
		assert.deepEqual(assignmentFacts(undefined), { complete: true, assignments: [] });
		assert.deepEqual(facts('Procedure Broken()'), { complete: false, assignments: [] });
		let calls = 0;
		assert.throws(() => assignmentFacts(analyze('Procedure F()\nX = True;\nEndProcedure'),
			() => { if (++calls > 2) { throw new Error('cancel'); } }), /cancel/);
	});
	test('balanced constructor arguments with a missing separator do not prove an assignment', () => {
		const r = facts('Procedure F()', 'ChoiceParameters = New Array(1 2);',
			'ChoiceParameters = New Array(Get(1) Get(2));', 'Parameters = Get("one" "two");',
			'A = New Array(1, 2); B = New FixedStructure(New Structure("A", Not False Or True));',
			'C = New Array(Get(1) + 2);', 'EndProcedure');
		assert.equal(r.complete, false);
		assert.deepEqual(r.assignments.map(f => [f.name, f.rhsType]),
			[['A', 'Array'], ['B', 'FixedStructure'], ['C', 'Array']]);
	});
});
