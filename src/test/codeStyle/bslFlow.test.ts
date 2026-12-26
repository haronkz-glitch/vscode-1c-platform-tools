import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { callFacts, commonMethodIndex } from '../../features/codeStyle/analysis/bsl/callFacts';
import { buildStatementLayout } from '../../features/codeStyle/analysis/bsl/statementLayout';
import { flowIndex } from '../../features/codeStyle/analysis/bsl/flowIndex';
import { projectFlow } from '../../features/codeStyle/ruleApi/targetBslFlow';
import { normalizeBslFlowSelection } from '../../features/codeStyle/ruleApi/bslFlowSelection';
import type { BslCallRouteServices } from '../../features/codeStyle/ruleApi/targetBslCalls';
import type { BslFlowSelection } from '../../features/codeStyle/contracts/bslFlow';
import type { RuleContext } from '../../features/codeStyle/contracts/rule';
import { load } from './callLoopRuleFixture';

const fixtureUri = (file: string) => pathToFileURL(path.resolve('cf', file)).href;
const uri=fixtureUri('CommonModules/Caller/Ext/Module.bsl'), check=()=>{};
const snapshot=(text:string)=>analyzeBsl({uri,version:'v',text},{isCancellationRequested:false});
const common={kind:'bsl' as const,module:{kind:'common' as const,name:'Caller',isBase:true}};
const def='Function ObjectAttributeValue(R,F,Right=False,Lang=Undefined) Export\nEndFunction\n'+
	'Function ObjectAttributesValues(R,Val F,Right=False,Val Lang=Undefined) Export\nEndFunction';
const obj={kind:'Catalog',name:'Countries',sourceKey:'cf',targetKey:'Countries',fullName:'Catalog.Countries',
	displayName:'Countries',uri:fixtureUri('Catalogs/Countries.xml')};
const noReads=()=>assert.fail('unexpected metadata read');
function harness(text:string, provider=def) {
	const analysis=snapshot(text); assert.equal(analysis.status,'ready');
	const ix=flowIndex(analysis.model,buildStatementLayout(analysis.model,check),check), facts=callFacts(analysis);
	let properties=0, methods=0, refs=0, flags=0;
	const services:BslCallRouteServices={uri,check,scope:common,readFormContext:noReads,
		readCommonFlags:async()=>{flags++;return {server:true,clientManagedApplication:false,clientOrdinaryApplication:false,externalConnection:false};},
		readMethods:async()=>{methods++;return commonMethodIndex(snapshot(provider),check);},
		metadata:{properties:async (ref:string)=>{properties++;const name=ref.split('.').at(-1)!;return {status:'ready',complete:true,
			object:{...obj,name,kind:'CommonModule',uri:fixtureUri('CommonModules/'+name+'.xml')},
			properties:{kind:'CommonModule',internalName:name,commonModule:{server:true,global:false,serverCall:false,clientManagedApplication:false,clientOrdinaryApplication:true,externalConnection:true}}};},
			resolveType:async()=>{refs++;return {status:'ready',complete:true,type:{complete:true,alternatives:[{kind:'reference',object:obj}]}};},
			owner:noReads,members:noReads} as unknown as BslCallRouteServices['metadata']};
	const flow=(s:BslFlowSelection)=>projectFlow(normalizeBslFlowSelection(s),ix,()=>facts,services);
	const script=async(id:string,minimumOperators=6)=>{
		const output=await load(id).check({analyzeBslFlow:flow,metadata:services.metadata,checkCancellation:check,
			settings:{options:{minimumOperators}}} as unknown as RuleContext);
		assert.ok(Array.isArray(output));return output;
	};
	return {flow,script,counts:()=>[properties,methods,refs,flags]};
}
const method=(text:string,head='Procedure Process()')=>head+'\n'+text+'\n'+(head.startsWith('Function')?'EndFunction':'EndProcedure');
const a='bsp-repeated-attribute-reads', c='tail-if-early-return';
const init='Var Link,A,B,C;\nLink=Catalogs.Countries.FindByCode("1");\n';
const call=(lhs:string,f:string,options='')=>lhs+'=Common.ObjectAttributeValue(Link,"'+f+'"'+options+');';
const two=call('A','Code')+'\n'+call('B','Description');

