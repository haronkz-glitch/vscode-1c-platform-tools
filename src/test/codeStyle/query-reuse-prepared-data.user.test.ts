import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { analyzeQueries } from '../../features/codeStyle/analysis/sdbl/analyzeQueries';
import { analyzeQuerySemantics } from '../../features/codeStyle/analysis/sdbl/analyzeQuerySemantics';
import { unwrapGroups } from '../../features/codeStyle/analysis/sdbl/syntax/queryExpressions';
import type { QueryExpression } from '../../features/codeStyle/analysis/sdbl/syntax/types';
import type { QueryPackagesSelection } from '../../features/codeStyle/contracts/query';
import type { RuleCheckResult } from '../../features/codeStyle/contracts/diagnostics';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { validateRule } from '../../features/codeStyle/core/ruleCatalog/validateRule';
import { goods, items, partners, queryLiteral, queryModule, queryPackages, rangeText, readSchema, token, uri } from './queryNameFixture';
import { ruleCancellation } from './ruleCancellation';

type Context = ReturnType<typeof ruleCancellation> & {
	sdbl: {
		packages(options?: QueryPackagesSelection): Promise<ReturnType<typeof queryPackages>>;
		unwrapGroups(expression: QueryExpression): QueryExpression;
	};
};
type Rule = Omit<RuleDefinition, 'check'> & { check(context: Context): Promise<RuleCheckResult> };
type Finding = readonly [table: string, reads: number, line: number];
const rule = createRequire(__filename)(path.resolve(__dirname, '../../..', 'user-rules', 'query-reuse-prepared-data.js')) as Rule;
const conditions = { include: { semantics: { facts: ['conditions'] } } };
const supply = 'Документ.Поставка';
const a = 'SELECT А.Код FROM ' + items + ' AS А WHERE А.Код = &Код';
const b = 'SELECT B.Code FROM Catalog.Номенклатура AS B WHERE &код = B.Code';
const packageOf = (...queries: string[]) => queries.join(';\n');

async function contextFor(text: string) {
	const syntax = await analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
	const calls: (QueryPackagesSelection | undefined)[] = [];
	const context: Context = {
		...ruleCancellation(token),
		sdbl: {
			unwrapGroups: expression => unwrapGroups(expression, context.checkCancellation),
			async packages(options) {
				calls.push(options);
				if (options === undefined) { return queryPackages(syntax, {}); }
				assert.deepEqual(options, conditions);
				const semantic = await analyzeQuerySemantics(syntax, token, readSchema, undefined, ['conditions']);
				return queryPackages(semantic, options);
			},
		},
	};
	return { context, calls, syntax };
}

async function runModule(text: string, expected: readonly Finding[], semantic: boolean, partial = false) {
	const { context, calls, syntax } = await contextFor(text);
	assert.equal(syntax.status, 'ready', text);
	const result = await rule.check(context);
	assert.deepEqual(calls, semantic ? [undefined, conditions] : [undefined], text);
	if (partial) {
		assert.ok('issues' in result, text);
		assert.deepEqual(result.unchecked?.map(({ code, reason }) => [code, !!reason]), [['query-reuse-incomplete', true]], text);
	} else { assert.ok(Array.isArray(result), JSON.stringify(result)); }
	const issues = 'issues' in result ? result.issues : result;
	assert.ok(Array.isArray(issues), text);
	assert.deepEqual(issues.map(issue => [
		issue.location.uri, rangeText(text, issue.location.range), issue.location.range.start.line, issue.fix,
	]), expected.map(([table, , line]) => [uri, table, line, undefined]), text);
	issues.forEach((issue, index) => {
		assert.ok(issue.message.includes(expected[index][0]), issue.message);
		assert.ok(issue.message.includes('Количество чтений: ' + expected[index][1] + '.'), issue.message);
		assert.match(issue.message, /во временную таблицу или переиспользуйте существующую подходящую/u);
	});
}

const run = (query: string, expected: readonly Finding[], semantic: boolean, partial = false) =>
	runModule(queryModule(query), expected, semantic, partial);

