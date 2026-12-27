import * as assert from 'node:assert/strict';
import { validateRule } from '../../features/codeStyle/core/ruleCatalog/validateRule';
import { queryLiteral, rangeText } from './queryNameFixture';
import { assertCancellation115, check115, checkReady115, checkCommonExtractor115, checkExtractor115, findings115, query115, queryRule, ready115 } from './task115QueryFixture';

const rule = queryRule('query-subquery-in-join-condition');
const sub = '(SELECT X FROM V)';
const join = 'SELECT T.X FROM T JOIN U ON ';
const message = 'В условии соединения ПО используется вложенный запрос (стандарт №656). ' +
	'Подготовьте его результат отдельно, например во временной таблице, и соедините по полям.';

suite('Code Style #115 A: вложенный запрос в условии соединения', () => {
	test('A1: примеры стандарта и типы JOIN с точной диагностикой', async () => {
		const bad = '(\nВЫБРАТЬ МАКСИМУМ(История.Период)\nИЗ РегистрСведений.Цены КАК История\n' +
			'ГДЕ История.Номенклатура = Заказы.Номенклатура\nИ История.Период <= Заказы.Дата)';
		const issue = await query115(rule, 'ВЫБРАТЬ Заказы.Ссылка КАК Заказ, Цены.Цена КАК Цена\n' +
			'ИЗ Документ.Заказ КАК Заказы ЛЕВОЕ СОЕДИНЕНИЕ РегистрСведений.Цены КАК Цены\n' +
			'ПО Цены.Номенклатура = Заказы.Номенклатура И Цены.Период В ' + bad, [bad]);
		assert.equal(issue[0].message, message);
		await query115(rule, 'ВЫБРАТЬ Заказы.Ссылка КАК Заказ, Заказы.Номенклатура КАК Номенклатура, ' +
			'МАКСИМУМ(Цены.Период) КАК ПериодЦены ПОМЕСТИТЬ ВТ_ДатыЦен ' +
			'ИЗ Документ.Заказ КАК Заказы ЛЕВОЕ СОЕДИНЕНИЕ РегистрСведений.Цены КАК Цены ' +
			'ПО Заказы.Номенклатура = Цены.Номенклатура И Цены.Период <= Заказы.Дата ' +
			'СГРУППИРОВАТЬ ПО Заказы.Ссылка, Заказы.Номенклатура; ' +
			'ВЫБРАТЬ Даты.Заказ КАК Заказ, Цены.Цена КАК Цена ИЗ ВТ_ДатыЦен КАК Даты ' +
			'ЛЕВОЕ СОЕДИНЕНИЕ РегистрСведений.Цены КАК Цены ПО Цены.Номенклатура = Даты.Номенклатура ' +
			'И Цены.Период = Даты.ПериодЦены', []);
		for (const kind of ['INNER', 'lEfT', 'RIGHT', 'FULL']) {
			const issues = await query115(rule, `SeLeCt T.X FrOm T ${kind} JoIn U oN T.X iN ${sub}`, [sub]);
			assert.equal(issues[0].message, message);
		}
	});

	test('A5: UNION, два литерала, несколько инструкций и разные нарушения', async () => {
		const first = 'SELECT X INTO ВТ_X FROM V UNION ALL ' + join + 'T.X IN ' + sub + '; DROP ВТ_X; ' +
			'SELECT X FROM V UNION ' + join + 'T.X IN (SELECT X FROM W)';
		const text = ['Procedure Test()', 'Q = ' + queryLiteral(first) + ';',
			'Q2 = ' + queryLiteral(join + 'T.X IN ' + sub) + ';', 'EndProcedure'].join('\n');
		await check115(rule, text, [sub, '(SELECT X FROM W)', sub], {}, 2);
	});

	test('A6: граница extractor, смешанные пакеты, пустой и skipped', async () => {
		const query = join + 'T.X IN ' + sub;
		await check115(rule, 'Procedure Test()\n// Q = ' + queryLiteral(query) + ';\nEndProcedure', [], {}, 0);
		await checkExtractor115(rule, query, [sub]);
		await query115(rule, 'SELECT "SELECT ПО" AS Text FROM V', []);
		await checkCommonExtractor115([rule, queryRule('query-intermediate-names')]);
	});

	test('A7–A8: UTF-16, диапазон DTO, повтор объектов и отмена', async () => {
		const escaped = '(SELECT ""😀"" AS Label\nFROM V)';
		for (const newline of ['\n', '\r\n']) {
			const text = ('Procedure Test()\nS = "😀"; Q = ' +
				queryLiteral(join + 'T.X IN (SELECT "😀" AS Label\nFROM V) AND U.X IN ' + sub) +
				';\nEndProcedure').replaceAll('\n', newline);
			const result = await ready115(text);
			const actual = await checkReady115(rule, text, result, [escaped, sub]);
			const instruction = result.model.packages[0].instructions[0];
			assert.equal(instruction.kind, 'select');
			const source = instruction.first.sources[0];
			assert.equal(source.kind, 'join');
			assert.equal(source.condition.kind, 'binary');
			const nodes = [source.condition.left, source.condition.right].map(expr => {
				assert.equal(expr.kind, 'membership');
				assert.equal(expr.right.kind, 'subquery');
				return expr.right;
			});
			assert.deepEqual(actual.map(i => i.location.range), nodes.map(n => n.range));
			assert.equal(rangeText(text, nodes[0].range), escaped);
			const original = result.model.packages[0];
			const copies = { ...result, model: { ...result.model, packages: [original, structuredClone(original), original] } };
			assert.deepEqual(await findings115(rule, copies), actual);
			await assertCancellation115(rule, result);
		}
	});

	test('A9: манифест независимого правила, стандарт №656 и отсутствие автоправки', () => {
		validateRule(rule);
		assert.deepEqual([rule.apiVersion, rule.version, rule.minPlatformToolsVersion, rule.requires, rule.execution,
			rule.sourceKinds, rule.area, rule.category, rule.defaultSeverity, rule.defaultEnabled, rule.showSuccessBadge],
		[3, '1.1.0', '0.9.40-rev23', ['analyzeQuerySyntax','checkCancellation'], 'worker',
			['bsl'], 'queries', 'performance', 'warning', true, false]);
		assert.ok(rule.references?.some(r => r.url.includes('i8100656') && r.points?.length === 0));
		assert.ok(rule.documentation && rule.changes && rule.title && rule.description);
		assert.equal(rule.options, undefined);
		assert.equal(rule.fix, undefined);
	});
});
