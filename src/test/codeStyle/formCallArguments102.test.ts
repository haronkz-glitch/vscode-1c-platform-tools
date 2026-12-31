import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { readFormFixtureJson } from './formReadFixture';
import { pathToFileURL } from 'node:url';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { assignmentFacts } from '../../features/codeStyle/analysis/bsl/assignmentFacts';
import { callFacts, commonMethodIndex } from '../../features/codeStyle/analysis/bsl/callFacts';
import { planCalls, callPart, createCommonLookup } from '../../features/codeStyle/analysis/forms/callArguments';
import { createFormTypeReads } from '../../features/codeStyle/analysis/forms/dataPaths';
import { emptyFormParts, selectFormParts } from '../../features/codeStyle/analysis/forms/formSelection';
import { normalizeFormSelection, selectionNeedsRead } from '../../features/codeStyle/analysis/forms/selection';
import { createFormModel } from '../../features/codeStyle/analysis/forms/formModel';
import type { FormCallFilter, FormPartSelection } from '../../features/codeStyle/contracts/form';
import type { MetadataApi } from '../../features/codeStyle/contracts/metadata';
import { resolveValueType, valueType, memberResolution } from '../../features/codeStyle/analysis/metadata/resolveTypes';
const uri = 'file:///cf/Module.bsl', check = () => {};
const analyze = (text: string) => analyzeBsl({uri, text, version: '1'}, {isCancellationRequested: false});
const heavy = ['FormDataCollection', 'FormDataStructure', 'FormDataTree', 'FormDataStructureAndCollection', 'SpreadsheetDocument'];
const baseFilter: FormCallFilter = { callerSides: ['client'], transfers: ['client-to-server-no-context'], typeNames: heavy };
const moduleText = (body: string, parameters = '', server = '&AtServerNoContext') =>
	'&AtClient\nProcedure Click(' + parameters + ')\n' + body + '\nEndProcedure\n' + server + '\nProcedure Save(Val X)\nEndProcedure\n';
const id = (kind: string, name: string, uri = 'file:///cf/Doc.xml') =>
	({ sourceKey:'cf', targetKey:kind + '.' + name, fullName:kind + '.' + name, displayName:name, kind, name, uri });
const lookup = { identity: async (kind: string, name: string) => id(kind, name) };
const obj = id('Document', 'Sale');
const attrs = [
	['Object','cfg:DocumentObject.Sale'], ['Rows','v8:ValueTable'], ['Tree','v8:ValueTree'],
	['Records','cfg:InformationRegisterRecordSet.Stock'], ['Sheet','v8:SpreadsheetDocument'], ['NumberField','xs:decimal'],
	['Both','v8:ValueTable','v8:ValueTree'], ['Mixed','v8:ValueTable','xs:string'], ['Opaque','other:ValueTable'],
].map(([name,...types]) => ({name, type:{types}}));
function services() {
	const batches: string[][] = [];
	const row = valueType(undefined, [{key:'row', name:'Sale.Lines.Row',kind:'row',object:obj}]);
	const table = valueType(undefined, [{key:'table',name:'Sale.Lines',kind:'table',object:obj}]);
	const metadata = {
		resolveType: async d => {
			if ('alternatives' in d || 'representation' in d) { throw Error('Ожидалось описание типа реквизита формы'); }
			const type = await resolveValueType(d, lookup);
			return { status:'ready', complete:type.complete, type };
		},
		resolveMember: async (type, name) => {
			const alternative = type.alternatives[0], isTable = alternative.kind === 'object' && name === 'Lines';
			const found = isTable || (alternative.kind === 'row' && name === 'Product');
			const ref = await resolveValueType({types:['cfg:CatalogRef.Product']}, lookup);
			const member = found ? {name, aliases:[], kind:isTable ? 'table' as const : 'tableField' as const, origin:'test',
				type:isTable ? table : ref, ...(isTable && {rowType:row})} : undefined;
			return { status:'ready', complete:true, member:memberResolution(name,type,[{alternative,state:found?'present':'absent',member}]) };
		},
	} as Pick<MetadataApi,'resolveType'|'resolveMember'> as MetadataApi;
	metadata.resolveMembers = items => { batches.push(items.map(i=>i.name)); return items.map(i=>metadata.resolveMember(i.type,i.name)); };
	return {metadata, batches};
}
async function inspect(text: string, filters: readonly FormCallFilter[] = [baseFilter], opts: {
	metadata?: MetadataApi; own?: boolean; targetOwn?: boolean; dynamic?: boolean; attrs?: typeof attrs;
	readMethods?: Parameters<typeof createCommonLookup>[1];
} = {}) {
	const select = filters.map((filter):FormPartSelection => ({section:'callArguments', filter}));
	let parses=0;
	const plan = await planCalls(normalizeFormSelection({select}), async () => { parses++; return callFacts(analyze(text)); }, check, opts.targetOwn ?? opts.own);
	const model = createFormModel({attributes:opts.attrs ?? attrs, events:[], items:[], commands:[], parameters:[]}, opts.own ?? true);
	const formRead = selectionNeedsRead(plan.selection), data = formRead ? selectFormParts(model,plan.selection,check) : emptyFormParts(plan.selection);
	const metadata = opts.metadata ?? services().metadata, common = createCommonLookup(metadata,opts.readMethods ?? (async()=>undefined));
	const reads = createFormTypeReads({metadata, check});
	const parts = await Promise.all(data.parts.map((p,i) => {
		assert.ok(p.section === 'callArguments'); return callPart(plan.selected.get(i)!,p.projection,uri,opts.dynamic ?? false,reads,common,check);
	}));
	const first = data.parts[0];
	const projected = first.section === 'callArguments' ? first.projection?.attributes.length : undefined;
	return { records:parts[0].records, parts, formRead, parses, projected };
}
const routeReason = 'Не подтверждена сторона или цель вызова.';
const typeReason = 'Не подтверждён полный тип аргумента.';
const cross = 'client-to-server-no-context', context = 'client-to-server-context';
const bothTransfers: FormCallFilter = { transfers: [context, cross] };
type ExpectedCall = [callKey: string, side: string, kind: string, transfer: string, type?: string, reason?: string, index?: number];

