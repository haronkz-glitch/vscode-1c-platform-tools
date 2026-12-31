import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { readFormFixtureJson } from './formReadFixture';
import { pathToFileURL } from 'node:url';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { assignmentFacts } from '../../features/codeStyle/analysis/bsl/assignmentFacts';
import { callFacts, commonMethodSnapshot } from '../../features/codeStyle/analysis/bsl/callFacts';
import { planCalls, callPart, createCommonLookup } from '../../features/codeStyle/analysis/forms/callArguments';
import { createFormTypeReads } from '../../features/codeStyle/analysis/forms/dataPaths';
import { emptyFormParts, selectFormParts } from '../../features/codeStyle/analysis/forms/formSelection';
import { normalizeFormSelection, selectionNeedsRead } from '../../features/codeStyle/analysis/forms/selection';
import { createFormModel } from '../../features/codeStyle/analysis/forms/formModel';
import { runTarget } from '../../features/codeStyle/execution/targetRunner';
import { effective, environment, rule, token } from './helpers';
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
	items?: { name: string; type: string }[]; compatibilityMode?: string;
	readMethods?: Parameters<typeof createCommonLookup>[1];
} = {}) {
	const select = filters.map((filter):FormPartSelection => ({section:'callArguments', filter}));
	let parses=0;
	const plan = await planCalls(normalizeFormSelection({select}), async () => { parses++; return callFacts(analyze(text)); }, check, opts.targetOwn ?? opts.own);
	const model = createFormModel({attributes:opts.attrs ?? attrs, events:[], items:opts.items ?? [], commands:[], parameters:[]}, opts.own ?? true);
	const formRead = selectionNeedsRead(plan.selection), data = formRead ? selectFormParts(model,plan.selection,check) : emptyFormParts(plan.selection);
	const metadata = opts.metadata ?? services().metadata, common = createCommonLookup(metadata,opts.readMethods ?? (async()=>undefined));
	const reads = createFormTypeReads({metadata, check});
	const parts = await Promise.all(data.parts.map((p,i) => {
		assert.ok(p.section === 'callArguments');
		const projection = p.projection && opts.compatibilityMode ? { ...p.projection, compatibilityMode: opts.compatibilityMode } : p.projection;
		return callPart(plan.selected.get(i)!, projection, uri, opts.dynamic ?? false, reads, common, check);
	}));
	const first = data.parts[0];
	const projected = first.section === 'callArguments' ? first.projection?.attributes.length : undefined;
	return { records:parts[0].records, parts, formRead, parses, projected };
}
const routeReason = 'Не подтверждена сторона или цель вызова.';
const typeReason = 'Не подтверждён полный тип аргумента.';
const structureReason = 'Неполная структура вызовов BSL.';
const cross = 'client-to-server-no-context', context = 'client-to-server-context';
const bothTransfers: FormCallFilter = { transfers: [context, cross] };
type ExpectedCall = [callKey: string, side: string, kind: string, transfer: string, type?: string, reason?: string, index?: number];

function expectCalls(result: Awaited<ReturnType<typeof inspect>>, ...sections: (ExpectedCall[] | { damaged: ExpectedCall[] })[]) {
	assert.equal(result.parses, 1);
	assert.equal(result.parts.length, sections.length);
	sections.forEach((section, i) => {
		const expected = Array.isArray(section) ? section : section.damaged;
		const unscoped = Array.isArray(section) ? [] : [structureReason];
		const { records, status, coverage } = result.parts[i];
		const reasons = [...new Set([...unscoped, ...expected.flatMap(row => row[5] ? [row[5]] : [])])].sort();
		const state = reasons.length ? 'partial' : 'ready';
		assert.deepEqual([status, coverage.status, coverage.complete, [...coverage.reasons].sort(), coverage.unscopedReasons],
			[state, state, !reasons.length, reasons, unscoped]);
		assert.deepEqual(records.map(r => [r.callKey, r.key, r.argumentIndex, r.callerSide, r.calleeKind,
			r.transfer, r.typeNames, r.typesComplete, r.reason, 'cannotCross' in r]),
			expected.map(([key, side, kind, transfer, type, reason, index = 0]) =>
				[key, key + ':arg:' + index, index, side, kind, transfer, type ? [type] : [], !!type, reason, false]));
	});
}

function expectArgument(code: string, fact: Awaited<ReturnType<typeof inspect>>['records'][number],
	line: number, character: number, text: string) {
	assert.deepEqual(fact.location, { uri, range: { start: { line, character }, end: { line, character: character + text.length } } });
	assert.equal(code.split('\n')[line].slice(character, character + text.length), text);
}

