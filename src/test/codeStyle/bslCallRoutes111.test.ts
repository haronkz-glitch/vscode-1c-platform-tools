import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { callFacts, commonMethodIndex } from '../../features/codeStyle/analysis/bsl/callFacts';
import type { MetadataApi } from '../../features/codeStyle/contracts/metadata';
import type { BslCallsSelection } from '../../features/codeStyle/contracts/bslCalls';
import { normalizeBslCallsSelection } from '../../features/codeStyle/ruleApi/bslCallsSelection';
import { projectBslCalls, type BslCallRouteServices } from '../../features/codeStyle/ruleApi/targetBslCalls';

const modules = path.resolve('cf', 'CommonModules');
const uri = pathToFileURL(path.join(modules, 'Caller', 'Ext', 'Module.bsl')).href;
const source = (text: string) => analyzeBsl({ uri, text, version:'1' }, { isCancellationRequested:false });
const caller = (body: string, directive = '') => directive + '\nProcedure Test()\n' + body + '\nEndProcedure';
const loop = 'For Each Item In Items Do\n Common.ObjectAttributeValue(Item, "BIN");\nEndDo;';
const functions = 'Function ObjectAttributeValue(Item, Field, Rights=False) Export\nEndFunction\n' +
	'Function ObjectsAttributeValue(Items, Field, Rights=False) Export\nEndFunction';
const onlyServer = { server:true, clientManagedApplication:false, clientOrdinaryApplication:false, externalConnection:false };
const bspFlags = { ...onlyServer, clientOrdinaryApplication:true, externalConnection:true, serverCall:false, global:false };
const id = { sourceKey:'cf',targetKey:'common',kind:'CommonModule',name:'Common',fullName:'CommonModule.Common',displayName:'Common',
	uri: pathToFileURL(path.join(modules, 'Common.xml')).href };
const query: BslCallsSelection = { resolve:'direct', filter:{ callerSides:['server'], calleeKinds:['commonModule'],
	transfers:['same-side'], loopKinds:['for','while'], receiverNames:['common'], calleeNames:['objectattributevalue'] },
	providerExports:[{receiverName:'Common',methodNames:['ObjectsAttributeValue','ObjectAttributeValue']}] };
const form: BslCallRouteServices['scope'] = { kind:'form', own:true };
const common: BslCallRouteServices['scope'] = { kind:'bsl', module:{kind:'common',name:'Caller',isBase:true} };

function fixture(scope: BslCallRouteServices['scope'], overrides: Partial<BslCallRouteServices> = {}, provider = functions) {
	const reads = { flags:0, properties:0, form:0, methods:0, owner:0, members:0 };
	const metadata = {
		properties:async () => { reads.properties++; return { status:'ready', complete:true, object:id,
			properties:{ kind:'CommonModule', internalName:'Common', commonModule:bspFlags } }; },
		owner:async () => { reads.owner++; return { status:'ready', complete:true, object:{...id, name:'Stock',kind:'Catalog'}, moduleKind:'recordSet' }; },
		members:async (_:unknown, opt:{names:readonly string[]}) => { reads.members++; return { status:'ready', complete:true,
			select:'presence', fields:opt.names.map(name=>({name,complete:true,alternatives:[{state:'absent'}]})) }; },
	} as unknown as MetadataApi;
	const s: BslCallRouteServices = { scope, uri, check:()=>{}, metadata, readCommonFlags:async()=>{reads.flags++;return onlyServer;},
		readMethods:async()=>{reads.methods++;return commonMethodIndex(source(provider),()=>{});},
		readFormContext:async()=>{reads.form++;return {projection:{own:true,rootsComplete:true,attributes:[]}, dynamic:false};}, ...overrides };
	const run = async(text:string, selection=query) => {
		const result = await projectBslCalls(normalizeBslCallsSelection(selection),callFacts(source(text)),s);
		assert.ok(result.status === 'ready'); return result;
	};
	return {run,reads,metadata};
}

