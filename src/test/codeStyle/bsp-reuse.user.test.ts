import * as assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import type { RuleContext } from '../../features/codeStyle/contracts/rule';
import type { RuleIssue } from '../../features/codeStyle/contracts/diagnostics';
import { exportedRule } from '../../features/codeStyle/userRules/ruleModule';
import { type ModuleFixture } from './bspRuleHelpers';
import { clientFlags, flags, task119Context, providerScripts, server as serverModule, shared } from './task119Fixtures';
import { token } from './helpers';
import { ruleCancellation } from './ruleCancellation';

const { rule, execution } = exportedRule(createRequire(__filename)(path.resolve(__dirname, '../../..', 'user-rules', 'bsp-reuse.js')));
const optionTitles = {
	checkGlobalMessage: 'Глобальный вызов «Сообщить»',
	checkUserMessageConstructor: 'Создание «СообщениеПользователю»',
	checkDeprecatedBspCall: 'Устаревшая процедура БСП',
};
const collectionOptions = ['checkAppendArray', 'checkFoldArray', 'checkArrayDifference', 'checkMergeStructure',
	'checkMergeMap', 'checkStructureProperty'] as const;
const collectionsOff = Object.fromEntries(collectionOptions.map(id => [id,false]));
const server = 'ОбщегоНазначения.СообщитьПользователю';
const client = 'ОбщегоНазначенияКлиент.СообщитьПользователю';

function contextFor(lines: readonly string[], fixture: ModuleFixture = {},
	options: RuleContext['settings']['options'] = {}, setup?: Parameters<typeof task119Context>[3]): RuleContext {
	const caller = fixture.name || fixture.relative ? fixture : {name:'Caller',flags};
	return task119Context(lines, { ...caller, flags:caller.flags && {...flags,...caller.flags} },
		{ ...collectionsOff, ...options }, setup).context;
}

type Context = 'client' | 'server' | 'shared';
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
	}
}

const mixed = [
	'Сообщить("Текст");',
	'Оповещение = Новый СообщениеПользователю;',
	'ОбщегоНазначенияКлиентСервер.СообщитьПользователю("Текст");',
];
const mixedIssues = [[0, 'Сообщить'], [1, 'СообщениеПользователю'], [2, 'СообщитьПользователю']] as const;