suite('Task 113: адресные факты и реальные пользовательские скрипты',()=>{
	test('F1 rejects invalid and unknown selectors without any service',()=>{
		for(const x of [null,{}, {section:'controlFlow',kinds:['else']},{section:'controlFlow',kinds:['if'],topLevel:false},
			{section:'mutations',methodNames:[1]},{section:'mutations', methodNames:[],typo:1},{section:'calls',calls:{resolve:'none'}},
			...[{minLength:1.2},{minLength:-2},{minLength:2,minDistinctLiteralValues:1},{minLength:2,referenceArgumentIndex:9},
				{minLength:2,literalStringArgumentIndex:1,minDistinctLiteralValues:0}].map(assignmentRun=>({section:'calls',calls:{resolve:'direct',argumentIndexes:[0,1]},assignmentRun}))]){
			assert.throws(()=>normalizeBslFlowSelection(x),TypeError);
		}
		assert.deepEqual(normalizeBslFlowSelection({section:'mutations',methodNames:['Write','WRITE'],methodCalledNames:[]}),
			{section:'mutations',methodNames:['Write'],methodCalledNames:[]});
	});
	test('F5/F7 generic names and nonstandard argument positions; filter before I/O',async()=>{
		const procedure='Function Fetch(X,Y) Export\nEndFunction';
		const selection={section:'calls',calls:{resolve:'direct',filter:{calleeNames:['Fetch'],receiverNames:['Service']},argumentIndexes:[0,1]},
			assignmentRun:{minLength:2,literalStringArgumentIndex:0,minDistinctLiteralValues:2,referenceArgumentIndex:1}} as const;
		const singleton=harness(method('A=Service.Fetch("X",K);'),procedure);
		assert.equal((await singleton.flow(selection)).status,'ready');assert.deepEqual(singleton.counts(),[0,0,0,0]);
		assert.throws(()=>singleton.flow({...selection,assignmentRun:undefined} as never),TypeError);
		const ordinary=await singleton.flow({section:'calls',calls:selection.calls});
		assert.ok(ordinary.status==='ready'&&ordinary.section==='calls');assert.equal(ordinary.records.length,1);
		for(const [b,n] of [['A=Service.Fetch("X",K);B=Service.Fetch("Y",K);',2],['A=Service.Fetch("X",K);B=Service.Fetch("X",K);',0],
			['A=Service.Fetch("X",K);B=Service.Fetch("Y",Other);',0],['A=Wrapper(Service.Fetch("X",K));B=Service.Fetch("Y",K);',0]] as const){
			const h=harness(method(b),procedure),r=await h.flow(selection);assert.ok(r.status==='ready');assert.equal(r.records.length,n);
		}
	});
	test('A1–4, F3/F4/F6: anchors, defaults, identity, branch, loop and Try, safe split versus proof gap',async()=>{
		const cases:[string,number][]=[
			[two,1],[call('A','Code')+'// first\n\n'+call('B','Description')+call('C','Country'),1],
			[call('A','Code')+call('B','Code'),0],[call('A','Code'),0],
			[call('A','Code')+call('B','Description',',False,Undefined'),1],
			[call('A','Code')+call('B','Description',',True'),0],
			[call('A','Code')+call('B','Description',',True')+call('C','Other',',True'),1],
			[call('A','Code',',Rights')+call('B','Description')+call('C','Other'),0],
			['If True Then\n'+call('A','Code')+'\nElse\n'+call('B','Name')+'\nEndIf;',0],
			['While True Do\n'+two+'\nEndDo;',0],
			['Try\nIf True Then\n'+two+'\nEndIf;\nExcept\nReturn;\nEndTry;',0],
			[call('A','Code')+'Other();'+call('B','Name'),0],['Escape(Link);'+two,0],
			[call('Link','Code')+call('B','Description')+call('C','Other'),0],
			[call('A','Code')+call('A','Description')+call('C','Other'),1],
		];
		for(const [body,n] of cases){const out=await harness(method(init+body)).script(a);assert.equal(out.length,n,body);
			if(out.length){assert.match(out[0].anchor!,/^bspRepeated:call:/u);assert.match(out[0].message,/Common\.ObjectAttributesValues/u);}}
		const shadow=harness(method('For Each Catalogs In Items Do\nWork();\nEndDo;\n'+init+two));assert.equal((await shadow.script(a)).length,0);
		const guarded=harness(method(init+two),def.replace('Val F,Right=False','Val F,Right=True'));assert.equal((await guarded.script(a)).length,0);
		const counts=harness(method(init+Array.from({length:100},(_,i)=>call(i%2?'A':'B',i%2?'Code':'Name')).join('\n')));
		await counts.script(a);assert.deepEqual(counts.counts(),[1,1,1,1]);
	});
	test('F4/F7/B2: directions, selected row sources, direct calls inside RHS, before/read only',async()=>{
		const text=method('Var Local;\nLocal=Table.Total();\nTable.Add().Field=2;\nFor Each Row In Table Do\n'+
			'If Row.Field < 10 Then\nRow.Field=10;\nEndIf;\nRow.After=1;\nIf Flag Then\nEscape(Row);\nEndIf;\nRow.Field=0;\nEndDo;', 'Procedure Work(Cancel)');
		const h=harness(text), base={section:'mutations',methodNames:['Work']} as const;
		const generic=await h.flow(base);assert.ok(generic.status==='ready'&&generic.section==='mutations');
		assert.ok(generic.records.some(f=>f.methodCalled==='Total'));
		const filtered=await h.flow({...base,methodCalledNames:[],rowSourceMethodNames:['Add']});
		assert.ok(filtered.status==='ready'&&filtered.section==='mutations');
		assert.deepEqual(filtered.records.map(f=>[f.operation,f.target.rootKind,f.target.memberName]),[
			['assign','bare',undefined],['assign','row','Field'],['assign','row','Field'],['assign','row','After']]);
		assert.deepEqual(h.counts(),[0,0,0,0]);
		for(const [header, flags] of [['Procedure Work(Cancel) Export',[true,undefined]],['&AtServer\nProcedure Work(Cancel)',[undefined,true]]] as const) {
			const result=await harness(method('Table.Total();',header)).flow(base);
			assert.ok(result.status==='ready' && result.section==='mutations');assert.equal(result.records[0].methodCalled,'Total');
			assert.deepEqual([result.records[0].methodExported, result.records[0].methodAnnotated], flags);
		}
	});
	test('C1–6: thresholds, nested count, tail and preserved result; no metadata',async()=>{
		const six='A();B();C();D();E();F();', guard=(x:string)=>'If Flag Then\n'+x+'\nEndIf;';
		const table:[string,number,number][]=[[method(guard(six)),6,1],[method(guard(six)),7,0],[method(guard('P();'.repeat(5))),6,0],
			[method(guard('While X Do\n'+'P();'.repeat(5)+'\nEndDo;')+'Return;'),6,1],
			[method('While True Do\n'+guard(six)+'\nEndDo;'),6,0],
			[method(guard(six)+'Next();'),6,0],[method('If Flag Then\n'+six+'\nElse\nP();\nEndIf;'),6,0],
			[method('Var X; X=0;'+guard(six)+'Return X;', 'Function F()'),6,1],
			[method(guard(six)+'Return Flag;', 'Function F(Flag)'),6,1],[method(guard(six)+'Return 0;', 'Function F()'),6,1],
			[method(guard(six)+'Return Make();', 'Function F()'),6,0],[method(guard(six),'Function F()'),6,0],
			[method('Var X; If Y Then\nX=1;\nEndIf;'+guard(six)+'Return X;', 'Function F()'),6,0],
			[method('~Here:\n'+guard(six)),6,0],[method('#If Flag Then\n'+guard(six)+'\n#EndIf'),6,0]];
		for(const [text,min,n] of table) {const h=harness(text), issues=await h.script(c,min);assert.equal(issues.length,n,text);
			if(n){assert.match(issues[0].anchor!,/^tailIf:method:/u);assert.match(issues[0].message,/6 операторов/u);}assert.deepEqual(h.counts(),[0,0,0,0]);}
	});
});
