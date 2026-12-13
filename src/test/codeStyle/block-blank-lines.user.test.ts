import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import type { RuleCheckResult } from '../../features/codeStyle/contracts/diagnostics';
import type { RuleContext, RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { exportedRule } from '../../features/codeStyle/userRules/ruleModule';
import { ruleCancellation } from './ruleCancellation';

type CheckContext = {
	readonly target: Pick<RuleContext['target'], 'uri'>;
	readonly settings: Pick<RuleContext['settings'], 'options'>;
	readonly cancellation: Pick<RuleContext['cancellation'], 'isCancellationRequested'>;
	readonly read: RuleContext['read'];
	readonly analyzeBsl: RuleContext['analyzeBsl'];
	readonly checkCancellation: RuleContext['checkCancellation'];
};

const rule = createRequire(__filename)(path.resolve(__dirname, '../../..', 'user-rules', 'block-blank-lines.js')) as Omit<RuleDefinition, 'check'> & {
	readonly options: { readonly maxCompactLines: { readonly default: number } };
	check(context: CheckContext): Promise<RuleCheckResult>;
};
const uri = 'file:///workspace/Module.bsl';
const defaultMaxCompactLines = rule.options.maxCompactLines.default;

function contextFor(text = '', maxCompactLines = defaultMaxCompactLines) {
	const snapshot = Object.freeze({ kind: 'bsl', uri, version: '1', text } as const);
	const cancellation = Object.freeze({ isCancellationRequested: false });
	return Object.freeze({
		target: Object.freeze({ uri }),
		settings: Object.freeze({ options: Object.freeze({ maxCompactLines }) }),
		...ruleCancellation(cancellation),
		read: async () => snapshot,
		analyzeBsl: async () => analyzeBsl(snapshot, cancellation),
	});
}

type Boundary = {
	line: number;
	token: string;
	side: 'after' | 'before' | 'empty';
	count: number;
};

async function assertIssues(lines: readonly string[], expected: readonly Boundary[],
	{ eol = '\n', maxCompactLines = defaultMaxCompactLines } = {}): Promise<void> {
	const result = await rule.check(contextFor(lines.join(eol), maxCompactLines));
	assert.ok(Array.isArray(result), 'Ожидался массив замечаний');
	assert.equal(result.length, expected.length, JSON.stringify(result));
	const remaining = [...result];
	let previousLine = -1;
	let previousCharacter = -1;
	const anchors = new Set<string>();
	for (const { anchor, location, fix } of result) {
		assert.equal(location.uri, uri);
		assert.equal(fix, undefined);
		assert.ok(typeof anchor === 'string' && anchor.length > 0 && !anchors.has(anchor));
		anchors.add(anchor);
		const { line, character } = location.range.start;
		assert.ok(line > previousLine || (line === previousLine && character >= previousCharacter));
		previousLine = line;
		previousCharacter = character;
	}
	for (const { line, token, side, count } of expected) {
		const character = lines[line].lastIndexOf(token);
		assert.ok(character >= 0, `Не найден токен ${token} в строке ${line}`);
		const sidePattern = { after: /После заголовка/u, before: /Перед/u, empty: /пустом теле/u }[side];
		const index = remaining.findIndex(({ message, location }) =>
			location.range.start.line === line && location.range.start.character === character && sidePattern.test(message));
		assert.ok(index >= 0, `Нет замечания ${side} на ${line}:${character}: ${JSON.stringify(result)}`);
		const [{ message, location }] = remaining.splice(index, 1);
		assert.deepEqual(location.range, { start: { line, character }, end: { line, character: character + token.length } });
		if (count === 0) {
			assert.match(message, /не должно быть пустых строк/u);
		} else {
			assert.match(message, count > maxCompactLines ? /нужна пустая строка/u : /лишние пустые строки/u);
		}
		assert.match(message, new RegExp(`непустых строк в теле[^0-9]*${count}(?![0-9])`, 'u'));
		assert.match(message, new RegExp(`порог[^0-9]*${maxCompactLines}(?![0-9])`, 'u'));
	}
}

const statements = ['\tДействие1();', '\tДействие2();', '\tДействие3();', '\tДействие4();'];
const procedure = 'Процедура Проверка()';
const endProcedure = 'КонецПроцедуры';

suite('Code Style: пользовательское правило block-blank-lines', () => {
	test('CommonJS-модуль экспортирует одно правило API 2', async () => {
		assert.equal(exportedRule(rule).execution, 'worker');
		assert.deepEqual([rule.apiVersion, rule.version, rule.minPlatformToolsVersion], [2, '1.0.0', '0.9.40-rev2']);
		assert.deepEqual(rule.requires, ['analyzeBsl', 'checkCancellation']);
		assert.deepEqual(rule.prefetch, ['target']);
		assert.match(rule.documentation, /maxCompactLines/u);
		assert.deepEqual([rule.id, rule.title, rule.area, rule.category, rule.defaultEnabled, rule.defaultSeverity, rule.sourceKinds],
			['block-blank-lines', 'Пустые строки в блочных конструкциях', 'bsl', 'style', true, 'warning', ['bsl']]);
		assert.match(rule.description, /ветв/u);
		assert.deepEqual(rule.options, { maxCompactLines: {
			type: 'number', title: 'Максимум непустых строк компактного блока',
			description: 'До указанного числа непустых строк включительно пустые строки по краям тела не нужны; при большем числе обязательны.',
			default: 3, min: 1, integer: true,
		} });
		for (const key of ['fix', 'origin']) {
			assert.equal(Object.hasOwn(rule, key), false, key);
		}
		const result = rule.check(contextFor(''));
		assert.ok(result instanceof Promise);
		assert.deepEqual(await result, []);
	});

	for (const count of [1, 2, 3, 4]) {
		test(`Правильное оформление тела (N = ${count})`, async () => {
			const body = statements.slice(0, count);
			await assertIssues([procedure, ...(count === 4 ? ['', ...body, ''] : body), endProcedure], []);
		});
	}

	for (const maxCompactLines of [1, 2, 10]) {
		test(`Тело компактно до порога ${maxCompactLines} включительно`, async () => {
			const options = { maxCompactLines };
			const body = Array.from({ length: maxCompactLines }, () => statements[0]);
			await assertIssues([procedure, ...body, endProcedure], [], options);
			await assertIssues([procedure, '', ...body, '', endProcedure], [
				{ line: 0, token: ')', side: 'after', count: maxCompactLines },
				{ line: maxCompactLines + 3, token: endProcedure, side: 'before', count: maxCompactLines },
			], options);
			const count = maxCompactLines + 1;
			const longBody = [...body, statements[0]];
			await assertIssues([procedure, ...longBody, endProcedure], [
				{ line: 0, token: ')', side: 'after', count },
				{ line: count + 1, token: endProcedure, side: 'before', count },
			], options);
			await assertIssues([procedure, '', ...longBody, '', endProcedure], [], options);
		});
	}

	test('То же тело из трёх строк требует разделителей при пороге 2 и допускается при пороге 10', async () => {
		const lines = [procedure, ...statements.slice(0, 3), endProcedure];
		await assertIssues(lines, [
			{ line: 0, token: ')', side: 'after', count: 3 },
			{ line: 4, token: endProcedure, side: 'before', count: 3 },
		], { maxCompactLines: 2 });
		await assertIssues(lines, [], { maxCompactLines: 10 });
		await assertIssues([procedure, ...statements, endProcedure], [], { maxCompactLines: 10 });
	});

	test('У короткого тела по одному замечанию на край, независимо от числа пустых строк', async () => {
		await assertIssues([procedure, '', ' \t', ...statements.slice(0, 3), '', endProcedure], [
			{ line: 0, token: ')', side: 'after', count: 3 },
			{ line: 7, token: endProcedure, side: 'before', count: 3 },
		]);
	});

	for (const [header, headerEnd, end] of [
		[procedure, ')', endProcedure], ['pRoCeDuRe Test()', ')', 'eNdPrOcEdUrE'],
		['Функция Проверка()', ')', 'КонецФункции'], ['Function Test()', ')', 'EndFunction'],
		['Для Индекс = 1 По 4 Цикл', 'Цикл', 'КонецЦикла'], ['For Index = 1 To 4 Do', 'Do', 'EndDo'],
		['Для Каждого Элемент Из Список Цикл', 'Цикл', 'КонецЦикла'], ['For Each Item In List Do', 'Do', 'EndDo'],
		['Пока Условие Цикл', 'Цикл', 'КонецЦикла'], ['While Ready Do', 'Do', 'EndDo'],
		['Если Условие Тогда', 'Тогда', 'КонецЕсли'], ['If Ready Then', 'Then', 'EndIf'],
	]) {
		test(`Оба разделителя обязательны у длинного тела «${header}»`, async () => {
			await assertIssues([header, ...statements, end], [
				{ line: 0, token: headerEnd, side: 'after', count: 4 },
				{ line: 5, token: end, side: 'before', count: 4 },
			]);
		});
	}

	test('Стороны проверяются независимо, у длинного тела допустимо несколько разделителей', async () => {
		await assertIssues([procedure, ...statements, '', '\t ', endProcedure], [{ line: 0, token: ')', side: 'after', count: 4 }]);
		await assertIssues([procedure, '', '\t ', ...statements, endProcedure], [{ line: 7, token: endProcedure, side: 'before', count: 4 }]);
		await assertIssues([procedure, '', '\t ', ...statements, ' ', '', endProcedure], []);
	});

	test('Пустое тело между соседними границами допустимо, его пустые строки дают одно замечание', async () => {
		await assertIssues([procedure, endProcedure], []);
		for (const blanks of [[''], ['', '\t ']]) {
			await assertIssues([procedure, ...blanks, endProcedure], [{ line: 0, token: ')', side: 'empty', count: 0 }]);
		}
	});

	test('Условные ветви имеют собственную длину и края, в том числе у многострочного ElsIf', async () => {
		await assertIssues(['Если Условие Тогда', '', ...statements, '', 'Иначе', statements[0], 'КонецЕсли;'], []);
		await assertIssues([
			'Если Условие Тогда', statements[0], 'ИначеЕсли ДругоеУсловие Тогда', '', 'Иначе', ...statements, '', 'КонецЕсли;',
		], [
			{ line: 2, token: 'Тогда', side: 'empty', count: 0 },
			{ line: 4, token: 'Иначе', side: 'after', count: 4 },
		]);
		await assertIssues([
			'If Ready Then', '', ...statements, '\teLsIf NextReady', '', '\t\tAnd Valid Then', '\t ',
			statements[0], '\tElse', '', ...statements, '', 'EndIf;',
		], [
			{ line: 6, token: 'eLsIf', side: 'before', count: 4 },
			{ line: 8, token: 'Then', side: 'after', count: 1 },
		]);
	});

	test('Попытка и обработчик проверяются отдельно даже с общей границей замечаний', async () => {
		await assertIssues(['Попытка', '', ...statements, '', 'Исключение', statements[0], 'КонецПопытки;'], []);
		await assertIssues(['Попытка', ...statements, '', 'Исключение', statements[0], 'КонецПопытки;'], [
			{ line: 0, token: 'Попытка', side: 'after', count: 4 },
		]);
		await assertIssues(['TrY', '', ...statements, 'Except', '', statements[0], 'EndTry;'], [
			{ line: 6, token: 'Except', side: 'before', count: 4 },
			{ line: 6, token: 'Except', side: 'after', count: 1 },
		]);
	});

	test('Вложенный короткий блок из трёх строк даёт пять непустых строк внешнему телу', async () => {
		const inner = ['\tЕсли Условие Тогда', ...statements.slice(0, 3).map(line => `\t${line}`), '\tКонецЕсли;'];
		await assertIssues([procedure, '', ...inner, '', endProcedure], []);
		await assertIssues([procedure, inner[0], '', ...inner.slice(1), endProcedure], [
			{ line: 0, token: ')', side: 'after', count: 5 },
			{ line: 1, token: 'Тогда', side: 'after', count: 3 },
			{ line: 7, token: endProcedure, side: 'before', count: 5 },
		]);
	});

	test('Физические строки комментария и вызова входят в длину, а разделители через комментарий не прилегают к краям', async () => {
		await assertIssues([
			procedure, '\t// КонецПроцедуры', '', '\tДействие(', '\t\t1);', '', '\t// Если Условие Тогда', endProcedure,
		], [
			{ line: 0, token: ')', side: 'after', count: 4 },
			{ line: 7, token: endProcedure, side: 'before', count: 4 },
		]);
		await assertIssues([procedure, '\tПервое(); Второе();', '', '\t// Содержимое', ' \t', '\tТретье();', endProcedure], []);
	});

	test('Продолжения строкового литерала и комментарий между ними учитываются без ложных токенов', async () => {
		await assertIssues([
			procedure, '\tТекст = "КонецПроцедуры ""кавычки"" //', '\t// комментарий с кавычкой: "', ' \t',
			'\t|', '\t|EndIf #Delete";', endProcedure,
		], [
			{ line: 0, token: ')', side: 'after', count: 4 },
			{ line: 6, token: endProcedure, side: 'before', count: 4 },
		]);
		await assertIssues([
			procedure, '\tЕслиГотово = Объект.Если;', '\tТекст = "Тогда" "Except //";', "\tДатаСобытия = '20261128';",
			endProcedure,
		], []);
	});

	test('Ключевое слово в имени метки не создаёт границу блока', async () => {
		await assertIssues(['Procedure Test()', '\tGoto ~EndIf;', '', '~EndIf: Action();', '', 'EndProcedure'], [
			{ line: 5, token: 'EndProcedure', side: 'before', count: 2 },
		]);
	});

	test('Многострочные заголовки закрываются на Экспорт и Цикл, пустые строки заголовков разрешены', async () => {
		await assertIssues([
			'&НаСервере', 'Асинх Процедура Проверка(', '', '\tПараметр = 1)', '\tЭкспорт', '', ...statements.slice(0, 2), endProcedure,
		], [{ line: 4, token: 'Экспорт', side: 'after', count: 2 }]);
		await assertIssues([
			'Для Каждого Элемент Из Получить(', '', '\tАргументы[0]) Цикл // описание', '', statements[0], 'КонецЦикла;',
		], [{ line: 2, token: 'Цикл', side: 'after', count: 1 }]);
	});

	test('Экспорт переменной модуля не мешает проверке следующих методов', async () => {
		await assertIssues(['Перем Кэш Экспорт;', procedure, ...statements, endProcedure], [
			{ line: 1, token: ')', side: 'after', count: 4 },
			{ line: 6, token: endProcedure, side: 'before', count: 4 },
		]);
	});

	test('Исходные позиции UTF-16 сохраняются с BOM, табуляцией, LF и CRLF без последнего переноса', async () => {
		const lines = ['\uFEFF\tAsync Function Test(Text = "😀") Export // описание', '', '\tReturn Text;', ' \tEndFunction'];
		for (const eol of ['\n', '\r\n']) {
			await assertIssues(lines, [
				{ line: 0, token: 'Export', side: 'after', count: 1 },
			], { eol });
		}
	});

	test('Целые блоки в альтернативах препроцессора анализируются независимо, директивы входят в длину тела', async () => {
		await assertIssues([
			'#Область Пример', '#Если Клиент Тогда', '&НаКлиенте', procedure, '', statements[0], endProcedure,
			'#ИначеЕсли Сервер Тогда', 'Function Test()', '#If Server Then', ...statements.slice(0, 2), '#EndIf', 'EndFunction',
			'#Иначе', 'If Ready Then', statements[0], 'EndIf;', '#КонецЕсли', '#КонецОбласти',
		], [
			{ line: 3, token: ')', side: 'after', count: 1 },
			{ line: 8, token: ')', side: 'after', count: 4 },
			{ line: 13, token: 'EndFunction', side: 'before', count: 4 },
		]);
	});

	test('Однострочные и смешанные тела не требуют разворачивания, соседнее тело всё равно проверяется', async () => {
		await assertIssues([
			'Если Готово Тогда Первое(); КонецЕсли;', 'Если Еще Тогда Второе();', '', statements[0], '', 'КонецЕсли;',
			'While Ready Do', '', '\tДействие(); EndDo;', 'If Ready Then // описание', '', statements[0], '', 'EndIf; // конец',
		], [
			{ line: 9, token: 'Then', side: 'after', count: 1 },
			{ line: 13, token: 'EndIf', side: 'before', count: 1 },
		]);
	});

	for (const [label, lines] of [
		['незакрытая строка', ['Текст = "КонецЕсли']],
		['незакрытый блок', ['Пока Условие Цикл', statements[0]]],
		['несовместимое окончание', ['Пока Условие Цикл', 'КонецЕсли;']],
		['повторный переход ветви', ['Если Условие Тогда', 'Иначе', 'Иначе', 'КонецЕсли;']],
		['незавершённый заголовок', ['Если Условие', 'КонецЕсли;']],
		['не закрыт индекс в заголовке', ['If Values[Index Then', '', statements[0], 'EndIf;']],
		['заголовок разорван препроцессором', ['If Ready', '#If Client Then', 'Then', '#EndIf', 'EndIf;']],
		['директива отделяет Async от объявления метода', ['Async', '#If Client Then', 'Procedure Test()', 'EndProcedure', '#EndIf']],
		['обычный блок пересекает альтернативы', ['#Если Клиент Тогда', 'Если Условие Тогда', '#Иначе', 'КонецЕсли;', '#КонецЕсли']],
		['смена BSL-ветви без изменения глубины стека', ['Если Условие Тогда', '#Если Клиент Тогда', 'Иначе', '#Иначе', 'Иначе', '#КонецЕсли', 'КонецЕсли;']],
		['специальная директива вставки', ['#Insert', statements[0], '#EndInsert']],
		['специальная директива удаления', ['#Удаление', statements[0], '#КонецУдаления']],
	] as const) {
		test(`Накопленные замечания отбрасываются: ${label}`, async () => {
			const context = contextFor([procedure, ...statements, endProcedure, ...lines].join('\n'));
			assert.deepEqual(await rule.check(context), { status: 'skipped' });
		});
	}

	test('Ошибка общего анализатора передаётся движку, несовместимость выявляется при загрузке', async () => {
		const failure = new Error('Снимок недоступен');
		await assert.rejects(rule.check({ ...contextFor(), analyzeBsl: async () => { throw failure; } }), failure);
		assert.throws(() => exportedRule({ ...rule, requires: ['unknownAnalyzer'] }), /unknownAnalyzer/u);
	});

	test('Отмена до анализа исключает его вызов, отмена при анализе исключает результат', async () => {
		const context = contextFor([procedure, ...statements, endProcedure].join('\n'));
		const cancellation = { isCancellationRequested: true };
		let calls = 0;
		const analyze = async () => {
			calls++;
			cancellation.isCancellationRequested = true;
			return context.analyzeBsl();
		};
		const check = () => rule.check({ ...context, ...ruleCancellation(cancellation), analyzeBsl: analyze });
		await assert.rejects(check(), /Операция отменена/u);
		assert.equal(calls, 0);
		cancellation.isCancellationRequested = false;
		await assert.rejects(check(), /Операция отменена/u);
		assert.equal(calls, 1);
	});

	test('Отмена между телами прерывает проверку без выдачи частичного результата', async () => {
		const context = contextFor(['Try', ...statements, 'Except', ...statements, 'EndTry;'].join('\n'));
		let checks = 0;
		const cancellation = { get isCancellationRequested() { return ++checks === 4; } };
		await assert.rejects(rule.check({ ...context, ...ruleCancellation(cancellation) }), /Операция отменена/u);
	});

	test('Повторный запуск сохраняет порядок, anchors и неизменный снимок', async () => {
		const text = ['Try', '', ...statements, 'Except', '', statements[0], 'EndTry;'].join('\n');
		const context = contextFor(text);
		const snapshot = await context.read();
		const first = await rule.check(context);
		assert.ok(Array.isArray(first));
		const range = { start: { line: 6, character: 0 }, end: { line: 6, character: 6 } };
		assert.deepEqual(first, [
			{ message: 'После заголовка «Except» лишние пустые строки: непустых строк в теле — 1, порог — 3.',
				location: { uri, range }, anchor: 'except:6:0:after-header' },
			{ message: 'Перед «Except» нужна пустая строка: непустых строк в теле — 4, порог — 3.',
				location: { uri, range }, anchor: 'try:0:0:before-boundary' },
		]);
		assert.deepEqual(await rule.check(context), first);
		assert.equal(await context.read(), snapshot);
		assert.equal(snapshot.text, text);
		assert.equal(context.target.uri, uri);
		assert.equal(context.cancellation.isCancellationRequested, false);
	});
});
