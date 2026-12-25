import * as assert from 'node:assert/strict';
import { check, checkModule, load, site, span } from './callLoopRuleFixture';

const rule = load('form-server-call-in-loop');
suite('Task111 №487: повтор серверного вызова из клиентской формы', () => {
	test('B1/B3: аргументы не запрашиваются; две диагностики на именах двух вызовов', async () => {
		const qualified = site({ key: 'call:7:20', receiverName: 'Pricing', calleeKind: 'commonModule', calleeName: 'Price',
			providerName: 'Pricing', transfer: 'client-to-server-no-context', argumentCount: 1,
			location: { uri: 'file:///cf/Form/Module.bsl', range: { start:{line:7,character:20},end:{line:7,character:25} } } });
		const calls = [site(), qualified];
		const { issues, selection } = await check(rule, { status:'ready', complete:true, records:calls, providers:[] });
		assert.deepEqual(selection, { resolve:'direct', filter:{ callerSides:['client'],loopKinds:['for','while'],
			transfers:['client-to-server-context','client-to-server-no-context'] } });
		assert.deepEqual(issues.map(i => [i.anchor, i.location]), calls.map(c => [c.key,c.location]));
		assert.match(issues[0].message!, /«Save».*одним вызовом/u);
		assert.match(issues[1].message!, /«Pricing.Price»/u);
	});
	test('B2/B4: отсутствие повтора, перехода, адресата или стороны даёт ноль', async () => {
		const records = [site({loop:undefined}), site({transfer:'same-side'}), site({callerSide:'server'}),
			site({callerSide:'both'}), site({callerSide:'unknown'}), site({calleeKind:'unknown'}),
			site({calleeKind:'other'}),site({transfer:'unknown'})];
		assert.deepEqual((await check(rule,{ status:'ready',complete:false,records,providers:[] })).issues,[]);
		assert.deepEqual((await check(rule,{status:'skipped',reason:'ambiguous-structure'})).issues,[]);
		const call = site({loop:{id:3,kind:'while',phase:'condition',keywordRange:span}});
		assert.equal((await check(rule,{status:'ready',complete:true,records:[call],providers:[]})).issues.length,1);
	});
});

suite('Task111 №487: пользовательский JS поверх синтаксиса и реальных маршрутов', () => {
	const declarations = '&AtServerNoContext\nFunction Price(Val Item)\nReturn 1;\nEndFunction\n'
		+ '&AtServer\nProcedure Update()\nEndProcedure\n&AtClient\nProcedure Local()\nEndProcedure';
	const form = (body: string, directive = '&AtClient') => directive + '\nProcedure Click()\n' + body + '\nEndProcedure\n' + declarations;
	test('B1/B2/B4/B5: два вызова с разными маршрутами, condition против FOR header; большой аргумент не меняет №487', async () => {
		const text = form('For Each Row In Rows Do\nRow.Amount = Price(Row.Item); Update(); Local();\nEndDo;\n'
			+ 'Price(New SpreadsheetDocument);\nFor Each Row In Price(1) Do\nLocal();\nEndDo;\nWhile Price(1) Do\nLocal();\nEndDo;');
		const findings = await checkModule(rule,text);
		assert.deepEqual(findings.map(f=>f.source),['Price','Update','Price']);
		assert.equal(new Set(findings.map(f=>f.anchor)).size,3);
		assert.deepEqual(await checkModule(rule,form('Update();\nFor Each Row In Rows Do\nLocal();\nEndDo;')),[]);
		assert.deepEqual(await checkModule(rule,form('For Each Row In Rows Do\nUpdate();\nEndDo;','&AtServer')),[]);
	});
	test('B4: Not Server in a managed client form keeps its proven client side, in RU and EN', async () => {
		for (const guard of ['#If Not Server Then','#Если НЕ Сервер Тогда']) {
			const close = guard.startsWith('#If') ? '#EndIf' : '#КонецЕсли';
			assert.deepEqual((await checkModule(rule,form('While Ready Do\n'+guard+'\nUpdate();\n'+close+'\nEndDo;')))
				.map(i=>i.source),['Update']);
		}
	});
	test('B3: zero-arg qualified RPC, фактический экспорт, serverCall и затенение',async () => {
		const text = form('For Each Row In Rows Do\nPricing.Refresh();\nEndDo;');
		const provider = {name:'Pricing',body:'Procedure Refresh() Export\nEndProcedure',serverCall:true};
		assert.deepEqual((await checkModule(rule,text,{provider})).map(i=>i.source),['Refresh']);
		assert.deepEqual(await checkModule(rule,text,{provider:{...provider,serverCall:false}}),[]);
		assert.deepEqual(await checkModule(rule,text,{provider:{...provider,body:'Procedure Refresh()\nEndProcedure'}}),[]);
		assert.deepEqual(await checkModule(rule,form('While Ready Do\nPricing.Refresh();\nEndDo;\nPricing = Local();'),{provider}),[]);
	});
});