suite('Code Style: пользовательское правило bsp-reuse', () => {
	test('B1: CommonJS, новый ID, предупреждение, Worker и девять включённых опций', () => {
		assert.equal(existsSync(path.resolve(__dirname,'../../../user-rules/bsp-user-messages.js')),false);
		assert.equal(rule.apiVersion, 2);
		assert.equal(rule.version, '2.0.0');
		assert.equal(rule.minPlatformToolsVersion, '0.9.40-rev21');
		assert.deepEqual(rule.requires, ['analyzeBsl', 'checkCancellation', 'moduleInfo', 'readCommonModuleFlags', 'createBranchTracker', 'analyzeBslFlow', 'analyzeBslExports']);
		for (const key of Object.keys(optionTitles)) { assert.ok(rule.options?.[key], key); }
		assert.deepEqual(
			[rule.id, rule.title, rule.area, rule.category, rule.sourceKinds, rule.defaultEnabled, rule.defaultSeverity, execution],
			['bsp-reuse', 'Переопределение БСП', 'bsl', 'style', ['bsl'], true, 'warning', 'worker'],
		);
		assert.equal(rule.fix, undefined);
		assert.deepEqual(
			Object.entries(rule.options ?? {}).map(([id, { type, default: value }]) => [id, type, value]),
			[...Object.keys(optionTitles),...collectionOptions].map(id => [id, 'boolean', true]),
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
			['designer', undefined, undefined],
		] as const) {
			const lines = ['Процедура ВывестиНаКлиенте()', mixed[0], 'КонецПроцедуры'];
			await assertIssues(lines, side ? [[1, 'Сообщить', side]] : [], contextFor(lines, { name: 'СвойМодульСервер', format, flags: content }));
		}
	});

	test('Читает свойства только после кандидата, один раз за выборку; ошибка и отмена не скрываются', async () => {
		const fail = async () => assert.fail('Нет кандидата для чтения свойств');
		await assertIssues(['Other();'], [], contextFor(['Other();'], {name:'Общий',flags}, {}, {routes:{readCommonFlags:fail}}));
		let reads = 0;
		const fixture = {name:'Общий',flags};
		const serverOnly = task119Context(mixed, fixture, collectionsOff,
			{routes:{readCommonFlags:async()=>{ reads++; return flags; }}});
		await assertIssues(mixed, mixedIssues, serverOnly.context);
		assert.equal(reads, 1);
		assert.deepEqual([serverOnly.counts.properties,serverOnly.counts.index],[1,1],
			'три сообщения только на сервере, один проспективный провайдер');
		const clientLines = ['Procedure Run()', '#If ThinClient Then', mixed[0], '#EndIf', 'EndProcedure'];
		const clientOnly = task119Context(clientLines, {name:'Общий',flags:{...clientFlags,server:true}}, collectionsOff);
		await assertIssues(clientLines, [[2, 'Сообщить', 'client']], clientOnly.context);
		assert.deepEqual([clientOnly.counts.properties,clientOnly.counts.index],[1,1],
			'ветка тонкого клиента не требует серверного провайдера');
		const error = new Error('Ошибка чтения свойств');
		await assert.rejects(async () => rule.check(contextFor(mixed, fixture, {},
			{routes:{readCommonFlags:async()=>{ throw error; }}})), error);
		const cancellation = {...token,isCancellationRequested:false};
		await assert.rejects(async () => rule.check(contextFor(mixed, fixture, {}, {
			context:ruleCancellation(cancellation),
			routes:{readCommonFlags:async()=>{ cancellation.isCancellationRequested = true; return flags; }},
		})), {code:'cancelled'});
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
			['#If ThinClient And And Then', 'shared'], ['#If ExternalConnection Or MobileAppServer Then', 'server'],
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
			const inside: ExpectedIssue[] = excluded || extension ? [] : mixedIssues.map(([line, word]) => [line + 2, word]);
			await assertIssues(lines, [...inside, [7, 'Сообщить']], contextFor(lines, { name, format, extension, flags: name === 'ОбщегоНазначенияКлиент' ? clientFlags : flags }));
		}
	});

	test('Опции независимы, при всех выключенных общий анализ не запрашивается', async () => {
		for (const [index, option] of Object.keys(optionTitles).entries()) {
			await assertIssues(mixed, mixedIssues.filter((_, current) => index !== current), contextFor(mixed, {}, { [option]: false }));
		}
		await assertIssues(mixed, [], {
			...contextFor(mixed, {}, { checkGlobalMessage: false, checkUserMessageConstructor: false, checkDeprecatedBspCall: false }),
			analyzeBsl: async () => assert.fail('При выключенных опциях анализатор не вызывается'),
			analyzeBslFlow: async () => assert.fail('При выключенных опциях локальные факты не запрашиваются'),
			analyzeBslExports: async () => assert.fail('При выключенных опциях экспорт не запрашивается'),
		});
	});

	test('Запрашивает общий анализ один раз, передаёт штатный пропуск и учитывает отмену', async () => {
		const context = contextFor(mixed);
		let analysisCount = 0;
		await assertIssues(mixed, mixedIssues, contextFor(mixed, {}, {}, {context:{
			analyzeBsl: async () => { analysisCount++; return context.analyzeBsl(); },
		}}));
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
	test('B2: подтверждённый новый метод без устаревшего экспорта; private, unknown и затенение исходного имени', async () => {
		const call = mixed[2];
		assert.ok(!providerScripts[shared].includes('СообщитьПользователю'));
		await assertIssues([call], [[0,'СообщитьПользователю','server']]);
		for (const provider of ['',providerScripts[serverModule].replace(' Экспорт',''),providerScripts[serverModule].replace('Ложь','Истина')]) {
			await assertIssues([call], [], contextFor([call],{},{},{providers:{[serverModule]:provider}}));
		}
		const shadowed = [`Procedure Test(${shared})`,call,'EndProcedure'];
		await assertIssues(shadowed, []);
	});

});

const append = 'For Each I In S Do\nD.Add(I);\nEndDo;';
const accept = (searched:string) => `For Each I In S Do\nIf ${searched}.Find(I) = Undefined Then\nD.Add(I);\nEndIf;\nEndDo;`;
const arrays = 'S=New Array; S.Add(1); S.Add(1);\n';
const bare = 'D=New Array;\n', nonempty = bare+'D.Add(2);\n';
const merge = (kind:string,add='D.Insert(I.Key,I.Value);') =>
	`S=New ${kind}; S.Insert("K",1); D=New ${kind}; D.Insert("K",2);\nFor Each I In S Do\n${add}\nEndDo;`;
const property = 'S=New Structure; S.Insert("K",Undefined);\nIf S.Property("K") Then\nD=S.K;\nElse\nD=2;\nEndIf;';

