import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { callSyntax } from '../../features/codeStyle/analysis/bsl/callSyntax';
import { callFacts, commonMethodIndex } from '../../features/codeStyle/analysis/bsl/callFacts';
import { emptyBslCallsSelection, normalizeBslCallsSelection } from '../../features/codeStyle/ruleApi/bslCallsSelection';
import { projectBslCalls } from '../../features/codeStyle/ruleApi/targetBslCalls';
import type { MetadataApi } from '../../features/codeStyle/contracts/metadata';

const analyze = (...lines: string[]) => analyzeBsl({ uri: 'file:///Ext/Module.bsl', version: 'test', text: lines.join('\n') }, { isCancellationRequested: false });
suite('Code Style: нейтральные места вызовов BSL (#111)', () => {
	test('#124: вызовы в модуле формы, локальное затенение и разные маски препроцессора', () => {
		const result = analyze('New UserMessage; // Message()', 'X.Lib.Method(); Lib.Method();',
			'&AtClient', 'Async Procedure Run()', '#If ThickClientManagedApplication Then', 'Message();',
			'#ElsIf ExternalConnection Then', 'Message();', '#Else', 'Message();', '#EndIf', 'EndProcedure',
			'Procedure Message()', 'EndProcedure');
		assert.equal(result.status, 'ready');
		const index = callSyntax(result.model, { kind: 'form' }, () => {});
		const [constructor] = index.byName.get('usermessage')!;
		assert.deepEqual([constructor.index, constructor.kind, constructor.caller, constructor.possibleSides],
			[1, 'constructor', undefined, ['server']]);
		assert.deepEqual(index.byName.get('method')?.map(site => [site.kind, site.receiverName]),
			[['qualified', undefined], ['qualified', 'Lib']]);
		const calls = index.byName.get('message')!;
		assert.deepEqual(calls.map(site => [site.location.range.start.line, site.branchContexts, site.possibleSides]), [
			[5, ['managedClient', 'server'], ['client']], [7, ['externalConnection'], []],
			[9, ['managedClient', 'ordinaryClient', 'server'], ['client']],
		]);
		for (const site of calls) {
			assert.deepEqual(site.caller, { name: 'Run', kind: 'procedure' });
			assert.deepEqual(site.annotationContexts, ['managedClient', 'ordinaryClient']);
			assert.equal(site.hasLocalDeclaration, true);
			assert.strictEqual(result.model.codeTokens[site.index].range, site.location.range);
		}
	});

	test('A1/A3: ближайшая повторяемая часть, диапазон имени, пустые слоты и строковый литерал', () => {
		const model = analyze('Procedure Run()', 'For Each X In Headers() Do', '  While More() Do',
			'    Try', '      For Each Y In Items() Do', '        If Yes Then Lib.Work(, X, "a""b", "a" + "b"); EndIf;',
			'      EndDo;', '    Except', '      Recover();', '    EndTry;', '  EndDo;', 'EndDo;', 'Done();', 'EndProcedure',
			'Procedure Next()', 'If X Then ElsIf Y Then Else EndIf;', 'Try Except EndTry;',
			'While Again() Do Advance(); EndDo; Finish();', 'EndProcedure');
		const facts = callFacts(model);
		assert.ok(facts.complete);
		assert.deepEqual(facts.calls.map(c => [c.callee, c.argumentCount, c.loop?.id, c.loop?.phase]), [
			['Headers', 0, undefined, undefined], ['More', 0, 2, 'condition'], ['Items', 0, 2, 'body'],
			['Work', 4, 4, 'body'], ['Recover', 0, 2, 'body'], ['Done', 0, undefined, undefined],
			['Again', 0, 13, 'condition'], ['Advance', 0, 13, 'body'], ['Finish', 0, undefined, undefined],
		]);
		const { args, calleeRange, key } = facts.calls[3];
		assert.deepEqual(args.map(a => [a.index, a.literalString]), [[1, undefined], [2, 'a"b'], [3, undefined]]);
		assert.equal(model.status, 'ready');
		assert.equal(model.model.lines[calleeRange.start.line].slice(calleeRange.start.character, calleeRange.end.character), 'Work');
		assert.equal(key, 'call:5:20');
	});
	test('A4/A5: комментарий, строка, конструктор не становятся вызовом; затенение до и после, #102 не меняется', () => {
		const facts = callFacts(analyze('Var ModuleVar;', 'Procedure Run(Param)', 'Var Explicit;', 'For Each Iter In Items Do',
			'Later.Read(); ModuleVar.Read(); Param.Read(); Explicit.Read(); Iter.Read(); Plain.Read();',
			'X = New ValueTable(); X = "Fake()"; // NoCall()', 'Later = Other;', 'EndDo;', 'Late.Read();', 'EndProcedure', 'Var Late;'));
		assert.ok(facts.complete);
		assert.deepEqual(facts.calls.map(c => [c.receiver, c.shadowed, c.receiverShadowed]), [
			['Later', false, true], ['ModuleVar', true, true], ['Param', true, true], ['Explicit', true, true],
			['Iter', true, true], ['Plain', false, false], ['Late', true, true],
		]);
		assert.equal(callFacts(analyze('Procedure Go()', 'For Each A In B Do', 'MissingEnd();', 'EndProcedure')).complete, false);
	});
	test('A5: экспорт предыдущей модульной переменной не скрывает последующее объявление', () => {
		for (const declaration of ['Var First Export, Common;', 'Перем Первый Экспорт, Common Экспорт;']) {
			const { calls } = callFacts(analyze(declaration,'Procedure Run()','Common.Get();','Other.Get();','EndProcedure'));
			assert.deepEqual(calls.map(c => [c.receiver,c.receiverShadowed]), [['Common',true],['Other',false]]);
		}
	});
	test('A4/A7: неопределённая платформа не означает серверный контекст', () => {
		const { calls } = callFacts(analyze('Procedure Run()', 'Outside();', '#If Server Then', 'AtProvider();', '#EndIf',
			'#If SomeFlag Then', 'Uncertain();', '#EndIf',
			'#If Not Client Then', 'NotClient();', '#EndIf',
			'#If ExternalConnection And Not Client Then', 'External();', '#EndIf',
			'#Если Сервер Тогда', 'НаСервере();', '#КонецЕсли',
			'#If Server And ExternalConnection Then', 'Contradiction();', '#EndIf',
			'#If Server Then', '#If Not Client Then', 'Nested();', '#EndIf', '#EndIf',
			'EndProcedure'));
		assert.deepEqual(calls.map(c => [c.callee, c.guardSide]), [
			['Outside', undefined], ['AtProvider', 'server'], ['Uncertain', 'unknown'],
			['NotClient','unknown'], ['External','unknown'], ['НаСервере','server'],
			['Contradiction','unknown'], ['Nested','server'],
		]);
	});
	test('A4: синтаксические операторы не являются нейтральными местами вызова', async () => {
		const facts = callFacts(analyze('Процедура Проверить()', 'Для каждого Элемент Из (Коллекция()) Цикл',
			'Для И = 1 По (Граница()) Цикл', 'Выполнить("НеизвестнаяПроцедура()");', 'Запрос.Выполнить();', 'КонецЦикла;', 'КонецЦикла;',
			'For Each Row In (Rows()) Do', 'For I = 0 To (Limit()) Do', 'Execute("Unknown()");',
			'Query.Execute();', 'Send(Compute());', 'EndDo;', 'EndDo;', 'КонецПроцедуры'));
		assert.ok(facts.complete);
		assert.deepEqual(facts.calls.filter(c => !c.neutralExcluded).map(c => [c.receiver,c.callee]), [
			[undefined,'Коллекция'],[undefined,'Граница'],['Запрос','Выполнить'],
			[undefined,'Rows'],[undefined,'Limit'],['Query','Execute'],[undefined,'Send'],[undefined,'Compute'],
		]);
		assert.deepEqual(facts.calls.filter(c => c.neutralExcluded).map(c => c.callee),
			['Из','По','Выполнить','In','To','Execute']);
		const noRead = async (): Promise<never> => assert.fail('Resolve none must not read metadata or files');
		const projection = await projectBslCalls({resolve:'none'}, facts, {
			scope:{kind:'bsl',module:{kind:'service'}}, uri:'file:///Ext/Module.bsl', metadata:{} as MetadataApi,
			readCommonFlags:noRead, readMethods:noRead, readFormContext:noRead, check:() => {},
		});
		assert.equal(projection.status,'ready');
		assert.deepEqual(projection.records.map(c => [c.receiverName,c.calleeName]),
			facts.calls.filter(c => !c.neutralExcluded).map(c => [c.receiver,c.callee]));
	});
	test('A8: сигнатура учитывает последнюю обязательную позицию и не принимает неполное объявление', () => {
		const methods = commonMethodIndex(analyze('Function Foo(Val X = 0, Y, Z = False) Export', 'EndFunction',
			'Procedure Ноль() Экспорт', 'КонецПроцедуры', 'Function Ambiguous(X=) Export', 'EndFunction'), () => {});
		assert.deepEqual(methods?.get('foo')?.[0].signature, { kind: 'function', parameterCount: 3, requiredParameterCount: 2 });
		assert.deepEqual(methods?.get('ноль')?.[0].signature, { kind: 'procedure', parameterCount: 0, requiredParameterCount: 0 });
		assert.equal(methods?.get('ambiguous')?.[0].signature, undefined);
	});
	test('C6: exact closed negative mobile frame guards declarations and simple sites in RU and EN', () => {
		for (const [guard, close] of [
			['#Если  НЕ МобильныйАвтономныйСервер Тогда // desktop',' #КонецЕсли // done'],
			['#iF NoT   mobileStandaloneServer tHeN // desktop','#eNDiF // done'],
		]) {
			const model = analyze(guard, 'Function ReadOne(Ref, Name, X = True, Y = False) Export',
				'First();', '#If OtherCondition Then', 'Inside();', '#EndIf', 'After();', 'EndFunction',
				'Function ReadMany(Refs, Name, X = True, Y = False) Export', 'EndFunction', close,
				'Procedure Outside()', 'Normal();', '#If Server Then // eligible', 'ServerOnly();', '#EndIf', 'EndProcedure');
			const methods = commonMethodIndex(model, () => {});
			const one = methods?.get('readone')?.[0], many = methods?.get('readmany')?.[0];
			assert.ok(one?.availabilityGuard);
			assert.deepEqual(one.availabilityGuard, {symbol:'mobile-standalone-server',negated:true});
			assert.strictEqual(many?.availabilityGuard,one.availabilityGuard);
			assert.ok(Object.isFrozen(one.availabilityGuard));
			assert.equal(one.conditional,true); // Old callArguments still treats it as conditional.
			assert.equal(methods?.get('outside')?.[0].availabilityGuard,undefined);
			const facts = callFacts(model);
			assert.strictEqual(facts.methods.get('readone')?.[0].availabilityGuard,one.availabilityGuard);
			assert.deepEqual(facts.calls.map(c=>[c.callee,c.availabilityPath]),[
				['First','non-mobile'],['Inside','other'],['After','non-mobile'],['Normal',undefined],['ServerOnly','server'],
			]);
		}
	});
	test('C6: a compound, nested, positive, malformed or alternative outer frame proves no availability', () => {
		const method = ['Function Read(Ref) Export','Inside();','EndFunction'];
		for (const [before, after] of [
			[['#If MobileStandaloneServer Then'],['#EndIf']],
			[['#If Not MobileStandaloneServer Or Server Then'],['#EndIf']],
			[['#If (Not MobileStandaloneServer) Then'],['#EndIf']],
			[['#If Other Then','#If Not MobileStandaloneServer Then'],['#EndIf','#EndIf']],
			[['#If Not MobileStandaloneServer Then'],['#ElseIf Server Then','#EndIf']],
			[['#If Not MobileStandaloneServer Then'],['#Else','#EndIf']],
			[['#If Not MobileStandaloneServer Then broken'],['#EndIf']],
			[['#If Not MobileStandaloneServer Then'],['#EndIf broken']],
			[['#If UnknownSymbol Then'],['#EndIf']],
			[['#If Server Then'],['#Else','#EndIf']],
		] as const) {
			const model = analyze(...before,...method,...after);
			const facts = callFacts(model);
			assert.equal(facts.methods.get('read')?.[0]?.availabilityGuard,undefined);
			assert.deepEqual(facts.calls.map(c=>c.availabilityPath),['other'],before.join(' ')+' '+after.join(' '));
		}
		const unclosed = analyze('#If Not MobileStandaloneServer Then',...method);
		assert.equal(unclosed.status,'skipped');
		assert.equal(commonMethodIndex(unclosed,()=>{}),undefined);
	});
	test('C6: conditional caller path is invalidated retroactively by a later Else/ElseIf', () => {
		const facts = callFacts(analyze('Procedure Run()', '#Если Сервер Тогда // ordinary guard','Before();',
			'#Иначе','After();','#КонецЕсли', '#If Not MobileStandaloneServer Then','First();',
			'#ElseIf Client Then','Second();','#EndIf','EndProcedure'));
		assert.deepEqual(facts.calls.map(c=>[c.callee,c.availabilityPath]),[
			['Before','other'],['After','other'],['First','other'],['Second','other'],
		]);
	});
	test('A2: строгий отбор, нормализация имён и отсутствие ограничения при пустой проекции', () => {
		const s = normalizeBslCallsSelection({ resolve: 'direct', filter: { receiverNames: ['БСП', 'бсп'] }, argumentIndexes: [1, 1, 0],
			providerExports: [{ receiverName: 'A', methodNames: ['Go'] }, { receiverName: 'a', methodNames: ['go', 'Another'] }] });
		assert.deepEqual(s.filter, { receiverNames: ['БСП'] });
		assert.ok(s.argumentIndexes instanceof Set);
		assert.deepEqual([...s.argumentIndexes], [1, 0]);
		assert.deepEqual(s.providerExports, [{ receiverName: 'A', methodNames: ['Go', 'Another'] }]);
		assert.equal(emptyBslCallsSelection(normalizeBslCallsSelection({ resolve: 'none', filter: { loopKinds: [] } })), true);
		assert.equal(emptyBslCallsSelection(normalizeBslCallsSelection({ resolve: 'direct', argumentIndexes: [], providerExports: [] })), false);
		for (const invalid of [null, {}, [], { resolve: 'none', providerExports: [] }, { resolve: 'none', filter: { transfers: [] } },
			{ resolve: 'foo' }, { resolve: 'direct', unknown: 0 }, { resolve: 'none', includeSimpleConditionalExports: true },
			{ resolve: 'direct', includeSimpleConditionalExports: false }, { resolve: 'direct', includeSimpleConditionalExports: 'true' }, { resolve: 'direct', [Symbol()]: 1 },
			{ resolve: 'direct', filter: { unknown: [] } }, { resolve: 'direct', filter: { callerSides: ['Server'] } },
			{ resolve: 'direct', filter: { calleeNames: [''] } }, { resolve: 'direct', argumentIndexes: [-1] },
			{ resolve: 'direct', argumentIndexes: new Array(1) },
			{ resolve: 'direct', argumentIndexes: [0.5] }, { resolve: 'direct', providerExports: [{ receiverName: 'x' }] }]) {
			assert.throws(() => normalizeBslCallsSelection(invalid), TypeError);
		}
	});
});
