import * as assert from 'node:assert/strict';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { assignmentFacts, collectVariableNameFacts } from '../../features/codeStyle/analysis/bsl/assignmentFacts';
import type { BslVariableNamesSelection } from '../../features/codeStyle/contracts/bslNames';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';

const uri = 'file:///cf/CommonModules/Example/Ext/Module.bsl';
const rule = require(fixturePath('..','..','..','user-rules','variable-parameter-naming.js')) as RuleDefinition;
const defaults = Object.fromEntries(Object.entries(rule.options ?? {}).map(([key, option]) => [key, option.default]));
const off = { checkInitialCapital:false, checkLeadingUnderscore:false, checkMinimumLength:false, checkRhsNameContract:false };
async function run(lines: readonly string[], options: Record<string, string | boolean | number> = {}, kind = 'common', analysis?: ReturnType<typeof analyzeBsl>) {
	const requests: BslVariableNamesSelection[] = [];
	const result = await rule.check({
		target:{uri}, settings:{options:{...defaults,...options}}, moduleInfo:() => ({kind}), checkCancellation:()=>{},
		analyzeBslNames: async (selection:BslVariableNamesSelection) => {
			requests.push(selection);
			return {...collectVariableNameFacts(analysis ?? analyzeBsl({uri, version:'1', text:lines.join('\n')},
				{isCancellationRequested:false}), selection, ()=>{}), section:'variables'};
		},
		analyzeWords: () => { throw Error('Морфология этому правилу не нужна'); },
	} as unknown as Parameters<RuleDefinition['check']>[0]);
	assert.ok(Array.isArray(result), JSON.stringify(result));
	return { issues:result, requests };
}
suite('Task104: пользовательские имена переменных и параметров', () => {
	test('B1: явные и неявные имена, shortIterator, независимые опции и диапазоны', async () => {
		const lines = ['Перем суммаДокумента, _Контрагент, ТЗ;',
			'Процедура P(Знач су, _х, Контрагент = Неопределено)',
			'Перем i;',
			'Для i = 1 По 2 Цикл', 'КонецЦикла;',
			'Для Каждого эл Из Список Цикл', 'КонецЦикла;',
			'Для Каждого _i Из Список Цикл', 'КонецЦикла;',
			'Для Каждого контрагентПокупателя Из Список Цикл', 'КонецЦикла;',
			'итог = 1;', 'итог = 2;', 'КонецПроцедуры'];
		const { issues } = await run(lines);
		assert.deepEqual(issues.map(({ location: { range } }) => [range.start.line, range.start.character, range.end.character]),
			[[0,6,20],[0,22,33],[0,35,37],[1,17,19],[1,21,23],[7,12,14],[9,12,32],[11,0,4]]);
		assert.match(issues[3].message, /заглавной.*короче/);
		assert.match(issues[4].message, /подчёркивания.*короче/);
		assert.ok(!issues[5].message.includes('короче'));
		assert.deepEqual((await run(lines,off)).requests, []);
		const capital = await run(lines,{...off,checkInitialCapital:true});
		assert.equal(capital.issues.length,4);
		const underscore = await run(lines,{...off,checkLeadingUnderscore:true});
		assert.equal(underscore.issues.length,3);
		const intercepted = ['&Before("Method")', 'Procedure P(_п)', 'Var _л;', 'EndProcedure'];
		const onlyUnderscore = {...off,checkLeadingUnderscore:true};
		const locationOf = (line: number, start: number) => ({ uri, range: { start: { line, character: start }, end: { line, character: start + 2 } } });
		assert.deepEqual((await run(intercepted, onlyUnderscore)).issues.map(issue => issue.location), [locationOf(2, 4)]);
		assert.deepEqual((await run(intercepted.slice(1), onlyUnderscore)).issues.map(issue => issue.location), [locationOf(0, 12), locationOf(1, 4)]);
		const length = await run(lines,{...off,checkMinimumLength:true,minNameLength:2});
		assert.equal(length.issues.length,0);
	});
	test('B2/B3: RHS формы, не типы, агрегирование и последующие строки', async () => {
		const lines = ['Процедура P()',
			'массивДокументов = Новый Структура;',
			'МассивДокументов = Новый ФиксированныйМассив(Исходный);',
			'МассивДокументов = Новый ТаблицаЗначений;',
			'ДокументОбъект = Документ.Ссылка;',
			'ДокументСсылка = Документы.Счета.СоздатьДокумент();',
			'ДокументСсылка = Документ.ПолучитьОбъект().Ссылка;',
			'ДокументОбъект = X + Y.Ссылка;',
			'ДокументОбъект = X.Ссылка[0];',
			'МассивДокументСсылка = Новый Структура;',
			'МассивныйДокумент = Новый Структура;',
			'ДокументОбъект = Справочники.Товары.НайтиПоКоду(Код);',
			'КонецПроцедуры'];
		const { issues } = await run(lines);
		assert.deepEqual(issues.map(issue => issue.location.range.start.line), [1,3,4,5,11]);
		assert.match(issues[0].message, /заглавной.*правую|заглавной.*правая/);
		assert.ok(issues.every(issue => issue.message.includes('Проверьте название или выражение.')));
		const rhs = await run(lines,{...off,checkRhsNameContract:true});
		assert.equal(rhs.issues.length,5);
		assert.deepEqual(rhs.requests,[{section:'variables',names:false,rhs:true}]);
		const form = await run(lines,{},'form');
		assert.deepEqual(form.issues,[]);
	});
	test('B2: legacy form side mask unchanged but new lexical facts see ThinClient assignments', async () => {
		const lines = ['Процедура P()', 'Перем МассивТоваров;',
			'#Если ТонкийКлиент Тогда', 'МассивТоваров = Новый Структура;', '#КонецЕсли',
			'ПараметрыВыбора = Новый Массив;', 'КонецПроцедуры'];
		const analysis = analyzeBsl({uri, version:'1', text:lines.join('\n')}, {isCancellationRequested:false});
		const old = structuredClone(assignmentFacts(analysis));
		assert.equal(old.complete,true);
		assert.deepEqual(old.assignments.map(f => [f.name,f.context,f.explicitBinding,f.rhsType,f.rhsCertain]),
			[['ПараметрыВыбора','server','none','Array',true]]);
		assert.deepEqual((await run(lines,{...off,checkRhsNameContract:true},'common',analysis)).issues.map(x=>x.location.range.start.line), [3]);
		assert.deepEqual(structuredClone(assignmentFacts(analysis)),old);
	});
	test('B1: proven loop headers remain candidates in forms and object modules, bare targets do not', async () => {
		const lines = ['Процедура P()', 'Для Каждого _контрагент Из Контрагенты Цикл',
			'КонецЦикла;', 'Для i = 1 По 2 Цикл', 'КонецЦикла;', 'параметры = Новый Структура;', 'КонецПроцедуры'];
		for (const kind of ['form','other']) {
			const {issues} = await run(lines,{},kind);
			assert.deepEqual(issues.map(x=>x.location.range.start.line),[1]);
			assert.match(issues[0].message,/подчёркивания/);
		}
	});

});
