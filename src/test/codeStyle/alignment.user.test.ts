import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import type { RuleCheckResult, RuleIssue } from '../../features/codeStyle/contracts/diagnostics';
import type { RuleContext, RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { exportedRule } from '../../features/codeStyle/userRules/ruleModule';
import { ruleCancellation } from './ruleCancellation';

type CheckContext = Pick<RuleContext, 'analyzeBsl' | 'checkCancellation'> & {
	readonly target: Pick<RuleContext['target'], 'uri'>;
	readonly settings: Pick<RuleContext['settings'], 'options'>;
	readonly cancellation: Pick<RuleContext['cancellation'], 'isCancellationRequested'>;
};

const script = createRequire(__filename)(path.resolve(__dirname, '../../..', 'user-rules', 'alignment.js')) as
	Omit<RuleDefinition, 'check'> & { check(context: CheckContext): Promise<RuleCheckResult> };
const uri = 'file:///workspace/Module.bsl';
const optionTitles = {
	alignAssignments: 'Присваивание свойствам объекта',
	alignQueryParameters: 'Параметры запроса',
	alignStructureInsertions: 'Заполнение структуры',
};
const defaultOptions = Object.fromEntries(
	Object.entries(script.options ?? {}).map(([key, option]) => [key, option.default]),
);

function contextFor(lines: readonly string[], options: Partial<Record<keyof typeof optionTitles, boolean>> = {}): CheckContext {
	const snapshot = Object.freeze({ kind: 'bsl', uri, version: '1', text: lines.join('\n') } as const);
	const cancellation = Object.freeze({ isCancellationRequested: false });
	return {
		target: { uri },
		settings: { options: { ...defaultOptions, ...options } },
		...ruleCancellation(cancellation),
		analyzeBsl: async () => analyzeBsl(snapshot, cancellation),
	};
}

type ExpectedIssue = readonly [line: number, character: number, token: string, tabs: number];

async function assertIssues(
	lines: readonly string[], expected: readonly ExpectedIssue[], context = contextFor(lines),
): Promise<void> {
	const issues = await script.check(context);
	assert.ok(Array.isArray(issues), 'Ожидался массив замечаний');
	assert.equal(issues.length, expected.length, JSON.stringify({ lines, issues }));
	const anchors = new Set<string>();
	for (const [index, [line, character, token, tabs]] of expected.entries()) {
		const { anchor, fix, location, message }: RuleIssue = issues[index];
		assert.equal(location.uri, uri);
		assert.equal(fix, undefined);
		assert.ok(typeof anchor === 'string' && anchor.length > 0 && !anchors.has(anchor), String(anchor));
		assert.equal(anchor, `${line}:${character}`);
		anchors.add(anchor);
		assert.deepEqual(location.range, {
			start: { line, character },
			end: { line, character: character + token.length },
		});
		assert.equal(lines[line].slice(character, character + token.length), token);
		assert.match(message, new RegExp(`табуляций:\\s*${tabs}(?![0-9])`, 'u'));
	}
}

const mixedLines = [
	'R.Insert("A",A);',
	'R.Insert("Long",\tB);',
	'If Enabled Then',
	'O.A=1;',
	'O.LongName\t= 2;',
	'EndIf;',
	'Q.SetParameter("A",\t\t\tA);',
	'Q.SetParameter("Length", C);',
];
const mixedIssues = [
	[0, 13, 'A', 2],
	[3, 3, '=', 3],
	[7, 25, 'C', 1],
] as const;

suite('Code Style: пользовательское правило alignment', () => {
	test('ID-021-03-0002 — CommonJS-модуль проходит штатную валидацию', async () => {
		const { rule, execution } = exportedRule(script);
		assert.equal(execution, 'worker');
		assert.equal(rule, script);
		assert.equal(rule.apiVersion, 2);
		assert.equal(rule.version, '1.0.0');
		assert.equal(rule.minPlatformToolsVersion, '0.9.40-rev2');
		assert.deepEqual(rule.requires, ['analyzeBsl', 'checkCancellation']);
		assert.ok(!('rule' in script));
		for (const key of Object.keys(optionTitles)) { assert.ok(rule.documentation.includes(key)); }
		assert.deepEqual(
			[rule.id, rule.title, rule.area, rule.category, rule.sourceKinds, rule.prefetch, rule.defaultEnabled, rule.defaultSeverity],
			['alignment', 'Выравнивание кода', 'bsl', 'style', ['bsl'], ['target'], true, 'warning'],
		);
		assert.equal(rule.fix, undefined);
		assert.deepEqual(
			Object.entries(rule.options ?? {}).map(([key, { type, title, default: value }]) => [key, type, title, value]),
			Object.entries(optionTitles).map(([key, title]) => [key, 'boolean', title, true]),
		);
		const result = script.check(contextFor([]));
		assert.ok(result instanceof Promise);
		assert.deepEqual(await result, []);
	});

	test('ID-021-03-0003 — Присваивания свойствам объекта и цепочки свойств', async () => {
		const lines = [
			'Объект.А\t\t\t= ОченьДлинноеИмяФункции("длинный текст");',
			'Объект.Количество\t= 2;',
			'Данные.Адрес.А\t\t= 1;',
			'Данные.Адрес.Город\t= 2;',
		];
		await assertIssues(lines, []);
		await assertIssues([
			'Объект.А = ОченьДлинноеИмяФункции("длинный текст");',
			lines[1],
			lines[2],
			'Данные.Адрес.Город\t\t= 2;',
		], [[0, 9, '=', 3], [3, 20, '=', 1]]);
	});

	test('ID-021-03-0004 — Параметры запроса со строкой и выражением в первом аргументе', async () => {
		const last = 'Q.УстановитьПараметр(F("а,б", X[Y(1, 2)]),\tРезультат);';
		await assertIssues(['Q.sEtPaRaMeTeR("Кл,юч",\t\t\t\t\t\t"a,;");', last], []);
		await assertIssues(['Q.sEtPaRaMeTeR("Кл,юч", "a,;");', last], [[0, 24, '"a,;"', 6]]);
	});

	test('ID-021-03-0005 — Вставка со строковым ключом', async () => {
		const tail = [
			'Параметры.Вставить("ДлинныйКлюч",\tДругоеЗначение);',
			'Параметры.Вставить(0,Значение);',
			'Параметры.Insert(Ключ,Значение);',
			'Параметры.Вставить("Другой" + Суффикс,Значение);',
			'Параметры.Insert("ОдинАргумент");',
		];
		await assertIssues(['Параметры.Insert("К,люч",\t\t\tЗначение);', ...tail], []);
		await assertIssues(['Параметры.Insert("К,люч",\t\tЗначение);', ...tail], [[0, 27, 'Значение', 3]]);
	});

	test('ID-021-03-0006 — Общий расчёт TAB с шагом 4 и точная проверка пробельной зоны', async () => {
		await assertIssues([
			'O.AAAAAA\t\t\t=1;',
			'O.BBBBBBBBB\t\t\t=      2;',
			'O.CCCCCCCCCCCCC\t\t= 3;',
			'O.DDDDDDDDDDDDDD\t= 4;',
			'O.EEEEEEEEEEEEEE\t= 5;',
		], []);
		await assertIssues([
			'O.AAAAAA= 1;',
			'O.BBBBBBBBB\t\t= 2;',
			'O.CCCCCCCCCCCCC \t= 3;',
			'O.DDDDDDDDDDDDDD    = 4;',
			'O.EEEEEEEEEEEEEE\t\t= 5;',
		], [[0, 8, '=', 3], [1, 13, '=', 3], [2, 17, '=', 2], [3, 20, '=', 1], [4, 18, '=', 1]]);
		await assertIssues([
			'\t O.AAAAAAAAAAA= 1;',
			'     O.BBBBBBBBBBBB\t= 2;',
			'',
			'O\t.\tA= 1;',
			'O . BBBBBB\t= 2;',
		], [[0, 15, '=', 1], [3, 5, '=', 1]]);
	});

	test('ID-021-03-0008 — Полный ключ получателя без учёта регистра', async () => {
		await assertIssues([
			'Obj.A= 1;',
			'oBJ.LongProperty\t= 2;',
			'Obj.Address.Street\t= 3;',
			'obj.address.City\t= 4;',
		], [[0, 5, '=', 4]]);
		await assertIssues([
			'Obj.A= 1;',
			'Obj.Address.A= 2;',
			'Other.Address.A= 3;',
			'Local= 4;',
			'Variable= 5;',
			'Make().A= 6;',
			'Make().B= 7;',
			'Rows[I].A= 8;',
			'Rows[I].B= 9;',
			'Obj.A=',
			'    F(10);',
		], []);
	});

	test('ID-021-03-0009 — Разрывы групп и операторы с общими строками', async () => {
		const before = ['O.A= 1; // Конечный комментарий', 'O.B\t= 2;'];
		const after = ['O.A\t\t\t= 3;', 'O.LongName\t= 4;'];
		for (const gap of [
			[''],
			['// Самостоятельный комментарий'],
			['Действие();'],
			['O.Insert("Ключ",Значение);'],
			['#Область Участок'],
		]) {
			const end = gap[0].startsWith('#') ? ['#КонецОбласти'] : [];
			await assertIssues([...before, ...gap, ...after, ...end], [[0, 3, '=', 1]]);
		}
		await assertIssues([...before, ...after.map(line => `\t${line}`)], [[0, 3, '=', 1]]);
		await assertIssues(['If Ready Then', ...before, 'Else', ...after, 'EndIf;'], [[1, 3, '=', 1]]);
		await assertIssues(['O.A= 1;', 'O.B= F(', '    2); O.C= 3;', 'O.D= 4;'], []);
		await assertIssues([
			'Procedure Check()',
			'  Goto ~Label;',
			'~Label:',
			'  O.A=1;',
			'  O.LongName\t=2;',
			'EndProcedure',
		], [[3, 5, '=', 3]]);
	});

	test('ID-021-03-0010 — Комментарии, литералы, условия и продолжения выражений', async () => {
		await assertIssues([
			'// O.A= 1;',
			'// O.B= 2;',
			'Запрос.Текст\t\t= "ВЫБРАТЬ ""O.A = 1;"" КАК Поле',
			'|O.A = 1;',
			'|O.B = 2;";',
			'Запрос.Количество\t= 2;',
			'Локальная =',
			'    O.A = 1;',
			'    O.B= 2;',
			'If O.A = 1 Then',
			'O.B= 2;',
			'EndIf;',
			'O.A= 1; O.B= 2;',
			'If Ready Then O.A= 1;',
			'O.B= 2;',
			'EndIf;',
			'O.A\t= 1;',
			'O.B\t= 2;',
			'O.C = 3',
		], []);
		for (const directive of [
			['#If Client Then', '    O.A = 1;', '    O.LongProperty = 2;', '#Else',
				'    O.A = 3;', '    O.LongProperty = 4;', '#EndIf'],
			['#Region Expression', '    O.A = 1;', '    O.LongProperty = 2;', '#EndRegion'],
		]) {
			await assertIssues(
				['HasValue =', ...directive, '    O.A= 5;', '    O.LongProperty\t= 6;'],
				[[directive.length + 1, 7, '=', 4]],
			);
		}
	});

	test('ID-021-03-0012 — Одно замечание на строку в порядке исходного текста', async () => {
		await assertIssues(mixedLines, mixedIssues, { ...contextFor(mixedLines), target: { uri: 'file:///target.bsl' } });
		const result = await script.check(contextFor(['O.A=1;', 'O.B=2;', 'O.Insert("A",1);', 'O.Insert("B",2);',
			'O.SetParameter("A",1);', 'O.SetParameter("B",2);']));
		assert.ok(Array.isArray(result));
		assert.deepEqual(result.map(issue => issue.message), [
			'Перед знаком = требуется табуляций: 1.', 'Перед знаком = требуется табуляций: 1.',
			'Перед значением в вызове Вставить требуется табуляций: 1.', 'Перед значением в вызове Вставить требуется табуляций: 1.',
			'Перед значением параметра запроса требуется табуляций: 1.', 'Перед значением параметра запроса требуется табуляций: 1.',
		]);
	});

	test('ID-021-03-0013 — Направления независимо отключаются настройками', async () => {
		await assertIssues(mixedLines, mixedIssues);
		for (const [option, issueIndex] of [
			['alignAssignments', 1],
			['alignQueryParameters', 2],
			['alignStructureInsertions', 0],
		] as const) {
			await assertIssues(mixedLines, mixedIssues.filter((_, index) => index !== issueIndex),
				contextFor(mixedLines, { [option]: false }));
		}
		await assertIssues(mixedLines, [], {
			...contextFor(mixedLines, { alignAssignments: false, alignQueryParameters: false, alignStructureInsertions: false }),
			analyzeBsl: async () => assert.fail('При выключенных направлениях анализатор не вызывается'),
		});
	});

	test('ID-021-03-0014 — Один общий анализ, передача skipped и отмена', async () => {
		const context = contextFor(mixedLines);
		let calls = 0;
		const countingContext = {
			...context,
			analyzeBsl: async () => {
				calls++;
				return context.analyzeBsl();
			},
		};
		await assertIssues(mixedLines, mixedIssues, countingContext);
		assert.equal(calls, 1);
		assert.deepEqual(await script.check(contextFor([...mixedLines, 'Text = "Unclosed'])), { status: 'skipped' });

		const cancelled = { code: 'cancelled', message: 'Операция отменена.' };
		const cancellation = { isCancellationRequested: true };
		await assert.rejects(script.check({ ...countingContext, ...ruleCancellation(cancellation) }), cancelled);
		assert.equal(calls, 1);
		cancellation.isCancellationRequested = false;
		await assert.rejects(script.check({
			...countingContext,
			...ruleCancellation(cancellation),
			analyzeBsl: async () => {
				const analysis = await countingContext.analyzeBsl();
				cancellation.isCancellationRequested = true;
				return analysis;
			},
		}), cancelled);
		assert.equal(calls, 2);

		let checks = 0;
		await assert.rejects(script.check({
			...countingContext,
			...ruleCancellation({ get isCancellationRequested() { return ++checks > 10; } }),
		}), cancelled);
		assert.equal(calls, 3);
	});

	test('ID-021-03-0017 — Многострочные операторы и диагностика на первой строке', async () => {
		const scenarios = [
			{
				first: 'O.A\t\t\t\t=',
				wrong: 'O.A\t\t\t=',
				continuation: ['    F(1,', '', ' // Комментарий внутри выражения', '  2);', 'O.LongProperty\t= 2;'],
				issue: [0, 6, '=', 4],
			},
			{
				first: 'Запрос.УстановитьПараметр("А",\t\t\tПолучить(',
				wrong: 'Запрос.УстановитьПараметр("А",\t\tПолучить(',
				continuation: ['   1,', '', ' // Комментарий внутри выражения', '  2));', 'Запрос.УстановитьПараметр("Количество",\tКоличество);'],
				issue: [0, 32, 'Получить', 3],
			},
			{
				first: 'Параметры.Вставить("А",\t\t\t\tПолучить(',
				wrong: 'Параметры.Вставить("А",\t\t\tПолучить(',
				continuation: ['   1,', '', ' // Комментарий внутри выражения', '  2));', 'Параметры.Вставить("Количество",\tКоличество);'],
				issue: [0, 26, 'Получить', 4],
			},
		] as const;
		for (const { first, wrong, continuation, issue } of scenarios) {
			await assertIssues([first, ...continuation], []);
			await assertIssues([wrong, ...continuation], [issue]);
		}
	});

	test('ID-021-03-0019 — Перенос точки выравнивания исключает оператор и разделяет группы', async () => {
		const scenarios = [
			{
				before: ['O.A\t= 1;', 'O.B\t= 2;'],
				skipped: [['O.', '    LongProperty= 3;'], ['O.LongProperty', '= 3;']],
				after: ['O.A\t\t\t= 4;', 'O.LongName\t= 5;'],
			},
			{
				before: ['Q.SetParameter("A",\t1);', 'Q.SetParameter("B",\t2);'],
				skipped: [['Q.SetParameter("A",', '    3);'], ['Q.SetParameter(', '    "A", 3);'], ['Q.SetParameter("A"', '    , 3);']],
				after: ['Q.SetParameter("A",\t\t\t4);', 'Q.SetParameter("Length",\t5);'],
			},
			{
				before: ['R.Insert("A",\t1);', 'R.Insert("B",\t2);'],
				skipped: [['R.Insert("A",', '    3);']],
				after: ['R.Insert("A",\t\t4);', 'R.Insert("Long",\t5);'],
			},
		];
		for (const { before, skipped, after } of scenarios) {
			for (const lines of skipped) {
				await assertIssues([...before, ...lines, ...after], []);
			}
		}
	});
});
