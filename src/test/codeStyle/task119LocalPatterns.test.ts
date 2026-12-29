import * as assert from 'node:assert/strict';
import type { BslFlowResult, BslLocalPatternFact, BslLocalPatternsSelection } from '../../features/codeStyle/contracts/bslFlow';
import type { RuleContext } from '../../features/codeStyle/contracts/rule';
import { load } from './callLoopRuleFixture';
import { flags, task119Context } from './task119Fixtures';
import { rangeText } from './queryNameFixture';
import { token } from './helpers';
import { ruleCancellation } from './ruleCancellation';

const rule = load('prefer-platform-methods');
const local:BslLocalPatternsSelection = {section:'localPatterns',filter:{kinds:['assignmentRun','foreach','if']}};
type Ready = Extract<BslFlowResult,{section:'localPatterns';status:'ready'}>;
type Loop = Extract<BslLocalPatternFact,{kind:'foreach'}>;
const caller = {name:'Caller',flags};
const method = (code:string, args = '') => ['Procedure Run('+args+')',...code.split('\n'),'EndProcedure'];
const table = 'T=New ValueTable;\n';
const column = 'T.Columns.Add("N");\n';
const exact = 'T.Columns.Add("N",New TypeDescription("Number"));\n';
const dynamic = 'T.Columns.Add("N",CurrentType);\n';
const loop = (body:string) => 'For Each I In T Do\n'+body+'\nEndDo;';
const write = loop('I.N=10;');
const unload = 'D=New Array;\n'+loop('D.Add(I.N);');
const query = 'Q=New Query("SELECT A.N AS N FROM Catalog.X AS A");\nT=Q.Execute().Unload();\n';
const create = 'D=New Structure("B,A,C",1,2,3);\nS=New Structure("B,A,C",4,5,6);\n';
const copy = 'D.B=S.B;\nD.A=S.A;\nD.C=S.C;';
const find = 'D=New Array;\n'+loop('If I.N = 10 Then\nD.Add(I);\nEndIf;')+'\nZ=D.Count();';
const form = {relative:'CommonForms/Probe/Ext/Form/Module.bsl'};

async function ready(context:RuleContext, choose=local):Promise<Ready> {
	const result = await context.bsl.flow(choose);
	assert.ok(result.status === 'ready' && result.section === 'localPatterns',JSON.stringify(result));
	return result;
}
const onlyLoop = (r:Ready):Loop => {
	assert.equal(r.records.filter(row=>row.kind==='foreach').length,1,JSON.stringify(r.records));
	return r.records.find(row=>row.kind==='foreach') as Loop;
};

