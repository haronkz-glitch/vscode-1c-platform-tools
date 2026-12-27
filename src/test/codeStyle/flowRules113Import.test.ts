import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { canonicalFileUri, projectKeyOf } from '../../features/codeStyle/core/identity';
import { movedTail, originalTail } from './commonBranchTailFixture';
import { verifyMissingCapability, withWorkspaceImport, type MoveFolder } from './workspaceImportFixture';
import { saveAndObserveBsl } from './bslBatchOperations';
import { metadataRuntime, metadataWriter } from './roleRightsFormats';

const a = 'bsp-repeated-attribute-reads', b = 'object-mutation-after-write', c = 'tail-if-early-return';
const d = 'common-branch-tail', ids = [a, b, c, d];
const callers = [
	'&НаСервере', 'Процедура ПроверитьСтрану()', 'Перем Страна, КодСтраны, ИмяСтраны;',
	'Страна = Справочники.Страны.НайтиПоКоду("398");',
	'КодСтраны = ОбщегоНазначения.ЗначениеРеквизитаОбъекта(Страна, "Код");',
	'ИмяСтраны = ОбщегоНазначения.ЗначениеРеквизитаОбъекта(Страна, "Наименование", Ложь, Неопределено);',
	'КонецПроцедуры',
	'&НаСервере', 'Процедура ПриЗаписи(Отказ)', 'СохраняемоеПоле = "форма";', 'КонецПроцедуры',
];
const onWrite = ['Процедура ПриЗаписи(Отказ)', 'СохраняемоеПоле = "новое";',
	'Для Каждого СтрокаЗаказа Из СтрокиЗаказа Цикл',
	'СтрокаЗаказа.ИтогСтроки = 0;', 'КонецЦикла;',
	// СохраняемоеПоле is a real string attribute, not a row local. Report the direct write only.
	'Если СтрокиЗаказа.Количество() > 0 Тогда', 'СохраняемоеПоле = СтрокиЗаказа[0];',
	'СохраняемоеПоле.ИтогСтроки = 42;', 'КонецЕсли;', 'ЭтотОбъект.СтрокиЗаказа.Очистить();',
	'ГруппаОбъект = ДополнительныеСвойства.ГруппаПолучателя.ПолучитьОбъект();',
	'ГруппаОбъект.СтрокиЗаказа.Очистить();', 'ГруппаОбъект.Записать();',
	'Движения.Продажи.Очистить();', 'ДополнительныеСвойства.Вставить("Временное", Истина);',
	'Отказ = Истина;', 'КонецПроцедуры'];
// Keep unrelated B/C sites in distinct methods: five statements must not count as six.
const tails = ['Функция Итог(Нужно)', 'Перем Результат;', 'Результат = 0;', 'Если Нужно Тогда',
	'Результат = 1; СделатьА(); СделатьБ(); СделатьВ(); СделатьГ(); СделатьД();',
	'КонецЕсли;', 'Возврат Результат;', 'КонецФункции',
	'Процедура Пять(Нужно)', 'Если Нужно Тогда', 'А(); Б(); В(); Г(); Д();', 'КонецЕсли;', 'КонецПроцедуры',
	...originalTail.split('\n')];
const single = 'ЗначениеРеквизитаОбъекта', batch = 'ЗначенияРеквизитовОбъекта';
const provider = ['#Если НЕ МобильныйАвтономныйСервер Тогда',
	'Функция '+batch+'(Ссылка, Знач Реквизиты, ВыбратьРазрешенные = Ложь, Знач КодЯзыка = Неопределено) Экспорт',
	'КонецФункции', 'Функция '+single+'(Ссылка, ИмяРеквизита, ВыбратьРазрешенные = Ложь, Знач КодЯзыка = Неопределено) Экспорт',
	'КонецФункции', '#КонецЕсли'];
