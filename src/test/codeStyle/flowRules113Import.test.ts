import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { refreshProjects } from '../../shared/workspaceProjects';
import * as contracts from '../../features/codeStyle/contracts/rule';
import * as diagnostics from '../../features/codeStyle/contracts/diagnostics';
import * as targets from '../../features/codeStyle/contracts/targets';
import * as versions from '../../features/codeStyle/core/ruleCatalog/ruleVersions';
import type * as validation from '../../features/codeStyle/core/ruleCatalog/validateRule';
import { projectKeyOf } from '../../features/codeStyle/core/identity';
import { builtinRules } from '../../features/codeStyle/rules/registerRules';
import { CodeStyleService } from '../../features/codeStyle/service';
import { UserRuleLoader } from '../../features/codeStyle/userRules/userRuleLoader';
import { UserRuleStorage } from '../../features/codeStyle/userRules/userRuleStorage';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { cleanupTestWorkspace, createTestWorkspace } from '../fixtures/helpers/testWorkspace';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { saveAndObserveBsl } from './bslBatchOperations';
import { loadSubject } from './loadSubject';
import { metadataRuntime, metadataWriter } from './roleRightsFormats';

const a = 'bsp-repeated-attribute-reads', b = 'object-mutation-after-write', c = 'tail-if-early-return';
const ids = [a, b, c];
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
	'Процедура Пять(Нужно)', 'Если Нужно Тогда', 'А(); Б(); В(); Г(); Д();', 'КонецЕсли;', 'КонецПроцедуры'];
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
interface Item {ruleId:string; file:string; sourceKind:string; anchor:string; message:string;
	range:{start:{line:number;column:number};end:{line:number;column:number}}}
