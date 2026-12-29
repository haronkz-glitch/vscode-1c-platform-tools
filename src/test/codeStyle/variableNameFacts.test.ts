import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { assignmentFacts, collectVariableNameFacts } from '../../features/codeStyle/analysis/bsl/assignmentFacts';
import { buildVariableScopes } from '../../features/codeStyle/analysis/bsl/assignmentScopes';
import { controlFlow, flowIndex } from '../../features/codeStyle/analysis/bsl/flowIndex';
import { buildStatementLayout } from '../../features/codeStyle/analysis/bsl/statementLayout';

const analyze = (text: string) => analyzeBsl({ uri: 'file:///CommonModules/Test/Module.bsl', version: '1', text }, { isCancellationRequested:false });
function facts(text: string, names = true, rhs = true) {
	const result = collectVariableNameFacts(analyze(text), { names, rhs }, () => {});
	assert.equal(result.status, 'ready');
	if (result.status !== 'ready') { throw Error('unreachable'); }
	return result;
}

suite('Task 104 neutral variable name facts', () => {
	test('declarations, parameters, lexical scopes and iterator bindings; no form-only side masks', () => {
		const result = facts(`Var модуль, _Флаг;
#If ThinClient Then
Procedure One(Val Контрагент, // parameter
	П = Get(1, 2)) Export
	Var i, МассивДокументов;
	Контрагент = П;
	For i = 1 To 3 Do
		МассивДокументов = New Structure;
	EndDo;
	For Each _элемент In Список Do
		модуль = 1;
	EndDo;
	П = 2;
EndProcedure
#EndIf
Procedure Two()
	#If ThinClient Then
		ДокументСсылка = Документ.ПолучитьОбъект();
	#EndIf
EndProcedure`);
		assert.deepEqual(result.declarations.map(d => [d.name,d.kind]), [
			['модуль','module-variable'],['_Флаг','module-variable'],['Контрагент','parameter'],['П','parameter'],
			['i','local-variable'],['МассивДокументов','local-variable'],['i','iterator'],['_элемент','iterator'],
		]);
		assert.equal(result.declarations[4].scopeKey,result.declarations[6].scopeKey);
		assert.deepEqual(result.assignments.map(f => [f.name,f.explicitBinding]), [
			['Контрагент','parameter'], ['МассивДокументов','local-variable'], ['модуль','module-variable'],
			['П','parameter'], ['ДокументСсылка','none'],
		]);
		assert.equal(result.assignments[2].scopeKey,'module');
		assert.notEqual(result.assignments[3].scopeKey,result.assignments[4].scopeKey);
		assert.equal(result.assignments[1].rhsForm?.kind,'constructor');
	});
	test('ambiguous and conditional bindings, no-context module scope, interception', () => {
		const result = facts(`Var М;
#If Feature Then
Var У;
#EndIf
&Before("Method")
Procedure P(м)
	Var X;
	м = 1; X = 1; У = 1;
EndProcedure
&AtServerNoContext
Procedure Q()
	М = 1;
	#If Feature Then
	Var X;
	#EndIf
	X = 1;
EndProcedure
#If Feature Then
Procedure Same()
	Var Л;
	Л = 0;
EndProcedure
#Else
Procedure Same()
	Var Л;
	Л = 0;
EndProcedure
#EndIf`);
		assert.deepEqual(result.assignments.map(f => [f.name,f.explicitBinding,f.interceptedParameter]), [
			['м','parameter',true], ['X','local-variable',false], ['У','unknown',false], ['М','unknown',false],
			['X','unknown',false], ['Л','local-variable',false], ['Л','local-variable',false],
		]);
		assert.notEqual(result.assignments.at(-1)?.scopeKey,result.assignments.at(-2)?.scopeKey);
	});
	test('exact constructor/terminal chain; no RHS type inference or unsupported terminal shape', () => {
		const result = facts(`Procedure A()
X = New FixedArray(Исходный);
X = (Doc.GetObject());
X = Документы.СчетФактураВыданный.НайтиПоНомеру(1);
X = Call().Items[0].Ref;
X = X.GetObject().Комментарий;
X = X + Y.Ссылка;
X = X.Ссылка[0];
X = New Array().Count();
X = New("Array");
X = Not Doc.Ref;
X = GetObject();
X = X.Ref();
X = Obj.Ref[0].Something();
EndProcedure`, false);
		assert.deepEqual(result.declarations,[]);
		assert.deepEqual(result.assignments.map(f => f.rhsForm), [
			{kind:'constructor',name:'FixedArray'},
			{kind:'terminalCall',name:'GetObject',hasArguments:false},
			{kind:'terminalCall',name:'НайтиПоНомеру',hasArguments:true,directReceiverPath:['Документы','СчетФактураВыданный']},
			{kind:'terminalProperty',name:'Ref'},
			{kind:'terminalProperty',name:'Комментарий'},
			undefined,undefined,undefined,undefined,undefined,undefined,
			{kind:'terminalCall',name:'Ref',hasArguments:false},
			{kind:'terminalCall',name:'Something',hasArguments:false},
		]);
	});
	test('selection and old #100 projection do not leak extra fields or change typing', () => {
		const text = 'Procedure A()\nМассивДокументов = New Structure;\nEndProcedure';
		const analysis = analyze(text);
		assert.deepEqual(collectVariableNameFacts(analysis,{names:false,rhs:false},()=>{}),{status:'ready',declarations:[],assignments:[]});
		const r = facts(text,true,false);
		assert.ok(!('nameWords' in r.assignments[0]) && !('rhsForm' in r.assignments[0]));
		assert.deepEqual(assignmentFacts(analysis).assignments.map(f=>[f.name,f.rhsType,f.rhsCertain]),[['МассивДокументов','Structure',true]]);
		assert.ok(!('rhsForm' in assignmentFacts(analysis).assignments[0]));
		assert.throws(()=>collectVariableNameFacts(analysis,{names:true,rhs:true},()=>{throw Error('cancel');}),/cancel/);
	});
	test('#123: неверный RHS мешает Naming при обеих масках, соседняя функция доступна Flow', () => {
		const analysis = analyze('Procedure Bad()\nX = New Array(1 +);\nEndProcedure\n' +
			'Function Good(P)\nIf P Then B(); EndIf;\nReturn P;\nEndFunction');
		assert.equal(analysis.status, 'ready');
		const check = () => {};
		const scopes = buildVariableScopes(analysis.model, check);
		for (const rhs of [false, true]) {
			assert.deepEqual(collectVariableNameFacts(analysis, {names:true, rhs}, check, () => scopes),
				{status:'skipped', reason:'incomplete'}, 'rhs=' + rhs);
		}
		const ix = flowIndex(analysis.model, buildStatementLayout(analysis.model, check), check, () => scopes);
		const records = controlFlow(ix, {section:'controlFlow', filter:{kinds:['if']}}, true, check);
		assert.deepEqual(records.map(f => [f.methodName, f.tail.kind === 'sole-value-return' && f.tail.valueKind]),
			[['Good','parameter']]);
	});
});
