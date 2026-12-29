import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { collectMethodFacts } from '../../features/codeStyle/analysis/bsl/methodDeclarations';
import { firstIdentifierWord, identifierWords } from '../../features/codeStyle/analysis/bsl/identifierWords';

const analyze = (text: string) => analyzeBsl({ uri: 'file:///Module.bsl', version: '1', text }, { isCancellationRequested: false });

function methods(text: string) {
	const result = collectMethodFacts(analyze(text), () => {});
	assert.equal(result.status, 'ready');
	return [...result.byBody.values()];
}

suite('Task 104: нейтральные факты объявления методов', () => {
	test('Русские и английские области, вложенные области', () => {
		const text = [
			'#Область СлужебныеПроцедурыИФункции // helper',
			'Процедура ЗагрузкаОстатков()', 'КонецПроцедуры',
			'#Region Details',
			'Procedure ЗаполнениеДокумента()', 'EndProcedure',
			'#Region Interface', 'Procedure ПрограммныйМетод()', 'EndProcedure', '#EndRegion',
			'Procedure Экспортная() Export', 'EndProcedure', '#EndRegion',
			'#КонецОбласти // helper',
			'#Region InternalProceduresAndFunctions', 'Function Проверка()', 'EndFunction', '#EndRegion',
			'#Область Internal', 'Процедура Служебная()', 'КонецПроцедуры', '#КонецОбласти',
			'Procedure ВнеОбласти()', 'EndProcedure',
		].join('\n');
		assert.deepEqual(methods(text).map(f => f.region), [
			'private', 'private', 'public', 'private', 'private', 'internal', 'other',
		]);
	});
	test('Условие, аннотация, локальный литерал; внутренние области не изменяют классификацию следующего метода', () => {
		const text = [
			'#Region Private', '#If Client Then',
			'&Before("P")', '// комментарий', 'Async Procedure Первая()', 'EndProcedure', '#EndIf',
			'Procedure Вторая()', '#Region Public',
			'#If Client Then', 'X = "тРеТьЯ";', '#EndIf', 'EndProcedure',
			'Procedure Третья()', 'X = "Четвертая " + "Пятая";', 'EndProcedure',
			'Procedure Четвертая()', 'EndProcedure',
			'Procedure Пятая()', 'X = "вТоРаЯ";', 'EndProcedure', '#EndRegion',
		].join('\n');
		assert.deepEqual(methods(text).map(f => [f.region, f.conditional, f.hasAnnotations, f.hasLocalNameLiteral]), [
			['private', true, true, false],
			['private', false, false, true],
			['private', false, false, true],
			['private', false, false, false],
			['private', false, false, true],
		]);
	});
	test('Поврежденные и условные верхнеуровневые области дают skipped', () => {
		for (const text of [
			'#Region Private',
			'#EndRegion',
			'#Region Private лишнее\n#EndRegion',
			'#Region Private\n#EndRegion лишнее',
			'#If Client Then\n#Region Private\n#EndRegion\n#EndIf',
			'#Region Private\nProcedure Загрузка()',
		]) {
			assert.equal(collectMethodFacts(analyze(text), () => {}).status, 'skipped', text);
		}
	});
	test('Отмена обрывает линейный обход', () => {
		const model = analyze('#Region Private\nProcedure Загрузка()\nEndProcedure\n#EndRegion');
		let calls = 0;
		assert.throws(() => collectMethodFacts(model, () => {
			if (++calls === 4) { throw Error('Отмена'); }
		}), /Отмена/u);
	});
	test('Разбиение имеет только лексические границы; исходный регистр сохранен', () => {
		for (const [name, expected] of [
			['ЗагрузкаОстатков', 'Загрузка'], ['ПересчётЦен', 'Пересчёт'],
			['ВыгрузитьXMLФайл', 'Выгрузить'], ['Остатки', 'Остатки'], ['Пересчет2Цен', 'Пересчет'],
			['ЗагрузкaОстатков', null], ['cЗагрузка', null], ['загрузкаОстатков', null],
			['XMLФайл', null], ['Загрузка_Файла', null], ['Подключаемый_Загрузка', null], ['Я', null],
		]) { assert.equal(firstIdentifierWord(name!), expected, name!); }
		assert.deepEqual(identifierWords('МассивДокументСсылка'), ['Массив', 'Документ', 'Ссылка']);
		assert.deepEqual(identifierWords('ФиксированныйМассив'), ['Фиксированный', 'Массив']);
		assert.deepEqual(identifierWords('XMLDocumentRef'), ['XML', 'Document', 'Ref']);
		assert.deepEqual(identifierWords('Map42_Records'), ['Map', 'Records']);
		assert.deepEqual(identifierWords('массивдокументов'), ['массивдокументов']);
		assert.equal(identifierWords('__'), null);
	});
});