suite('Task 119: локальные факты и политика платформенного правила',()=>{
	test('P1: именованные колонки различают untyped, scalar и unknown; конструктор/ключи/итератор/before/after',async()=>{
		for (const [label,init,name,typing,scalar] of [
			['нет описания типа',table+column,'N','untyped',undefined],
			['явный Number',table+exact,'N','scalar','number'],
			['вычисляемое описание',table+dynamic,'N','unknown',undefined],
			['явный alias запроса',query,'N','unknown',undefined],
			['нет явного alias',query.replace(' AS N',''),'N',undefined,undefined],
			['неизвестное имя поля даже в пустой таблице',table+column,'Missing',undefined,undefined],
		] as const) {
			const lines = method(init+write.replace('I.N','I.'+name)), fact = onlyLoop(await ready(task119Context(lines).context));
			const op = fact.operations[0];
			assert.ok(op.kind==='assign',label);
			assert.deepEqual([fact.collection.proof?.objectKind,op.target.root,op.target.member,op.target.proof?.memberKnown,
				op.target.proof?.columnTyping,op.target.proof?.scalarKind],[label==='нет явного alias'?undefined:'valueTable','I',name,typing ? true : undefined,typing,scalar],label);
			assert.equal(op.target.proof?.ownerKey,fact.collection.proof?.allocationKey,label);
		}
		const loaded = onlyLoop(await ready(task119Context(method(table+column+unload+'\nZ=D.Count();')).context));
		assert.ok(loaded.before?.value.kind==='constructor');
		assert.equal(loaded.before.value.objectKind,'array');
		assert.deepEqual(loaded.usesAfter.find(x=>x.bindingKey===loaded.before?.target.bindingKey),
			{bindingKey:loaded.before.target.bindingKey,count:1,onlyCountRead:true});
		const later = method('Var D;\n' + table + column + unload + '\nWhile Active Do\nZ = D.Count();\nEndDo;');
		const repeated = onlyLoop(await ready(task119Context(later).context));
		assert.ok(repeated.before);
		const { bindingKey } = repeated.before.target;
		assert.deepEqual(repeated.usesAfter.find(use => use.bindingKey === bindingKey), { bindingKey, count: 1 });
		const structure = (await ready(task119Context(method(create+copy)).context)).records.flatMap(record=>
			record.kind==='assignmentRun' ? record.assignments.filter(x=>x.target.member).map(x=>[x.target.member,x.target.proof?.memberKnown]) : []);
		assert.deepEqual(structure,[['B',true],['A',true],['C',true]]);
		const adjacent = await ready(task119Context(method(create+'D.B=1; D.A=2; S.B=3; S.A=4;')).context);
		assert.deepEqual(adjacent.records.map(r => r.kind === 'assignmentRun' &&
			r.assignments.map(a => [a.target.root,a.target.member])), [
			[['D','B'],['D','A']], [['S','B'],['S','A']],
		]);
	});

	test('P1: серия в цикле требует нового получателя и нового владельца строки', async () => {
		const selection: BslLocalPatternsSelection = { section: 'localPatterns', filter: { kinds: ['assignmentRun'] } };
		for (const [kind, init, body] of [
			['structure', 'D = New Structure("A,B");\n', 'If True Then\nD.A = 1; D.B = 2;\nEndIf;'],
			['valueTableRow', table, 'R = T.Add();\nR.A = 1; R.B = 2;'],
		] as const) {
			for (const fresh of [false, true]) {
				const code = (fresh ? '' : init) + 'For Each X In Items Do\n' + (fresh ? init : '') + body + '\nEndDo;';
				const { records } = await ready(task119Context(method(code)).context, selection);
				assert.equal(records.length, 1, code);
				const [run] = records;
				assert.ok(run.kind === 'assignmentRun', code);
				assert.deepEqual(run.assignments.map(a => [a.target.member, fresh ? a.target.proof?.objectKind : a.target.proof]),
					['A', 'B'].map(member => [member, fresh ? kind : undefined]), code);
				if (kind === 'valueTableRow' && fresh) {
					const owner = run.assignments[0].target.proof?.ownerKey;
					assert.ok(owner);
					assert.equal(run.assignments[1].target.proof?.ownerKey, owner);
				}
			}
		}
	});

	test('P2: серии исключены в обеих частях попытки и их потомках, но доступны после блока', async () => {
		const run = 'D = New Structure("A,B"); D.A = 1; D.B = 2;';
		const nested = ['Try', run, 'Except', run, 'EndTry;'];
		const lines = method(['Try', run, ...nested, 'Except', run, ...nested, 'EndTry;', run].join('\n'));
		const { records } = await ready(task119Context(lines).context);
		assert.deepEqual(records.map(r => [r.kind, r.range.start.line]), [['assignmentRun', 16]]);
	});

	test('P2: нет доказательства через alias, escape, reassign, форму, параметры, смешанные ветви или динамический код',async()=>{
		for (const [name,body,fixture,args,expected] of [
			['неявный локальный итератор в общем модуле',table+column+write,caller,'','known'],
			['неявный итератор в форме',table+column+write,form,'','no-record'],
			['явные локальные имена в форме','Var T,I;\n'+table+column+write,form,'','known'],
			['параметр вместо итератора',table+column+write,caller,'I','no-record'],
			['тот же binding',table+column+write.replace('In T','In I'),caller,'','no-record'],
			['другой binding',table+column+write.replace('I.N','J.N'),caller,'','no-record'],
			['неизвестный RHS',table+column+write.replace('10','GetValue()'),caller,'','no-record'],
			['вызов раскрывает таблицу',table+column+'Escape(T);\n'+write,caller,'','unknown'],
			['перезапись таблицы',table+column+'T=Source;\n'+write,caller,'','unknown'],
			['поддержанное тело отсутствует',table+column+loop('If True Then\nIf True Then\nI.N=10;\nEndIf;\nEndIf;'),caller,'','no-record'],
			['метка',table+column+'~Label:\n'+write,caller,'','no-record'],
			['условие препроцессора',table+column+'#Если Сервер Тогда\n'+write+'\n#КонецЕсли',caller,'','no-record'],
			['Попытка и Исключение','Попытка\n'+table+column+write+'\nИсключение\n'+table+column+write+'\nКонецПопытки;',caller,'','no-record'],
			['динамический Eval после кандидата',table+column+write+'\nX=Eval("I.N");',caller,'','no-record'],
			['динамический Выполнить после кандидата',table+column+write+'\nВыполнить("X=I.N");',caller,'','no-record'],
		] as const) {
			const result = await ready(task119Context(method(body,args),fixture).context);
			const found = result.records.filter(record=>record.kind==='foreach');
			if (expected==='no-record') { assert.deepEqual(found,[],name); continue; }
			assert.equal(found.length,1,name);
			const op = found[0].operations[0]; assert.ok(op.kind==='assign',name);
			assert.equal(op.target.proof?.memberKnown,expected==='known'?true:undefined,name);
		}
		for (const [name,body] of [
			['чтение после цикла',table+column+write+'\nX=I.N;'],
			['чтение на следующей итерации внешнего while','While RunAgain Do\nX=I.N;\n'+table+column+write+'\nEndDo;'],
		] as const) {
			const output=await ready(task119Context(method(body)).context);
			const records=output.records.filter(r=>r.kind==='foreach');
			if(name.startsWith('чтение на следующей')) { assert.deepEqual(records,[],name); continue; }
			assert.equal(records.length,1,name);
			assert.equal(records[0].usesAfter.find(use=>use.bindingKey===records[0].iterator.bindingKey)?.count,1,name);
		}
	});

	test('P2: модульный итератор и перехват метода исключают рекомендацию', async () => {
		for (const header of ['Var I;', '&Вместо("Run")']) {
			const result = await ready(task119Context([header,...method(table+column+write)], {...caller,extension:true}).context);
			assert.deepEqual(result.records.filter(r=>r.kind==='foreach'), [], header);
		}
	});

	test('P3: пустая или нерелевантная проекция не строит лишних фактов',async()=>{
		const inputs=task119Context(method(query+unload));
		assert.deepEqual((await ready(inputs.context,{...local,filter:{kinds:[]}})).records,[]);
		assert.deepEqual((await ready(inputs.context,{...local,filter:{kinds:['foreach'],methodNames:['Unknown']}})).records,[]);
		assert.deepEqual([inputs.counts.names,inputs.counts.query],[0,0]);
		assert.equal(onlyLoop(await ready(inputs.context)).operations[0].kind,'call');
		assert.deepEqual(inputs.counts,{names:1,query:1,properties:0,index:0,form:0});
		for (const [body,select] of [
			[loop('X=I.N;'),{...local,filter:{kinds:['foreach'],operationKinds:['assign']}}],
			['D=New Structure;\n'+loop('D.Insert("N",I.N);'),{...local,filter:{kinds:['foreach'],methodNames:['Insert']}}],
		] as const) {
			const irrelevant=task119Context(method(query+body));
			const result=await ready(irrelevant.context,select);
			assert.equal(result.records.length,1,body);
			assert.equal(result.records[0].kind,'foreach',body);
			assert.deepEqual([irrelevant.counts.names,irrelevant.counts.query],[1,0],body);
		}
		const cancel={...token,isCancellationRequested:true};
		const cancelled=task119Context(method(query+unload),caller,{}, {context:ruleCancellation(cancel)});
		await assert.rejects(ready(cancelled.context),{code:'cancelled'});
		assert.deepEqual([cancelled.counts.names,cancelled.counts.query],[0,0]);
	});

	const keys = ['checkFillPropertyValues','checkUnloadColumn','checkFillColumnValues','checkFindRows'];
	const run = async (reply:Ready, options:Record<string,boolean>={}, called=true) => {
		const selections:BslLocalPatternsSelection[]=[];
		const result = await rule.check({settings:{options},checkCancellation:()=>{},
			bsl:{flow:async(selection:BslLocalPatternsSelection)=>{selections.push(selection); return reply;}}} as unknown as RuleContext);
		assert.ok(Array.isArray(result));
		assert.equal(selections.length,called?1:0);
		if (called) { assert.equal(selections[0].section,'localPatterns'); }
		return result;
	};
	test('P4: минимальный размер, точный whitelist в исходном порядке, серии и локальное затенение',async()=>{
		const two=copy.split('\n').slice(0,2).join('\n');
		const lines=method(create+two+'\nTouch();\n'+create+copy+'\nTouch();\n'+create+copy);
		const source=(await ready(task119Context(lines).context));
		const issues=await run(source);
		assert.deepEqual(issues.map(i=>rangeText(lines.join('\n'),i.location.range)),[copy,copy]);
		assert.ok(issues.every(i=>i.message.includes('ЗаполнитьЗначенияСвойств(D, S, "B,A,C")')));
		assert.deepEqual(await run({...source,localNames:['fILLpROPERTYvALUES']}),[]);
	});

	test('P5: четыре независимые опции, причины, диапазоны и проверяемое отключение выборки',async()=>{
		assert.deepEqual(Object.entries(rule.options??{}).map(([key,value])=>[key,value.default]),keys.map(key=>[key,true]));
		const lines=[create+copy,table+column+unload,table+column+write,table+exact+find]
			.flatMap((text,index)=>method(text).map((line,n)=>n===0?line.replace('Run','Run'+index):line));
		const facts=await ready(task119Context(lines).context);
		const result=await run(facts), names=['fillProperties','unloadColumn','fillColumn','findRows'];
		assert.deepEqual(result.map(issue=>issue.anchor?.split(':')[1]),names);
		assert.deepEqual(result.map(issue=>rangeText(lines.join('\n'),issue.location.range)),
			[copy,loop('D.Add(I.N);').slice(0,-1),write.slice(0,-1),loop('If I.N = 10 Then\nD.Add(I);\nEndIf;').slice(0,-1)]);
		for(const [index,fragment] of [
			'ЗаполнитьЗначенияСвойств(D, S, "B,A,C")','D = T.ВыгрузитьКолонку("N")',
			'T.ЗаполнитьЗначения(10, "N")','D = T.НайтиСтроки(Новый Структура("N", 10))',
		].entries()) {
			assert.ok(result[index].message.includes(fragment),result[index].message);
			assert.equal(result[index].location.uri,facts.uri);
			assert.equal(result[index].fix,undefined);
			assert.deepEqual(await run(facts,{[keys[index]]:false}),result.filter((_,i)=>i!==index));
		}
		assert.deepEqual(await run(facts,Object.fromEntries(keys.map(k=>[k,false])),false),[]);
		for (const [label,code] of [
			['тип колонки неизвестен',table+dynamic+write],
			['скаляр несовместим',table+exact+write.replace('10','True')],
			['вместо = использовано <>',table+exact+find.replace(' = 10',' <> 10')],
			['используется сам массив, не Count',table+exact+find.replace('Z=D.Count();','Z=D;')],
			['неподдерживаемый критерий строка',table+exact.replace('Number','String')+find.replace('10','"abc"')],
		] as const) {
			const reply=await ready(task119Context(method(code)).context);
			assert.equal(onlyLoop(reply).operations.length,1,label);
			assert.deepEqual(await run(reply),[],label);
		}
	});
});
