import * as assert from 'node:assert/strict';
import { validateRule } from '../../features/codeStyle/core/ruleCatalog/validateRule';
import { queryLiteral, queryModule } from './queryNameFixture';
import { assertCancellation115, check115, findings115, parse115, query115, queryRule, ready115 } from './task115QueryFixture';

const rule = queryRule('query-intermediate-names');
const both = 'SELECT X INTO Wrong FROM (SELECT X FROM T) AS Alias';
const temp = 'checkTempTables';
const alias = 'checkSubqueryAliases';

suite('Code Style #115 B: имена объявлений ВТ и ВЗ', () => {
	test('B1: корректные кириллические префиксы и суффиксы', async () => {
		for (const name of ['ВТ_Товары','ВТ_Отчет2026','ВТ_XML','ВТ_OrderItems','ВТ_Ёлки','ВТ_НДСПоДокументам','ВТ_Товарыдня']) {
			await query115(rule, 'sElEcT X iNtO ' + name + ' FROM T', []);
		}
		await query115(rule, 'ВЫБРАТЬ 1 ПОМЕСТИТЬ ВТ_Товары ИЗ (ВЫБРАТЬ 1) КАК ВЗ_А', []);
		await query115(rule, 'SELECT T.X FROM (SELECT X FROM T) ВЗ_ЦеныПоДокументам LEFT JOIN ' +
			'(SELECT X FROM U) AS ВЗ_Данные ON X = X, (SELECT X FROM V) ВЗ_XML', []);
	});

	test('B2: каждое неверное имя выделяется один раз с ожидаемым шаблоном', async () => {
		for (const name of ['Остатки','вт_Остатки','Вт_Остатки','VT_Остатки','BT_Остатки','ВT_Остатки',
			'В3_Цены','ВЗ_Товары','ВТ_','ВТ_товары','ВТ_2026','ВТ__Товары','ВТ_Товары_Дня']) {
			const findings = await query115(rule, 'SELECT 1 INTO ' + name, [name]);
			assert.ok(findings[0].message.includes(name), findings[0].message);
			assert.match(findings[0].message,/ВТ_/u);
		}
		for (const name of ['Цены','ВТ_Цены','вз_Цены','ВЗ_цены','ВЗ_','ВЗ_Цены_Дня']) {
			const findings = await query115(rule, 'SELECT X FROM (SELECT X FROM T) AS ' + name, [name]);
			assert.ok(findings[0].message.includes(name));
			assert.match(findings[0].message,/ВЗ_/u);
		}
		await query115(rule, 'SELECT X FROM (SELECT X FROM T) Bad JOIN ' +
			'(SELECT X FROM U) AS AlsoBad ON X = X, (SELECT X FROM V) Other', ['Bad','AlsoBad','Other']);
	});

	test('B3: только объявления, не чтение, DROP/ADD или обычный псевдоним', async () => {
		for (const q of [
			'SELECT TOP 1 X ADD Wrong FROM Wrong AS Bad; DROP Wrong',
			'ВЫБРАТЬ 1 ДОБАВИТЬ Ошибка; УНИЧТОЖИТЬ Ошибка',
			'SELECT X AS Bad FROM Wrong AS Bad WHERE X IN (SELECT X FROM Bad)',
			'SELECT X FROM Catalog.Items AS Bad, &Table AS Bad2, InformationRegister.Prices.SliceLast() AS Bad3',
			'SELECT X FROM (SELECT X FROM T)',
		]) { await query115(rule, q, []); }
		await query115(rule, 'SELECT X FROM T WHERE X IN (SELECT X FROM (SELECT X FROM V) AS Bad)', ['Bad']);
	});

	test('B4: пакеты, UNION, вложения, shared subquery и независимые области', async () => {
		const q = 'SELECT X INTO Bad FROM (SELECT X FROM T) AS Alias UNION ALL SELECT X FROM (SELECT X FROM U) Alias;' +
			' DROP Bad; SELECT X FROM V UNION SELECT X FROM (SELECT X FROM X) AS Bad';
		const text = ['Procedure Test()', 'Q = ' + queryLiteral(q) + ';',
			'Q2 = ' + queryLiteral('SELECT X FROM V ORDER BY X IN (SELECT X FROM (SELECT X FROM T) AS Alias) ' +
				'TOTALS BY X IN (SELECT X FROM (SELECT X FROM V) AS Alias)') + ';', 'EndProcedure'].join('\n');
		await check115(rule, text, ['Bad','Alias','Alias','Bad','Alias','Alias'], {}, 2);
		await query115(rule, 'SELECT X FROM InformationRegister.Prices.SliceLast(&Date, X IN ' +
			'(SELECT X FROM (SELECT X FROM U) AS Bad)) AS Prices', ['Bad']);
		await query115(rule, 'SELECT X FROM T UNION ALL SELECT X INTO Bad FROM U', ['Bad']);
	});

	test('B5: независимые параметры; обе выключены — анализатор не вызывается', async () => {
		const text = queryModule(both);
		await check115(rule, text, ['Wrong','Alias']);
		await check115(rule, text, ['Alias'], { [temp]: false, [alias]: true });
		await check115(rule, text, ['Wrong'], { [temp]: true, [alias]: false });
		const facts = await ready115(text);
		assert.deepEqual(await findings115(rule, facts, { [temp]: false, [alias]: false }, 0), []);
		await assertCancellation115(rule, facts);
		const cancelled = Error('cancelled');
		await assert.rejects(async () => rule.check({
			settings: { options: { [temp]: false, [alias]: false } },
			checkCancellation() { throw cancelled; },
			analyzeQueries: async () => assert.fail('API вызван при отключённых опциях'),
		}), e => e === cancelled);
	});

	test('B6: граница extractor/скрытые синтаксические ошибки', async () => {
		const module = (line: string) => 'Procedure Test()\n' + line + '\nEndProcedure';
		const literal = queryLiteral('SELECT 1 INTO InvalidName');
		await check115(rule, module('Q = ' + literal + ' + Suffix;'), [], {}, 0);
		await check115(rule, module('Q = StrReplace(Identity(' + literal + '), "A", "B");'), [], {}, 0);
		await check115(rule, module('Q = Identity(' + literal + ') + Suffix;'), ['InvalidName']);
		await check115(rule, module('A = "SELECT (";\nQ = ' + literal + ';'), ['InvalidName'], {}, 1, 1);
		assert.deepEqual(await findings115(rule, await ready115(module('A = "SELECT (";'),0,1)), {status:'skipped'});
		assert.deepEqual(await findings115(rule, await ready115(module(''),0)), []);
		assert.deepEqual(await findings115(rule, await parse115('Procedure Broken()')), {status:'skipped'});
	});

	test('B7: UTF-16, замороженная модель, range declaration и dedup', async () => {
		for (const nl of ['\n','\r\n']) {
			const text = ('Procedure Test()\nS = "😀"; Q = ' +
				queryLiteral('SELECT "😀" AS T INTO Bad\nFROM (SELECT 1) AS Bad; SELECT 2 INTO Bad') +
				';\nEndProcedure').replaceAll('\n',nl);
			const actual = await check115(rule,text,['Bad','Bad','Bad']);
			const result = await ready115(text);
			const pkg = result.model.packages[0], [first,last] = pkg.instructions;
			assert.equal(first.kind,'select'); assert.equal(last.kind,'select');
			const source = first.first.sources[0];
			assert.equal(source.kind,'subquery');
			assert.deepEqual(actual.map(i => i.location.range), [first.target?.name.range,source.alias?.range,last.target?.name.range]);
			assert.deepEqual(await findings115(rule,{...result,model:{...result.model,packages:[pkg,structuredClone(pkg),pkg]}}),actual);
			let deep: unknown = source;
			for (let n = 0; n < 15000; n++) { deep = { kind:'group',expression:deep }; }
			const wrapped = {...first,first:{...first.first,sources:[deep]}} as typeof first;
			assert.deepEqual(await findings115(rule,{...result,model:{...result.model,packages:[
				{...pkg,instructions:[wrapped,last]},
			]}}),actual);
		}
	});

	test('B8: manifest, defaults, capabilities, нет официальной обязательности и автоправки', () => {
		validateRule(rule);
		assert.deepEqual([rule.apiVersion,rule.version,rule.minPlatformToolsVersion,rule.requires,rule.execution,
			rule.sourceKinds,rule.area,rule.category,rule.defaultSeverity,rule.defaultEnabled,rule.showSuccessBadge],
		[2,'1.0.0','0.9.40-rev8',['analyzeQueries','checkCancellation'],'worker',['bsl'],'queries','style','warning',true,false]);
		assert.deepEqual(Object.entries(rule.options ?? {}).map(([k,v]) => [k,v.type,v.default]).sort(),
			[[alias,'boolean',true],[temp,'boolean',true]].sort());
		assert.ok(rule.documentation && rule.changes);
		assert.equal(rule.fix,undefined);
		assert.match(rule.description,/соглашение проекта/iu);
	});
});
