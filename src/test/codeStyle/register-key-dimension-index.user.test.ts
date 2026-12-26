import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import type { MetadataDimensionStorage, MetadataIndexDeclaration, MetadataStorageProperties, MetadataStorageReadResult } from '../../features/codeStyle/contracts/metadata';
import type { RuleContext, RuleDefinition } from '../../features/codeStyle/contracts/rule';
import type { TargetDescriptor } from '../../features/codeStyle/contracts/targets';
import type { RuleIssue } from '../../features/codeStyle/contracts/diagnostics';
import { validateRule } from '../../features/codeStyle/core/ruleCatalog/validateRule';
import { ruleCancellation } from './ruleCancellation';
import { token } from './queryNameFixture';

type Context = Pick<RuleContext,'checkCancellation'|'target'> & {
	settings: Pick<RuleContext['settings'],'options'>;
	metadata: Pick<RuleContext['metadata'],'storageStructure'>;
};
const rule = createRequire(__filename)(path.resolve(__dirname,'../../..','user-rules','register-key-dimension-index.js')) as
	Omit<RuleDefinition,'check'> & { check(context:Context):ReturnType<RuleDefinition['check']> };
const uri = 'file:///Registers/Test.xml';
const base: TargetDescriptor = {
	projectKey:'p',sourceKey:'s',targetKey:'t',sourceRoot:'/test',sourceKind:'metadata',
	uri,format:'designer',objectType:'AccumulationRegister',name:'Test',
};
const identity = (kind:string) => ({
	sourceKey:base.sourceKey,targetKey:base.targetKey,kind,name:'Test',fullName:kind+'.Test',displayName:'Test',uri,view:'local' as const,
});
const target = (kind:string) => ({...base,objectType:kind});
const dim = (name:string, position:number, indexing:MetadataDimensionStorage['indexing']='DONT_INDEX',master=false) =>
	({name,position,indexing,master});
const empty = { declarations:[], complete:true } as const;
const acc = (dimensions:readonly MetadataDimensionStorage[], registerType='BALANCE'):MetadataStorageProperties =>
	({kind:'AccumulationRegister',internalName:'Test',dimensions,additionalIndexes:empty,register:{registerType}});
const inf = (dimensions:readonly MetadataDimensionStorage[], mode:NonNullable<MetadataStorageProperties['register']>['writeMode']='INDEPENDENT',
	period:NonNullable<MetadataStorageProperties['register']>['informationRegisterPeriodicity']='NONPERIODICAL'):MetadataStorageProperties =>
	({kind:'InformationRegister',internalName:'Test',dimensions,additionalIndexes:empty,
		register:{writeMode:mode,informationRegisterPeriodicity:period}});
const issueList = (result:Awaited<ReturnType<typeof rule.check>>):readonly RuleIssue[] =>
	'issues' in result ? result.issues : Array.isArray(result) ? result : [];
const key = (name:string) => 'dimensions[' + JSON.stringify(name.toLowerCase()) + '].indexing';
const defaults = () => Object.fromEntries(Object.entries(rule.options ?? {}).map(([k,v]) => [k,v.default]));
function ready(properties:MetadataStorageProperties, complete=true): MetadataStorageReadResult {
	return Object.freeze({status:'ready',object:identity(properties.kind),complete,properties,
		...(!complete ? {incomplete:{key:'register-storage-incomplete',reason:'missing fact'}} : {})});
}
async function run(properties:MetadataStorageProperties, options:Record<string,string|boolean>={}, complete=true) {
	let calls=0;
	const kind=properties.kind;
	const result=await rule.check({
		target:target(kind),settings:{options:{...defaults(),...options}},...ruleCancellation(token),
		metadata:{storageStructure:async (ref,selection) => {
			calls++;
			assert.deepEqual(ref,{sourceKey:base.sourceKey,targetKey:base.targetKey,view:'local'});
			assert.ok(selection.dimensions?.names.length);
			assert.deepEqual(selection.dimensions.fields,kind==='InformationRegister'?['position','indexing','master']:['indexing']);
			assert.deepEqual(selection.additionalIndexes?.leadingFields,selection.dimensions.names);
			const names = new Set(selection.dimensions.names.map(n => n.toLowerCase()));
			return ready({...properties,dimensions:properties.dimensions?.filter(d => names.has(d.name.toLowerCase()))},complete);
		}},
	});
	assert.equal(calls,1);
	return result;
}
async function expect(properties:MetadataStorageProperties, expected:readonly string[], options:Record<string,string|boolean>={}, complete=true) {
	const checked=await run(properties,options,complete);
	const issues=issueList(checked);
	assert.deepEqual(issues.map(i=>i.anchor),expected.map(key));
	for(const [index,issue] of issues.entries()){
		assert.equal(issue.location.uri,uri);
		assert.deepEqual(issue.location.range,{start:{line:0,character:0},end:{line:0,character:1}});
		assert.equal(issue.fix,undefined);
		assert.ok(issue.message.includes(expected[index]));
		assert.ok(issue.message.includes('Test'));
		assert.match(issue.message,/Индексировать/u);
	}
	return checked;
}
function coverage(result: Awaited<ReturnType<typeof rule.check>>, checked: readonly string[], unverified: readonly string[] = []) {
	assert.ok('issues' in result);
	assert.deepEqual(result.checkedPropertyKeys ?? [], checked.map(key));
	assert.deepEqual(result.unverifiedPropertyKeys ?? [], unverified.map(key));
	assert.deepEqual((result.unchecked ?? []).map(reason => [reason.code, reason.propertyKeys ?? []]),
		unverified.length ? [['register-storage-incomplete', unverified.map(key)]] : []);
}
const idx = (table:string,indexedFields:readonly string[],additionalFields:readonly string[]=[]):MetadataIndexDeclaration =>
	({table,name:'TestIndex'+indexedFields.join(''),indexedFields,additionalFields});