suite('Task 119: правила замены коллекций БСП', () => {
	test('B6: необязательный первый параметр при обязательном втором не соответствует контракту', async () => {
		const lines = ['Procedure Run()', arrays+bare+append, 'EndProcedure'];
		const provider = providerScripts[shared].replace('Dest, Src, Unique', 'Dest=Undefined, Src, Unique');
		const fixture = task119Context(lines, undefined, {}, {providers:{[shared]:provider}});
		await assertIssues(lines, [], fixture.context);
		assert.equal(fixture.counts.index, 1);
	});
	const one = async (script:string, expected?:string, off?:string) => {
		const lines = ['Procedure Run()',...script.split('\n'),'EndProcedure'];
		const test = task119Context(lines,{name:'Caller',flags}, {
			checkGlobalMessage:false,checkUserMessageConstructor:false,checkDeprecatedBspCall:false,...(off && {[off]:false}),
		});
		// The real analyzer is used to project local BSL; the script must not need its message parser.
		const issues = await rule.check({...test.context,analyzeBsl:async()=>assert.fail('Не нужен анализ сообщений')});
		assert.ok(Array.isArray(issues));
		assert.equal(issues.length,expected ? 1 : 0,script);
		if (expected) {
			assert.ok(issues[0].message.includes(expected),issues[0].message);
			assert.equal(issues[0].fix,undefined);
			assert.equal(issues[0].location.uri,test.context.target.uri);
			assert.match(issues[0].anchor!, /^bspReuse:/u);
			assert.match(lines[issues[0].location.range.start.line], /^(For Each|If )/u);
			assert.equal(test.counts.properties,1);
		} else {
			assert.equal(test.counts.properties,0,'отсутствие кандидата не запрашивает БСП');
		}
	};

	for (const [label,source,expected,option] of [
		['дубли не удаляются',arrays+bare+append,'ДополнитьМассив(D, S, Ложь)','checkAppendArray'],
		['уникальное дополнение непустого массива',arrays+nonempty+accept('D'),'ДополнитьМассив(D, S, Истина)','checkAppendArray'],
		['свёртка вместо второго совета дополнения',arrays+bare+accept('D'),'СвернутьМассив(S)','checkFoldArray'],
		['разность с повторениями',arrays+'E=New Array; E.Add(2);\n'+bare+accept('E'),'РазностьМассивов(S, E)','checkArrayDifference'],
		['структура, совпавший ключ явно перезаписывается',merge('Structure'),'ДополнитьСтруктуру(D, S, Истина)','checkMergeStructure'],
		['соответствие, совпавший ключ явно перезаписывается',merge('Map'),'ДополнитьСоответствие(D, S, Истина)','checkMergeMap'],
		['значение Неопределено в существующем свойстве не равно отсутствию',property,'СвойствоСтруктуры(S, "K", 2)','checkStructureProperty'],
	] as const) {
		test('B6/B7: '+label, async () => { await one(source,expected); await one(source,undefined,option); });
	}
	for (const [label,source] of [
		['неизвестный тип',bare+append],
		['один и тот же массив',arrays+append.replace('D.Add','S.Add')],
		['лишний оператор',arrays+bare+append.replace('D.Add(I);','D.Add(I);\nDoWork();')],
		['ветвь Else',arrays+bare+accept('D').replace('EndIf;','Else\nDoWork();\nEndIf;')],
		['Find не от итератора',arrays+bare+accept('D').replace('Find(I)','Find(1)')],
		['старый непустой приёмник для разности',arrays+'E=New Array; E.Add(2);\n'+nonempty+accept('E')],
		['неоднородные элементы',arrays.replace('S.Add(1);\n','S.Add("1");\n')+bare+accept('D')],
		['итератор читает вызывающий код',arrays+bare+append+'\nReturn I;'],
		['неверный приёмник структуры',merge('Structure','S.Insert(I.Key,I.Value);')],
		['перепутаны ключ и значение',merge('Map','D.Insert(I.Value,I.Key);')],
		['условное дополнение',merge('Map','If True Then\nD.Insert(I.Key,I.Value);\nEndIf;')],
		['несовпадающее свойство',property.replace('D=S.K','D=S.X')],
		['fallback с вызовом',property.replace('D=2','D=GetDefault()')],
		['проверяется заполненность, а не наличие',property.replace('S.Property("K")','ValueIsFilled(S.K)')],
		['другой приёмник в Else',property.replace('D=2','E=2')],
	] as const) { test('B6/B7: '+label, () => one(source)); }
});