const exportedSave = 'Procedure Save(A) Export\nEndProcedure';
const exportedInsert = 'Procedure Insert(Key, Value) Export\nEndProcedure';
function providers(tools: string | undefined, factory?: string, client = false) {
	const { metadata } = services();
	metadata.properties = async fullName => {
		const name = String(fullName).split('.').at(-1)!;
		if (!/^(?:Tools|Factory)$/i.test(name)) { return { status: 'skipped', reason: 'unknown receiver' }; }
		const local = client || name.toLowerCase() === 'factory';
		const descriptor = pathToFileURL(path.resolve('cf', 'CommonModules', name + '.xml')).href;
		return { status: 'ready', complete: true, object: id('CommonModule', name, descriptor),
			properties: { kind: 'CommonModule', internalName: name,
				commonModule: { global: false, clientManagedApplication: local, server: !local, serverCall: !local } } };
	};
	const readMethods = async (url: string) => {
		const text = /\/Factory\//i.test(url) ? factory : tools;
		return text === undefined ? undefined : commonMethodSnapshot(analyze(text), check);
	};
	return { metadata, readMethods };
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

	test('#156: сторона и локальное объявление совпадают в одной сборке', async () => {
		const caller = '&AtClientAtServerNoContext\nProcedure Run()\nSave(New SpreadsheetDocument);\nEndProcedure\n';
		const save = 'Procedure Save(A)\nEndProcedure\n';
		const bySide = '#If Not Server Then\n&AtClient\n' + save + '#Else\n&AtServerNoContext\n' + save + '#EndIf';
		const filters: FormCallFilter[] = [{}, baseFilter, { callerSides: ['server'], transfers: [cross] }, { transfers: [context] }];
		const local: ExpectedCall = ['call:2:0', 'both', 'formMethod', 'same-side', 'SpreadsheetDocument'];
		const open: ExpectedCall = ['call:2:0', 'both', 'formMethod', 'unknown', 'SpreadsheetDocument', routeReason];
		expectCalls(await inspect(caller + bySide, filters), [local], [], [], []);
		expectCalls(await inspect(caller + '&AtServerNoContext\n' + save, filters), [open], [open], [], []);
		expectCalls(await inspect(caller + save, filters), [open], [], [], [open]);

		const client = caller.replace('&AtClientAtServerNoContext', '&AtClient');
		const conditional = '#If Enabled Then\n&AtServerNoContext\n' + save;
		const uncertain: ExpectedCall = ['call:2:0', 'client', 'formMethod', 'unknown', 'SpreadsheetDocument', routeReason];
		expectCalls(await inspect(client + conditional + '#Else\n' + save + '#EndIf', filters), [uncertain], [uncertain], [], [uncertain]);
		const missing: ExpectedCall = ['call:2:0', 'client', 'unknown', 'unknown', 'SpreadsheetDocument', routeReason];
		expectCalls(await inspect(client + conditional + '#EndIf', [{}, baseFilter, { calleeKinds: ['commonModule'] }]),
			[missing], [missing], [missing]);
		expectCalls(await inspect(client + '&AtServerNoContext\n' + save + '&AtClient\n&AtServer\n' + save, [{}, baseFilter]),
			[uncertain], [uncertain]);
	});

	test('#156: пятый флаг не разрывает общую ветвь вызова и клиентского объявления', async () => {
		const prefix = '#If WebClient Or MobileClient Then\n#EndIf\n';
		const branch = '#If ThinClient Or ThickClientManagedApplication Or ThickClientOrdinaryApplication Then\n';
		const caller = '&AtClient\nProcedure Run()\nLocal(Rows);\nEndProcedure\n';
		const target = '&AtClient\nProcedure Local(Data)\nEndProcedure\n';
		const filters = [{}, baseFilter];
		const together = prefix + branch + caller + target + '#EndIf';
		expectCalls(await inspect(together, filters), [['call:5:0', 'client', 'formMethod', 'same-side', 'FormDataCollection']], []);

		const missing: ExpectedCall = ['call:4:0', 'client', 'unknown', 'unknown', 'FormDataCollection', routeReason];
		expectCalls(await inspect(prefix + caller + branch + target + '#EndIf', filters), [missing], [missing]);
		const ambiguous: ExpectedCall = ['call:5:0', 'client', 'formMethod', 'unknown', 'FormDataCollection', routeReason];
		expectCalls(await inspect(prefix + branch + caller + target + target + '#EndIf', filters), [ambiguous], [ambiguous]);
	});

	test('#156: одноимённые функция и переменная при первой и повторной записи', async () => {
		const code = '&AtClient\nProcedure Run(Input)\nX = X(Rows);\nX.Insert("Key", Rows);\nX = X(Input);\nEndProcedure\n' +
			'&AtServerNoContext\nFunction X(Val Data)\nX = New Structure;\nX.Insert("Count", 0);\nReturn X;\nEndFunction';
		for (const transfer of [cross, context] as const) {
			const input = transfer === cross ? code : code.replace('&AtServerNoContext', '&AtServer');
			const calls: ExpectedCall[] = [
				['call:2:4', 'client', 'formMethod', transfer, 'FormDataCollection'],
				['call:4:4', 'client', 'formMethod', transfer, undefined, typeReason],
			];
			const actual = await inspect(input, [{}, baseFilter, { calleeKinds: ['formMethod'], transfers: [transfer] }]);
			expectCalls(actual, [
				calls[0],
				['call:3:0', 'client', 'other', 'same-side', 'String'],
				['call:3:0', 'client', 'other', 'same-side', 'FormDataCollection', undefined, 1],
				calls[1],
				['call:9:0', 'server', 'other', 'same-side', 'String'],
				['call:9:0', 'server', 'other', 'same-side', 'Number', undefined, 1],
			], transfer === cross ? calls : [], calls);
			expectArgument(input, actual.records[0], 2, 6, 'Rows');
		}
	});

	test('#156: ветви в списках аргументов, независимые вложенные вызовы и конструктор', async () => {
		const code = moduleText('Save(\n#If Client Then\nRows\n#Else\nTree\n#EndIf\n);\n' +
			'X = New HTTPConnection("host",\n#If Client Then\n1\n#Else\n2\n#EndIf\n);');
		const saved: ExpectedCall = ['call:2:0', 'client', 'formMethod', cross, 'FormDataCollection'];
		const selected = await inspect(code, [{}, baseFilter]);
		expectCalls(selected, [saved], [saved]);
		expectArgument(code, selected.records[0], 4, 0, 'Rows');
		const nested = moduleText('Save(Other(\n#If Client Then\n1, 2\n#Else\n3\n#EndIf\n), Rows);');
		const outer: ExpectedCall[] = [
			['call:2:0', 'client', 'formMethod', cross, undefined, typeReason],
			['call:2:0', 'client', 'formMethod', cross, 'FormDataCollection', undefined, 1],
		];
		const result = await inspect(nested, [{}, baseFilter]);
		expectCalls(result, [...outer, ['call:2:5', 'client', 'unknown', 'unknown', 'Number', routeReason],
			['call:2:5', 'client', 'unknown', 'unknown', 'Number', routeReason, 1]], outer);
		expectArgument(nested, result.records[1], 8, 3, 'Rows');
		for (const alternative of ['Tree', '']) {
			const ambiguous = moduleText('Save(\n#If Flag Then\nRows\n#Else\n' + alternative + '\n#EndIf\n, Save(Sheet));');
			const remaining: ExpectedCall[] = [
				['call:2:0', 'client', 'formMethod', cross, undefined, typeReason, 1],
				['call:8:2', 'client', 'formMethod', cross, 'SpreadsheetDocument'],
			];
			expectCalls(await inspect(ambiguous, [{}, baseFilter]), { damaged: remaining }, { damaged: remaining });
		}
	});

	test('#156: повреждённый метод сохраняет общую причину и независимое замечание', async () => {
		const code = moduleText('ПоказатьЗначение(, Rows);\nSave(Rows);') + '&AtClient\nProcedure Broken()\nBad(;\nEndProcedure';
		const saved: ExpectedCall = ['call:3:0', 'client', 'formMethod', cross, 'FormDataCollection'];
		const result = await inspect(code, [baseFilter, {}]);
		expectCalls(result, { damaged: [saved] }, { damaged: [
			['call:2:0', 'client', 'other', 'same-side', 'FormDataCollection', undefined, 1], saved,
		] });
		const script = require(path.resolve(fixturePath(), '..', '..', '..', 'user-rules', 'form-data-by-value-to-server.js'));
		const checked = await script.check({ checkCancellation: check, analyzeForm: async () => result });
		assert.deepEqual(checked.checkedPropertyKeys, ['call:3:0']);
		assert.deepEqual(checked.issues.map((i: { anchor: string }) => i.anchor), ['call:3:0']);
		assert.deepEqual(checked.unchecked, [{ code: 'form-source-partial', reason: structureReason }]);
		const brokenTarget = moduleText('Save(Rows);').replace('Procedure Save(Val X)', 'Procedure Save(Val X)\nBad(;');
		const unknown: ExpectedCall = ['call:2:0', 'client', 'formMethod', 'unknown', 'FormDataCollection', routeReason];
		expectCalls(await inspect(brokenTarget, [{}, baseFilter]), { damaged: [unknown] }, { damaged: [unknown] });
	});

	test('#156: глобальные методы, контекст формы, обязательные позиции и границы совместимости', async () => {
		const full: ExpectedCall[] = [], filtered: ExpectedCall[] = [];
		const statements: [string, number, boolean?][] = [
			['ПоказатьЗначение(, Rows)', 1], ['ShowMessageBox(, Rows,,)', 1], ['ВыполнитьОбработкуОповещения(Rows)', 0],
			['RunCallback(Rows,)', 0], ['Закрыть(Rows)', 0], ['NotifyChoice(Rows,)', 0],
			['ShowValue(Rows,)', 0, false], ['ПоказатьПредупреждение(, Rows,,,)', 1, false],
			['RunCallback(, Rows)', 1, false], ['ОповеститьОВыборе(, Rows)', 1, false], ['Close(Rows,)', 0, false],
		];
		for (const [i, [, index, known]] of statements.entries()) {
			const key = 'call:' + (i + 2) + ':0';
			if (known === false) {
				const row: ExpectedCall = [key, 'client', 'unknown', 'unknown', 'FormDataCollection', routeReason, index];
				full.push(row);
				filtered.push(row);
			} else {
				full.push([key, 'client', 'other', 'same-side', 'FormDataCollection', undefined, index]);
			}
		}
		expectCalls(await inspect(moduleText(statements.map(([s]) => s + ';').join('\n')), [{}, baseFilter]), full, filtered);
		const open = moduleText('ОткрытьФорму("CommonForm.A",,,,,,, Rows);\nOpenForm("CommonForm.A",,,,,,,, Rows);');
		const tooMany: ExpectedCall = ['call:3:0', 'client', 'unknown', 'unknown', 'FormDataCollection', routeReason, 8];
		const wide: ExpectedCall[] = [
			['call:2:0', 'client', 'other', 'unknown', 'String', routeReason],
			['call:2:0', 'client', 'other', 'unknown', 'FormDataCollection', routeReason, 7],
			['call:3:0', 'client', 'unknown', 'unknown', 'String', routeReason], tooMany,
		];
		expectCalls(await inspect(open, [{}, baseFilter, { transfers: ['unknown'] }]), wide, [tooMany], wide);
		const one: ExpectedCall = ['call:2:0', 'client', 'unknown', 'unknown', 'FormDataCollection', routeReason];
		const actual: ExpectedCall = ['call:2:0', 'client', 'formMethod', cross, 'FormDataCollection'];
		const shadow = moduleText('ShowValue(Rows);') + '&AtServerNoContext\nProcedure ShowValue(X)\nEndProcedure';
		expectCalls(await inspect(shadow, [{}, baseFilter]), [actual], [actual]);
		const server = moduleText('ShowValue(, Rows);').replace('&AtClient', '&AtServer');
		expectCalls(await inspect(server, [{}, baseFilter]), [['call:2:0', 'server', 'unknown', 'unknown', 'FormDataCollection', routeReason, 1]], []);
		for (const name of ['Object', 'Rows']) {
			const main = attrs.map(a => ({ ...a, main: a.name === name }));
			const result = await inspect(moduleText('Записать(Rows);'), [{}, baseFilter], { attrs: main });
			if (name === 'Object') { expectCalls(result, [['call:2:0', 'client', 'other', 'unknown', 'FormDataCollection', routeReason]], []); }
			else { expectCalls(result, [one], [one]); }
		}
		for (const [name, patch, args] of [['СтрШаблон', 5, 'Rows'], ['StrFind', 6, 'Rows, "x"']] as const) {
			for (const enabled of [true, false]) {
				const mode = 'Version8_3_' + (enabled ? patch : patch - 1);
				const row: ExpectedCall = enabled ? ['call:2:0', 'client', 'other', 'same-side', 'FormDataCollection'] : one;
				const expected = [row];
				if (patch === 6) { expected.push(['call:2:0', 'client', row[2], row[3], 'String', row[5], 1]); }
				expectCalls(await inspect(moduleText(name + '(' + args + ');'), [{}, baseFilter], { compatibilityMode: mode }),
					expected, enabled ? [] : [one]);
			}
		}
		const nstr = moduleText('Текст = НСтр(Аргумент);', 'Аргумент');
		expectCalls(await inspect(nstr, [{}, baseFilter]), [['call:2:8', 'client', 'other', 'same-side', undefined, typeReason]], []);
		const execute = moduleText('Выполнить(Save(Rows));');
		const dynamic: ExpectedCall[] = [['call:2:0', 'client', 'unknown', 'unknown', undefined, routeReason],
			['call:2:10', 'client', 'formMethod', cross, 'FormDataCollection']];
		expectCalls(await inspect(execute, [{}, baseFilter]), dynamic, dynamic);
	});

	test('#156: смешанный вид цели, противоположные ветви и входы с обеих сторон', async () => {
		const client = providers(exportedInsert, undefined, true);
		const code = moduleText('If Flag Then\nX = New Structure;\nElse\nX = Tools;\nEndIf;\nX.Insert("Key", Rows);');
		const mixed: ExpectedCall[] = [
			['call:7:0', 'client', 'unknown', 'same-side', 'String'],
			['call:7:0', 'client', 'unknown', 'same-side', 'FormDataCollection', undefined, 1],
		];
		const onlySome: ExpectedCall[] = [
			['call:7:0', 'client', 'unknown', 'same-side', 'String', routeReason],
			['call:7:0', 'client', 'unknown', 'same-side', 'FormDataCollection', routeReason, 1],
		];
		expectCalls(await inspect(code, [{}, baseFilter, { calleeKinds: ['formMethod'] }, { calleeKinds: ['commonModule'] }], client),
			mixed, [], [], onlySome);

		const byFlag = moduleText('#If Flag Then\nX = New Structure;\n#Else\nX = Tools;\n#EndIf\n' +
			'#If Flag Then\nX.Insert("Key", Rows);\n#Else\nX.Insert("Key", Rows);\n#EndIf');
		const server = providers(exportedInsert);
		const incoming: ExpectedCall = ['call:10:0', 'client', 'commonModule', cross, 'FormDataCollection', undefined, 1];
		const result = await inspect(byFlag, [{}, baseFilter], server);
		expectCalls(result, [
			['call:8:0', 'client', 'other', 'same-side', 'String'],
			['call:8:0', 'client', 'other', 'same-side', 'FormDataCollection', undefined, 1],
			['call:10:0', 'client', 'commonModule', cross, 'String'], incoming,
		], [incoming]);
		expectArgument(byFlag, result.parts[1].records[0], 10, 16, 'Rows');

		const dual = '&AtClientAtServerNoContext\nProcedure Run()\n#If Client Then\nX = Tools;\n#Else\nX = New Structure;\n#EndIf\n' +
			'Consume(X);\nEndProcedure\n&AtServerNoContext\nProcedure Consume(P)\nP.Insert("Key", New SpreadsheetDocument);\nEndProcedure';
		const consumed: ExpectedCall = ['call:7:0', 'both', 'formMethod', 'unknown', undefined, routeReason];
		expectCalls(await inspect(dual, [{}, baseFilter, { calleeKinds: ['commonModule'] }], server), [consumed,
			['call:11:0', 'server', 'unknown', 'same-side', 'String'],
			['call:11:0', 'server', 'unknown', 'same-side', 'SpreadsheetDocument', undefined, 1],
		], [consumed], [
			['call:11:0', 'server', 'unknown', 'same-side', 'String', routeReason],
			['call:11:0', 'server', 'unknown', 'same-side', 'SpreadsheetDocument', routeReason, 1],
		]);
	});

	test('#156: достигающие записи получателя, копирование, подмена и границы сигнатур', async () => {
		const before = 'X = New Structure;\n';
		for (const [prefix, proven, params = '', preamble = ''] of [
			[before, true], ['Source = Новый Структура;\nX = Source;\nSource = External;\n', true],
			[before + 'X = External;\n', false], ['X = External;\n' + before, true],
			['If Ready Then\nX = New Structure;\nElse\nX = New Structure;\nEndIf;\n', true],
			[before + 'If Ready Then\nX = External;\nEndIf;\n', false],
			[before + 'While Ready Do\nIf F Then\nX = External;\nBreak;\nEndIf;\nX = New Structure;\nEndDo;\n', false],
			[before + 'Try\nChange(X);\nExcept\nEndTry;\n', false],
			[before + 'Change(X);\n', false], [before + 'Execute(Text);\n', false],
			['', false, 'X'], ['', false, '', 'Var X;\n'], ['X = GetUnknown();\n', false],
		] as const) {
			const code = preamble + moduleText(prefix + 'X.Insert("k", Rows);', params || 'External');
			const key = 'call:' + (1 + (preamble + prefix).split('\n').length) + ':0';
			const kind = proven ? 'other' : 'unknown', transfer = proven ? 'same-side' : 'unknown';
			const heavy: ExpectedCall = [key, 'client', kind, transfer, 'FormDataCollection', proven ? undefined : routeReason, 1];
			const filters = [{ calleeNames: ['Insert'] }, { ...baseFilter, calleeNames: ['Insert'] }];
			expectCalls(await inspect(code, filters, providers(undefined)), [
				[key, 'client', kind, transfer, 'String', proven ? undefined : routeReason], heavy,
			], proven ? [] : [heavy]);
		}
		const inBranch = moduleText('If Ready Then\nX = New Structure;\nX = X.Вставить(Rows);\nEndIf;\n' +
			'While Ready Do\nX = Новый Массив;\nX.Добавить(Rows);\nEndDo;');
		expectCalls(await inspect(inBranch, [{}, baseFilter]), [
			['call:4:4', 'client', 'other', 'same-side', 'FormDataCollection'],
			['call:8:0', 'client', 'other', 'same-side', 'FormDataCollection'],
		], []);
		const calls = moduleText('X = New Structure;\nX.Insert(, Rows);\nY = New Array;\nY.Add(Rows,);\n' +
			'Z = Новый СписокЗначений;\nZ.Добавить(,,,Rows);\nZ.Add(,,,,Rows);');
		const bad: ExpectedCall[] = [
			['call:3:0', 'client', 'unknown', 'unknown', 'FormDataCollection', routeReason, 1],
			['call:5:0', 'client', 'unknown', 'unknown', 'FormDataCollection', routeReason],
			['call:8:0', 'client', 'unknown', 'unknown', 'FormDataCollection', routeReason, 4],
		];
		expectCalls(await inspect(calls, [{}, baseFilter]), [
			bad[0], bad[1], ['call:7:0', 'client', 'other', 'same-side', 'FormDataCollection', undefined, 3], bad[2],
		], bad);
	});

	test('#156: все входы и возвраты локальной функции, обработчики и рекурсия', async () => {
		const code = '&AtClient\nProcedure Consume(P)\nP.Insert("k", Rows);\nEndProcedure\n' +
			'&AtClient\nProcedure Run(External)\nConsume(Make());\nEndProcedure\n' +
			'&AtClient\nFunction Make()\nIf Flag Then\nReturn New Structure;\nEndIf;\nReturn New Structure;\nEndFunction';
		const known: ExpectedCall[] = [
			['call:2:0', 'client', 'other', 'same-side', 'String'],
			['call:2:0', 'client', 'other', 'same-side', 'FormDataCollection', undefined, 1],
		];
		const open: ExpectedCall[] = [
			['call:2:0', 'client', 'unknown', 'unknown', 'String', routeReason],
			['call:2:0', 'client', 'unknown', 'unknown', 'FormDataCollection', routeReason, 1],
		];
		const caller: ExpectedCall = ['call:6:0', 'client', 'formMethod', 'same-side', undefined, typeReason];
		expectCalls(await inspect(code, [{}, baseFilter]), [...known, caller], []);
		for (const input of [
			code.replace('Return New Structure;', 'Return DynamicValue;'),
			code.replace('Consume(Make());', 'Consume(Make());\nConsume(External);'),
			code.replace('Consume(P)', 'Consume(P) Export'),
			code.replace('Consume(Make());', 'Consume(Make());\nAttachIdleHandler("Consume", 1);'),
			code.replace('Return New Structure;', 'Return Make();'),
		]) {
			expectCalls(await inspect(input, [{}, baseFilter].map(f => ({ ...f, calleeNames: ['Insert'] })), providers(undefined)),
				open, [open[1]]);
		}
	});

	test('#156: корень, владелец, тип шага, индекс, результат метода и текущие данные', async () => {
		// Исследуем получатель Rows до его возможной передачи по ссылке.
		const input = moduleText('Rows.Get(0).Property(Rows);\nВыбранныеПоля.Удалить(Rows);\nЭлементы.ВыбранныеПоля.Развернуть(Rows);\n' +
			'Object.Lines.Delete(Rows);\nObject.Lines[0].Property(Rows);\n' +
			'Элементы.ВыбранныеПоля.ТекущиеДанные.Свойство(Rows);\nObject.Missing.Delete(Rows);\nMixed.Delete(Rows);');
		const options = { attrs: [...attrs, { name: 'ВыбранныеПоля', type: { types: ['v8:ValueTable'] } }],
			items: [{ name: 'ВыбранныеПоля', type: 'Table' }] };
		const result = await inspect(input, [{}, baseFilter], options);
		const open: ExpectedCall[] = [
			['call:7:23', 'client', 'unknown', 'unknown', 'FormDataCollection', routeReason],
			['call:8:7', 'client', 'unknown', 'unknown', 'FormDataCollection', routeReason],
			['call:9:0', 'client', 'unknown', 'unknown', 'FormDataCollection', routeReason],
		];
		expectCalls(result, [
			['call:2:0', 'client', 'other', 'same-side', 'Number'],
			['call:2:12', 'client', 'other', 'same-side', 'FormDataCollection'],
			['call:3:0', 'client', 'other', 'same-side', 'FormDataCollection'],
			['call:4:9', 'client', 'other', 'same-side', 'FormDataCollection'],
			['call:5:7', 'client', 'other', 'same-side', 'FormDataCollection'],
			['call:6:16', 'client', 'other', 'same-side', 'FormDataCollection'], ...open,
		], open);
		expectArgument(input, result.records[4], 5, 20, 'Rows');
		const changed = moduleText('Элементы.ВыбранныеПоля.Развернуть(Rows);');
		const missing: ExpectedCall = ['call:2:9', 'client', 'unknown', 'unknown', 'FormDataCollection', routeReason];
		expectCalls(await inspect(changed, [{}, baseFilter], { ...options, items: [] }), [missing], [missing]);
	});

	test('#156: поставщик, статический псевдоним и применимость экспорта', async () => {
		const code = moduleText('Alias = Tools;\nAlias.Save(New SpreadsheetDocument);');
		const saved: ExpectedCall = ['call:3:0', 'client', 'commonModule', cross, 'SpreadsheetDocument'];
		const open: ExpectedCall = ['call:3:0', 'client', 'commonModule', 'unknown', 'SpreadsheetDocument', routeReason];
		const unknown: ExpectedCall = ['call:3:0', 'client', 'unknown', 'unknown', 'SpreadsheetDocument', routeReason];
		const server = providers('#If Server Then\n' + exportedSave + '\n#EndIf');
		const result = await inspect(code, [{}, baseFilter], { ...server, targetOwn: false, own: true });
		assert.equal(result.formRead, true);
		expectCalls(result, [saved], [saved]);
		expectArgument(code, result.records[0], 3, 11, 'New SpreadsheetDocument');
		expectCalls(await inspect(code, [{}, baseFilter], { ...server, targetOwn: false, own: false }), [unknown], [unknown]);
		const local = providers(exportedSave, undefined, true);
		expectCalls(await inspect(code, [{}, baseFilter], local), [['call:3:0', 'client', 'commonModule', 'same-side', 'SpreadsheetDocument']], []);
		const guarded = moduleText('#Если МобильныйКлиент Тогда\nTools.Save(New SpreadsheetDocument);\n#КонецЕсли');
		expectCalls(await inspect(guarded, [{}, baseFilter], local),
			[['call:3:0', 'unknown', 'commonModule', 'unknown', 'SpreadsheetDocument', routeReason]], []);
		for (const text of [undefined, '#If Server And Flag Then\n' + exportedSave + '\n#EndIf',
			exportedSave.replace('Save(A)', 'Save(A, B)'), exportedSave + '\nProcedure Broken()\nBad(;\nEndProcedure']) {
			expectCalls(await inspect(code, [{}, baseFilter], providers(text)), [open], [open]);
		}
		const throughFactory = moduleText('Alias = Factory.Make("Tools");\nAlias.Save(New SpreadsheetDocument);');
		const factory = 'Function Make(Name) Export\nReturn Eval(Name);\nEndFunction';
		const factoryCall: ExpectedCall = ['call:2:8', 'client', 'commonModule', 'same-side', 'String'];
		expectCalls(await inspect(throughFactory, [{}, baseFilter], providers(exportedSave, factory)), [factoryCall, saved], [saved]);
		for (const body of ['Return Other;', 'X = New Structure("A", Change(Name));\nReturn Eval(Name);']) {
			const fake = providers(exportedSave, factory.replace('Return Eval(Name);', body));
			expectCalls(await inspect(throughFactory, [{}, baseFilter], fake), [factoryCall, unknown], [unknown]);
		}
		const dynamic = throughFactory.replace('"Tools"', 'External').replace('Click()', 'Click(External)');
		expectCalls(await inspect(dynamic, [{}, baseFilter], providers(exportedSave, factory)),
			[['call:2:8', 'client', 'commonModule', 'same-side', undefined, typeReason], unknown], [unknown]);
		const defaultName = moduleText('Alias = Make();\nAlias.Save(New SpreadsheetDocument);') +
			'&AtClient\nFunction Make(Name = "Tools")\nReturn Eval(Name);\nEndFunction';
		expectCalls(await inspect(defaultName, [{}, baseFilter], server),
			[saved, ['call:10:7', 'client', 'other', 'same-side', undefined, typeReason]], [saved]);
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
			const readMethods = async (uri: string) => { loads++; assert.equal(uri,expected); return commonMethodSnapshot(analyze(exportedSave),check); };
			const one = await inspect(moduleText('Tools.Save(Rows);\nTools.Save(Rows);'),[baseFilter],{metadata,readMethods});
			assert.deepEqual(one.records.map(x=>[x.calleeKind,x.transfer,x.typesComplete]),Array(2).fill(['commonModule','client-to-server-no-context',true]));
			assert.deepEqual([props,loads],[1,1]);
			const shadow = await inspect(moduleText('Tools = Get();\nTools.Save(Rows);'),[baseFilter],{metadata,readMethods});
			assert.equal(shadow.records.at(-1)?.transfer,'unknown'); assert.deepEqual([props,loads],[1,1]);
			const gone = await inspect(moduleText('Tools.Save(Rows);'),[baseFilter],{metadata,readMethods:async()=>({complete:true, methods:new Map()})});
			assert.equal(gone.records[0].transfer,'unknown');
			for (const declaration of ['&AtClient\nProcedure Save(A) Export', 'Procedure Save(A)', '&Unknown\nProcedure Save(A) Export']) {
				const result = await inspect(moduleText('Tools.Save(Rows);'), [baseFilter], {
					metadata,
					readMethods: async () => commonMethodSnapshot(analyze(declaration + '\nEndProcedure'), check),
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
	for (const format of ['designer','edt'] as const) {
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

			const e = await environment();
			try {
				const targetUri = pathToFileURL(path.join(e.dir, format === 'edt' ? 'Form.form' : 'Form.xml')).href;
				const moduleUri = pathToFileURL(path.join(e.dir, 'Module.bsl')).href;
				const target = { ...e.target, format, uri: targetUri, sourceKind: 'form' as const,
					form: { own: true, descriptorUri: targetUri, moduleUri } };
				const input = moduleText('ThisForm.Rows.Delete(New SpreadsheetDocument);');
				const attributes: typeof attrs = model.attributes;
				const tree = attributes.find(a => a.name === 'Tree');
				assert.ok(tree);
				for (const changeOwner of [false, true]) {
					const form = createFormModel(changeOwner ? { ...model, attributes: attributes.map(
						a => a.name === 'Rows' ? { ...a, type: tree.type } : a) } : model, true);
					const sourceVersion = changeOwner ? '2' : '1';
					const data = { project: e.project, target, targetUri, sourceVersion, prefetched: {} };
					const ref = { id: 'test-a', kind: 'builtin' as const, definitionRevision: 1, settings: { ...effective, area: 'forms' as const } };
					let read = 0;
					const [pair] = await runTarget(data, [ref], () => rule(ref.id, { area: 'forms', sourceKinds: ['form'], check: async ctx => {
						const { parts } = await ctx.analyzeForm({ select: [{ section: 'callArguments', filter: baseFilter }] });
						assert.equal(parts.length, 1);
						const part = parts[0];
						assert.ok(part.section === 'callArguments');
						assert.deepEqual(Object.keys(part).sort(), ['coverage', 'records', 'section', 'status']);
						assert.equal(part.status, changeOwner ? 'partial' : 'ready');
						assert.deepEqual(part.records.map(r => [r.callKey, r.reason]), changeOwner ? [['call:2:9', routeReason]] : []);
						return [];
					} }), token, () => token, async (_id, request) => {
						if (request.kind === 'readRelated') { return { uri: moduleUri, version: '1', text: input }; }
						if (request.kind === 'resolveLocations') { return request.uris.map(u => [u, u] as [string, string]); }
						if (request.kind !== 'readFormParts') { return assert.fail('Неожиданный запрос ' + request.kind); }
						read++;
						const response = selectFormParts(form, normalizeFormSelection(request.selection, true), check);
						const part = response.parts[0];
						assert.ok(part.section === 'callArguments' && part.projection);
						assert.deepEqual(part.projection.attributes.map(a => a.name), ['Rows']);
						return response;
					});
					assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
					assert.equal(read, 1);
				}
			} finally { await e.cleanup(); }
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
			'Неизвестно(Rows);\nМодуль = Tools;\nМодуль.Save(Параметр);\nКонецПроцедуры\n' +
			'&НаСервереБезКонтекста\nФункция Сохранить(А, Б = 0, В = 0)\nКонецФункции';
		const nested = await inspect(code, [baseFilter, {}], providers(exportedSave));
		const key = 'call:2:7';
		const selected: ExpectedCall[] = [
			[key, 'client', 'formMethod', cross, undefined, typeReason],
			[key, 'client', 'formMethod', cross, 'FormDataCollection', undefined, 1],
			[key, 'client', 'formMethod', cross, 'FormDataTree', undefined, 2],
			['call:3:0', 'client', 'unknown', 'unknown', 'FormDataCollection', routeReason],
			['call:5:0', 'client', 'commonModule', cross, undefined, typeReason],
		];
		expectCalls(nested, selected, [['call:2:0', 'client', 'other', 'same-side', undefined, typeReason], ...selected]);
		expectArgument(code, nested.records[4], 5, 12, 'Параметр');
		const actual = await script.check({ checkCancellation: check, analyzeForm: async () => ({ parts: [nested.parts[0]] }) });
		assert.equal(actual.issues.length, 1);
		const [issue] = actual.issues;
		assert.equal(issue.anchor, key);
		assert.deepEqual(issue.location, { uri, range: { start: { line: 2, character: 27 }, end: { line: 2, character: 31 } } });
		const { start, end } = issue.location.range;
		assert.equal(code.split('\n')[start.line].slice(start.character, end.character), 'Rows');
		assert.deepEqual(issue.propertyFindings, [{ propertyKey: key, message: issue.message }]);
		assert.deepEqual(actual.checkedPropertyKeys, [key]);
		assert.deepEqual(actual.unverifiedPropertyKeys, ['call:3:0', 'call:5:0']);
		assert.deepEqual(actual.unchecked, [
			{ code: 'form-call-unknown', reason: routeReason, propertyKeys: ['call:3:0'] },
			{ code: 'form-call-unknown', reason: typeReason, propertyKeys: ['call:5:0'] },
		]);
	});
});
