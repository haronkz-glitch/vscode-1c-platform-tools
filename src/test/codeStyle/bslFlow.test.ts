import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { callFacts, commonMethodIndex } from '../../features/codeStyle/analysis/bsl/callFacts';
import { buildStatementLayout } from '../../features/codeStyle/analysis/bsl/statementLayout';
import { flowIndex } from '../../features/codeStyle/analysis/bsl/flowIndex';
import { codeTokenAt, tokenStructure } from '../../features/codeStyle/analysis/bsl/tokenStructure';
import { branchTails } from '../../features/codeStyle/analysis/bsl/branchTails';
import { normalizeBslCallsSelection } from '../../features/codeStyle/ruleApi/bslCallsSelection';
import { flowCalls } from '../../features/codeStyle/ruleApi/flowCalls';
import { projectFlow } from '../../features/codeStyle/ruleApi/targetBslFlow';
import { normalizeBslFlowSelection } from '../../features/codeStyle/ruleApi/bslFlowSelection';
import type { BslCallRouteServices } from '../../features/codeStyle/ruleApi/targetBslCalls';
import type { BslFlowResult, BslFlowSelection } from '../../features/codeStyle/contracts/bslFlow';
import type { RuleContext } from '../../features/codeStyle/contracts/rule';
import { load } from './callLoopRuleFixture';
import { movedTail, originalTail } from './commonBranchTailFixture';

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
	const flow = (selection: BslFlowSelection) => {
		const normalized=normalizeBslFlowSelection(selection);
		assert.notEqual(normalized.section,'pathAssignments');
		if (normalized.section==='pathAssignments') { throw Error('unexpected section'); }
		return projectFlow(normalized, ix, () => facts, services);
	};
	const calls = (input: unknown) => {
		const selection = normalizeBslCallsSelection(input);
		assert.ok(selection.flow);
		return flowCalls(ix, selection, facts, services);
	};
	const script=async(id:string,minimumOperators=6)=>{
		const output=await load(id).check({bsl:{flow,calls},metadata:services.metadata,checkCancellation:check,
			settings:{options:{minimumOperators}}} as unknown as RuleContext);
		assert.ok(Array.isArray(output));return output;
	};
	return {flow,calls,script,ix,counts:()=>[properties,methods,refs,flags]};
}
const method=(text:string,head='Procedure Process()')=>head+'\n'+text+'\n'+(head.startsWith('Function')?'EndFunction':'EndProcedure');
const a='bsp-repeated-attribute-reads', c='tail-if-early-return';
const init='Var Link,A,B,C;\nLink=Catalogs.Countries.FindByCode("1");\n';
const call=(lhs:string,f:string,options='')=>lhs+'=Common.ObjectAttributeValue(Link,"'+f+'"'+options+');';
const two=call('A','Code')+'\n'+call('B','Description');

