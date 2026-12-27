import * as assert from 'node:assert/strict';
import { validateRule } from '../../features/codeStyle/core/ruleCatalog/validateRule';
import { queryLiteral, queryModule } from './queryNameFixture';
import { assertCancellation115, check115, checkReady115, checkExtractor115, findings115, query115, queryRule, ready115 } from './task115QueryFixture';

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
			analyzeQuerySyntax: async () => assert.fail('API вызван при отключённых опциях'),
		}), e => e === cancelled);
	});

	test('B6: граница extractor/скрытые синтаксические ошибки', async () => {
		await checkExtractor115(rule, 'SELECT 1 INTO InvalidName', ['InvalidName']);
	});

	test('B7: UTF-16, замороженная модель, range declaration и dedup', async () => {
		for (const nl of ['\n','\r\n']) {
			const text = ('Procedure Test()\nS = "😀"; Q = ' +
				queryLiteral('SELECT "😀" AS T INTO Bad\nFROM (SELECT 1) AS Bad; SELECT 2 INTO Bad') +
				';\nEndProcedure').replaceAll('\n',nl);
			const result = await ready115(text);
			const actual = await checkReady115(rule,text,result,['Bad','Bad','Bad']);
			const pkg = result.model.packages[0], [first,last] = pkg.instructions;
			assert.equal(first.kind,'select'); assert.equal(last.kind,'select');
			const source = first.first.sources[0];
			assert.equal(source.kind,'subquery');
			assert.deepEqual(actual.map(i => i.location.range), [first.target?.name.range,source.alias?.range,last.target?.name.range]);
			assert.deepEqual(await findings115(rule,{...result,model:{...result.model,packages:[pkg,structuredClone(pkg),pkg]}}),actual);
		}
	});

	test('B8: manifest, defaults, capabilities, нет официальной обязательности и автоправки', () => {
		validateRule(rule);
		assert.deepEqual([rule.apiVersion,rule.version,rule.minPlatformToolsVersion,rule.requires,rule.execution,
			rule.sourceKinds,rule.area,rule.category,rule.defaultSeverity,rule.defaultEnabled,rule.showSuccessBadge],
		[3,'1.1.0','0.9.40-rev23',['analyzeQuerySyntax','checkCancellation'],'worker',['bsl'],'queries','style','warning',true,false]);
		assert.deepEqual(Object.entries(rule.options ?? {}).map(([k,v]) => [k,v.type,v.default]).sort(),
			[[alias,'boolean',true],[temp,'boolean',true]].sort());
		assert.ok(rule.documentation && rule.changes);
		assert.equal(rule.fix,undefined);
		assert.match(rule.description,/соглашение проекта/iu);
	});
});