suite('Task 111: проверяемые стороны и прямой маршрут BSL', () => {
	test('A6/A9: local form route reuses declarations without Data on own form; adopted stays unknown', async () => {
		const text = caller('While Ping() Do\n Ping();\nEndDo;', '&AtClient') + '\n&AtServerNoContext\nFunction Ping()\nEndFunction';
		const selected: BslCallsSelection = {resolve:'direct',filter:{callerSides:['client'],transfers:['client-to-server-no-context'],
			loopKinds:['while']}};
		const a = fixture(form), result = await a.run(text, selected);
		assert.deepEqual(result.records.map(r=>[r.calleeKind,r.argumentCount,r.loop?.phase]), [['formMethod',0,'condition'],['formMethod',0,'body']]);
		assert.deepEqual(a.reads,{flags:0,properties:0,form:0,methods:0,owner:0,members:0});
		const adopted = fixture({kind:'form',own:false},{readFormContext:async()=>({projection:{own:false,rootsComplete:true,attributes:[]},dynamic:false})});
		assert.equal((await adopted.run(text,selected)).records.length,0);
		const direct = await fixture(form).run(caller('TypeOf(X);', '&AtClient'), {resolve: 'direct'});
		assert.deepEqual(direct.records.map(r => [r.calleeKind, r.transfer]), [['unknown', 'unknown']]);
		assert.equal(direct.complete, false);
	});
	test('A6: exact qualified client→server route only with safe root and exported server call', async () => {
		const selection: BslCallsSelection = {resolve:'direct',filter:{callerSides:['client'],transfers:['client-to-server-no-context']}};
		const text = caller(loop, '&AtClient');
		const none = fixture(form);
		assert.equal((await none.run(text,selection)).records.length,0);
		assert.equal(none.reads.methods,0);
		const client = fixture(form);
		client.metadata.properties = async () => ({status:'ready',complete:true,object:id,properties:{kind:'CommonModule',internalName:'Common',
			commonModule:{...bspFlags,serverCall:true}}});
		assert.equal((await client.run(text,selection)).records.length,1);
		const collision = fixture(form,{metadata:client.metadata,readFormContext:async()=>({projection:{own:true,rootsComplete:true,
			attributes:[{name:'COMMON',key:'x'}]},dynamic:false})});
		assert.equal((await collision.run(text,selection)).records.length,0);
		const dynamic = fixture(form,{metadata:client.metadata,readFormContext:async()=>({projection:{own:true,rootsComplete:true,attributes:[]},dynamic:true})});
		assert.equal((await dynamic.run(text,selection)).records.length,0);
		assert.equal((await client.run(caller(loop+'\nCommon=Other;','&AtClient'),selection)).records.length,0);
	});
	test('A7: none never reads flags or invents a non-form server; explicit side is not enough to resolve object receiver',async()=>{
		const text = caller(loop);
		for (const module of [{kind:'session'},{kind:'other'},{kind:'common',name:'Caller',isBase:true}] as const) {
			const f=fixture({kind:'bsl',module}), out=await f.run(text,{resolve:'none'});
			assert.equal(out.records[0].callerSide,'unknown');
			assert.deepEqual(f.reads,{flags:0,properties:0,form:0,methods:0,owner:0,members:0});
		}
		const guarded = caller('#If Server Then\n'+loop+'\n#EndIf');
		const record = fixture({kind:'bsl',module:{kind:'other'}});
		assert.equal((await record.run(text)).records.length,0);
		assert.equal((await record.run(guarded)).records.length,1);
		assert.deepEqual(record.reads,{flags:0,properties:1,form:0,methods:1,owner:1,members:1});
		for (const state of ['present','unknown','not-applicable'] as const) {
			record.metadata.members=(async()=>({status:'ready',complete:true,select:'presence',fields:[{name:'Common',
				complete:true,alternatives:[{state}]}]})) as unknown as MetadataApi['members'];
			assert.equal((await record.run(guarded)).records.length,0);
		}
		const session=fixture({kind:'bsl',module:{kind:'session'}});
		assert.deepEqual(await session.run(text), { status: 'ready', complete: false, records: [], providers: [] });
		assert.deepEqual(session.reads, { flags:0, properties:0, form:0, methods:0, owner:0, members:0 });
		assert.equal((await session.run(guarded)).records.length,1);
		assert.equal(session.reads.methods, 1);
		assert.equal((await fixture({kind:'bsl',module:{kind:'service'}}).run(text)).records.length,1);
	});
	test('A7/A8: actual BSP flags permit same-side; signatures and declarations resolved once per provider',async()=>{
		const f = fixture(common), code = caller(loop.repeat(100));
		const r = await f.run(code);
		assert.equal(r.records.length,100); assert.deepEqual(f.reads,{flags:1,properties:1,form:0,methods:1,owner:0,members:0});
		assert.deepEqual(r.providers[0].exports.map(e=>[e.name,e.kind,e.parameterCount,e.requiredParameterCount]),
			[['ObjectAttributeValue','function',3,2],['ObjectsAttributeValue','function',3,2]]);
		assert.ok(Object.isFrozen(r.records[0]));
		const rejected = await f.run(caller(loop), { ...query, filter: { ...query.filter, calleeKinds: ['unknown'] } });
		assert.deepEqual(rejected.records, []); assert.deepEqual(rejected.providers, []);
		const partial = fixture(common,{},functions.replace('Function ObjectsAttributeValue','Function Internal'));
		assert.equal((await partial.run(caller(loop))).providers[0].exports.length,1);
		for (const invalid of [functions.replace('Rights=False) Export','Rights=False)'),functions+'\n'+functions,
			'#If Server Then\n'+functions+'\n#EndIf']) {
			assert.equal((await fixture(common,{},invalid).run(caller(loop))).records.length,0);
		}
		const both = fixture(common,{readCommonFlags:async()=>bspFlags});
		assert.equal((await both.run(caller(loop))).records.length,0);
		assert.equal((await both.run(caller('#If Server Then\n'+loop+'\n#EndIf'))).records.length,1);
	});
	test('C6: only explicit opt-in exposes a conditional route and the two marked exports; caller side is proved independently', async () => {
		const guarded = '#If Not MobileStandaloneServer Then\n' + functions + '\n#EndIf';
		const f = fixture(common,{},guarded), opted = {...query,includeSimpleConditionalExports:true as const};
		const guard = {symbol:'mobile-standalone-server',negated:true};
		const legacy = await f.run(caller(loop));
		assert.deepEqual(legacy.records,[]); assert.deepEqual(legacy.providers,[]);
		for (const code of [caller(loop), caller('#If Server Then\n'+loop+'\n#EndIf'),
			caller('#Если НЕ МобильныйАвтономныйСервер Тогда\n'+loop+'\n#КонецЕсли'),
			'#If Server Then\n'+caller(loop)+'\n#EndIf',
			'#If Not MobileStandaloneServer Then\n'+caller(loop)+'\n#EndIf']) {
			const r = await f.run(code,opted);
			assert.deepEqual(r.records.map(x=>x.availabilityGuard),[guard],code);
			assert.deepEqual(r.providers[0].exports.map(x=>x.availabilityGuard),[guard,guard]);
		}
		for (const body of ['#If MobileStandaloneServer Then\n'+loop+'\n#EndIf',
			'#If Not MobileStandaloneServer And Server Then\n'+loop+'\n#EndIf',
			'#If Server Then\n#If Not MobileStandaloneServer Then\n'+loop+'\n#EndIf\n#EndIf',
			'#If Not MobileStandaloneServer Then\n'+loop+'\n#Else\n#EndIf']) {
			assert.deepEqual((await f.run(caller(body),opted)).records,[],body);
		}
		assert.deepEqual((await f.run(caller(loop+'\n#If MobileStandaloneServer Then\n'+loop+'\n#EndIf'),opted))
			.records.map(x=>x.availabilityGuard),[guard]);
		const mixed = fixture(common,{readCommonFlags:async()=>bspFlags},guarded);
		assert.deepEqual((await mixed.run(caller('#If Not MobileStandaloneServer Then\n'+loop+'\n#EndIf'),opted)).records,[]);
		const session = fixture({kind:'bsl',module:{kind:'session'}},{},guarded);
		assert.deepEqual((await session.run(caller('#If Not MobileStandaloneServer Then\n'+loop+'\n#EndIf'),opted)).records,[]);
	});
	test('A9: noncandidates cause no reads and no declaration index',async()=>{
		const a=fixture(common);
		assert.equal((await a.run(caller('Common.ObjectAttributeValue(Item,"BIN");\n'.repeat(1000)))).records.length,0);
		assert.deepEqual(a.reads,{flags:0,properties:0,form:0,methods:0,owner:0,members:0});
	});
});