suite('Code Style #115 C: ключевые измерения регистров',()=>{
	test('C1: остатки/обороты, первая позиция и несколько отдельных anchor',async()=>{
		for(const type of ['BALANCE','TURNOVERS']){
			await expect(acc([dim('Склад',0)],type),['Склад']);
			await expect(acc([dim('Товар',0),dim('Склад',1)],type),['Склад']);
			await expect(acc([dim('Склад',0,'INDEX')],type),[]);
		}
		await expect(acc([dim('Организация',0),dim('Склад',1)]),['Организация','Склад']);
	});
	test('C2–C3: РС, периодичность/режим записи, Master не MainFilter',async()=>{
		for(const mode of ['INDEPENDENT','RECORDER_SUBORDINATE'] as const){
			for(const period of ['NONPERIODICAL','SECOND','DAY','MONTH','QUARTER','YEAR'] as const){
				await expect(inf([dim('Склад',0)],mode,period),[]);
				await expect(inf([dim('Товар',0),dim('Склад',1)],mode,period),['Склад']);
				await expect(inf([dim('Товар',0),dim('Склад',1,'DONT_INDEX',true)],mode,period),[]);
				await expect(inf([dim('Товар',0),dim('Склад',1,'INDEX')],mode,period),[]);
			}
		}
		await expect(inf([dim('Склад',0)],'RECORDER_SUBORDINATE','RECORDER_POSITION'),[]);
		await expect(inf([dim('Товар',0),dim('Склад',1,'DONT_INDEX',true)],'RECORDER_SUBORDINATE','RECORDER_POSITION'),['Склад']);
		await expect(inf([dim('Товар',0),dim('Склад',1,'INDEX')],'RECORDER_SUBORDINATE','RECORDER_POSITION'),[]);
	});
	test('C4: настройки, точное совпадение, пустые и отключённые виды',async()=>{
		await expect(acc([dim('склад',0),dim('Организация',1),dim('Подразделение',2),dim('СтруктурноеПодразделение',3),dim('СкладОтправителя',4)]),
			['склад','Организация','Подразделение','СтруктурноеПодразделение']);
		await expect(acc([dim('Товар',0)]),['Товар'],{dimensionNames:' товар, ТОВАР, , товар '});
		await expect(acc([dim('СкладОтправителя',0)]),[]);
		for(const [kind,options] of [
			['AccumulationRegister',{dimensionNames:' , , '}],
			['AccumulationRegister',{checkAccumulationRegisters:false}],
			['InformationRegister',{checkInformationRegisters:false}],
			['AccountingRegister',{}],
		] as const){
			const checked=await rule.check({target:target(kind),settings:{options:{...defaults(),...options}},...ruleCancellation(token),
				metadata:{storageStructure:async()=>assert.fail('Не должно быть чтения')}});
			assert.deepEqual(checked,kind==='AccountingRegister' ? {status:'skipped'} : []);
		}
		const skipped=await rule.check({target:base,settings:{options:defaults()},...ruleCancellation(token),
			metadata:{storageStructure:async()=>({status:'skipped',reason:'borrowed'})}});
		assert.ok('issues' in skipped);
		assert.deepEqual(skipped.issues, []);
		assert.deepEqual(skipped.checkedPropertyKeys, []);
		assert.deepEqual(skipped.unverifiedPropertyKeys, []);
		assert.deepEqual(skipped.unchecked?.map(r => [r.code, r.propertyKeys ?? []]), [['register-storage-incomplete', []]]);
	});
	test('C5: только ведущий ключ основной таблицы, unknown virtual mapping',async()=>{
		for(const properties of [acc([dim('Склад',1)]),inf([dim('Склад',1)])]){
			const table=properties.kind+'.Test';
			const withIndexes=(declarations:readonly MetadataIndexDeclaration[],complete=true) =>
				({...properties,additionalIndexes:{declarations,complete}});
			coverage(await expect(withIndexes([idx(table,['Склад','Товар'])]),[]), ['Склад']);
			coverage(await expect(withIndexes([idx(table,['Товар','Склад'],['Склад'])]),['Склад']), ['Склад']);
			coverage(await expect(withIndexes([idx(table,['Товар'],['Склад']),idx(table,['Склад'])]),[]), ['Склад']);
			coverage(await expect(withIndexes([idx(table+'.Unconfirmed',['Склад'])]),[]), [], ['Склад']);
			coverage(await expect(withIndexes([idx(table,['Склад.Номер'])],false),[],{},false), [], ['Склад']);
		}
	});
	test('C6: неизвестность не превращается в отсутствие; независимые findings/coverage остаются',async()=>{
		const properties=acc([dim('Склад',0),{name:'Организация',position:1},dim('Подразделение',2,'INDEX')]);
		coverage(await expect(properties,['Склад'],{},false), ['Склад','Подразделение'], ['Организация']);
		coverage(await expect({...acc([dim('Склад',0,'INDEX')]),additionalIndexes:{declarations:[],complete:false}},[],{},false), ['Склад']);
		coverage(await expect({...acc([dim('Склад',0)]),additionalIndexes:{declarations:[],complete:false}},[],{},false), [], ['Склад']);
		coverage(await expect(acc([dim('Склад',0,'INDEX_WITH_ADDITIONAL_ORDER')]),[],{},false), [], ['Склад']);
		coverage(await expect(inf([{name:'Склад',position:1,indexing:'DONT_INDEX'}]),[],{},false), [], ['Склад']);
		coverage(await expect(inf([{name:'Склад',indexing:'DONT_INDEX',master:false}]),[],{},false), [], ['Склад']);
		coverage(await expect({...inf([dim('Склад',0)]),register:undefined,additionalIndexes:undefined},[],{},false), ['Склад']);
		coverage(await expect({...inf([dim('Склад',1)]),register:undefined},[],{},false), [], ['Склад']);
	});
	test('C7: независимый manifest и прерывание до/после запроса/в цикле',async()=>{
		validateRule(rule);
		assert.deepEqual([rule.apiVersion,rule.version,rule.minPlatformToolsVersion,rule.requires,rule.execution,
			rule.sourceKinds,rule.area,rule.category,rule.defaultSeverity,rule.defaultEnabled,rule.showSuccessBadge],
		[2,'1.0.0','0.9.40-rev19',['metadata.storageStructure','checkCancellation'],'worker',['metadata'],'metadata','performance','warning',true,false]);
		assert.deepEqual(defaults(),{dimensionNames:'Организация, Склад, Подразделение, СтруктурноеПодразделение',
			checkAccumulationRegisters:true,checkInformationRegisters:true});
		assert.ok(rule.supportsMetadataObjectType?.('AccumulationRegister'));
		assert.ok(rule.supportsMetadataObjectType?.('InformationRegister'));
		assert.ok(!rule.supportsMetadataObjectType?.('AccountingRegister'));
		assert.equal(rule.fix,undefined);
		const error=Error('cancelled');
		const properties=Object.freeze(acc(Object.freeze([Object.freeze(dim('Склад',0)),Object.freeze(dim('Организация',1))])));
		for(const phase of [1,2,3]){
			let checks=0,calls=0;
			await assert.rejects(async()=>rule.check({target:base,settings:{options:defaults()},
				checkCancellation(){if(++checks===phase){throw error;}},
				metadata:{storageStructure:async()=>{calls++;return ready(properties);}}}), e=>e===error);
			assert.equal(calls,phase===1?0:1);
		}
	});
});