export async function verifyFlowImports(moveFolder: (i:number, remove:number,...add:{uri:vscode.Uri}[])=>Promise<void>,format: Format) {
	const jar = process.env.MD_SPARROW_JAR, f = await fixture(format,!!jar);
	const root = await createTestWorkspace({template:'empty-project',customFiles:f.files});
	const storage = await createTestWorkspace({template:'empty-project'}), globalStorageUri = vscode.Uri.file(storage);
	const context = {...createMockExtensionContext(root,fixturePath('../../..')),globalStorageUri,globalStoragePath:storage};
	const cfg = vscode.workspace.getConfiguration('1c-platform-tools'), auto = 'codeStyle.scanOnSave', rules = 'codeStyle.projectRules';
	const prevAuto = cfg.inspect(auto)?.globalValue, prevRules = cfg.inspect(rules)?.globalValue;
	const index = vscode.workspace.workspaceFolders!.length, runtime = jar ? metadataRuntime(root,jar) : undefined;
	const pool = new WorkerPool(fixturePath('../../../out/codeStyle/worker.js'),1,undefined,fixturePath('../../../out/codeStyle/dispatcher.js'));
	let installed = false, loader:UserRuleLoader|undefined, service:CodeStyleService|undefined;
	try {
		await cfg.update(auto,false,vscode.ConfigurationTarget.Global);
		await cfg.update(rules,{[projectKeyOf(root)]:Object.fromEntries(builtinRules.map(r => [r.id,{enabled:false}]))},vscode.ConfigurationTarget.Global);
		await moveFolder(index,0,{uri:vscode.Uri.file(root)}); installed = true; await refreshProjects();
		const current = service = new CodeStyleService(context,pool,false);
		await current['events']['projects'].ready;
		current['events'].knownProject(projectKeyOf(root))!.watchers?.dispose();
		loader = new UserRuleLoader(new UserRuleStorage(globalStorageUri),current);
		assert.deepEqual(await loader.restore(),{loaded:0,errors:[]});
		const old = await loadSubject<typeof validation>('core/ruleCatalog/validateRule.ts',{
			'../../contracts/diagnostics':diagnostics,'../../contracts/targets':targets,'./ruleVersions':versions,
			'../../contracts/rule':{...contracts,RULE_CONTEXT_METHODS:contracts.RULE_CONTEXT_METHODS.filter(k => String(k)!=='analyzeBslFlow')},
		});
		for (const id of ids) {
			const uri = vscode.Uri.file(fixturePath('../../../user-rules',id+'.js'));
			assert.equal(current.userRuleImportTarget(id),undefined);
			assert.throws(() => old.validateRule(require(uri.fsPath)),/requires.*analyzeBslFlow/u);
			assert.equal((await loader.importScript(uri)).status,'added');
		}
		assert.deepEqual(current.listRules().filter(r => ids.includes(r.id)).map(r => r.origin),['user','user','user']);
		await pool.start(); await pool.storeClient!.ready();
		assert.ok(pool.storeClient!.worker && pool.dispatcher && pool.data && pool['slots'][0].instance!.worker.threadId > 0);
		const scan = async () => {
			const result = await current.scanProject(root);
			assert.equal(result.status,'completed',JSON.stringify({errors: result.errors, incomplete: result.pairs.filter(p => p.status !== 'completed')}));
			const page = await current.dispatch('listIssues',{action:'listIssues',detail:'full',filters:{ruleIds:ids}},root,'codeStyle_getIssues');
			assert.equal(page.success,true,JSON.stringify(page.error));
			const data = page.data as unknown as {status:string;items:Item[];rules:Record<string,{severity:string}>;hasMore:boolean};
			assert.equal(data.status,'ready'); assert.equal(data.hasMore,false);
			return data.items.map(i => {
				const [file,lines,kind,anchor,severity] = i.ruleId===a ? [f.formFile,callers,'form','bspRepeated:','warning'] as const :
					i.ruleId===b ? [f.objectFile,onWrite,'bsl','mutationAfterWrite:','error'] as const :
					[f.tailFile,tails,'bsl','tailIf:','warning'] as const;
				assert.equal(i.file.split(path.sep).join('/').toLowerCase(),file.toLowerCase());
				assert.equal(i.sourceKind,kind); assert.equal(data.rules[i.ruleId].severity,severity);
				assert.ok(i.anchor.startsWith(anchor),i.anchor);
				assert.equal(i.range.start.line,i.range.end.line);
				const name=lines[i.range.start.line-1].slice(i.range.start.column-1,i.range.end.column-1);
				if(i.ruleId===a){ assert.match(i.message,/Код/u); assert.match(i.message,/Наименование/u); assert.ok(i.message.includes(batch)); }
				if(i.ruleId===c){ assert.match(i.message,/6/u); assert.match(i.message,/результат/iu); }
				return i.ruleId+':'+name;
			}).sort();
		};
		const bs = jar ? ['СохраняемоеПоле','СохраняемоеПоле','Очистить','ИтогСтроки'].map(name=>b+':'+name) : [];
		const as = jar ? [a+':'+single] : [];
		assert.deepEqual(await scan(),[...as,...bs,c+':Если'].sort());
		await current.updateRuleSettings(root,[{ruleId:c,patch:{options:{minimumOperators:7}}}]);
		assert.deepEqual(await scan(),[...as,...bs].sort());
		if (jar) {
			// Change only the provider. The consumer's old warning must not survive (and B is independent).
			await saveAndObserveBsl(current,vscode.Uri.file(path.join(root,f.providerFile)),
				'\uFEFF'+provider.join('\n').replace(batch,'ДругаяФункция'));
			assert.deepEqual(await scan(),bs.sort());
			await current.updateRuleSelection(root,[{ruleIds:[b],enabled:false}]);
			assert.deepEqual(await scan(),[]);
		}
		await current.updateRuleSettings(root,[{ruleId:c,patch:{options:{minimumOperators:6}}}]);
		await saveAndObserveBsl(current,vscode.Uri.file(path.join(root,f.tailFile)),
			'\uFEFF'+tails.join('\n').replace('СделатьД();',''));
		assert.deepEqual(await scan(),[]);
	} finally {
		loader?.dispose(); if(service){await service.dispose();}else{await pool.dispose();}
		if(installed){await moveFolder(index,1); await refreshProjects();} runtime?.mock.restore();
		await cfg.update(rules,prevRules,vscode.ConfigurationTarget.Global); await cfg.update(auto,prevAuto,vscode.ConfigurationTarget.Global);
		await cleanupTestWorkspace(storage); await cleanupTestWorkspace(root);
	}
}
