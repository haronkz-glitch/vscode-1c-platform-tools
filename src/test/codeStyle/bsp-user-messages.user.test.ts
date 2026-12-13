import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import type { RuleContext } from '../../features/codeStyle/contracts/rule';
import type { RuleIssue } from '../../features/codeStyle/contracts/diagnostics';
import { exportedRule } from '../../features/codeStyle/userRules/ruleModule';
import { bspContext, type ModuleFixture } from './bspRuleHelpers';
import { token } from './helpers';
import { ruleCancellation } from './ruleCancellation';

const { rule, execution } = exportedRule(createRequire(__filename)(path.resolve(__dirname, '../../..', 'user-rules', 'bsp-user-messages.js')));
const optionTitles = {
	checkGlobalMessage: 'Глобальный вызов «Сообщить»',
	checkUserMessageConstructor: 'Создание «СообщениеПользователю»',
	checkDeprecatedBspCall: 'Устаревшая процедура БСП',
};
const defaults = Object.fromEntries(Object.entries(rule.options ?? {}).map(([id, option]) => [id, option.default]));
const server = 'ОбщегоНазначения.СообщитьПользователю';
const client = 'ОбщегоНазначенияКлиент.СообщитьПользователю';

function contextFor(lines: readonly string[], fixture: ModuleFixture = {},
	options: Partial<Record<keyof typeof optionTitles, boolean>> = {}): RuleContext {
	return bspContext(lines, fixture, { ...defaults, ...options });
}

type Context = 'client' | 'server' | 'shared' | 'unknown';
type ExpectedIssue = readonly [line: number, spelling: string, context?: Context];

async function assertIssues(lines: readonly string[], expected: readonly ExpectedIssue[], context = contextFor(lines)): Promise<void> {
	const result = await rule.check(context);
	const issues = 'issues' in result ? result.issues : result;
	assert.ok(Array.isArray(issues), JSON.stringify(issues));
	assert.equal(issues.length, expected.length, JSON.stringify({ lines, issues }));
	for (const [index, [line, spelling, side]] of expected.entries()) {
		const character = lines[line].indexOf(spelling);
		assert.ok(character >= 0, spelling);
		const { fix, location, message }: RuleIssue = issues[index];
		assert.equal(fix, undefined);
		assert.deepEqual(location, { uri: context.target.uri, range: {
			start: { line, character }, end: { line, character: character + spelling.length },
		} });
		if (!side) { continue; }
		assert.equal(message.includes(client), side !== 'server', message);
		assert.equal(message.includes(server), side !== 'client', message);
		assert.equal(/вызывающ/u.test(message.toLowerCase()), side === 'shared', message);
		if (side === 'unknown') {
			assert.match(message, /на клиенте\s*[—–:-]?\s*(?:используйте\s+)?ОбщегоНазначенияКлиент\.СообщитьПользователю/iu);
			assert.match(message, /на сервере\s*[—–:-]?\s*(?:используйте\s+)?ОбщегоНазначения\.СообщитьПользователю/iu);
		}
	}
}

const mixed = [
	'Сообщить("Текст");',
	'Оповещение = Новый СообщениеПользователю;',
	'ОбщегоНазначенияКлиентСервер.СообщитьПользователю("Текст");',
];
const mixedIssues = [[0, 'Сообщить'], [1, 'СообщениеПользователю'], [2, 'СообщитьПользователю']] as const;