suite('Task 113: адресные факты и реальные пользовательские скрипты',()=>{
	test('#123: позиции кода, вложенные скобки и смена владельца на границе ветви', () => {
		const { ix } = harness(method('If Flag Then\nA(B[0]); // comment\nElse\nC();\nEndIf;'));
		const at = (line: number, character: number) => {
			const index = codeTokenAt(ix.ts, { line, character });
			assert.ok(index !== undefined, `${line}:${character}`);
			return index;
		};
		assert.equal(ix.closing.get(at(2, 1)), at(2, 6));
		assert.equal(ix.closing.get(at(2, 3)), at(2, 5));
		assert.equal(codeTokenAt(ix.ts, { line: 5, character: 1 }), undefined);
		assert.deepEqual([2, 3, 4, 5, 6].map(line => ix.bodyByToken[at(line, 0)]), [1, 2, 2, 0, -1]);
	});

	test('#125: Flow, Member и Calls различают повреждённые группы на одном снимке', () => {
		const text = 'F(0);\nF([)];\nF(0; 1);\nF(\n#If Server Then\n1\n#EndIf\n);\nF(';
		const parsed = snapshot(text);
		assert.equal(parsed.status, 'ready');
		const { model } = parsed;
		let checks = 0;
		const read = () => tokenStructure(model, () => { checks++; });
		const structure = read();
		assert.equal(checks, model.codeTokens.length + 1);
		assert.strictEqual(read(), structure);
		assert.equal(checks, model.codeTokens.length + 2);
		const { closing, matching, withinStatement, directives, complete } = structure;
		const pairs = (map: ReadonlyMap<number, number>) => [...map].map(([open, close]) =>
			[model.codeTokens[open].range.start.line, model.codeTokens[open].text,
				model.codeTokens[close].range.start.line, model.codeTokens[close].text]);
		assert.deepEqual(pairs(closing), [[0, '(', 0, ')'], [1, '[', 1, ')'], [1, '(', 1, ']'], [2, '(', 2, ')'], [3, '(', 7, ')']]);
		assert.deepEqual(pairs(matching), [[0, '(', 0, ')'], [2, '(', 2, ')'], [3, '(', 7, ')']]);
		assert.deepEqual(pairs(withinStatement), [[0, '(', 0, ')']]);
		assert.deepEqual(directives.map(index => model.codeTokens[index].range.start.line), [4, 6]);
		assert.equal(complete, false);
		const next = analyzeBsl({ uri, version: 'v2', text: 'F(1);' }, { isCancellationRequested: false });
		assert.equal(next.status, 'ready');
		const completeStructure = tokenStructure(next.model, check);
		assert.notStrictEqual(completeStructure, structure);
		assert.equal(completeStructure.complete, true);
	});
	test('F1 rejects invalid and unknown selectors without any service',()=>{
		const selection = { section:'branchTails' };
		const normalized = normalizeBslFlowSelection(selection);
		assert.deepEqual(normalized, selection);
		assert.notEqual(normalized, selection);
		for (const extra of [{kinds:['if']}, {filter:{}}, {minimumOperators:2}, {typo:true}]) {
			assert.throws(() => normalizeBslFlowSelection({...selection, ...extra}), TypeError);
		}
		for (const x of [null, {}, { section:'controlFlow', filter:{ kinds:['else'] } },
			{ section:'controlFlow', filter:{ kinds:['if'], topLevel:false } }, { section:'mutations', filter:{ methodNames:[1] } },
			{ section:'mutations', filter:{ methodNames:[], typo:1 } }, { section:'calls' }, { section:'memberAccesses' }]) {
			assert.throws(() => normalizeBslFlowSelection(x), TypeError);
		}
		assert.deepEqual(normalizeBslFlowSelection({section:'mutations',filter:{methodNames:['Write','WRITE'],methodCalledNames:[]}}),
			{section:'mutations',filter:{methodNames:['Write'],methodCalledNames:[]}});
		const request = (assignmentRun: unknown, argumentIndexes?: unknown) => normalizeBslCallsSelection({
			resolve: 'direct', flow: { assignmentRun }, ...(argumentIndexes !== undefined && { argumentIndexes }),
		});
		for (const assignmentRun of [{ minLength:1.2 }, { minLength:-2 }, { minLength:2, minDistinctLiteralValues:1 },
			{ minLength:2, referenceArgumentIndex:9 }, { minLength:2, literalStringArgumentIndex:1, minDistinctLiteralValues:0 }]) {
			assert.throws(() => request(assignmentRun, [0, 1]), TypeError);
		}
		const byIndex = { minLength:2, referenceArgumentIndex:9 };
		for (const indexes of [undefined, []]) { assert.throws(() => request(byIndex, indexes), TypeError); }
		assert.deepEqual(request(byIndex, 'all').flow, { assignmentRun: byIndex });
		assert.throws(() => request({ minLength:2, referenceArgumentIndex:-1 }, 'all'), TypeError);
	});
	test('F5/F7: разреженные аргументы сохраняют позиции, диапазоны и литералы при пересечении отборов', async () => {
		const line = 'F(,True,,"",(False),P+Q,Неопределено,Ложь,"а""б",);';
		const { calls } = harness(method(line));
		async function select(options: { argumentIndexes?: number[] | 'all' }) {
			const result = await calls({ resolve: 'direct', flow: {}, ...options });
			assert.equal(result.status, 'ready');
			assert.deepEqual(result.records.map(r => [r.calleeName, r.argumentCount]), [['F', 10]]);
			return result.records[0];
		}
		const all = await select({ argumentIndexes: 'all' });
		const spans: [number, string, string?][] = [[1, 'True'], [3, '""', ''], [4, '(False)'], [5, 'P+Q'],
			[6, 'Неопределено'], [7, 'Ложь'], [8, '"а""б"', 'а"б']];
		assert.ok(all.arguments);
		assert.deepEqual(all.arguments, spans.map(([index, text, literalString]) => {
			const character = line.indexOf(text);
			return { index, range: { start: { line: 1, character }, end: { line: 1, character: character + text.length } },
				...(literalString !== undefined && { literalString }) };
		}));
		assert.deepEqual(all.arguments.map(a => line.slice(a.range.start.character, a.range.end.character)), spans.map(s => s[1]));
		const literals = [
			{ index: 1, literal: { kind: 'boolean', value: true } }, { index: 3, literal: { kind: 'string', value: '' } },
			{ index: 4 }, { index: 5 }, { index: 6, literal: { kind: 'undefined' } },
			{ index: 7, literal: { kind: 'boolean', value: false } }, { index: 8, literal: { kind: 'string', value: 'а"б' } },
		];
		assert.deepEqual(all.flowArguments, literals);
		const subset = await select({ argumentIndexes: [8, 3, 2, 8, Number.MAX_SAFE_INTEGER, 1] });
		assert.deepEqual(subset.arguments?.map(a => a.index), [1, 3, 8]);
		assert.deepEqual(subset.flowArguments, [literals[0], literals[1], literals[6]]);
		[0, 1, 6].forEach((i, j) => assert.strictEqual(subset.arguments?.[j], all.arguments?.[i]));
		const empty = await select({ argumentIndexes: [] });
		assert.deepEqual([empty.arguments, empty.flowArguments], [[], []]);
		const omitted = await select({});
		assert.ok(!('arguments' in omitted) && !('flowArguments' in omitted));
	});

	test('F5/F7: только вызов, занимающий всю правую часть, получает оператор присваивания', async () => {
		const { calls } = harness(method('F(); X = F(); Y = Wrap(F());'));
		const result = await calls({ resolve: 'direct', flow: {} });
		assert.equal(result.status, 'ready');
		assert.deepEqual(result.records.map(r => [r.calleeName, r.statement?.target.name]), [
			['F', undefined], ['F', 'X'], ['Wrap', 'Y'], ['F', undefined],
		]);
	});

	test('F5/F7: отсутствие экспорта после чтения поставщика сохраняет неполноту и версию модуля', async () => {
		const h = harness(method('A = Service.Fetch("X", K);'));
		const result = await h.calls({ resolve: 'direct', flow: {}, filter: { calleeKinds: ['commonModule'] } });
		assert.deepEqual(h.counts(), [1, 1, 0, 1]);
		assert.deepEqual(result, { status: 'ready', uri, sourceVersion: 'v', complete: false, records: [], providers: [] });
	});

	test('F5/F7 generic names and nonstandard argument positions; filter before I/O',async()=>{
		const procedure='Function Fetch(X,Y,Z=False) Export\nEndFunction';
		const selection={resolve:'direct',filter:{calleeNames:['Fetch'],receiverNames:['Service']},argumentIndexes:[0,1],flow:{
			assignmentRun:{minLength:2,literalStringArgumentIndex:0,minDistinctLiteralValues:2,referenceArgumentIndex:1}}} as const;
		const singleton=harness(method('A=Service.Fetch("X",K);'),procedure);
		assert.equal((await singleton.calls(selection)).status,'ready');assert.deepEqual(singleton.counts(),[0,0,0,0]);
		assert.throws(()=>singleton.calls({...selection,flow:{assignmentRun:undefined}}),TypeError);
		const ordinary=await singleton.calls({...selection,flow:{}});
		assert.ok(ordinary.status==='ready');assert.equal(ordinary.records.length,1);
		const all = { ...selection, argumentIndexes: 'all' };
		const run = await harness(method('A=Service.Fetch("X",K,True);B=Service.Fetch("Y",K);'), procedure).calls(all);
		assert.equal(run.status, 'ready');
		assert.deepEqual(run.records.map(r => r.flowArguments?.map(a => a.index)), [[0,1,2], [0,1]]);
		const missing = harness(method('A=Service.Fetch("X",K);B=Service.Fetch("Y",,K);'), procedure);
		const absent = await missing.calls(all);
		assert.equal(absent.status, 'ready');
		assert.deepEqual(absent.records, []);
		assert.deepEqual(missing.counts(), [0,0,0,0]);
		const sparse = harness(method(init + 'A = Service.Fetch("X",,Link); B = Service.Fetch("Y",,Link);'), procedure);
		const series = await sparse.calls({ ...all, flow: { assignmentRun: {
			...selection.flow.assignmentRun, referenceArgumentIndex: 2,
		} } });
		assert.equal(series.status, 'ready');
		const key = series.records[0].flowArguments?.[1].referenceIdentity?.key;
		assert.ok(key);
		const plain = await sparse.calls({ ...all, flow: {} });
		assert.equal(plain.status, 'ready');
		for (const [result, proof] of [[series, key], [plain, undefined]] as const) {
			assert.deepEqual(result.records.map(r => r.arguments?.map(a => [a.index, a.literalString])),
				['X', 'Y'].map(value => [[0, value], [2, undefined]]));
			assert.deepEqual(result.records.map(r => r.flowArguments?.map(a => [a.index, a.referenceIdentity?.key])),
				[[[0, undefined], [2, proof]], [[0, undefined], [2, proof]]]);
		}
		for(const [b,n] of [['A=Service.Fetch("X",K);B=Service.Fetch("X",K);',0],
			['A=Service.Fetch("X",K);B=Service.Fetch("Y",Other);',0],['A=Wrapper(Service.Fetch("X",K));B=Service.Fetch("Y",K);',0]] as const){
			const h=harness(method(b),procedure),r=await h.calls(selection);assert.ok(r.status==='ready');assert.equal(r.records.length,n);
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
	test('Порядок операторов и конструкций в теле и итоги после узкого отбора controlFlow', async () => {
		const { ix, flow } = harness(method('A(); If X Then C(); EndIf; While Y Do D(); EndDo; Try E(); Except F(); EndTry; B();'));
		assert.deepEqual(ix.byBody.get(0)?.map(e => [
			'construct' in e ? ix.bodies[e.construct].kind : ix.ts[e.from].text, e.ordinal,
		]), [['A', 0], ['if', 1], ['while', 2], ['try', 3], ['B', 4]]);
		const loop = await flow({ section: 'controlFlow', filter: { kinds: ['while'] } });
		assert.ok(loop.status === 'ready' && loop.section === 'controlFlow');
		assert.deepEqual(loop.records.map(r => r.kind), ['while']);
		const all = await flow({ section: 'controlFlow' });
		assert.ok(all.status === 'ready' && all.section === 'controlFlow');
		assert.deepEqual(all.records.map(r => [r.kind, r.bodyOperatorCount]), [['if', 1], ['while', 1], ['try', 2]]);
		assert.strictEqual(loop.records[0], all.records[1]);
	});

	test('F4/F7/B2: directions, selected row sources, direct calls inside RHS, before/read only',async()=>{
		const text=method('Var Local;\nLocal=Table.Total();\nTable.Add().Field=2;\nFor Each Row In Table Do\n'+
			'If Row.Field < 10 Then\nRow.Field=10;\nEndIf;\nRow.After=1;\nIf Flag Then\nEscape(Row);\nEndIf;\nRow.Field=0;\nEndDo;', 'Procedure Work(Cancel)');
		const h=harness(text), base={section:'mutations',filter:{methodNames:['Work']}} as const;
		const generic=await h.flow(base);assert.ok(generic.status==='ready'&&generic.section==='mutations');
		assert.ok(generic.records.some(f => f.methodCalled === 'Total'));
		const assignment = generic.records.find(f => f.operation === 'assign');
		assert.ok(assignment);
		const narrower = await h.flow({ ...base, filter: { methodCalledNames: [] } });
		assert.ok(narrower.status === 'ready' && narrower.section === 'mutations');
		assert.strictEqual(narrower.records[0], assignment);
		const all = await h.flow({ section: 'controlFlow' });
		const onlyIf = await h.flow({ section: 'controlFlow', filter: { kinds: ['if'] } });
		assert.ok(all.status === 'ready' && onlyIf.status === 'ready');
		assert.ok(onlyIf.records.length > 0 && onlyIf.records.length < all.records.length);
		assert.strictEqual(onlyIf.records[0], all.records[1]);
		const filtered=await h.flow({...base,filter:{...base.filter,methodCalledNames:[]},rowSourceMethodNames:['Add']});
		assert.ok(filtered.status==='ready'&&filtered.section==='mutations');
		assert.notStrictEqual(filtered.records[0], assignment);
		assert.equal(filtered.records[1].methodCalled, 'Add');
		const withCalls = await h.flow({ ...base, rowSourceMethodNames: ['Add'] });
		assert.ok(withCalls.status === 'ready' && withCalls.section === 'mutations');
		assert.strictEqual(withCalls.records.find(f => f.operation === 'assign' && f.methodCalled === 'Add'), filtered.records[1]);
		assert.deepEqual(filtered.records.map(f=>[f.operation,f.target.rootKind,f.target.memberName]),[
			['assign','bare',undefined],['assign','row','Field'],['assign','row','Field'],['assign','row','After']]);
		assert.deepEqual(h.counts(),[0,0,0,0]);
		for(const [header, flags] of [['Procedure Work(Cancel) Export',[true,undefined]],['&AtServer\nProcedure Work(Cancel)',[undefined,true]]] as const) {
			const result=await harness(method('Table.Total();',header)).flow(base);
			assert.ok(result.status==='ready' && result.section==='mutations');assert.equal(result.records[0].methodCalled,'Total');
			assert.deepEqual([result.records[0].methodExported, result.records[0].methodAnnotated], flags);
		}
	});
	test('F7: защищённая часть внешней попытки охватывает обработчик внутренней', async () => {
		const { calls } = harness(method([
			'Try', 'Try', 'Inner();', 'Except', 'Caught();', 'EndTry;',
			'Except', 'Try', 'Retry();', 'Except', 'Fallback();', 'EndTry;', 'EndTry;', 'After();',
		].join('\n')));
		for (const [flow, expected] of [
			[{}, ['Inner', 'Caught', 'Retry', 'Fallback', 'After']],
			[{ excludeProtectedTryBody: true }, ['Fallback', 'After']],
		] as const) {
			const result = await calls({ resolve: 'direct', flow });
			assert.equal(result.status, 'ready');
			assert.deepEqual(result.records.map(r => r.calleeName), expected);
		}
	});

	test('#119: вложенное тело наследует конец заголовка ближайшего цикла', () => {
		const { ix } = harness(method([
			'While Flag Do', 'If A Then', 'For Each X In Items Do', 'If B Then Work(); EndIf;',
			'EndDo;', 'Else', 'Other();', 'EndIf;', 'EndDo;',
		].join('\n')));
		const outer = ix.bodies[1].headerEnd.codeIndex, inner = ix.bodies[3].headerEnd.codeIndex;
		assert.deepEqual(ix.loopEntry, [undefined, outer, outer, inner, inner, outer]);
	});

	test('F7: заголовок For Each принадлежит циклу даже без фазы вызова', async () => {
		const { calls } = harness(method('For Each X In Headers() Do Work(); EndDo; After();'));
		const full = await calls({ resolve: 'direct', flow: {} });
		assert.equal(full.status, 'ready');
		assert.deepEqual(full.records.map(r => [r.calleeName, r.loop?.phase]),
			[['Headers', undefined], ['Work', 'body'], ['After', undefined]]);
		assert.equal(full.records[0].loop, undefined);
		const filtered = await calls({ resolve: 'direct', flow: { excludeLoops: true } });
		assert.equal(filtered.status, 'ready');
		assert.deepEqual(filtered.records.map(r => r.calleeName), ['After']);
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

suite('Task 122: общее окончание ветвей Если', () => {
	const range = (line: number, character: number, endLine: number, endCharacter: number) =>
		({start:{line, character}, end:{line:endLine, character:endCharacter}});
	const pair = 'B(); C();';
	const condition = (first: string, last = pair) => 'If F Then\n' + first + '\nElse\n' + last + '\nEndIf;';
	async function facts(text: string) {
		const result = await harness(text).flow({section:'branchTails'});
		assert.equal(result.status, 'ready', text);
		assert.equal(result.section, 'branchTails');
		assert.equal(result.uri, uri);
		assert.equal(result.sourceVersion, 'v');
		return result.records;
	}
	async function lengths(text: string, ...expected: number[]) {
		assert.deepEqual((await facts(text)).map(f => f.operatorCount), expected, text);
	}

	test('A1: #122 до и после переноса, общая длина ограничена любой средней ветвью', async () => {
		assert.deepEqual(await facts(originalTail), [{
			methodKey:'method:0:0', keywordRange:range(1,0,1,4), operatorCount:2, hasExplicitExit:false,
			branchRanges:[range(3,4,4,20), range(7,4,8,20)],
		}]);
		await lengths(movedTail);
		const withMiddle = (middle: string) => method([
			'Если Ф Тогда', 'X(); A(); B(); C();', 'ИначеЕсли Г Тогда', 'Y(); A(); B(); C();',
			'ИначеЕсли Д Тогда', 'Z(); ' + middle, 'Иначе', 'Q(); A(); B(); C();', 'КонецЕсли;', 'Возврат 1;',
		].join('\n'), 'Function Example()');
		assert.deepEqual(await facts(withMiddle('A(); B(); C();')), [{
			methodKey:'method:0:0', keywordRange:range(1,0,1,4), operatorCount:3, hasExplicitExit:false,
			branchRanges:[2,4,6,8].map(line => range(line,5,line,18)),
		}]);
		await lengths(withMiddle('D(); B(); C();'), 2);
		await lengths(withMiddle('A(); D(); C();'), 1);
		await lengths(withMiddle('A(); B(); D();'));
	});

	test('A2: обязательные альтернативы, совпадение только в конце и полное совпадение', async () => {
		for (const body of [
			'If X Then B(); C(); ElsIf Y Then B(); C(); EndIf;', condition(''),
			condition('B(); C(); X();', 'B(); C(); Y();'), condition('X(); B(); C(); Y();', 'Y(); B(); C(); X();'),
			condition('C(); B();'),
		]) { await lengths(method(body)); }
		await lengths(method(condition(pair, 'Y(); B(); C();')), 2);
		await lengths(method(condition(pair).replace('If F', 'If CheckAndAdd()')), 2);
	});

	test('A3: English, переносы, комментарии и границы без последней точки с запятой', async () => {
		const text = method(['If F Then', 'A = F(G()); Obj.Run(A); // end', 'ElsIf G Then', ' a = f(g()); obj.run(a)',
			'Else', 'A = F(', ' G()); // inside', '  oBj.Run(a)', 'EndIf;'].join('\n'));
		assert.deepEqual(await facts(text), [{
			methodKey:'method:0:0', keywordRange:range(1,0,1,2), operatorCount:2, hasExplicitExit:false,
			branchRanges:[range(2,0,2,22), range(4,1,4,23), range(6,0,8,12)],
		}]);
		await lengths(method(condition('Run(\nF(), G());', 'Run(F(), G());')), 1);
	});

	test('A4: получатель, индексы, аргументы, операции и литералы значимы', async () => {
		for (const [left, right] of [
			['Obj.F()', 'Other.F()'], ['Obj[I].F()', 'Obj[J].F()'], ['F(A)', 'F(B)'], ['F(A,B)', 'F(B,A)'],
			['F(A,,B)', 'F(A,B)'], ['F(A+B)', 'F(A-B)'], ['F(01)', 'F(1)'], ["F('20240101')", "F('20240102')"],
			['F("Ab")','F("ab")'], ['F("A B")','F("A  B")'], ['F("A\n|B")','F("A\n|C")'],
		]) {
			await lengths(method(condition('B(); ' + left + ';', 'B(); ' + right + ';')));
		}
		const quoted = 'B(); F("a;//b");';
		await lengths(method(condition(quoted, quoted)), 2);
	});

	test('A5: составной оператор прерывает окончание, самостоятельные условия идут по позиции', async () => {
		const block = 'While X Do B(); C(); EndDo;';
		await lengths(method(condition(block + pair)), 2);
		await lengths(method(condition('B();' + block + 'C();')), 1);
		await lengths(method(condition(pair + block)));
		const inner = 'If F Then B(); C(); Else B(); C(); EndIf;';
		const text = method(condition(inner + ' ' + inner + '\n' + pair) + '\n' + inner);
		assert.deepEqual((await facts(text)).map(f => [f.keywordRange, f.operatorCount]), [
			[range(1,0,1,2),2], [range(2,0,2,2),2], [range(2,42,2,44),2], [range(7,0,7,2),2],
		]);
	});

	test('A5/A6: выход и объявление внутри соседних условий и за ними', async () => {
		const rows = [
			[1, 15, 17], [2, 4, 6], [8, 10, 12],
		] as const;
		for (const [event, position, expected] of [
			['Return;', 0, [true, false, false]], ['Return;', 1, [true, true, false]], ['Return;', 2, [true, false, true]],
			['Var V;', 0, [null, false, false]], ['Var V;', 1, [null, null, false]], ['Var V;', 2, [null, false, null]],
		] as const) {
			const prefix = (i: number) => (position === i ? event : '') + '\n' + pair;
			const text = method(condition([condition(prefix(1)), condition(prefix(2)), prefix(0)].join('\n')));
			const actual = await facts(text);
			assert.deepEqual(actual.map(f => [f.keywordRange, f.hasExplicitExit, f.branchRanges]),
				rows.flatMap(([start, first, last], i) => expected[i] === null ? [] : [[
					range(start, 0, start, 2), expected[i], [range(first, 0, first, 8), range(last, 0, last, 8)],
				]]), text);
		}
	});

	test('A5: ветви с несмежными ID сохраняют псевдоним, диапазоны и операторы дочерних условий', async () => {
		const { flow } = harness(method([
			'R = Table[0];', 'If Flag Then', 'If Nested Then Work(); EndIf;', 'R.F = 1;',
			'ElsIf Next Then', 'R.F = 1;', 'Else', 'If Other Then Work2(); EndIf;', 'R.F = 1;', 'EndIf;',
		].join('\n')));
		const tails = await flow({ section: 'branchTails' });
		assert.ok(tails.status === 'ready' && tails.section === 'branchTails');
		const lines = [4, 6, 9];
		assert.deepEqual(tails.records.map(r => r.branchRanges), [lines.map(line => range(line, 0, line, 7))]);
		const mutations = await flow({ section: 'mutations' });
		assert.ok(mutations.status === 'ready' && mutations.section === 'mutations');
		assert.deepEqual(mutations.records.filter(r => r.target.memberName === 'F').map(r =>
			[r.operation, r.target.rootKind, r.target.rootName, r.target.rowOwner?.name, r.location.range]),
			lines.map(line => ['assign', 'row', 'R', 'Table', range(line, 2, line, 3)]));
		const control = await flow({ section: 'controlFlow', filter: { topLevel: true } });
		assert.ok(control.status === 'ready' && control.section === 'controlFlow');
		assert.deepEqual(control.records.map(r => [r.branches, r.bodyOperatorCount]), [[['then', 'elsif', 'else'], 7]]);
	});

	test('A6: явные выходы во всей конструкции и похожие лексемы', async () => {
		const exits = ['Возврат;', 'Return;', 'If X Then Возврат 1; EndIf;', 'If X Then Return 1; EndIf;',
			...['Прервать', 'Break', 'Продолжить', 'Continue'].map(exit => 'While X Do ' + exit + '; EndDo;'),
			'Try X(); Except ВызватьИсключение; EndTry;', 'Try X(); Except Raise; EndTry;'];
		const ordinary = ['// Возврат', 'X = "Break";', 'Объект.Возврат();', 'Obj.Var();'];
		for (const [prefixes, exit] of [[exits, true], [ordinary, false]] as const) {
			for (const prefix of prefixes) {
				const body = condition(prefix + '\n' + pair);
				const text = prefix.includes(' 1;') ? method(body + '\nReturn 0;', 'Function F()') : method(body + '\nReturn;');
				assert.deepEqual((await facts(text)).map(f => [f.operatorCount,f.hasExplicitExit]), [[2,exit]], prefix);
			}
		}
		const ending = 'B(); Return;';
		assert.deepEqual((await facts(method(condition(ending, ending)))).map(f => [f.operatorCount,f.hasExplicitExit]), [[2,true]]);
	});

	test('A6: ненадёжный метод не скрывает соседний, директивы вокруг метода разрешены', async () => {
		const body = condition(pair), good = method(body, 'Procedure Good()');
		for (const bad of [
			'~Here:\n' + body, 'Goto ~Here;\n' + body, '#Если Сервер Тогда\nX();\n#КонецЕсли\n' + body,
			body + '\nA() B();\n' + body, condition('#Region Part\nX();\n#EndRegion\n' + pair),
			condition('&AtServer\n' + pair), condition('Var A;\n' + pair), condition('Перем А;\n' + pair),
		]) {
			const first = method(bad, 'Procedure Bad()');
			const rows = await facts(first + '\n' + good);
			assert.deepEqual(rows.map(f => [f.methodKey,f.operatorCount]), [['method:' + first.split('\n').length + ':0',2]], bad);
		}
		await lengths(good + '\n' + good);
		await lengths('#Область Методы\n&НаСервере\n' + good + '\n#КонецОбласти', 2);
		await lengths(body);
	});

	test('A7: отмена в сравнении длинного оператора и повтор на том же индексе', () => {
		const empty = harness('').ix;
		assert.throws(() => branchTails(empty, () => { throw Error('cancelled'); }), /cancelled/u);
		const args = 'A,'.repeat(256);
		const index = (other: string) => harness(method(condition(
			'Run(' + args + 'A);\n' + pair, 'Run(' + other + ');\n' + pair))).ix;
		const early = index('X,' + args.slice(0,-1)), late = index(args + 'X');
		let short = 0, long = 0;
		branchTails(early, () => short++);
		branchTails(late, () => long++);
		assert.ok(long > short);
		let calls = 0;
		const cancelled = new Error('cancelled during comparison');
		assert.throws(() => branchTails(late, () => { if (++calls > short) { throw cancelled; } }), error => error === cancelled);
		assert.deepEqual(branchTails(late, check), [{
			methodKey:'method:0:0', keywordRange:range(1,0,1,2), operatorCount:2, hasExplicitExit:false,
			branchRanges:[range(3,0,3,8), range(6,0,6,8)],
		}]);
	});

	test('R1: порог и выходы, одна диагностика на условие, отказ отличается от пустой выдачи', async () => {
		const id = 'common-branch-tail', script = load(id);
		assert.deepEqual([script.id, script.apiVersion, script.version, script.minPlatformToolsVersion, script.execution],
			[id, 3, '1.1.1', '0.9.40-rev19', 'worker']);
		assert.deepEqual(script.requires, ['bsl.flow','checkCancellation']);
		assert.deepEqual([script.area, script.category, script.sourceKinds, script.defaultSeverity, script.defaultEnabled, script.showSuccessBadge],
			['bsl', 'style', ['bsl'], 'warning', true, false]);
		async function run(answer: BslFlowResult) {
			const requests: BslFlowSelection[] = [];
			const result = await script.check({checkCancellation:check, bsl: { flow:async (selection: BslFlowSelection) => {
				requests.push(selection);
				return answer;
			} }} as unknown as RuleContext);
			assert.deepEqual(requests, [{section:'branchTails'}]);
			return result;
		}
		const ready = {status:'ready', section:'branchTails', uri, sourceVersion:'v'} as const;
		const base = {methodKey:'method:0:0', hasExplicitExit:false};
		const first = range(6,12,6,20), second = range(6,27,6,35);
		const third = range(7,4,9,7), fourth = range(11,4,13,7), fifth = range(15,4,17,7);
		const issues = await run({...ready, records:[
			{...base, keywordRange:range(1,0,1,2), operatorCount:1, branchRanges:[range(2,0,2,3), range(4,0,4,3)]},
			{...base, keywordRange:range(6,2,6,4), operatorCount:2, branchRanges:[first,second]},
			{...base, keywordRange:range(6,44,6,46), operatorCount:3, branchRanges:[third,fourth,fifth]},
			{...base, keywordRange:range(19,0,19,2), operatorCount:2, branchRanges:[range(20,0,21,3), range(23,0,24,3)], hasExplicitExit:true},
		]});
		const message = (n: number) => 'В конце каждой ветви повторяется одинаковый код (операторов — ' + n +
			'). Вынесите его после КонецЕсли, сохранив вычисление условий';
		assert.deepEqual(issues, [
			{anchor:'commonBranchTail:method:0:0:6:2', message:message(2), location:{uri,range:first},
				relatedLocations:[{uri,range:second}]},
			{anchor:'commonBranchTail:method:0:0:6:44', message:message(3), location:{uri,range:third},
				relatedLocations:[{uri,range:fourth},{uri,range:fifth}]},
		]);
		assert.deepEqual(await run({...ready, records:[]}), []);
		assert.deepEqual(await run({status:'skipped', section:'branchTails', reason:'incomplete'}), {status:'skipped'});
	});
});