suite('Code Style #150: повторная выборка данных в пакетных запросах', () => {
	test('манифест API3, пользовательское правило стиля на Worker без автоисправления', () => {
		validateRule(rule);
		assert.deepEqual([rule.id, rule.apiVersion, rule.execution, rule.requires, rule.area,
			rule.sourceKinds, rule.category, rule.defaultEnabled, rule.defaultSeverity],
		['query-reuse-prepared-data', 3, 'worker', ['sdbl.packages', 'sdbl.unwrapGroups', 'checkCancellation'],
			'queries', ['bsl'], 'style', true, 'warning']);
		assert.equal(rule.options, undefined);
		assert.equal(rule.fix, undefined);
		assert.ok(rule.documentation && rule.changes);
	});

	test('одна рекомендация на втором чтении: aliases, RU/EN, AND, диапазон, дополнительные JOIN и отбор', async () => {
		await run(packageOf(
			'SELECT А.Код FROM ' + items + ' AS А WHERE А.Код = &Код AND А.Наименование >= &Имя',
			'SELECT B.Description, K.Наименование FROM Catalog.Номенклатура AS B LEFT JOIN ' + partners +
				' AS K ON B.Поставщик = K.Ссылка WHERE &Имя <= B.Description AND (&код = B.Code) AND K.Наименование = &ИмяК',
			'SELECT DISTINCT N.Наименование FROM ' + items + ' AS N WHERE N.Наименование >= &Имя AND N.Код = &Код',
		), [['Catalog.Номенклатура', 3, 2]], true);
	});

	test('шапка и табличная часть — отдельные группы; учитывается обычный SELECT INTO', async () => {
		const header = 'SELECT Д.Номер FROM ' + supply + ' AS Д WHERE Д.Номер = &Номер';
		const lines = 'SELECT Т.Количество FROM ' + goods + ' AS Т WHERE Т.Ссылка = &Документ';
		await run(packageOf(header.replace('FROM', 'INTO Подготовка FROM'), lines, header, lines),
			[[supply, 2, 3], [goods, 2, 4]], true);
		await run(packageOf(a, b), [['Catalog.Номенклатура', 2, 2]], true);
	});

	test('не смешивает разные исходные наборы и неподдерживаемые формы SELECT', async () => {
		const selfJoin = 'SELECT А.Код FROM ' + items + ' AS А JOIN Catalog.Номенклатура AS B ON А.СамТовар = B.Ссылка WHERE А.Код = &Код';
		const join = 'SELECT A.Код FROM ' + items + ' AS A LEFT JOIN ' + partners + ' AS B ON A.Поставщик = B.Ссылка WHERE A.Код = &Код';
		const prepared = 'SELECT А.Код INTO Подготовка FROM ' + items + ' AS А WHERE А.Код = &Код';
		const readPrepared = 'SELECT P.Код FROM Подготовка AS P WHERE P.Код = &Код';
		const virtual = 'SELECT O.Номенклатура FROM РегистрНакопления.ОстаткиТоваров.Остатки() AS O WHERE O.Номенклатура = &Товар';
		const cases: readonly [string, string, boolean][] = [
			['одно чтение с несколькими JOIN', join.replace(' WHERE', ' LEFT JOIN ' + supply + ' AS D ON D.Номер = B.Код WHERE'), false],
			['разные параметры', packageOf(a, b.replace('&код', '&Другой')), true],
			['дополнительное условие', packageOf(a, b + ' AND B.Description = &Имя'), true],
			['строки различного регистра', packageOf(a.replace('&Код', '"a"'), b.replace('&код', '"A"')), true],
			['самосоединение', packageOf(a, selfJoin), true],
			['несколько корней', packageOf(a, a.replace(' WHERE', ', ' + partners + ' AS B WHERE')), false],
			['неподтверждённый общий предикат', packageOf(a, b + ' AND &Флаг'), true],
			['OR по исходному полю', packageOf(a, b + ' OR B.Code = &Другой'), true],
			['неоднозначное поле', packageOf(a, join.replace('A.Код = &Код', 'Код = &Код')), true],
			['зависимость от соединённого источника', packageOf(a, join.replace('A.Код = &Код', 'A.Код = B.Код')), true],
			['уже подготовленная таблица', packageOf(prepared, readPrepared, readPrepared), false],
			['виртуальная таблица', packageOf(virtual, virtual), false],
			['разные РАЗРЕШЕННЫЕ', packageOf(a, b.replace('SELECT', 'SELECT ALLOWED')), false],
			['ПЕРВЫЕ', packageOf(a, b.replace('SELECT', 'SELECT TOP 1')), false],
			['ДЛЯ ИЗМЕНЕНИЯ', packageOf(a, b + ' FOR UPDATE'), false],
			['ДОБАВИТЬ', packageOf(a, b.replace('FROM', 'ADD Подготовка FROM')), false],
			['UNION', packageOf(a, b + ' UNION ALL SELECT 1'), false],
			['RIGHT JOIN', packageOf(a, join.replace('LEFT JOIN', 'RIGHT JOIN')), false],
			['вложенный запрос', packageOf(a, b + ' AND B.Code IN (SELECT K.Код FROM ' + partners + ' AS K)'), true],
		];
		for (const [name, query, semantic] of cases) {
			try { await run(query, [], semantic); } catch (error) { throw new Error(name, { cause: error }); }
		}
		await runModule('Procedure Test()\nQ = ' + queryLiteral(a) + ';\nR = ' + queryLiteral(b) + ';\nEndProcedure', [], false);
	});

	test('недостающие факты не уничтожают подтверждённый результат соседнего пакета', async () => {
		const missing = 'SELECT X.Код FROM Catalog.Отсутствует AS X WHERE X.Код = &Код';
		await run(packageOf(missing, missing), [], true, true);
		await runModule('Procedure Test()\nQ = ' + queryLiteral(packageOf(a, b)) +
			';\nR = ' + queryLiteral(packageOf(missing, missing)) + ';\nS = "SELECT (";\nEndProcedure',
		[['Catalog.Номенклатура', 2, 2]], true, true);
	});

	test('несогласованная версия, пропуск, ошибка и отмена не дают ложного успешного результата', async () => {
		const { context } = await contextFor(queryModule(packageOf(a, b)));
		const versions = await rule.check({
			...context, sdbl: { ...context.sdbl, packages: async options => {
				const result = await context.sdbl.packages(options);
				return options && result.status === 'ready' ? { ...result, sourceVersion: '2' } : result;
			} },
		});
		assert.ok('issues' in versions);
		assert.deepEqual(versions.issues, []);
		assert.deepEqual(versions.unchecked?.map(reason => reason.code), ['query-reuse-incomplete']);
		const skipped = await contextFor('Procedure Broken()');
		assert.deepEqual(await rule.check(skipped.context), { status: 'skipped' });
		const failure = Error('Ошибка анализа');
		await assert.rejects(rule.check({ ...context, sdbl: { ...context.sdbl, packages: async () => { throw failure; } } }),
			error => error === failure);
		const cancelled = Error('Отменено');
		await assert.rejects(rule.check({ ...context, checkCancellation() { throw cancelled; } }), error => error === cancelled);
	});
});