suite('Code Style: пользовательское правило bsp-user-messages', () => {
	test('CommonJS-модуль, предупреждение, Worker и три включённые опции', () => {
		assert.equal(rule.apiVersion, 2);
		assert.equal(rule.version, '1.1.0');
		assert.equal(rule.minPlatformToolsVersion, '0.9.40-rev9');
		assert.deepEqual(rule.requires, ['analyzeBsl', 'checkCancellation', 'moduleInfo', 'readCommonModuleFlags', 'createBranchTracker']);
		for (const key of Object.keys(optionTitles)) { assert.ok(rule.documentation.includes(key), key); }
		assert.deepEqual(
			[rule.id, rule.title, rule.area, rule.category, rule.sourceKinds, rule.defaultEnabled, rule.defaultSeverity, execution],
			['bsp-user-messages', 'Сообщения пользователю через БСП', 'bsl', 'style', ['bsl'], true, 'warning', 'worker'],
		);
		assert.equal(rule.fix, undefined);
		assert.deepEqual(
			Object.entries(rule.options ?? {}).map(([id, { type, title, default: value }]) => [id, type, title, value]),
			Object.entries(optionTitles).map(([id, title]) => [id, 'boolean', title, true]),
		);
	});

	test('Распознаёт точные имена на обоих языках только в коде и выделяет имя', async () => {
		await assertIssues([
			'    mEsSaGe // перенос вызова',
			'        ("Текст");',
			'    сОоБщИтЬ("Текст");',
			'    A = nEw',
			'        uSeRmEsSaGe();',
			'    Б = Новый СообщениеПользователю;',
			'    Б.Текст = "Поле"; Б.Сообщить();',
			'    оБщЕгОнАзНаЧеНиЯкЛиЕнТсЕрВеР',
			'        . сообщитьПОЛЬЗОВАТЕЛЮ',
			'        ("Текст");',
			`    ${server}("Текст"); ${client}("Текст");`,
			'    Объект.Message(); Объект.Сообщить(); Объект.СообщитьПользователю();',
			'    Объект.ОбщегоНазначенияКлиентСервер.СообщитьПользователю("Текст");',
			'    СообщитьОбОшибке(); MessageText(); Предупреждение("Текст");',
			'    A = Новый Тип(ТипСообщения); Вопрос("Текст", РежимДиалогаВопрос.ДаНет);',
			'    ПоказатьОповещениеПользователя("Текст");',
			'    // Сообщить("Текст"); New UserMessage;',
			'    Text = "Message(""Текст"");',
			'    |Новый СообщениеПользователю;";',
		], [[0, 'mEsSaGe'], [2, 'сОоБщИтЬ'], [4, 'uSeRmEsSaGe'], [5, 'СообщениеПользователю'], [8, 'сообщитьПОЛЬЗОВАТЕЛЮ']]);
	});

	test('ID-042-07-0004: имена конструкторов не считаются глобальными вызовами при обеих настройках', async () => {
		const lines = ['А = нОвЫй Сообщить(); Б = NeW Message(); Объект.Message();'];
		for (const checkUserMessageConstructor of [true, false]) {
			await assertIssues(lines, [], {
				...contextFor(lines, { name: 'Общий' }, { checkUserMessageConstructor }),
				readCommonModuleFlags: async () => assert.fail('Нет нарушения для чтения свойств'),
			});
		}
	});

	test('Видимые локальные объявления и вызовы одноимённых процедур допустимы', async () => {
		await assertIssues([
			'Процедура ИспользоватьЛокальные()',
			'    Сообщить("Текст"); message("Текст");',
			'КонецПроцедуры',
			'Процедура сОоБщИтЬ(Текст)',
			'КонецПроцедуры',
			'Procedure MESSAGE(Text)',
			'EndProcedure',
		], []);
	});

	test('Учитывает директивы метода, место вызова и однозначные ветви формы', async () => {
		const lines = [
			'&НаКлиенте', 'Процедура Клиент()', ...mixed, 'КонецПроцедуры',
			'&AtServerNoContext', 'Procedure Сервер()', '    Message("Текст");', 'EndProcedure',
			'&НаКлиентеНаСервереБезКонтекста', 'Процедура ОбеСтороны()',
			'    Сообщить("Текст");',
			'#Если ТонкийКлиент Тогда',
			'    Сообщить("Текст");',
			'#ИначеЕсли МобильноеПриложениеСервер Тогда',
			'    Сообщить("Текст");',
			'#Иначе',
			'    Сообщить("Текст");',
			'#КонецЕсли',
			'КонецПроцедуры',
		];
		await assertIssues(lines, [
			[2, 'Сообщить', 'client'], [3, 'СообщениеПользователю', 'client'], [4, 'СообщитьПользователю', 'client'],
			[8, 'Message', 'server'], [12, 'Сообщить', 'shared'], [14, 'Сообщить', 'client'],
			[16, 'Сообщить', 'server'], [18, 'Сообщить', 'shared'],
		], contextFor(lines, { relative: 'CommonForms/Проверка/Ext/Form/Module.bsl' }));
	});

	test('Контекст общего модуля читается из описания и не следует из имени или флага вызова сервера', async () => {
		for (const [format, side, content] of [
			['designer', 'server', { clientManagedApplication: false, clientOrdinaryApplication: false, server: true }],
			['edt', 'client', { clientManagedApplication: true, server: false }],
			['designer', 'unknown', undefined],
		] as const) {
			const lines = ['Процедура ВывестиНаКлиенте()', mixed[0], 'КонецПроцедуры'];
			await assertIssues(lines, [[1, 'Сообщить', side]], contextFor(lines, { name: 'СвойМодульСервер', format, flags: content }));
		}
	});

	test('Читает свойства только при первом нарушении без директивы, передаёт ошибку и отмену', async () => {
		const lines = ['&НаКлиенте', 'Процедура Вывести()', mixed[0], 'КонецПроцедуры'];
		const context = contextFor(lines, { name: 'Общий' });
		await assertIssues(lines, [[2, 'Сообщить', 'client']], {
			...context, readCommonModuleFlags: async () => assert.fail('Директива уже определила контекст'),
		});

		const ready = contextFor(mixed, { name: 'Общий' });
		let reads = 0;
		await assertIssues(mixed, mixedIssues, {
			...ready, readCommonModuleFlags: async () => { reads++; return ready.readCommonModuleFlags(); },
		});
		assert.equal(reads, 1);
		const error = new Error('Ошибка чтения XML');
		await assert.rejects(async () => rule.check({
			...ready, readCommonModuleFlags: async () => { throw error; },
		}), error);
		const cancellation = { ...token, isCancellationRequested: false };
		await assert.rejects(async () => rule.check({
			...contextFor([mixed[0]], { name: 'Общий' }), ...ruleCancellation(cancellation),
			readCommonModuleFlags: async () => { cancellation.isCancellationRequested = true; return undefined; },
		}), { code: 'cancelled' });
	});

	test('Без директивы использует контекст известного вида модуля', async () => {
		const lines = ['Процедура Вывести()', mixed[0], 'КонецПроцедуры'];
		for (const [fixture, side] of [
			[{ relative: 'Ext/ManagedApplicationModule.bsl' }, 'client'],
			[{ relative: 'HTTPServices/Сервис/Ext/Module.bsl' }, 'server'],
			[{ external: 'processor', relative: 'Forms/Проверка/Ext/Form/Module.bsl' }, 'server'],
			[{ external: 'report', format: 'edt', relative: 'Commands/Открыть/CommandModule.bsl' }, 'server'],
		] as const) {
			await assertIssues(lines, [[1, 'Сообщить', side]], contextFor(lines, fixture));
		}
	});

	test('Препроцессор общего модуля сужает контекст только при однозначном условии', async () => {
		const conditions = [
			['#Если Сервер Тогда', 'shared'], ['#Если Клиент Тогда', 'shared'],
			['#If Server Then', 'shared'], ['#If Client Then', 'shared'], ['#If ThinClient Then', 'client'],
			['#If ThinClient And And Then', 'shared'], ['#If ExternalConnection Or MobileAppServer Then', 'shared'],
		] as const;
		const lines = ['Процедура Вывести()',
			...conditions.flatMap(([condition]) => [condition, mixed[0], '#КонецЕсли']), 'КонецПроцедуры'];
		const fixture = {
			name: 'Общий',
			flags: { clientManagedApplication: true, server: true },
		};
		await assertIssues(lines, conditions.map(([, side], index) => [2 + 3 * index, 'Сообщить', side]), contextFor(lines, fixture));
	});

	test('Исключает только тела перечисленных реализаций в общих модулях базовой конфигурации', async () => {
		for (const [name, procedure, format, extension, excluded] of [
			['ОбщегоНазначения', 'СообщитьПользователю', 'designer', false, true],
			['ОбщегоНазначенияКлиент', 'СообщитьПользователю', 'edt', false, true],
			['ОбщегоНазначенияКлиентСервер', 'СообщитьПользователю', 'designer', false, true],
			['ОбщегоНазначенияСлужебныйКлиентСервер', 'СообщениеПользователю', 'edt', false, true],
			['ОбщегоНазначенияНачисления', 'СообщитьПользователю', 'designer', false, false],
			['ОбщегоНазначения', 'СообщитьПользователю', 'designer', true, false],
		] as const) {
			const isFunction = procedure === 'СообщениеПользователю';
			const lines = [
				extension ? `&Вместо("${procedure}")` : '',
				`${isFunction ? 'Функция' : 'Процедура'} ${procedure}()`,
				...mixed,
				isFunction ? 'КонецФункции' : 'КонецПроцедуры',
				`Процедура ${procedure}Дополнение()`, mixed[0], 'КонецПроцедуры',
			];
			const inside: ExpectedIssue[] = excluded ? [] : mixedIssues.map(([line, word]) => [line + 2, word]);
			await assertIssues(lines, [...inside, [7, 'Сообщить']], contextFor(lines, { name, format, extension }));
		}
	});

	test('Опции независимы, при всех выключенных общий анализ не запрашивается', async () => {
		for (const [index, option] of Object.keys(optionTitles).entries()) {
			await assertIssues(mixed, mixedIssues.filter((_, current) => index !== current), contextFor(mixed, {}, { [option]: false }));
		}
		await assertIssues(mixed, [], {
			...contextFor(mixed, {}, { checkGlobalMessage: false, checkUserMessageConstructor: false, checkDeprecatedBspCall: false }),
			analyzeBsl: async () => assert.fail('При выключенных опциях анализатор не вызывается'),
		});
	});

	test('Запрашивает общий анализ один раз, передаёт штатный пропуск и учитывает отмену', async () => {
		const context = contextFor(mixed);
		let analysisCount = 0;
		await assertIssues(mixed, mixedIssues, {
			...context,
			analyzeBsl: async () => { analysisCount++; return context.analyzeBsl(); },
		});
		assert.equal(analysisCount, 1);
		assert.deepEqual(await rule.check(contextFor([...mixed, 'Text = "Unclosed'])), { status: 'skipped' });

		const cancellation = { ...token, isCancellationRequested: true };
		await assert.rejects(async () => rule.check({
			...context, ...ruleCancellation(cancellation), analyzeBsl: async () => assert.fail('Проверка уже отменена'),
		}), /отменена/iu);
		cancellation.isCancellationRequested = false;
		await assert.rejects(async () => rule.check({
			...context,
			...ruleCancellation(cancellation),
			analyzeBsl: async () => {
				const analysis = await context.analyzeBsl();
				cancellation.isCancellationRequested = true;
				return analysis;
			},
		}), /отменена/iu);
	});
});
