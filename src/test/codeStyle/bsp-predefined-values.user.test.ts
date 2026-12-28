import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import type { RuleContext } from '../../features/codeStyle/contracts/rule';
import type { RuleIssue } from '../../features/codeStyle/contracts/diagnostics';
import { exportedRule } from '../../features/codeStyle/userRules/ruleModule';
import { observeSyntax, bspContext as contextFor } from './bspRuleHelpers';
import { token } from './helpers';
import { ruleCancellation } from './ruleCancellation';

const { rule, execution } = exportedRule(createRequire(__filename)(path.resolve(__dirname, '../../..', 'user-rules', 'bsp-predefined-values.js')));
const call = 'ПредопределенноеЗначение';
const lookup = `${call}(Имя);`;
const clientFlags = { clientManagedApplication: true, clientOrdinaryApplication: false, server: false, externalConnection: false };
const formModule = 'CommonForms/Проверка/Ext/Form/Module.bsl';

async function assertIssues(lines: readonly string[], expected: readonly number[], context: RuleContext, spelling = call): Promise<void> {
	const raw = await rule.check(context);
	const result = 'issues' in raw ? raw.issues : raw;
	assert.ok(Array.isArray(result), JSON.stringify(result));
	const issues: readonly RuleIssue[] = result;
	assert.deepEqual(issues.map(({ location }) => location), expected.map(line => {
		const character = lines[line].indexOf(spelling);
		assert.ok(character >= 0, lines[line]);
		return { uri: context.target.uri, range: { start: { line, character }, end: { line, character: character + spelling.length } } };
	}), JSON.stringify(lines));
	for (const issue of issues) {
		assert.equal(issue.fix, undefined);
		assert.match(issue.message, /ОбщегоНазначенияКлиент\.ПредопределенныйЭлемент/u);
	}
}

