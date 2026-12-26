import * as assert from 'node:assert/strict';
import type { QuerySubquery } from '../../features/codeStyle/analysis/sdbl/syntax/types';
import { validateRule } from '../../features/codeStyle/core/ruleCatalog/validateRule';
import { queryLiteral, queryModule, rangeText } from './queryNameFixture';
import { assertCancellation115, check115, findings115, parse115, query115, queryRule, ready115 } from './task115QueryFixture';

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

	test('A2: логические группы, tuple, CASE, разные JOIN', async () => {
		const conditions = [
			`(T.X = 1 OR NOT (T.X IN ${sub})) AND U.X > 2`,
			`T.X NOT IN ${sub}`,
			'T.X IN HIERARCHY (SELECT X FROM V)',
			'(T.X, U.X) IN (SELECT X, Y FROM V)',
			`CASE WHEN T.X IN ${sub} THEN 1 ELSE 2 END = U.X`,
		];
		for (const condition of conditions) {
			const expected = condition.includes('SELECT X, Y') ? '(SELECT X, Y FROM V)' : sub;
			await query115(rule, join + condition, [expected]);
		}
		await query115(rule, join + `T.X IN ${sub} AND U.X IN (SELECT X FROM W)`, [sub, '(SELECT X FROM W)']);
		await query115(rule, join + `T.X IN ${sub} LEFT JOIN Z ON Z.X IN (SELECT X FROM W)`, [sub, '(SELECT X FROM W)']);
	});

	test('A3: разрешённые выражения и источники, но ВТ внутри ON не исключение', async () => {
		for (const q of [
			join + 'T.X = U.X',
			join + 'T.X IN (&List)',
			join + 'T.X IN (1, 2)',
			'SELECT T.X FROM T JOIN (SELECT X FROM V WHERE X IN (SELECT X FROM W)) AS U ON T.X = U.X',
			'SELECT T.X FROM T JOIN InformationRegister.Prices.SliceLast(&Date, X IN (SELECT X FROM V)) AS U ON T.X = U.X',
			'SELECT T.X FROM T JOIN U ON T.X = U.X JOIN Z ON U.X = Z.X',
			'SELECT X FROM T WHERE X IN (SELECT X FROM V)',
			'SELECT X FROM T GROUP BY X HAVING X IN (SELECT X FROM V)',
			'SELECT CASE WHEN X IN (SELECT X FROM V) THEN 1 ELSE 2 END FROM T',
			'SELECT X FROM T ORDER BY X IN (SELECT X FROM V)',
			'SELECT X FROM T TOTALS BY X IN (SELECT X FROM V)',
		]) { await query115(rule, q, []); }
		const result = await ready115(queryModule(join + 'T.X IN (&List)'));
		const instruction = result.model.packages[0].instructions[0];
		assert.equal(instruction.kind, 'select');
		const source = instruction.first.sources[0];
		assert.equal(source.kind, 'join');
		assert.equal(source.condition.kind, 'membership');
		assert.equal(source.condition.right.kind, 'list');
		assert.equal(source.condition.right.items[0].kind, 'parameter');
		await query115(rule, 'SELECT X INTO ВТ_X FROM V; ' + join + 'T.X IN (SELECT X FROM ВТ_X)', ['(SELECT X FROM ВТ_X)']);
	});

	test('A4: границы собственного ON и shared DTO сортировки/итогов', async () => {
		const inWhere = '(SELECT X FROM V WHERE X IN (SELECT X FROM W))';
		const nested = `(SELECT T.X FROM T JOIN U ON T.X IN ${sub})`;
		await query115(rule, join + 'T.X IN ' + inWhere, [inWhere]);
		await query115(rule, join + 'T.X IN ' + nested, [nested, sub]);
		for (const q of [
			'SELECT X FROM Outer WHERE X IN ' + nested,
			'SELECT X FROM ' + nested + ' AS Alias',
			'SELECT X FROM InformationRegister.Prices.SliceLast(&Date, X IN ' + nested + ')',
			'SELECT X FROM Outer ORDER BY X IN ' + nested,
			'SELECT X FROM Outer TOTALS BY X IN ' + nested,
		]) { await query115(rule, q, [sub]); }
		const text = queryModule('SELECT X FROM Outer ORDER BY X IN ' + nested + ' TOTALS BY X IN ' + nested);
		const result = await ready115(text);
		const select = result.model.packages[0].instructions[0];
		assert.equal(select.kind, 'select');
		const [sort, totals] = select.additionalClauses;
		const order = sort.ordering?.[0].expression;
		const group = totals.totals?.groups[0].expression;
		assert.ok(order?.kind === 'membership' && group?.kind === 'membership');
		assert.strictEqual(sort.subqueries[0], order.right);
		assert.strictEqual(totals.subqueries[0], group.right);
		await check115(rule, text, [sub, sub]);
	});

	test('A5: UNION, два литерала, несколько инструкций и разные нарушения', async () => {
		const first = 'SELECT X INTO ВТ_X FROM V UNION ALL ' + join + 'T.X IN ' + sub + '; DROP ВТ_X; ' +
			'SELECT X FROM V UNION ' + join + 'T.X IN (SELECT X FROM W)';
		const text = ['Procedure Test()', 'Q = ' + queryLiteral(first) + ';',
			'Q2 = ' + queryLiteral(join + 'T.X IN ' + sub) + ';', 'EndProcedure'].join('\n');
		await check115(rule, text, [sub, '(SELECT X FROM W)', sub], {}, 2);
	});

	test('A6: граница extractor, смешанные пакеты, пустой и skipped', async () => {
		const literal = queryLiteral(join + 'T.X IN ' + sub);
		const module = (line: string) => 'Procedure Test()\n' + line + '\nEndProcedure';
		for (const line of [
			'// Q = ' + literal + ';',
			'Q = ' + literal + ' + Suffix;',
			'Q = StrReplace(Identity(' + literal + '), "A", "B");',
		]) { await check115(rule, module(line), [], {}, 0); }
		await check115(rule, module('Q = Identity(' + literal + ') + Suffix;'), [sub]);
		await query115(rule, 'SELECT "SELECT ПО" AS Text FROM V', []);
		await check115(rule, module('A = "SELECT (";\nQ = ' + literal + ';'), [sub], {}, 1, 1);
		assert.deepEqual(await findings115(rule, await ready115(module('A = "SELECT (";'), 0, 1)), {status: 'skipped'});
		assert.deepEqual(await findings115(rule, await ready115(module(''), 0)), []);
		assert.deepEqual(await findings115(rule, await parse115('Procedure Broken()')), {status: 'skipped'});
	});

	test('A7–A8: UTF-16, диапазон DTO, повтор объектов и отмена', async () => {
		const escaped = '(SELECT ""😀"" AS Label\nFROM V)';
		for (const newline of ['\n', '\r\n']) {
			const text = ('Procedure Test()\nS = "😀"; Q = ' +
				queryLiteral(join + 'T.X IN (SELECT "😀" AS Label\nFROM V) AND U.X IN ' + sub) +
				';\nEndProcedure').replaceAll('\n', newline);
			const actual = await check115(rule, text, [escaped, sub]);
			const result = await ready115(text);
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
			// Same node is present outside and inside a JOIN condition. It must be visited in both contexts.
			const shared = nodes[0] as QuerySubquery;
			const branch = { ...instruction.first, where: { ...source.condition.left, right: shared } } as typeof instruction.first;
			assert.deepEqual(await findings115(rule, {...result, model: {...result.model, packages:[
				{...original, instructions:[{...instruction, first:branch}]},
			]}}), actual);
			let deep: unknown = source.condition;
			for (let n = 0; n < 15000; n++) { deep = { kind: 'group', expression: deep }; }
			const deepSource = { ...source, condition: deep } as typeof source;
			assert.deepEqual(await findings115(rule, {...result, model:{...result.model,packages:[
				{...original,instructions:[{...instruction,first:{...instruction.first,sources:[deepSource]}}]},
			]}}), actual);
		}
	});

	test('A9: манифест независимого правила, стандарт №656 и отсутствие автоправки', () => {
		validateRule(rule);
		assert.deepEqual([rule.apiVersion, rule.version, rule.minPlatformToolsVersion, rule.requires, rule.execution,
			rule.sourceKinds, rule.area, rule.category, rule.defaultSeverity, rule.defaultEnabled, rule.showSuccessBadge],
		[2, '1.0.0', '0.9.40-rev8', ['analyzeQueries','checkCancellation'], 'worker',
			['bsl'], 'queries', 'performance', 'warning', true, false]);
		assert.ok(rule.references?.some(r => r.url.includes('i8100656') && r.points?.length === 0));
		assert.ok(rule.documentation && rule.changes && rule.title && rule.description);
		assert.equal(rule.options, undefined);
		assert.equal(rule.fix, undefined);
	});
});