function expectCalls(result: Awaited<ReturnType<typeof inspect>>, ...sections: ExpectedCall[][]) {
	assert.equal(result.parses, 1);
	assert.equal(result.parts.length, sections.length);
	sections.forEach((expected, i) => {
		const { records, status, coverage } = result.parts[i];
		const reasons = [...new Set(expected.flatMap(row => row[5] ? [row[5]] : []))].sort();
		const state = reasons.length ? 'partial' : 'ready';
		assert.deepEqual([status, coverage.status, coverage.complete, [...coverage.reasons].sort(), coverage.unscopedReasons],
			[state, state, !reasons.length, reasons, []]);
		assert.deepEqual(records.map(r => [r.callKey, r.key, r.argumentIndex, r.callerSide, r.calleeKind,
			r.transfer, r.typeNames, r.typesComplete, r.reason, 'cannotCross' in r]),
			expected.map(([key, side, kind, transfer, type, reason, index = 0]) =>
				[key, key + ':arg:' + index, index, side, kind, transfer, type ? [type] : [], !!type, reason, false]));
	});
}

suite('Task 102: общие факты фактических аргументов формы', () => {
	test('Task107 A1/A2: exact functional-option literal and shared local call index', () => {
		const bsl = (rhs:string, extra='', directive='&НаСервере') =>
			directive+'\nПроцедура Обновить()\nПоле = '+rhs+';\nКонецПроцедуры\n'+extra;
		for (const rhs of ['ПолучитьФункциональнуюОпцию("Опция")', '(gEtFuNcTiOnAlOpTiOn(\n"Опция"))']) {
			const input = analyze(bsl(rhs));
			let count = 0;
			const facts = assignmentFacts(input,check,()=>{count++;return callFacts(input);});
			assert.equal(count,1);
			assert.equal(facts.assignments[0].rhsFunctionalOption,'Опция');
			assert.equal(facts.assignments[0].rhsCertain,false);
			assert.equal(facts.assignments[0].key,'assign:2:0');
		}
		const decomposed = 'Опции\u0306';
		assert.equal(assignmentFacts(analyze(bsl('GetFunctionalOption(\"'+decomposed+'\")'))).assignments[0].rhsFunctionalOption,decomposed);
		for (const [rhs,extra,directive] of [
			['GetFunctionalOption(Name)','','&AtServer'],
			['GetFunctionalOption("Name"+"Other")','','&AtServer'],
			['GetFunctionalOption("Name",X)','','&AtServer'],
			['GetFunctionalOption("Name",)','','&AtServer'],
			['GetFunctionalOption("Name").Result','','&AtServer'],
			['X.GetFunctionalOption("Name")','','&AtServer'],
			['New GetFunctionalOption("Name")','','&AtServer'],
			['GetFunctionalOption("Name")','&AtServer\nFunction GetFunctionalOption(X)\nEndFunction','&AtServer'],
			['GetFunctionalOption("Name")','','&AtClient'],
			['GetFunctionalOption("Name.Path")','','&AtServer'],
		]) {
			assert.equal(assignmentFacts(analyze(bsl(rhs,extra,directive))).assignments[0]?.rhsFunctionalOption,undefined,rhs);
		}
	});
	test('Task107 B1: callback dialog is same-side before argument typing; holes preserved', async () => {
		const code = '&НаКлиенте\nПроцедура ЗаполнитьГрафики(Команда)\n'+
			'Оповещение = Новый ОписаниеОповещения("После", ЭтотОбъект);\n'+
			"Текст = НСтр(\"ru = 'Заполнить?'\");\n"+
			'ПоказатьВопрос(Оповещение, Текст, РежимДиалогаВопрос.ДаНет, , КодВозвратаДиалога.Нет);\n'+
			'КонецПроцедуры\n&НаКлиенте\nПроцедура После(Ответ, ДополнительныеПараметры) Экспорт\n'+
			'ЗаполнитьНаСервере();\nКонецПроцедуры\n&НаСервере\nПроцедура ЗаполнитьНаСервере()\nКонецПроцедуры';
		const filter = {...baseFilter,calleeNames:['ПоказатьВопрос']};
		const {metadata} = services();
		metadata.resolveType = async()=>{throw Error('No argument type reads for proven same-side route');};
		const safe = await inspect(code,[filter],{metadata});
		assert.equal(safe.formRead,false); assert.equal(safe.records.length,0);
		const all = await inspect(code,[{calleeNames:['ПоказатьВопрос']}]);
		assert.deepEqual(all.records.map(x=>x.argumentIndex),[0,1,2,4]);
		assert.ok(all.records.every(x=>x.transfer==='same-side' && x.calleeKind==='other'));
		const english = moduleText('sHoWqUeRyBoX(New SpreadsheetDocument);');
		const owned = await inspect(english,[baseFilter],{targetOwn:false,own:true,metadata});
		assert.equal(owned.formRead,true); assert.equal(owned.records.length,0);
		const borrowed = await inspect(english,[baseFilter],{targetOwn:false,own:false,metadata});
		assert.equal(borrowed.formRead,true); assert.equal(borrowed.records[0].transfer,'unknown');
	});
	test('Task107 B2/B3: no name-only platform route for shadowed/qualified/unknown destinations', async () => {
		const real = moduleText('ShowQueryBox(New SpreadsheetDocument);')+
			'&AtServerNoContext\nProcedure ShowQueryBox(Val A)\nEndProcedure';
		const realResult = await inspect(real);
		assert.equal(realResult.records[0].transfer,'client-to-server-no-context');
		for (const code of [
			moduleText('ShowQueryBox(New SpreadsheetDocument);','ShowQueryBox'),
			moduleText('ShowQueryBox(New SpreadsheetDocument);\nShowQueryBox = 1;'),
			'&НаКлиенте\nПроцедура Кнопка()\n~Метка: ПоказатьВопрос = 1;\nПоказатьВопрос(Новый ТабличныйДокумент);\nКонецПроцедуры',
			moduleText('Receiver.ShowQueryBox(New SpreadsheetDocument);'),
			moduleText('GetReceiver().ShowQueryBox(New SpreadsheetDocument);'),
			moduleText('Unknown(New SpreadsheetDocument);'),
			moduleText('ShowQueryBox(New SpreadsheetDocument);')+
				'#If Server Then\n&AtServerNoContext\nProcedure ShowQueryBox(X)\nEndProcedure\n#EndIf',
		]) {
			const {metadata} = services();
			metadata.properties = async()=>({status:'skipped',reason:'unknown receiver'});
			const result = await inspect(code,[baseFilter],{metadata});
			assert.ok(result.records.some(r=>r.transfer==='unknown') || result.parts[0].coverage.unscopedReasons?.length,code);
		}
	});

	test('#154: однопараметрические функции платформы выполняются на исходной стороне до чтения типа', async () => {
		const names = ['значениеЗАПОЛНЕНО', 'vALueIsFilled', 'ТипЗнч', 'tYPEoF', 'СТРОКА', 'sTring'];
		const body = names.map(name => name + '(Параметр);').join('\n');
		for (const [directive, side] of [['&НаКлиенте', 'client'], ['&AtServer', 'server']]) {
			const input = directive + '\nProcedure Check(Параметр)\n' + body + '\nEndProcedure';
			const result = await inspect(input, [baseFilter, {}, bothTransfers]);
			expectCalls(result, [], names.map((_, i) => ['call:' + (i + 2) + ':0', side, 'other', 'same-side', undefined, typeReason]), []);
			assert.deepEqual(result.parts[1].records.map(r => [r.calleeName, r.location]), names.map((name, i) => {
				const line = i + 2, character = name.length + 1;
				return [name, { uri, range: { start: { line, character }, end: { line, character: character + 'Параметр'.length } } }];
			}));
		}
		const { metadata } = services(), resolve = metadata.resolveType;
		let reads = 0;
		metadata.resolveType = async d => { reads++; return resolve(d); };
		const code = moduleText('ТипЗнч(Object);');
		const full = await inspect(code, [{}], { metadata });
		expectCalls(full, [['call:2:0', 'client', 'other', 'same-side', 'FormDataStructure']]);
		assert.deepEqual([full.formRead, full.projected, reads], [true, 1, 1]);
		const filtered = await inspect(code, [baseFilter], { metadata });
		expectCalls(filtered, []);
		assert.deepEqual([filtered.formRead, reads], [false, 1]);
	});
	test('#154: имя ТипЗнч не доказывает платформенную цель, принадлежность формы и арность обязательны', async () => {
		const arg = 'Новый ТабличныйДокумент', call = 'ТипЗнч(' + arg + ')', code = moduleText(call + ';');
		const local = '&НаСервереБезКонтекста\nФункция ТипЗнч(Знач А)\nКонецФункции\n';
		const filters = [baseFilter, {}];
		const saved: ExpectedCall = ['call:2:0', 'client', 'formMethod', cross, 'SpreadsheetDocument'];
		expectCalls(await inspect(code + local, filters), [saved], [saved]);
		const { metadata } = services();
		metadata.properties = async () => ({ status:'skipped', reason:'unknown receiver' });
		for (const [input, line = 2, kind = 'unknown', side = 'client', index = 0] of [
			[code + '#Если Сервер Тогда\n' + local + '#КонецЕсли', 2, 'formMethod'],
			[code + local + local, 2, 'formMethod'],
			['Перем Первый Экспорт, ТипЗнч;\n' + code, 3],
			[moduleText(call + ';', 'ТипЗнч')],
			[moduleText('Перем ТипЗнч;\n' + call + ';'), 3],
			[moduleText(call + ';\nТипЗнч = 1;')],
			[moduleText('Для Каждого ТипЗнч Из Список Цикл\n' + call + ';\nКонецЦикла;'), 3],
			[moduleText('Receiver.' + call + ';')],
			[moduleText(call + '.Поле;')],
			[moduleText(call + '[0];')],
			[moduleText('ТипЗнч(, ' + arg + ');'), 2, 'unknown', 'client', 1],
			[moduleText('ТипЗнч(' + arg + ',);')],
			[moduleText('#Если МобильныйКлиент Тогда\n' + call + ';\n#КонецЕсли'), 3, 'unknown', 'unknown'],
		] as const) {
			const unknown: ExpectedCall = ['call:' + line + ':0', side, kind, 'unknown', 'SpreadsheetDocument', routeReason, index];
			expectCalls(await inspect(input, filters, { metadata }), [unknown], [unknown]);
		}
		const first: ExpectedCall = ['call:2:0', 'client', 'unknown', 'unknown', 'SpreadsheetDocument', routeReason];
		expectCalls(await inspect(moduleText('ТипЗнч(' + arg + ', 1);'), filters),
			[first], [first, ['call:2:0', 'client', 'unknown', 'unknown', 'Number', routeReason, 1]]);
		for (const own of [true, false]) {
			const result = await inspect(code, filters, { targetOwn: false, own });
			assert.deepEqual([result.formRead, result.projected], [true, 0]);
			expectCalls(result, own ? [] : [first], own ? [['call:2:0', 'client', 'other', 'same-side', 'SpreadsheetDocument']] : [first]);
		}
	});
	test('#154: локальная цель исключает только невозможные переходы при неизвестной стороне', async () => {
		const code = moduleText('#Если МобильныйКлиент Тогда\nShow(Rows);\nSave(Rows);\n#КонецЕсли', '', '&НаСервере') +
			'&НаКлиенте\nПроцедура Show(A)\nКонецПроцедуры';
		const show: ExpectedCall = ['call:3:0', 'unknown', 'formMethod', 'unknown', 'FormDataCollection', routeReason];
		const save: ExpectedCall = ['call:4:0', 'unknown', 'formMethod', 'unknown', 'FormDataCollection', routeReason];
		expectCalls(await inspect(code, [baseFilter, {}, bothTransfers, { transfers: [cross, 'same-side'] }]),
			[], [show, save], [save], [show, save]);
		const both = moduleText('Save(New SpreadsheetDocument);').replace('&AtClient', '&AtClientAtServerNoContext');
		const possible: ExpectedCall = ['call:2:0', 'both', 'formMethod', 'unknown', 'SpreadsheetDocument', routeReason];
		expectCalls(await inspect(both, [baseFilter, {}, { transfers: [context] }, bothTransfers]), [possible], [possible], [], [possible]);
		for (const declaration of ['#If Server Then\n&AtServer\nProcedure Save(X)\nEndProcedure\n#EndIf',
			'&AtClient\n&AtServer\nProcedure Save(X)\nEndProcedure']) {
			const input = both.slice(0, both.indexOf('&AtServerNoContext')) + declaration;
			expectCalls(await inspect(input, [baseFilter, {}]), [possible], [possible]);
		}
	});

	test('A1/A2: пять типов, безопасная строка и ссылка поля, пакетный общий префикс', async () => {
		const {metadata,batches} = services();
		const code = moduleText('Save(Object, Object.Lines, Tree, Records, Sheet);\nSave(Object.Lines[0], Object.Lines[0].Product, 35, New Array, NumberField);');
		const { parts } = await inspect(code,[baseFilter,{}],{metadata});
		assert.deepEqual(parts[0].records.map(x=>x.typeNames[0]), ['FormDataStructure','FormDataCollection','FormDataTree','FormDataStructureAndCollection','SpreadsheetDocument']);
		assert.equal(new Set(parts[0].records.map(x=>x.callKey)).size,1);
		const script = require(path.resolve(fixturePath(), '..', '..', '..', 'user-rules', 'form-data-by-value-to-server.js'));
		const result = await script.check({checkCancellation:check, analyzeForm:async()=>({parts})});
		assert.equal(result.issues.length,1); assert.equal(result.unchecked.length,0);
		assert.deepEqual(result.issues[0].location,parts[0].records[0].location);
		assert.equal(parts[0].coverage.complete,true);
		assert.deepEqual(parts[1].records.slice(-5).map(x=>x.typeNames[0]), ['FormDataCollectionItem','cfg:CatalogRef.Product','Number','Array','Number']);
		assert.deepEqual(batches.flat(),['Lines','Product']);
	});
	test('A1/A2: RU/EN, пустой аргумент, вложенный вызов, диапазон и конструктор без Java', async () => {
		const code = '&НаКлиенте\nПроцедура Кнопка()\n  Тд = Новый ТабличныйДокумент;\n  Сообщить(Сохранить(,\n    Тд, "не вызов(,)", Новый Массив(1, 2))); // Сохранить(Форма)\nКонецПроцедуры\n&НаСервереБезКонтекста\nФункция Сохранить(Знач А)\nКонецФункции';
		const {records,formRead} = await inspect(code,[{...baseFilter,calleeNames:['СОХРАНИТЬ']}]);
		assert.equal(formRead,false); assert.equal(records.length,1);
		assert.deepEqual([records[0].argumentIndex,records[0].location,records[0].typeNames], [1,{uri,range:{start:{line:4,character:4},end:{line:4,character:6}}},['SpreadsheetDocument']]);
		const safe = await inspect(moduleText('Save(New SpreadsheetDocument);','', '&AtServer'));
		assert.equal(safe.records.length,0); assert.equal(safe.formRead,false);
	});
	test('A3: флаги и уникальный Export в нужном собственном модуле Designer/EDT; теневые вызовы без reads', async () => {
		for (const edt of [false,true]) {
			const base = path.resolve('cf','CommonModules'), descriptor = edt ? path.join(base,'Tools','Tools.mdo') : path.join(base,'Tools.xml');
			const expected = pathToFileURL(path.join(base,'Tools',...(edt ? [] : ['Ext']),'Module.bsl')).href;
			let props=0,loads=0; const {metadata} = services();
			metadata.properties = async () => { props++; return {status:'ready',complete:true,object:id('CommonModule','Tools',pathToFileURL(descriptor).href),
				properties:{kind:'CommonModule',internalName:'Tools',commonModule:{global:false,server:true,serverCall:true,clientManagedApplication:false}}}; };
			const readMethods = async (uri: string) => { loads++; assert.equal(uri,expected); return commonMethodIndex(analyze('Procedure Save(A) Export\nEndProcedure'),check); };
			const one = await inspect(moduleText('Tools.Save(Rows);\nTools.Save(Rows);'),[baseFilter],{metadata,readMethods});
			assert.deepEqual(one.records.map(x=>[x.calleeKind,x.transfer,x.typesComplete]),Array(2).fill(['commonModule','client-to-server-no-context',true]));
			assert.deepEqual([props,loads],[1,1]);
			const shadow = await inspect(moduleText('Tools = Get();\nTools.Save(Rows);'),[baseFilter],{metadata,readMethods});
			assert.equal(shadow.records.at(-1)?.transfer,'unknown'); assert.deepEqual([props,loads],[1,1]);
			const gone = await inspect(moduleText('Tools.Save(Rows);'),[baseFilter],{metadata,readMethods:async()=>new Map()});
			assert.equal(gone.records[0].transfer,'unknown');
			for (const declaration of ['&AtClient\nProcedure Save(A) Export', 'Procedure Save(A)', '&Unknown\nProcedure Save(A) Export']) {
				const result = await inspect(moduleText('Tools.Save(Rows);'), [baseFilter], {
					metadata,
					readMethods: async () => commonMethodIndex(analyze(declaration + '\nEndProcedure'), check),
				});
				assert.equal(result.records[0].transfer, 'unknown');
				assert.equal(result.parts[0].coverage.status, 'partial');
			}
		}
	});
	test('#154 A3: флаги клиентского модуля исключают переходы только при подтверждённом получателе', async () => {
		const client = { global: false, clientManagedApplication: true, server: false, serverCall: false };
		const object = id('CommonModule', 'Tools', 'file:///cf/CommonModules/Tools.xml');
		const call = 'Tools.Save(New SpreadsheetDocument);';
		const filters: FormCallFilter[] = [baseFilter, {}, bothTransfers, { transfers: [cross, 'unknown'] }];
		for (const [name, flags, side, kind, source = object] of [
			['клиентский', client, 'both', 'commonModule'],
			['без вызова сервера', { ...client, server: true }, 'both', 'commonModule'],
			['нет serverCall', { ...client, serverCall: undefined }, 'both', 'unknown'],
			['нет server', { ...client, server: undefined }, 'client', 'unknown'],
			['serverCall без server', { ...client, serverCall: true }, 'both', 'unknown'],
			['противоречие на клиенте', { ...client, serverCall: true }, 'client', 'unknown'],
			['противоречие вне клиента', { ...client, serverCall: true, clientManagedApplication: false }, 'both', 'unknown'],
			['другой источник', client, 'both', 'unknown', { ...object, sourceKey: 'extension' }],
			['другая цель', client, 'both', 'unknown', { ...object, targetKey: 'CommonModule.Other' }],
			['поздняя запись', client, 'both', 'unknown'],
			['реквизит', client, 'both', 'unknown'],
		] as const) {
			const { metadata } = services();
			let props = 0;
			metadata.properties = async () => {
				props++;
				return { status: 'ready', complete: true, object, provenance: { scope: 'sources', sources: [source], issues: [] },
					properties: { kind: 'CommonModule', internalName: 'Tools', commonModule: flags } };
			};
			const code = moduleText(call + (name === 'поздняя запись' ? '\nTools = 1;' : ''));
			const input = side === 'client' ? code : code.replace('&AtClient', '&AtClientAtServerNoContext');
			const result = await inspect(input, filters, {
				metadata, readMethods: async () => assert.fail('Лишнее чтение BSL: ' + name),
				attrs: name === 'реквизит' ? [...attrs, { name: 'Tools', type: { types: ['xs:string'] } }] : attrs,
			});
			assert.equal(props, name === 'поздняя запись' || name === 'реквизит' ? 0 : 1, name);
			const all: ExpectedCall[] = [['call:2:0', side, kind, 'unknown', 'SpreadsheetDocument', routeReason]];
			const matching = kind === 'commonModule' ? [] : all;
			expectCalls(result, matching, all, matching, all);
		}
	});
	test('A4: глубина блока и слово после точки при передаче псевдонима', async () => {
		const fresh = (name: string) => name + ' = New SpreadsheetDocument; Save(' + name + ');';
		const code = 'If Ready Then Work(); EndIf;\n' + moduleText([
			fresh('Start'), 'D = New SpreadsheetDocument; Obj.If(); Save(D);',
			'Before = New SpreadsheetDocument;', 'If A Then', 'Save(Before);', fresh('ThenDoc'),
			'ElsIf B Then', fresh('MiddleDoc'), 'Else', fresh('ElseDoc'), 'EndIf;', fresh('AfterIf'),
			'Try', fresh('TryDoc'), 'Except', fresh('CatchDoc'), 'EndTry;', fresh('AfterTry'),
			'For Each Item In List Do', fresh('ForDoc'), 'If A Then Work(); EndIf;', fresh('Inside'),
			'EndDo;', fresh('AfterFor'), 'While Ready Do', fresh('WhileDoc'), 'EndDo;', fresh('AfterWhile'),
		].join('\n'));
		const { records } = await inspect(code, [{ ...baseFilter, calleeNames: ['Save'] }]);
		assert.deepEqual(records.map(r => r.typesComplete ? r.typeNames : undefined), [
			['SpreadsheetDocument'], ['SpreadsheetDocument'], undefined, undefined, undefined, undefined,
			['SpreadsheetDocument'], undefined, undefined, ['SpreadsheetDocument'], undefined, undefined,
			['SpreadsheetDocument'], undefined, ['SpreadsheetDocument'],
		]);
	});
	test('A4: локальные имена, reassign/escape, mixed/unknown, не собственная форма', async () => {
		const code = moduleText('X = New SpreadsheetDocument;\nOther(X);\nSave(X);\nY = Sheet;\nIf F Then\nY = 0;\nEndIf;\nSave(Y);\nSave(Sheet);','Sheet');
		const args = (await inspect(code,[{...baseFilter,calleeNames:['save']}])).records;
		assert.deepEqual(args.map(a=>a.typesComplete), [false,false,false]);
		for (const header of ['For Each Object In MyArray Do','For Object = 1 To 3 Do']) {
			const loop = await inspect(moduleText(header+'\nSave(Object);\nEndDo;'));
			assert.equal(loop.records[0].typesComplete,false);
		}
		const repeated = await inspect(moduleText('D = New SpreadsheetDocument;\nSave(D);\nSave(D);'));
		assert.deepEqual(repeated.records.map(r=>r.typesComplete),[true,true], 'Знач не заменяет переменную вызывающего');
		const escaped = await inspect(moduleText('D = New SpreadsheetDocument;\nSave(Change(D), D);'),[{...baseFilter,calleeNames:['Save']}]);
		assert.deepEqual(escaped.records.map(r=>r.typesComplete),[false,false], 'Предыдущий аргумент может изменить D по ссылке');
		const variants = (await inspect(moduleText('Save(Mixed);\nSave(Both);\nSave(Opaque);'))).records;
		assert.ok(variants[0].reason); assert.deepEqual(variants[0].typeNames,['FormDataCollection','String']);
		assert.deepEqual(variants[1].typeNames,['FormDataCollection','FormDataTree']); assert.equal(variants[1].reason,undefined);
		assert.ok(variants[2].reason);
		const ownedExtension=await inspect(moduleText('Save(New SpreadsheetDocument);'),[baseFilter],{targetOwn:false,own:true});
		assert.equal(ownedExtension.formRead,true); assert.equal(ownedExtension.records[0].transfer,'client-to-server-no-context');
		const borrowedInline=await inspect(moduleText('Save(New SpreadsheetDocument);'),[baseFilter],{targetOwn:false,own:false});
		assert.equal(borrowedInline.formRead,true); assert.equal(borrowedInline.records[0].transfer,'unknown');
		const borrowed=await inspect(moduleText('Save(Rows);'),[baseFilter],{own:false});
		assert.equal(borrowed.records[0].transfer,'unknown'); assert.equal(borrowed.records[0].typesComplete,false);
	});
	for (const format of ['designer','edt']) {
		test('A1: настоящий MD-Sparrow rev.1 и сохранённый модуль '+format, async function () {
			const jar = process.env.MD_SPARROW_JAR;
			if (!jar) { this.skip(); return; }
			this.timeout(90000);
			const base = fixturePath('codeStyle','task102','callArguments');
			const model = await readFormFixtureJson(jar, 'cf-form-content-get', {
				formXml:path.join(base,format==='edt'?'Form.form':'Form.xml'), ...(format==='designer' && {schemaVersion:'V2_21'}),
			}, ['-Xmx256m']);
			const code = await fs.readFile(path.join(base,'Module.bsl'),'utf8');
			const {records} = await inspect(code,[baseFilter],{attrs:model.attributes});
			assert.equal(records.length,5);
			assert.ok(records.every(r=>r.typesComplete), JSON.stringify(model.attributes));
			assert.deepEqual(records.map(r=>r.typeNames[0]), ['FormDataStructure','FormDataCollection','FormDataTree','FormDataStructureAndCollection','SpreadsheetDocument']);
		});
	}
	test('A5: пустой фильтр без чтения; известная identity при partial; независимость вызовов', async () => {
		const { parts, records } = await inspect(moduleText('Save(GetData());\nSave(GetData());'));
		const script = require(path.resolve(fixturePath(), '..', '..', '..', 'user-rules', 'form-data-by-value-to-server.js'));
		const result = await script.check({ checkCancellation: check, analyzeForm: async () => ({ parts }) });
		assert.equal(result.issues.length, 0);
		assert.equal(result.unchecked.length, 1);
		assert.deepEqual(result.unchecked[0].propertyKeys, records.map(r => r.callKey));
		const zero = await inspect(moduleText('Save(Rows);'),[{calleeNames:[]}]); assert.equal(zero.parses,0); assert.equal(zero.formRead,false);
		const many = await inspect(moduleText('Save(1);\nSave(GetData());'),[baseFilter,{callerMethods:['Click']}]);
		assert.equal(many.parses,1); assert.equal(many.records.length,1); assert.equal(many.records[0].argumentIndex,0);
		assert.ok(many.records[0].key && many.records[0].reason); assert.deepEqual(many.parts[0].coverage.unscopedReasons,[]);
		const invalid = await inspect(moduleText('Save(Rows;'));
		assert.deepEqual(invalid.parts[0].coverage.unscopedReasons, ['Неполная структура вызовов BSL.']);
		const broken = await script.check({ checkCancellation: check, analyzeForm: async () => invalid });
		assert.deepEqual(broken.unchecked, [{ code: 'form-source-partial', reason: 'Неполная структура вызовов BSL.' }]);
		assert.deepEqual(broken.unverifiedPropertyKeys, []);

		const code = '&НаКлиенте\nПроцедура Кнопка(Параметр)\nСтрока(Сохранить(Параметр, Rows, Tree));\n' +
			'Неизвестно(Rows);\nСохранить(Параметр);\nКонецПроцедуры\n' +
			'&НаСервереБезКонтекста\nФункция Сохранить(А, Б = 0, В = 0)\nКонецФункции';
		const nested = await inspect(code, [baseFilter, {}]);
		const key = 'call:2:7';
		const selected: ExpectedCall[] = [
			[key, 'client', 'formMethod', cross, undefined, typeReason],
			[key, 'client', 'formMethod', cross, 'FormDataCollection', undefined, 1],
			[key, 'client', 'formMethod', cross, 'FormDataTree', undefined, 2],
			['call:3:0', 'client', 'unknown', 'unknown', 'FormDataCollection', routeReason],
			['call:4:0', 'client', 'formMethod', cross, undefined, typeReason],
		];
		expectCalls(nested, selected, [['call:2:0', 'client', 'other', 'same-side', undefined, typeReason], ...selected]);
		const actual = await script.check({ checkCancellation: check, analyzeForm: async () => ({ parts: [nested.parts[0]] }) });
		assert.equal(actual.issues.length, 1);
		const [issue] = actual.issues;
		assert.equal(issue.anchor, key);
		assert.deepEqual(issue.location, { uri, range: { start: { line: 2, character: 27 }, end: { line: 2, character: 31 } } });
		const { start, end } = issue.location.range;
		assert.equal(code.split('\n')[start.line].slice(start.character, end.character), 'Rows');
		assert.deepEqual(issue.propertyFindings, [{ propertyKey: key, message: issue.message }]);
		assert.deepEqual(actual.checkedPropertyKeys, [key]);
		assert.deepEqual(actual.unverifiedPropertyKeys, ['call:3:0', 'call:4:0']);
		assert.deepEqual(actual.unchecked, [
			{ code: 'form-call-unknown', reason: routeReason, propertyKeys: ['call:3:0'] },
			{ code: 'form-call-unknown', reason: typeReason, propertyKeys: ['call:4:0'] },
		]);
	});
});