suite('Code Style: пользовательское правило bsp-predefined-values', () => {
	test('Плоское правило API 3, Worker, предупреждение без параметров', () => {
		assert.deepEqual(
			[rule.apiVersion, rule.version, rule.minPlatformToolsVersion, rule.id, rule.area, rule.category, rule.sourceKinds,
				rule.defaultEnabled, rule.defaultSeverity, execution, rule.options],
			[3, '1.2.1', '0.9.40-rev19', 'bsp-predefined-values', 'bsl', 'style', ['bsl'], true, 'warning', 'worker', undefined],
		);
		assert.deepEqual(rule.requires, ['bsl.callSites', 'checkCancellation', 'bsl.moduleInfo', 'bsl.readCommonModuleFlags']);
	});

	for (const [spelling, first, second, header, returnWord, end] of [
		['пРеДоПрЕдЕлЕнНоЕзНаЧеНиЕ', '"Перечисление.Состояния.Утвержден"', '"Справочник.Товары.ПустаяСсылка"',
			['&НаКлиенте', 'Функция Получить()'], 'Возврат', 'КонецФункции'],
		['pReDeFiNeDvAlUe', '"BusinessProcess.Approval.RoutePoint.Review"', 'Prefix + Name',
			['&AtClient', 'Function GetValue()'], 'Return', 'EndFunction'],
	] as const) {
		test(`Выделяет только имя ${spelling} независимо от аргумента вызова`, async () => {
			const lines = [...header, `    A = ${spelling} // перенос вызова`, `        (${first});`,
				`    ${returnWord} ${spelling}(${second});`, end];
			await assertIssues(lines, [2, 4], contextFor(lines, { relative: formModule }), spelling);
		});
	}

	test('Учитывает подтверждённый клиентский контекст и пропускает допустимые конструкции', async () => {
		const methods = [
			'&AtServerNoContext', 'Procedure ServerMethod()', lookup, 'EndProcedure',
			'&НаКлиентеНаСервереБезКонтекста', 'Процедура ОбеСтороны()', lookup, 'КонецПроцедуры',
			'&НаКлиенте', 'Процедура Клиент()', lookup,
			'    ОбщегоНазначенияКлиент.ПредопределенныйЭлемент(Имя);',
			'    Объект.', `        ${lookup}`,
			'    PredefinedValue(Имя);',
			`    S = "${lookup}"; // ${lookup}`,
			`    ${call}Обертка(Имя);`,
			'КонецПроцедуры',
			'&НаКлиенте', 'Функция PREDEFINEDVALUE(Имя)', 'КонецФункции',
		];
		await assertIssues(methods, [10], contextFor(methods, { relative: formModule }));

		const contexts = [
			[{ relative: 'Ext/ManagedApplicationModule.bsl' }, [1]],
			[{ name: 'СвойСервер', format: 'edt', flags: clientFlags }, [1]],
			[{ name: 'СвойКлиент', flags: { server: true } }, []],
			[{ name: 'Клиент', flags: undefined }, []],
		] as const;
		const lines = ['Процедура Выполнить()', lookup, 'КонецПроцедуры'];
		for (const [fixture, expected] of contexts) {
			await assertIssues(lines, expected, contextFor(lines, fixture));
		}

		const branches = ['Процедура Выполнить()',
			...['#If Client Then', '#Если Клиент Тогда', '#If Server Then', '#Если Сервер Тогда'].flatMap(condition =>
				[condition, lookup, '#EndIf']),
			'#Если ТонкийКлиент Тогда', lookup, '#Иначе', lookup, '#КонецЕсли',
			'#If ThinClient And And Then', lookup, '#EndIf', 'КонецПроцедуры',
		];
		await assertIssues(branches, [14], contextFor(branches, {
			name: 'Общий', flags: { ...clientFlags, server: true },
		}));
		await assertIssues(branches, [], contextFor(branches, {
			name: 'ОбщийОбычногоПриложения', flags: { ...clientFlags, clientManagedApplication: false, clientOrdinaryApplication: true, server: true },
		}));

		const thinClientBranch = ['#If ThinClient Then', lookup, '#EndIf'];
		const form = [...thinClientBranch, 'Процедура Выполнить()', ...thinClientBranch, 'КонецПроцедуры'];
		await assertIssues(form, [1], contextFor(form, { relative: formModule }));

		const external = ['Процедура Выполнить()', lookup,
			'#Если ВнешнееСоединение Тогда', lookup, '#Иначе', lookup, '#КонецЕсли', 'КонецПроцедуры',
		];
		await assertIssues(external, [5], contextFor(external, {
			name: 'Общий', flags: { ...clientFlags, externalConnection: true },
		}));
	});

	test('Пропускает чтение в неклиентской ветви, повторно использует свойства и передаёт ошибку и отмену', async () => {
		const fixture = { name: 'Общий', format: 'edt', flags: clientFlags } as const;
		const lines = ['#If ExternalConnection Or MobileAppServer Then', lookup, '#EndIf'];
		const excluded = contextFor(lines, fixture);
		await assertIssues(lines, [], {
			...excluded, bsl: { ...excluded.bsl, readCommonModuleFlags: async () => assert.fail('Ветвь исключает клиент') },
		});
		const calls = [lookup, lookup];
		const ready = contextFor(calls, fixture);
		let reads = 0;
		await assertIssues(calls, [0, 1], {
			...ready, bsl: { ...ready.bsl, readCommonModuleFlags: async () => { reads++; return ready.bsl.readCommonModuleFlags(); } },
		});
		assert.equal(reads, 1);
		const error = new Error('Ошибка чтения MDO');
		await assert.rejects(async () => rule.check({
			...ready, bsl: { ...ready.bsl, readCommonModuleFlags: async () => { throw error; } },
		}), error);
		const cancellation = { ...token, isCancellationRequested: false };
		await assert.rejects(async () => rule.check({
			...ready, ...ruleCancellation(cancellation),
			bsl: { ...ready.bsl, readCommonModuleFlags: async () => { cancellation.isCancellationRequested = true; return undefined; } },
		}), { code: 'cancelled' });
	});

	test('Исключает только тело исходной функции БСП базовой конфигурации', async () => {
		for (const [name, format, extension, excluded] of [
			['ОбщегоНазначенияКлиент', 'designer', false, true],
			['оБщегОНазначениЯКлиент', 'edt', false, true],
			['ОбщегоНазначенияКлиентСлужебный', 'designer', false, false],
			['ОбщегоНазначенияКлиент', 'designer', true, false],
		] as const) {
			const lines = [
				'&AtClient', extension ? '&Before("ПредопределенныйЭлемент")' : '',
				'Функция прЕДОпределенныйЭлемент(Имя)', lookup, 'КонецФункции',
				'&AtClient', 'Функция ПредопределенныйЭлементОбертка(Имя)', lookup, 'КонецФункции',
			];
			await assertIssues(lines, excluded ? [7] : [3, 7], contextFor(lines, { name, format, extension, flags: clientFlags }));
		}
	});

	test('Один раз запрашивает общий анализ, передаёт штатный пропуск и учитывает отмену', async () => {
		const context = contextFor(['&AtClient', 'Procedure Text()', lookup, '    S = "Незавершённая строка', 'EndProcedure'],
			{ relative: formModule });
		let analyses = 0;
		assert.deepEqual(await rule.check({ ...context, bsl: { ...context.bsl, callSites: observeSyntax(context, () => { analyses++; }) } }),
			{ status: 'skipped' });
		assert.equal(analyses, 1);

		const ready = contextFor(['&AtClient', 'Procedure Text()', lookup, 'EndProcedure'], { relative: formModule });
		const cancellation = { ...token, isCancellationRequested: false };
		await assert.rejects(async () => rule.check({ ...ready, ...ruleCancellation(cancellation), bsl: { ...ready.bsl, callSites: observeSyntax(ready, () => { cancellation.isCancellationRequested = true; }) } }), /отменена/iu);
	});
});