const uuid = (n: number) => '00000000-0000-4000-8000-'+String(n).padStart(12,'0');
type Format = 'designer' | 'edt';
async function fixture(format: Format, full: boolean) {
	const files: Record<string,string> = {}, designer = format === 'designer';
	const object = metadataWriter(async (name, data='') => { files[name]=data; return name; }, format);
	const prop = (name: string, value: string) => {
		const key = designer ? name : name[0].toLowerCase()+name.slice(1);
		return '<'+key+'>'+value+'</'+key+'>';
	};
	const field = (name: string, n: number) => designer ?
		'<Attribute uuid="'+uuid(n)+'"><Properties><Name>'+name+'</Name><Type><v8:Type>xs:string</v8:Type></Type></Properties></Attribute>' :
		'<attributes uuid="'+uuid(n)+'"><name>'+name+'</name><type><types>String</types></type></attributes>';
	const children = full ? [['Catalog','Страны'], ['Catalog','Группы'], ['Document','Заказ'],
		['CommonModule','ОбщегоНазначения'], ['CommonForm','Проверка']] : [];
	await object('Configuration','Configuration',1,children.map(([kind,name]) => {
		const tag = kind[0].toLowerCase()+kind.slice(1)+'s';
		return designer ? '<'+kind+'>'+name+'</'+kind+'>' : '<'+tag+'>'+kind+'.'+name+'</'+tag+'>';
	}).join(''));
	const base = designer ? '' : 'src/';
	const formFile = base+'CommonForms/Проверка/'+(designer ? 'Ext/Form/' : '')+'Module.bsl';
	const providerFile = base+'CommonModules/ОбщегоНазначения/'+(designer ? 'Ext/' : '')+'Module.bsl';
	const objectFile = base+'Documents/Заказ/'+(designer ? 'Ext/' : '')+'ObjectModule.bsl';
	const tailFile = base+'tail-flow-113.bsl';
	files[tailFile] = '\uFEFF'+tails.join('\n');
	if (full) {
		await object('Catalog','Страны',2);
		const table = (n: number) => designer ? '<TabularSection uuid="'+uuid(n)+'"><Properties><Name>СтрокиЗаказа</Name></Properties><ChildObjects>'+
			field('ИтогСтроки',n+1)+'</ChildObjects></TabularSection>' :
			'<tabularSections uuid="'+uuid(n)+'"><name>СтрокиЗаказа</name>'+field('ИтогСтроки',n+1)+'</tabularSections>';
		await object('Document','Заказ',4,field('СохраняемоеПоле',10)+table(11));
		await object('Catalog','Группы',3,table(13));
		await object('CommonModule','ОбщегоНазначения',5,'',
			['Global','Server','ServerCall','ClientManagedApplication','ClientOrdinaryApplication','ExternalConnection']
				.map((name,i) => prop(name,String([1,4,5].includes(i)))).join(''));
		await object('CommonForm','Проверка',6,'',prop('FormType','Managed'));
		files[designer ? 'CommonForms/Проверка/Ext/Form.xml' : 'src/CommonForms/Проверка/Form.form'] = designer ?
			'<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.21"><Attributes/></Form>' :
			'<form:Form xmlns:form="http://g5.1c.ru/v8/dt/form"/>';
		for (const [file, lines] of [[objectFile,onWrite],[providerFile,provider],[formFile,callers]] as const) {
			files[file] = '\uFEFF'+lines.join('\n');
		}
	}
	return {files,formFile,objectFile,providerFile,tailFile};
}
export async function verifyFlowImports(moveFolder: MoveFolder,format: Format) {
	const jar = process.env.MD_SPARROW_JAR, f = await fixture(format,!!jar);
	await withWorkspaceImport({files: f.files, moveFolder}, async ({root, current, pool, importScripts, start, scan}) => {
		if (format === 'designer') {
			await verifyMissingCapability('bsl.calls', [a]);
			await verifyMissingCapability('bsl.flow', [b, c, d]);
		}
		await importScripts(ids);
		await start(); assert.ok(pool.data);
		const rows = async () => {
			const data = await scan(ids);
			return data.items.map(i => {
				const [file,lines,kind,anchor,severity] = i.ruleId===a ? [f.formFile,callers,'form','bspRepeated:','warning'] as const :
					i.ruleId===b ? [f.objectFile,onWrite,'bsl','mutationAfterWrite:','error'] as const :
					i.ruleId===d ? [f.tailFile,tails,'bsl','commonBranchTail:','warning'] as const :
					[f.tailFile,tails,'bsl','tailIf:','warning'] as const;
				assert.equal(i.file.split(path.sep).join('/').toLowerCase(),file.toLowerCase());
				assert.equal(i.sourceKind,kind); assert.equal(data.rules[i.ruleId].severity,severity);
				assert.ok(i.anchor.startsWith(anchor),i.anchor);
				if (i.ruleId === d) {
					const {start,end} = i.range;
					assert.deepEqual(i.range, {start:{line:17,column:5},end:{line:18,column:21}});
					return d + ':' + lines[start.line-1].slice(start.column-1) + '\n' + lines[end.line-1].slice(0,end.column-1);
				}
				assert.equal(i.range.start.line,i.range.end.line);
				const name=lines[i.range.start.line-1].slice(i.range.start.column-1,i.range.end.column-1);
				if(i.ruleId===a){ assert.match(i.message,/Код/u); assert.match(i.message,/Наименование/u); assert.ok(i.message.includes(batch)); }
				if(i.ruleId===c){ assert.match(i.message,/результат/iu); }
				return i.ruleId+':'+name;
			}).sort();
		};
		const bs = jar ? ['СохраняемоеПоле','СохраняемоеПоле','Очистить','ИтогСтроки'].map(name=>b+':'+name) : [];
		const as = jar ? [a+':'+single] : [];
		const common = d + ':ОбновитьИтоги();\n    ЗаписатьЖурнал()';
		assert.deepEqual(await rows(),[...as,...bs,c+':Если',common].sort());
		await current.updateRuleSettings(root,[{ruleId:c,patch:{options:{minimumOperators:7}}}]);
		assert.deepEqual(await rows(),[...as,...bs,common].sort());
		if (jar) {
			// Change only the provider. The consumer's old warning must not survive (and B is independent).
			await saveAndObserveBsl(current,vscode.Uri.file(path.join(root,f.providerFile)),
				'\uFEFF'+provider.join('\n').replace(batch,'ДругаяФункция'));
			assert.deepEqual(await rows(),[...bs,common].sort());
			await current.updateRuleSelection(root,[{ruleIds:[b],enabled:false}]);
			assert.deepEqual(await rows(),[common]);
		}
		await current.updateRuleSettings(root,[{ruleId:c,patch:{options:{minimumOperators:6}}}]);
		const file = vscode.Uri.file(path.join(root,f.tailFile));
		const shortened = '\uFEFF'+tails.join('\n').replace('СделатьД();','');
		await saveAndObserveBsl(current,file,shortened);
		assert.deepEqual(await rows(),[common]);
		await saveAndObserveBsl(current,file,shortened.replace(originalTail,movedTail));
		const scanFile = await current.scanFiles(root,[file.toString()],[d]);
		assert.deepEqual(scanFile.errors, []);
		assert.deepEqual(scanFile.pairs.map(p => [p.ruleId,p.status,p.issues,p.unchecked,p.error]),
			[[d,'completed',0,undefined,undefined]]);
		const key = scanFile.pairs[0].targetKey;
		assert.deepEqual(scanFile.actualTargets, [key]);
		const stored = await current.getIssues({ruleId:d,projectKey:projectKeyOf(root),status:'all'});
		const uri = canonicalFileUri(file.toString());
		assert.deepEqual(stored.issues.filter(i => canonicalFileUri(i.location.uri) === uri), []);
		assert.deepEqual(stored.pairStates.filter(p => canonicalFileUri(p.uri) === uri)
			.map(p => [p.targetKey,p.status,p.stale]), [[key,'completed',false]]);
	}, {prepare: root => { if (jar) { const runtime = metadataRuntime(root, jar); return () => runtime.mock.restore(); } }});
}
