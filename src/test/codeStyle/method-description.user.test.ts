import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { layoutFixture } from './layoutFixture';
import type { RuleCheckResult, RuleIssue } from '../../features/codeStyle/contracts/diagnostics';
import type { RuleContext, RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { exportedRule } from '../../features/codeStyle/userRules/ruleModule';
import { ruleCancellation } from './ruleCancellation';

const uri = 'file:///workspace/Module.bsl';
const scope = { publicInterface: false, internalInterface: false, privateMethods: false, exportedMethods: false };
const content = { purpose: false, minimumPurposeLength: false, parameters: false, returnValue: false, aggregateFields: false, formatting: false };
type Options = Partial<Record<keyof typeof scope | keyof typeof content, boolean> & { maxShortProcedureLines: number }>;
type Context = Pick<RuleContext, 'checkCancellation'> & {
	analyzeBslLayout: ReturnType<typeof layoutFixture>;
	target: Pick<RuleContext['target'], 'uri'>;
	settings: Pick<RuleContext['settings'], 'options'>;
	cancellation: Pick<RuleContext['cancellation'], 'isCancellationRequested'>;
};

const rule = createRequire(__filename)(path.resolve(__dirname, '../../..', 'user-rules', 'method-description.js')) as
	Omit<RuleDefinition, 'check'> & { check(context: Context): Promise<RuleCheckResult> };
const defaults = Object.fromEntries(Object.entries(rule.options ?? {}).map(([id, option]) => [id, option.default]));

function contextFor(text: string, options: Options = {}): Context {
	const snapshot = { kind: 'bsl', uri, version: '1', text } as const;
	const cancellation = { isCancellationRequested: false };
	return {
		target: { uri }, settings: { options: { ...defaults, ...options } }, ...ruleCancellation(cancellation),
		analyzeBslLayout: layoutFixture(snapshot, 'methods'),
	};
}

async function issuesFor(text: string, options?: Options): Promise<RuleIssue[]> {
	const result = await rule.check(contextFor(text, options));
	assert.ok(Array.isArray(result), JSON.stringify(result));
	return result;
}

function assertMissing(text: string, issues: RuleIssue[], names: readonly string[]) {
	const lines = text.split('\n');
	assert.equal(issues.length, names.length, JSON.stringify(issues));
	for (const name of names) {
		const line = lines.findIndex(value => value.includes(`${name}(`));
		assert.ok(line >= 0, name);
		const character = lines[line].indexOf(name);
		const found = issues.find(issue => issue.location.range.start.line === line);
		assert.ok(found, `Нет замечания для ${name}: ${JSON.stringify(issues)}`);
		assert.match(found.message, /комментари|описани\S*\s+(?:метод|процедур|функци)/iu);
		assert.deepEqual(found.location, { uri, range: { start: { line, character }, end: { line, character: character + name.length } } });
	}
}

function assertMessages(issues: RuleIssue[], expected: readonly RegExp[]) {
	const messages = issues.map(issue => issue.message);
	assert.equal(messages.length, expected.length, JSON.stringify(issues));
	for (const pattern of expected) {
		const index = messages.findIndex(message => pattern.test(message));
		assert.ok(index >= 0, `Нет замечания ${pattern}: ${JSON.stringify(issues)}`);
		messages.splice(index, 1);
	}
}

suite('Пользовательское правило «Описание процедур и функций»', () => {
	test('API 3 сохраняет настройки и ссылки на стандарты', () => {
		const validated = exportedRule(rule);
		assert.equal(validated.execution, 'worker');
		assert.equal(validated.rule, rule);
		assert.equal(rule.apiVersion, 3);
		assert.equal(rule.version, '1.2.0');
		assert.equal(rule.options?.aggregateFields.title, 'Описание свойств структур и колонок таблиц значений');
		assert.equal(rule.minPlatformToolsVersion, '0.9.40-rev23');
		assert.deepEqual(rule.requires, ['analyzeBslLayout', 'checkCancellation']);
		assert.deepEqual([rule.id, rule.area, rule.category, rule.sourceKinds, rule.defaultEnabled, rule.defaultSeverity],
			['method-description', 'bsl', 'style', ['bsl'], true, 'warning']);
		assert.deepEqual(rule.references?.map(({ url, points }) => [url, points]), [
			['https://its.1c.ru/db/content/v8std/src/400/100/i8100453.htm', ['2–6']],
			['https://its.1c.ru/db/content/v8std/src/400/100/i8100455.htm', ['1.2–1.7', '2.3', '2.6']],
			['https://its.1c.ru/db/content/v8std/src/400/100/i8100641.htm', ['1.4–1.5']],
		]);
		assert.deepEqual(Object.entries(rule.options ?? {}).map(([key, option]) => [key, option.type, option.default]), [
			...Object.keys({ ...scope, ...content }).map(key => [key, 'boolean', true]),
			['maxShortProcedureLines', 'number', 5],
		]);
		assert.equal(rule.options?.maxShortProcedureLines.integer, true);
		assert.equal(rule.options?.maxShortProcedureLines.min, 1);
		for (const key of Object.keys(defaults)) { assert.ok(rule.documentation.includes(key)); }
	});

	test('Четыре условия применимости независимы, учитывают вложенность и не дублируют замечания', async () => {
		const text = [
			'#Область программныйинтерфейс', '#Region Nested',
			'Procedure PublicMethod(Value)', 'EndProcedure',
			'Procedure ExportedPublic() Export', 'EndProcedure', '#EndRegion', '#КонецОбласти',
			'#Region Internal', 'Function InternalMethod()', 'EndFunction', '#EndRegion',
			'#Region Private', 'Procedure PrivateMethod(Value)', 'EndProcedure', '#EndRegion',
			'Процедура Экспортная() Экспорт', 'КонецПроцедуры',
			'Функция ВнеОбласти()', 'КонецФункции',
		].join('\n');
		assertMissing(text, await issuesFor(text), ['PublicMethod', 'ExportedPublic', 'InternalMethod', 'PrivateMethod', 'Экспортная']);
		for (const [option, expected] of [
			['publicInterface', ['PublicMethod', 'ExportedPublic']], ['internalInterface', ['InternalMethod']],
			['privateMethods', ['PrivateMethod']], ['exportedMethods', ['ExportedPublic', 'Экспортная']],
		] as const) {
			assertMissing(text, await issuesFor(text, { ...scope, ...content, [option]: true }), expected);
		}
		assert.deepEqual(await rule.check({
			...contextFor(text, scope),
			analyzeBslLayout: async () => assert.fail('Если все области выключены, анализатор не вызывается'),
		}), []);
	});

	test('Исключение зависит от непустых физических строк и доступно только неэкспортной процедуре без параметров', async () => {
		const text = [
			'#Область СлужебныеПроцедурыИФункции',
			'Процедура РовноПять() Действие();', '', '  // Считается строкой тела',
			'#Если Клиент Тогда', '  Действие();', '#КонецЕсли', 'КонецПроцедуры',
			'Процедура Шесть() Действие();', '', '  // Считается строкой тела',
			'#Если Клиент Тогда', '  Действие();', '#КонецЕсли', 'Действие(); КонецПроцедуры',
			'Процедура ОднаСтрока() Действие(); ЕщеДействие(); КонецПроцедуры',
			'Процедура СПараметром(Значение) КонецПроцедуры',
			'Функция ФункцияБезОписания() КонецФункции', 'Процедура Экспортная() Экспорт КонецПроцедуры',
			'#КонецОбласти',
		].join('\n');
		const required = ['СПараметром', 'ФункцияБезОписания', 'Экспортная'];
		assertMissing(text, await issuesFor(text), ['Шесть', ...required]);
		assertMissing(text, await issuesFor(text, { maxShortProcedureLines: 1 }), ['РовноПять', 'Шесть', ...required]);
		assertMissing(text, await issuesFor(text, { maxShortProcedureLines: 6 }), required);
	});

	test('Примыкание к директиве и Async, физические разрывы, пустые и декоративные блоки', async () => {
		const text = [
			'// Updates the saved name.', '//', '// Parameters:', '//  tEXT — String', '//  Flag - Boolean',
			'&AtClient', 'Async Procedure UpdateName // Маркер заголовка',
			'  (Val Text = "a,b",', '  Flag = True) Export', 'EndProcedure', '',
			'&НаКлиенте', '// Выполняет синхронизацию.', 'Асинх Процедура ПослеДирективы() Экспорт', 'КонецПроцедуры', '',
			'// Отделено от директивы.', '', '&AtClient', 'Procedure Separated() Export', 'EndProcedure', '',
			'//', '// --------', 'Procedure Decorative() Export', 'EndProcedure', '',
			'Procedure BodyOnly() Export', '  // Описание внутри тела.', 'EndProcedure',
		].join('\n');
		const misplaced = await issuesFor(text);
		const withoutFormatting = await issuesFor(text, { formatting: false });
		assertMissing(text, withoutFormatting, ['Separated', 'Decorative', 'BodyOnly']);
		assert.equal(misplaced.length, withoutFormatting.length + 1, JSON.stringify(misplaced));
		const issue = misplaced.find(item => /директив/iu.test(item.message));
		assert.ok(issue, JSON.stringify(misplaced));
		assert.equal(issue.location.uri, uri);
		assert.match(text.split('\n')[issue.location.range.start.line], /Директивы|синхронизацию|&НаКлиенте/u);
	});

	test('Назначение и длина проверяются совместно, в том числе в комментарии короткой процедуры', async () => {
		const text = [
			'#Region Private', '//         123456789   ', '// Example:', '//  Test.Short()', 'Procedure Short() EndProcedure', '',
			'// 1234567890', 'Procedure Boundary() EndProcedure', '',
			'// Returns:', '//  String', 'Function NoPurpose() EndFunction', '#EndRegion',
		].join('\n');
		const short = /Описание назначения метода содержит менее 10 символов/u;
		const absent = /(?:нет|отсутствует|укажите|не указано).*назначени/iu;
		assertMessages(await issuesFor(text), [short, absent]);
		assertMessages(await issuesFor(text, { minimumPurposeLength: false }), [absent]);
		assert.deepEqual(await issuesFor(text, { purpose: false }), []);
		const malformed = [
			'// see: Wrong.Path', 'Procedure First() Export', 'EndProcedure',
			'// Описывает назначение.', '// см Модуль.Метод', 'Procedure Second() Export', 'EndProcedure',
		].join('\n');
		const links = await issuesFor(malformed);
		assert.deepEqual(links.map(issue => issue.location.range.start.line), [0, 4]);
		assert.match(links[0].message, /«see: Wrong.Path».*«см. Модуль.Метод».*«see Module.Method»/u);
		assert.match(links[1].message, /«см Модуль.Метод».*«см. Модуль.Метод».*«see Module.Method»/u);
	});

	test('Длина назначения учитывает символы Unicode, замечания в одной позиции сохраняют порядок', async () => {
		const text = [
			'// 12345678😀', '// Parameters:', '//  Value -', 'Function Example(Value, Missing) Export', 'EndFunction',
		].join('\n');
		const location = (line: number, start: number, end: number) => ({
			uri, range: { start: { line, character: start }, end: { line, character: end } },
		});
		const expected = [
			{ message: 'Описание назначения метода содержит менее 10 символов', location: location(0, 3, 13) },
			{ message: 'Не указан тип «Value»', location: location(2, 4, 11) },
			{ message: 'Отсутствует описание параметра «Missing»', location: location(3, 9, 16) },
			{ message: 'Отсутствует секция «Возвращаемое значение»', location: location(3, 9, 16) },
		];
		assert.deepEqual(await issuesFor(text), expected);
		assert.deepEqual(await issuesFor(text.replace('😀', '😀1')), expected.slice(1));
	});

	test('Параметры, результат и оформление можно отключить независимо', async () => {
		const text = [
			'// Возвращает результат.', '// Returns:', '//  -', '// Parameters', '//  Second - Number',
			'//  First -', '//  Surplus: String', 'Function Incomplete(First, Second, Missing) Export', 'EndFunction', '',
			'// Checks the order of parameters.', '// Parameters:', '//  Second - Number', '//  First - Number',
			'Procedure Reversed(First, Second) Export', 'EndProcedure', '',
			'// Describes the allowed state.', '// Returns:', '//  Boolean', 'Procedure WithReturn() Export', 'EndProcedure', '',
			'// Describes the current state.', 'Function WithoutReturn() Export', 'EndFunction', '',
			'// Applies the entered values.', '// Parameters:', '//Value - Number? - Text',
			'Procedure Malformed(Value) Export', 'EndProcedure',
		].join('\n');
		const parameters = [/Missing/iu, /Surplus/iu, /тип.*First|First.*тип/iu, /порядок описаний параметров.*«Second» описан вместо «First».*порядке объявления/iu];
		const returns = [/тип.*(?:возвращ|результат)/iu, /(?:секци|раздел).*процедур|процедур.*(?:секци|раздел)/iu,
			/(?:отсутств|укажите|нет).*возвращаем/iu];
		const baseline = await issuesFor(text, { formatting: false });
		assertMessages(baseline, [...parameters, ...returns]);
		assertMessages(await issuesFor(text, { formatting: false, parameters: false }), returns);
		assertMessages(await issuesFor(text, { formatting: false, returnValue: false }), parameters);
		const all = await issuesFor(text);
		const format = await issuesFor(text, { parameters: false, returnValue: false });
		assert.ok(format.some(issue => /двоеточи/iu.test(issue.message)), JSON.stringify(format));
		assert.ok(format.some(issue => /отступ/iu.test(issue.message)), JSON.stringify(format));
		assert.ok(format.some(issue => /(?:дефис|тире)/iu.test(issue.message)), JSON.stringify(format));
		assert.ok(format.some(issue => /поряд.*(?:секци|раздел)|(?:секци|раздел).*поряд/iu.test(issue.message)), JSON.stringify(format));
		assert.ok(format.some(issue => /(?:тип|синтаксис)/iu.test(issue.message)), JSON.stringify(format));
		assert.equal(all.length, baseline.length + format.length, JSON.stringify(all));
		assert.deepEqual(await issuesFor(text, content), []);
		assert.deepEqual(format.filter(issue => /порядок секций/u.test(issue.message)).map(issue => issue.location.range.start.line), [3]);
		assert.match(format.find(issue => issue.location.range.start.line === 3 && /порядок секций/u.test(issue.message))!.message,
			/«Parameters».*Параметры, Возвращаемое значение, Пример, Варианты вызова/u);

		const headings = [
			'// Documents the call.', '// Parameters:', '// Parametres:', '// Call options:',
			'//   Run(String?, Number) - a sample call.', 'Procedure Run() Export', 'EndProcedure',
		].join('\n');
		const headingsIssues = await issuesFor(headings);
		assert.deepEqual(headingsIssues.map(issue => issue.location.range.start.line), [2, 2, 4]);
		assert.match(headingsIssues[0].message, /«Parametres».*«parameters:»/u);
		assert.match(headingsIssues[1].message, /Повторён заголовок секции «Parametres».*объедините/u);
		assert.match(headingsIssues[2].message, /«String\?, Number».*через запятую/u);
		const duplicate = await issuesFor(headings.replace('Parametres:', 'Parameters:'));
		assert.deepEqual(duplicate.map(issue => issue.location.range.start.line), [2, 4]);
		assert.match(duplicate[0].message, /Повторён заголовок секции «Parameters».*объедините/u);
	});

	test('Ссылки, варианты типов и вложенные свойства проверяются без разрешения имён и анализа реализации', async () => {
		const text = [
			'// see OtherModule.UnknownMethod', 'Function Delegated(Options) Export', 'EndFunction', '',
			'// Создаёт набор строк по указанным условиям.', '// Параметры:',
			'//  Настройки - Структура:', '//    * Тело - Структура:', '//      ** Флаг - Булево',
			'//    * Режим — см. Справочник.Настройки.Реквизит.Режим',
			'//  СтрокаДанных - СтрокаТаблицыЗначений: см. Модуль.ПолучитьСтроки',
			'//  Текст - Строка, НесуществующийТип - пояснение',
			'//    Примечание: значение берётся из исходного текста.',
			'//    Пример: буква A остаётся без замены.', '//    Один - начальное число.', '//    Текст - произвольное значение.',
			'//        - Массив из см. Модуль.Метод.Источник', '// Возвращаемое значение:',
			'//  - ТаблицаЗначений:', '//    * Строки - Array of UnknownType', '//  - см. Данные.Результат',
			'// Пример:', '//  Данные.ПостроитьНабор(Настройки, СтрокаДанных, Текст)',
			'// Варианты вызова:', '//  ПостроитьНабор(Структура, СтрокаТаблицыЗначений, Строка) - обычный режим.',
			'Функция ПостроитьНабор(Настройки, СтрокаДанных, Текст) Экспорт', '  Возврат 1;', 'КонецФункции',
		].join('\n');
		for (const aggregateFields of [true, false]) {
			assert.deepEqual(await issuesFor(text, { aggregateFields }), []);
			assert.deepEqual(await issuesFor(text.replace('СтрокаТаблицыЗначений: см.', 'Структура: см.'), { aggregateFields }), []);
		}
		const withoutStar = text.replace('//    * Строки -', '//    Строки -');
		for (const aggregateFields of [true, false]) {
			const star = await issuesFor(withoutStar, { aggregateFields });
			assert.deepEqual(star.map(issue => issue.location.range.start.line), [19]);
			assert.match(star[0].message, /«Строки».*1 звёздочка.*«\*»/u);
		}
		assert.deepEqual(await issuesFor(withoutStar, { formatting: false }), []);
		const incomplete = [
			'// Возвращает данные. См. Модуль.Метод', '// Параметры:', '//  Данные - Структура:', '//    * БезТипа -',
			'// Возвращаемое значение:', '//  ДеревоЗначений:',
			'Функция ПолучитьДанные(Данные, Дополнение) Экспорт', 'КонецФункции',
		].join('\n');
		const all = await issuesFor(incomplete);
		assertMessages(all, [/БезТипа/iu, /Дополнение/iu, /(?:свойств|колон|пол[ея])/iu]);
		assert.deepEqual(await issuesFor(incomplete, { aggregateFields: false }), [all[0], all[2]]);
		assert.match(all[0].message, /вложенное свойство «Данные.БезТипа».*Укажите тип либо ссылку/u);
		const malformed = [
			'// Получает данные.', '// Параметры:', '//  Опции - Структура:', '//    * Ветка - Структура:',
			'//      Поле - Строка', '//        *** Лист - Строка', '//     ** Сбой - Строка',
			'//     * Неверный - Bad?', 'Функция Пример(Опции, Пропущен) Экспорт', 'КонецФункции',
		].join('\n');
		const written = await issuesFor(malformed, { aggregateFields: false });
		assert.deepEqual(written.map(issue => issue.location.range.start.line), [4, 5, 7, 8, 8]);
		assertMessages(written, [/«Поле».*2.*«\*\*»/u, /«Лист».*скалярному типу «Строка»/u,
			/«Bad\?».*«Опции.Неверный».*см\. Модуль.Метод/u, /«Пропущен»/u, /Отсутствует секция/u]);
		const badIndent = await issuesFor(malformed.replace('     ** Сбой', '    ** Сбой'), { aggregateFields: false });
		assertMessages(badIndent.filter(issue => issue.location.range.start.line === 6), [/«Сбой».*отступ.*звёздочек/u]);
	});

	test('Состав параметров, вариантов, вложений и результата: только обязательность зависит от галочки', async () => {
		const lines = [
			'// Возвращает параметры.', '// Параметры:', '//  ПараметрыВыполнения - Структура',
			'//  Настройки - Структура:', '//    * Условия - ДеревоЗначений', '//  Аргумент - String',
			'//    - Array of Structure', '//    - ValueTable:', '//      * Rows - Массив из Структура',
			'// Возвращаемое значение:', '//  ТаблицаЗначений',
			'Функция Пример(ПараметрыВыполнения, Настройки, Аргумент) Экспорт', 'КонецФункции',
		];
		const text = lines.join('\n');
		const expected = [
			[2, 'параметр «ПараметрыВыполнения»', 'Структура'], [4, 'вложенное свойство «Настройки.Условия»', 'ДеревоЗначений'],
			[6, 'вариант типа параметра «Аргумент»', 'Array of Structure'],
			[8, 'вложенное свойство «Аргумент.Rows»', 'Массив из Структура'], [10, 'возвращаемое значение', 'ТаблицаЗначений'],
		] as const;
		const issues = await issuesFor(text);
		assert.equal(issues.length, expected.length);
		for (const [index, [line, subject, type]] of expected.entries()) {
			assert.deepEqual(issues[index].location, { uri, range: { start: { line, character: lines[line].search(/[^ /]/u) },
				end: { line, character: lines[line].length } } });
			assert.ok(issues[index].message.includes(`${subject}, тип «${type}»`), issues[index].message);
			assert.match(issues[index].message, /«\* Имя - Тип».*либо ссылку.*«см\. Модуль.Метод»/u);
			assert.doesNotMatch(issues[index].message, /undefined/u);
		}
		assert.deepEqual(await issuesFor(text, { aggregateFields: false }), []);
		assert.deepEqual(await issuesFor(text, { parameters: false }), issues.slice(-1));
		assert.deepEqual(await issuesFor(text, { returnValue: false }), issues.slice(0, -1));
		assert.deepEqual(await issuesFor(text, { parameters: false, returnValue: false }), []);

		const variants = await issuesFor([
			'// Describes variants.', '// Parameters:', '//  Value - String', '//    -', '// Returns:', '//  -', '//  - Number',
			'Function Variants(Value) Export', 'EndFunction',
		].join('\n'));
		assert.deepEqual(variants.map(issue => issue.location.range.start.line), [3, 5]);
		assert.match(variants[0].message, /вариант типа параметра «Value».*Укажите тип либо ссылку/u);
		assert.match(variants[1].message, /возвращаемое значение.*Укажите тип либо ссылку/u);
	});

	test('Штатный пропуск анализа и отмена до и во время его вызова', async () => {
		const text = 'Procedure WithoutDoc() Export\nEndProcedure';
		assert.deepEqual(await rule.check(contextFor(`${text}\nFunction Unfinished()`)), { status: 'skipped' });
		const context = contextFor(text);
		const cancelled = { code: 'cancelled', message: 'Операция отменена.' };
		const cancellation = { isCancellationRequested: true };
		let calls = 0;
		const analyze = async () => {
			calls++;
			const result = await context.analyzeBslLayout();
			cancellation.isCancellationRequested = true;
			return result;
		};
		await assert.rejects(rule.check({ ...context, ...ruleCancellation(cancellation), analyzeBslLayout: analyze }), cancelled);
		assert.equal(calls, 0);
		cancellation.isCancellationRequested = false;
		await assert.rejects(rule.check({ ...context, ...ruleCancellation(cancellation), analyzeBslLayout: analyze }), cancelled);
		assert.equal(calls, 1);

		let checks = 0;
		await assert.rejects(rule.check({
			...contextFor(`${text}\n${text}`),
			...ruleCancellation({ get isCancellationRequested() { return ++checks === 4; } }),
		}), cancelled);
	});
});
