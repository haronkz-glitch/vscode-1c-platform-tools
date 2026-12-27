import * as assert from 'node:assert/strict';
import type { BslExportsSelection } from '../../features/codeStyle/contracts/bslExports';
import { client, clientFlags, descriptor, flags, messageExport, messageMethod, server, task119Context } from './task119Fixtures';

const position = {line:1,character:0};
const site = {key:'site',position};
const select:BslExportsSelection = {requests:[{kind:'export',receiverName:server,methodName:messageMethod,sites:[site]}]};
const script = (before='', args='', after='') => ['Procedure Run('+args+')',before+'Probe();',after,'EndProcedure'];
const both = {...clientFlags,server:true};
const chosen = async (fixture:ReturnType<typeof task119Context>, s=select)=>{
	const result = await fixture.context.analyzeBslExports(s);
	assert.ok(result.status==='ready',JSON.stringify(result));
	return result.records;
};

suite('Task 119: B3, проспективные экспорты без существующего вызова БСП',()=>{
	test('Неизвестные ключи выборки отклоняются до чтения провайдера', async () => {
		const fixture = task119Context(script());
		for (const key of [Symbol('extra'), 'extra']) {
			const invalid = Object.defineProperty({...select}, key, {value:true});
			await assert.rejects(chosen(fixture, invalid), /Некорректная выборка analyzeBslExports/u);
		}
		assert.equal(fixture.counts.properties, 0);
	});
	test('Оператор Execute без скобок не позволяет доказать видимость будущего вызова', async () => {
		const body = ['Procedure Run()', `Execute "${server}=1;";`, 'Probe();', 'EndProcedure'];
		const [record] = await chosen(task119Context(body), {requests:[{
			...select.requests[0], sites:[{...site,position:{line:2,character:0}}],
		}]});
		assert.equal(record.sites[0].visibility, 'unknown');
	});
	test('Одна точка видимости без чтения провайдера, разные позиции одного ключа недопустимы', async () => {
		const fixture = task119Context(script());
		const request = {kind:'visibility',receiverName:server,sites:[site]} as const;
		const records = await chosen(fixture, {requests:[request,{...request,receiverName:server.toUpperCase()}]});
		assert.deepEqual(records,[{...request,sites:[{...site,visibility:'clear',contexts:['server'],contextComplete:true}]}]);
		await assert.rejects(chosen(fixture, {requests:[request,{...request,sites:[{...site,position:{line:1,character:1}}]}]}),
			/Некорректная выборка analyzeBslExports/u);
		assert.deepEqual([fixture.counts.properties,fixture.counts.index], [0,0]);
	});
	test('Неоднозначный состав провайдера не разрешает выбор произвольного экспорта', async () => {
		const d = descriptor(server,flags);
		d.provenance.sources.push({...d.object,sourceKey:'extension'});
		const metadata = {...task119Context(script()).metadata, properties:async () => d};
		const fixture = task119Context(script(), undefined, {}, {routes:{metadata}});
		const [record] = await chosen(fixture);
		assert.ok(record.kind==='export');
		assert.equal(record.state, 'unknown');
		assert.equal(record.declaration, undefined);
		assert.deepEqual(record.sites[0].access, [{context:'server',state:'unknown'}]);
		assert.equal(fixture.counts.index, 0);
	});
	test('Сигнатура, отсутствие/private, условный/двойной/грязный индекс и пустая выборка',async()=>{
		const body=script();
		assert.ok(!body.join('\n').includes(server));
		const known=task119Context(body);
		assert.deepEqual(await chosen(known,{requests:[]}),[]);
		assert.deepEqual(known.counts,{properties:0,index:0,form:0,names:0,query:0});
		const output=await chosen(known,{requests:[
			select.requests[0],{kind:'export',receiverName:server,methodName:'Private',sites:[site]},
		]});
		assert.deepEqual(output.map(r=>r.kind==='export'&&[r.state,r.methodName]),
			[['present',messageMethod],['missing','Private']]);
		const e=output[0];
		assert.ok(e.kind==='export');
		assert.deepEqual(e.sites[0],{...site,visibility:'clear',contexts:['server'],contextComplete:true,
			access:[{context:'server',state:'available'}]});
		assert.deepEqual([e.declaration?.kind,e.declaration?.requiredParameterCount,e.declaration?.parameterCount],
			['procedure',1,5]);
		assert.deepEqual(e.declaration?.parameters?.at(-1),{index:4,byValue:false,defaultValue:{kind:'boolean',value:false}});
		assert.equal(known.counts.index,1,'два prospective имени, один индекс');
		for (const [name,text,state] of [
			['private',messageExport.replace(' Экспорт',''),'missing'],
			['условный SDK не решает в V1','#If Server Then\n'+messageExport+'\n#EndIf','unknown'],
			['неподтверждённый перехват','&Вместо("X")\n'+messageExport,'unknown'],
			['дубли',messageExport+'\n'+messageExport,'unknown'],
			['неразобранный снимок',"x = \"open",'unknown'],
		] as const) {
			const r=await chosen(task119Context(body,undefined,{}, {providers:{[server]:text}}));
			assert.deepEqual(r.map(x=>x.kind==='export'&&x.state),[state],name);
			assert.ok(r[0].kind==='export' && !r[0].declaration, name);
		}
	});
	test('Managed/ordinary/server независимо, ServerCall не означает local client',async()=>{
		for(const [name,caller,provider,access] of [
			['managed only',{...clientFlags,clientOrdinaryApplication:false},both,[['managedClient','available']]],
			['ordinary only',{...clientFlags,clientManagedApplication:false},both,[['ordinaryClient','available']]],
			['смешанный контекст',both,{...both,clientOrdinaryApplication:false},
				[['managedClient','available'],['ordinaryClient','unavailable'],['server','available']]],
			['ServerCall only',clientFlags,{...flags,serverCall:true},
				[['managedClient','unavailable'],['ordinaryClient','unavailable']]],
		] as const) {
			const [r]=await chosen(task119Context(script(),{name:'Caller',flags:caller},{},{providerFlags:{[server]:provider}}));
			assert.ok(r.kind==='export',name);
			assert.deepEqual(r.sites[0].access.map(x=>[x.context,x.state]),access,name);
		}
	});
	test('Параметр, объявление, запись, реквизит формы, owner/состав: не clear',async()=>{
		for (const [name,body,pos] of [
			['параметр',script('',server),position],
			['локальное объявление',script('','',`Var ${server};`),position],
			['неявное присваивание',script('','',`${server}=1;`),position],
		] as const) {
			const [r]=await chosen(task119Context(body),{requests:[{...select.requests[0],sites:[{...site,position:pos}]}]});
			assert.ok(r.kind==='export',name);
			assert.equal(r.sites[0].visibility,'shadowed',name);
			assert.equal(r.sites[0].access[0]?.state,'unavailable',name);
		}
		const ownForm={relative:'CommonForms/Probe/Ext/Form/Module.bsl'};
		const [shadow]=await chosen(task119Context(script(),ownForm,{}, {routes:{
			readFormContext:async()=>({dynamic:false,projection:{own:true,rootsComplete:true,attributes:[{key:'a',name:server}]}}),
		}}));
		assert.equal(shadow.sites[0].visibility,'shadowed');
		const [adopted]=await chosen(task119Context(script(),{...ownForm,extension:true}));
		assert.equal(adopted.sites[0].visibility,'unknown');
		const f=task119Context(script());
		const owner = {...descriptor('Item',flags).object,kind:'Catalog'};

		// Identifying an object owner is not evidence that an ordinary or external execution is server-side.
		const ownManager={relative:'Catalogs/Item/Ext/ManagerModule.bsl'};
		const routes={metadata:{...f.metadata,
			owner:async()=>({status:'ready' as const,complete:true,object:owner,moduleKind:'manager' as const}),
			members:(async()=>({status:'ready',complete:true,select:'presence',fields:[{
				name:server,complete:true,alternatives:[{state:'absent'}],
			}]})) as unknown as typeof f.metadata.members}};
		for (const [guard,expected] of [
			['ThickClientManagedApplication',['managedClient','ordinaryClient','server','externalConnection']],
			['MobileAppServer',['server']],
		] as const) {
			const body=['Procedure Run()',`#If ${guard} Then`,'Probe();','#EndIf','EndProcedure'];
			const [r]=await chosen(task119Context(body,ownManager,{}, {routes}),
				{requests:[{...select.requests[0],sites:[{...site,position:{line:2,character:0}}]}]});
			assert.ok(r.kind==='export',guard);
			assert.deepEqual(r.sites[0].access.map(a=>[a.context,a.state]),
				expected.map(c=>[c,c==='server'?'available':'unavailable']),guard);
		}
		const guarded=['&AtClient','Procedure Run()','Probe();','#If ThinClient Then','Probe();','#EndIf','EndProcedure'];
		const [formContexts]=await chosen(task119Context(guarded,ownForm,{},
			{providerFlags:{[client]:{...clientFlags,clientOrdinaryApplication:false}}}),{requests:[{
				kind:'export',receiverName:client,methodName:messageMethod,
				sites:[{key:'any',position:{line:2,character:0}},{key:'thin',position:{line:4,character:0}}],
			}]});
		assert.ok(formContexts.kind==='export');
		assert.deepEqual(formContexts.sites.map(s=>s.access.map(a=>[a.context,a.state])),
			[[['managedClient','available'],['ordinaryClient','unavailable']],[['managedClient','available']]]);
		const [owned]=await chosen(task119Context(script(),{relative:'Catalogs/Item/Ext/ObjectModule.bsl'}, {},{routes:{
			metadata:{...f.metadata,owner:async()=>({status:'ready',complete:true,object:owner,moduleKind:'object'}),
				members:(async()=>({status:'ready',complete:true,select:'presence',fields:[{
					name:server,complete:true,alternatives:[{state:'present'}],
				}]})) as unknown as typeof f.metadata.members},
		}}));
		assert.equal(owned.sites[0].visibility,'unknown');
	});
});
