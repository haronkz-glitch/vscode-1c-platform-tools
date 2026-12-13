import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { analyzeQueries } from '../../features/codeStyle/analysis/sdbl/analyzeQueries';
import { analyzeQuerySemantics } from '../../features/codeStyle/analysis/sdbl/analyzeQuerySemantics';
import { unwrapGroups } from '../../features/codeStyle/analysis/sdbl/syntax/queryExpressions';
import type { QueryExpression } from '../../features/codeStyle/analysis/sdbl/syntax/types';
import type { QueryFactsAnalysisResult } from '../../features/codeStyle/analysis/sdbl/semanticTypes';
import type { RangeDto, RuleCheckResult, RuleIssue } from '../../features/codeStyle/contracts/diagnostics';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { validateRule } from '../../features/codeStyle/core/ruleCatalog/validateRule';
import { ruleCancellation } from './ruleCancellation';
import { readVirtualTableFixture } from './virtualTableFiltersFixture';

type Context = ReturnType<typeof ruleCancellation> & {
	analyzeQuerySemantics(options: { facts: ['conditions'] }): Promise<QueryFactsAnalysisResult<'conditions'>>;
	unwrapQueryGroups(expression: QueryExpression | null | undefined): QueryExpression | null | undefined;
};
type Rule = Omit<RuleDefinition, 'check'> & { check(context: Context): Promise<RuleCheckResult> };
type Expected = readonly [expression: string, action?: 'move' | 'keep' | 'choose', parameter?: string, table?: string];

const uri = 'file:///workspace/Module.bsl';
const token = { isCancellationRequested: false };
const balances = 'РегистрНакопления.Товары.Остатки';
const filter = 'Ост.Склад = &Склад';
const inStores = 'Ост.Склад В (&Склады)';
const joinKey = 'Т.Ссылка = Ост.Номенклатура';
const catalog = 'Справочник.Товары КАК Т';
const document = 'Документ.Заказ КАК Д';
const stock = (args = '', table = balances) => `${table}(${args}) КАК Ост`;
const select = (source: string, where = '', projection = 'Ост.Склад') =>
	`ВЫБРАТЬ ${projection} ИЗ ${source}${where ? ` ГДЕ ${where}` : ''}`;

function literal(query: string) {
	return `"${query.replaceAll('"', '""').replaceAll('\n', '\n\t|')}"`;
}

function moduleText(body: string) {
	return `Процедура Выполнить()\n\t${body}\nКонецПроцедуры`;
}

function sourceText(text: string, range: RangeDto) {
	const lines = text.split(/\r?\n/u);
	const { start, end } = range;
	if (start.line === end.line) { return lines[start.line].slice(start.character, end.character).replaceAll('""', '"'); }
	return [lines[start.line].slice(start.character), ...lines.slice(start.line + 1, end.line),
		lines[end.line].slice(0, end.character)].join('\n').replace(/\n\s*\|/gu, '\n').replaceAll('""', '"');
}

suite('Code Style: пользовательское правило virtual-table-filters', () => {
	const rule = createRequire(__filename)(path.resolve(__dirname, '../../..', 'user-rules', 'virtual-table-filters.js')) as Rule;

	function contextFor(result: QueryFactsAnalysisResult<'conditions'>, cancellation = token): Context {
		const methods = ruleCancellation(cancellation);
		return {
			...methods,
			unwrapQueryGroups: expression => expression && unwrapGroups(expression, methods.checkCancellation),
			async analyzeQuerySemantics(options) {
				assert.deepEqual(options, { facts: ['conditions'] });
				return result;
			},
		};
	}

	async function runModule(text: string, expected: readonly Expected[], fields: readonly string[], packages = 1, skipped = 0) {
		const syntax = await analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
		assert.equal(syntax.status, 'ready');
		assert.equal(syntax.model.packages.length, packages, text);
		assert.equal(syntax.model.skippedPackages.length, skipped, JSON.stringify(syntax.model.skippedPackages));
		const semantic = await analyzeQuerySemantics(syntax, token, readVirtualTableFixture);
		assert.equal(semantic.status, 'ready');
		assert.equal(semantic.metadataMode, 'query-tables');
		const scopes = semantic.packages.flatMap(query => query.scopes);
		const columns = scopes.flatMap(scope => [scope.fields, ...scope.joins.map(join => join.fields), scope.where?.fields ?? []]);
		const names = new Set(columns.flatMap(bindings => bindings.flatMap(binding =>
			binding.kind === 'unknown' || !binding.column ? [] : [binding.column.name])));
		for (const field of fields) { assert.ok(names.has(field), `Поле ${field} должно разрешаться по метаданным: ${text}`); }
		const result = await rule.check(contextFor(semantic));
		assert.ok(Array.isArray(result) || 'issues' in result);
		const issues = ('issues' in result ? result.issues : result) as readonly RuleIssue[];
		assert.equal(issues.length, expected.length, JSON.stringify(issues));
		let previous = -1;
		for (const [index, [expression, action = 'move', parameter = 'Условие', table = 'Ост']] of expected.entries()) {
			const { message, location, fix } = issues[index];
			assert.equal(location.uri, uri);
			assert.equal(fix, undefined);
			assert.equal(sourceText(text, location.range).trim(), expression, message);
			const { line, character } = location.range.start;
			const offset = text.split(/\r?\n/u).slice(0, line).reduce((length, line) => length + line.length + 1, character);
			assert.ok(offset > previous, JSON.stringify(issues));
			previous = offset;
			assert.match(message, { move: /^Передайте условие /u, keep: /^Добавьте условие .*сохранив/u,
				choose: /^Выберите один наиболее эффективный отбор /u }[action]);
			assert.ok(message.includes(parameter) && message.includes(table), message);
		}
		return { semantic, issues };
	}

	function run(query: string, expected: readonly Expected[], fields: readonly string[] = ['Склад']) {
		return runModule(moduleText(`Запрос.Текст = ${literal(query)};`), expected, fields);
	}

	test('R32-02: контракт поставки, штатные настройки и совместимость при загрузке', () => {
		validateRule(rule);
		assert.deepEqual([rule.version, rule.minPlatformToolsVersion, rule.requires],
			['1.2.0', '0.9.40-rev9', ['analyzeQuerySemantics', 'unwrapQueryGroups', 'checkCancellation']]);
		assert.deepEqual([rule.apiVersion, rule.id, rule.title, rule.area, rule.category, rule.defaultSeverity, rule.defaultEnabled, rule.sourceKinds],
			[2, 'virtual-table-filters', 'Перенос условий отбора в параметры виртуальных таблиц', 'queries', 'performance', 'warning', true, ['bsl']]);
		assert.equal(rule.options, undefined);
		assert.ok(rule.references?.some(reference => reference.title.includes('657')));
		assert.ok(rule.references?.some(reference => reference.title.includes('733')));
		assert.throws(() => validateRule({ ...rule, minPlatformToolsVersion: '999.0.0' }), /minPlatformToolsVersion/u);
		assert.throws(() => validateRule({ ...rule, requires: ['unknown'] }), /requires/u);
	});

	test('Вложенные скобки сохраняют привязки и границы условия, отмена и ошибка анализа прерывают проверку', async () => {
		const grouped = '((Ост.Склад)) = ((&Склад))';
		const { semantic, issues } = await run(select(stock(), grouped), [[grouped]]);
		assert.equal(issues[0].message, 'Передайте условие по полю «Склад» в параметр «Условие» ' +
			'виртуальной таблицы «РегистрНакопления.Товары.Остатки» (псевдоним «Ост»).');
		const failure = new Error('Ошибка чтения схемы');
		await assert.rejects(rule.check({
			...contextFor(semantic), analyzeQuerySemantics: async () => { throw failure; },
		}), error => error === failure);
		let checks = 0;
		await assert.rejects(rule.check(contextFor(semantic, {
			get isCancellationRequested() { return ++checks === 4; },
		})), { code: 'cancelled' });
		const syntax = await analyzeQueries(analyzeBsl({ uri, version: '1', text: 'Процедура Тест()' }, token), token);
		const skipped = await analyzeQuerySemantics(syntax, token, readVirtualTableFixture);
		assert.equal(skipped.status, 'skipped');
		assert.deepEqual(await rule.check(contextFor(skipped)), { status: 'skipped' });
	});

	test('ID-042-07-0003: условия обычных таблиц не индексируются', async () => {
		const { semantic } = await run(select(catalog, 'Т.Ссылка = &Товар', 'Т.Ссылка'), [], ['Ссылка']);
		const [pkg] = semantic.packages;
		const [scope] = pkg.scopes;
		assert.ok(scope.where);
		const where = { ...scope.where, get operands(): never { return assert.fail('Нет виртуальной таблицы'); } };
		const result = { ...semantic, packages: [{ ...pkg, scopes: [{ ...scope, where }] }] };
		assert.deepEqual(await rule.check(contextFor(result)), []);
	});

	test('S01: пустые аргументы, существующий отбор и отсутствие внешнего условия', async () => {
		await run(select(stock(), filter), [[filter]]);
		await run(select(stock(', Организация = &Организация'), filter), [[filter]]);
		await run(select(stock()), []);
	});

	test('S01: виртуальная таблица без скобок и полное имя поля без псевдонима', async () => {
		await run(select(`${balances} КАК Ост`, filter), [[filter]]);
		const full = `${balances}.Склад = &Склад`;
		await run(select(`${balances}()`, full, `${balances}.Склад`), [[full, 'move', 'Условие', balances]]);
		await run(select(balances, 'Склад = &Склад', 'Склад'), [['Склад = &Склад', 'move', 'Условие', balances]]);
	});

	for (const expression of [
		...['=', '<>', '>', '>=', '<', '<='].flatMap(operator => [`Ост.ЧисловойКлюч ${operator} &Ключ`, `&Ключ ${operator} Ост.ЧисловойКлюч`]),
		inStores, 'Ост.Склад НЕ В (&Склады)', 'Ост.Склад В (&Первый, &Второй)', 'Ост.Склад В ИЕРАРХИИ (&Корень)',
		'Ост.Склад НЕ В ИЕРАРХИИ (&Корень)', 'Ост.ЧисловойКлюч МЕЖДУ &От И &До', 'Ост.ЧисловойКлюч НЕ МЕЖДУ &От И &До',
		'Ост.Артикул ПОДОБНО &Шаблон', 'Ост.Артикул НЕ ПОДОБНО &Шаблон', 'Ост.Склад ССЫЛКА Справочник.Товары',
		'НЕ Ост.Склад ССЫЛКА Справочник.Товары', 'Ост.Склад ЕСТЬ NULL', 'Ост.Склад ЕСТЬ НЕ NULL',
		'Ост.ЧисловойКлюч = 8', 'Ост.ЧисловойКлюч < (&База + 2 * 3)', 'Ост.ДатаПоставки >= ДОБАВИТЬКДАТЕ(&Дата, День, 1)',
		'Ост.Артикул = ЕСТЬNULL(&Артикул, &Резерв)', 'Ост.СкладОтправитель <> Ост.СкладПолучатель',
	]) {
		test(`S02/S03: ${expression}`, async () => {
			const fields = Array.from(expression.matchAll(/Ост\.([\p{L}]+)/gu), match => match[1]);
			await run(select(stock(), expression, fields.map(field => `Ост.${field}`).join(', ')), [[expression]], fields);
		});
	}

	test('S03: зависимые, вычисляемые и разыменованные поля исключаются', async () => {
		await run(select(`${stock()}, ${catalog}`, 'Ост.Склад = Т.Склад'), [], ['Склад']);
		await run(select(`${stock()}, ${balances}() КАК Другой`, 'Ост.Склад = Другой.Склад'), []);
		await run(select(stock(), 'Ост.Номенклатура.ВидНоменклатуры = &Вид'), [], ['Склад', 'Номенклатура']);
		await run(select(stock(), 'ЕСТЬNULL(Ост.Артикул, &Резерв) = &Артикул'), [], ['Склад', 'Артикул']);
		await run(select(stock(), 'ПолеРезультата = &Артикул', 'Ост.Артикул + "x" КАК ПолеРезультата'), [], ['Артикул']);
	});

	const or = 'Ост.Склад = &А ИЛИ Ост.Склад = &Б';
	const mixed = 'Ост.Склад = &А ИЛИ Ост.КоличествоОстаток > 0';
	const organization = 'Ост.Организация = &Орг';
	for (const [expression, expected] of [
		[`${filter} И Ост.КоличествоОстаток > 0`, [[filter]]], [or, [[or]]], [mixed, []],
		[`НЕ (${or})`, [[`НЕ (${or})`]]], [`НЕ (${mixed})`, []],
		[`(${or}) И ${organization}`, [[or], [organization]]],
		[`${filter} И ${organization} И Ост.Артикул = &Артикул`, [[filter], [organization], ['Ост.Артикул = &Артикул']]],
	] as const) {
		test(`S04: ${expression}`, async () => {
			await run(select(stock(), expression), expected, expression.includes('КоличествоОстаток') ? ['Склад', 'КоличествоОстаток'] : ['Склад']);
		});
	}

	for (const join of ['ВНУТРЕННЕЕ', 'ЛЕВОЕ', 'ПРАВОЕ', 'ПОЛНОЕ']) {
		for (const right of [false, true]) {
			const source = right ? [catalog, stock('&Период')] : [stock('&Период'), catalog];
			const allowed = join === 'ВНУТРЕННЕЕ' || (right ? join === 'ЛЕВОЕ' : join === 'ПРАВОЕ');
			test(`S05: ${join} ПО, виртуальная таблица ${right ? 'справа' : 'слева'}`, async () => {
				await run(select(source.join(` ${join} СОЕДИНЕНИЕ `) + ` ПО ${joinKey} И ${filter}`), allowed ? [[filter]] : []);
			});
		}
	}

	for (const [expression, allowed] of [[filter, true], ['Ост.Склад ЕСТЬ NULL', false],
		['Ост.Склад ЕСТЬ NULL ИЛИ Ост.Склад = &Склад', false], [or, true], ['Ост.Склад НЕ В (&Склады)', false],
	] as const) {
		test(`S06: ГДЕ на необязательной стороне, ${expression}`, async () => {
			await run(select(`${catalog} ЛЕВОЕ СОЕДИНЕНИЕ ${stock()} ПО ${joinKey}`, expression), allowed ? [[expression, 'keep']] : []);
		});
	}

	test('S06: полный, правый, сохраняющий и вложенный путь ГДЕ', async () => {
		const full = `${catalog} ПОЛНОЕ СОЕДИНЕНИЕ ${stock()} ПО ${joinKey}`;
		await run(select(full, filter), [[filter, 'keep']]);
		await run(select(full, 'Ост.Склад ЕСТЬ NULL'), []);
		await run(select(`${stock()} ПРАВОЕ СОЕДИНЕНИЕ ${catalog} ПО ${joinKey}`, filter), [[filter, 'keep']]);
		await run(select(`${stock()} ЛЕВОЕ СОЕДИНЕНИЕ ${catalog} ПО ${joinKey}`, filter), [[filter]]);
		await run(select(`${document} ЛЕВОЕ СОЕДИНЕНИЕ ${catalog} ВНУТРЕННЕЕ СОЕДИНЕНИЕ ${stock()} ПО ${joinKey}` +
			' ПО Т.Ссылка = Д.Организация', filter), [[filter, 'keep']]);
	});

	test('S05/S06: ПО учитывает точную сторону вложенного дерева', async () => {
		const inner = `${catalog} ВНУТРЕННЕЕ СОЕДИНЕНИЕ ${stock('&Период')} ПО ${joinKey}`;
		const nested = `${document} ЛЕВОЕ СОЕДИНЕНИЕ ${inner} ПО Т.Ссылка = Д.Организация И ${filter}`;
		await run(select(nested), [[filter]]);
		await run(select(nested.replace('ВНУТРЕННЕЕ', 'ПОЛНОЕ').replace(filter, 'Ост.Склад ЕСТЬ NULL')), []);
	});

	test('S07: текущие остатки, единственное внешнее использование измерения в ПО', async () => {
		const join = (args = '', extra = '') => `${catalog} ВНУТРЕННЕЕ СОЕДИНЕНИЕ ${stock(args)} ПО ${joinKey} И ${filter}${extra}`;
		await run(select(join(), '', 'Ост.КоличествоОстаток'), [[filter, 'keep']]);
		await run(select(join()), [[filter]]);
		await run(select(join('', ' И Т.Склад = Ост.Склад'), '', 'Ост.КоличествоОстаток'), [[filter]]);
		await run(select(join('&Период'), '', 'Ост.КоличествоОстаток'), [[filter]]);
		await run(select(join(', Склад = &Склад'), '', 'Ост.КоличествоОстаток'), []);
		const source = 'РегистрБухгалтерии.Учет.Остатки() КАК Учет';
		await run(select(`${document} ВНУТРЕННЕЕ СОЕДИНЕНИЕ ${source} ПО Учет.Организация = &Орг`, '', 'Учет.СуммаОстаток'),
			[['Учет.Организация = &Орг', 'keep', 'Условие', 'Учет']], ['Организация']);
	});

	for (const [table, args, resource] of [[balances, '', 'КоличествоОстаток'], [balances, '&Период', 'КоличествоОстаток'],
		['РегистрНакопления.Товары.Обороты', '&Начало, &Конец', 'КоличествоОборот']]) {
		test(`S07a: детализация ${table}(${args})`, async () => {
			await run(select(stock(args, table), inStores, `Ост.${resource}`), [[inStores, 'keep']]);
			await run(select(stock(args, table), inStores), [[inStores]]);
		});
	}

	test('S07a: две независимые рекомендации не удаляют последнее использование измерения', async () => {
		const alternatives = 'Ост.Склад В (&ДругиеСклады)';
		const { issues } = await run(select(stock(), `${inStores} И ${alternatives}`, 'Ост.КоличествоОстаток'),
			[[inStores, 'keep'], [alternatives, 'keep']]);
		assert.ok(issues.every(issue => issue.message.includes('ГДЕ')));
	});

	for (const [internal, external, expected] of [
		['(Организация = &Орг И (&склад = СКЛАД))', filter, []],
		['Склад = &Склад ИЛИ Организация = &Орг', filter, [[filter]]],
		['Склад = &А ИЛИ Склад = &Б', or, []],
		['Склад = &ДругойСклад', filter, [[filter]]],
		['Артикул = "X"', 'Ост.Артикул = "x"', [['Ост.Артикул = "x"']]],
	] as const) {
		test(`S08: ранее переданный аргумент ${internal}`, async () => {
			await run(select(stock(`, ${internal}`), external), expected);
		});
	}

	const makeTemp = 'ВЫБРАТЬ &Склад КАК Склад, &Орг КАК Организация ПОМЕСТИТЬ ВТ; ';
	const subquery = 'ВЫБРАТЬ Т.Склад ИЗ ВТ КАК Т';
	const membership = (query: string, field = 'Ост.Склад') => `${field} В (${query})`;
	const simple = membership(subquery);
	const tuple = membership('ВЫБРАТЬ Т.Склад, Т.Организация ИЗ ВТ КАК Т', '(Ост.Склад, Ост.Организация)');
	for (const [label, expression, expected] of [
		['одна колонка', simple, [[simple, 'keep']]], ['кортеж', tuple, [[tuple, 'keep']]],
		['ресурс в позиции кортежа', tuple.replace('Ост.Организация', 'Ост.КоличествоОстаток'), []],
		['постоянная таблица', membership('ВЫБРАТЬ Т.Склад ИЗ Справочник.Товары КАК Т'), []],
		['ГДЕ', membership(`${subquery} ГДЕ Т.Склад = &ДругойСклад`), []],
		['соединение', membership(`${subquery} ВНУТРЕННЕЕ СОЕДИНЕНИЕ ВТ КАК Вторая ПО Вторая.Склад = Т.Склад`), []],
		['вложенный ИЗ', membership(`ВЫБРАТЬ Т.Склад ИЗ (${subquery}) КАК Т`), []],
		['разыменование', membership(subquery.replace('Т.Склад', 'Т.Склад.Ссылка')), []],
		['внешняя корреляция', membership(subquery.replace('Т.Склад', 'Ост.Склад')), []],
		['неизвестная ВТ', membership(subquery.replace('ИЗ ВТ', 'ИЗ ДругаяВТ')), []],
		['неизвестная колонка', membership(subquery.replace('Т.Склад', 'Т.Неизвестная')), []],
	] as const satisfies readonly [string, string, readonly Expected[]][]) {
		test(`S09: ${label}`, async () => {
			await run(makeTemp + select(stock(), expression, 'Ост.КоличествоОстаток'), expected);
		});
	}

	test('S10: один выбор из подзапросов, ограничение при существующем подзапросе и в ИЛИ', async () => {
		const second = membership(subquery.replace('Т.Склад', 'Т.Организация'), 'Ост.Организация');
		await run(makeTemp + select(stock(), `${simple} И ${second}`), [[simple, 'choose']]);
		await run(makeTemp + select(stock(`, ${simple.replace('Ост.Склад', 'Склад')}`), `${second} И ${filter}`), [[filter]]);
		await run(makeTemp + select(stock(), `${simple} ИЛИ ${second}`), []);
		const persistent = ', Склад В (ВЫБРАТЬ Т.Ссылка ИЗ Справочник.Товары КАК Т)';
		const { issues } = await run(select(stock(persistent), organization, 'Ост.Организация'), [[organization]], ['Организация']);
		assert.match(issues[0].message, /через И/u);
	});

	test('S11/S13: классификация полей срезов, оборотов, расчета и обычного регистра', async () => {
		for (const slice of ['СрезПервых', 'СрезПоследних']) {
			const source = `РегистрСведений.Цены.${slice}() КАК Цены`;
			await run(select(source, 'Цены.Номенклатура = &Товар И Цены.Цена > 0 И Цены.Источник = &Документ И Цены.Регистратор = &Документ', 'Цены.Цена'),
				[['Цены.Номенклатура = &Товар', 'move', 'Условие', 'Цены']], ['Номенклатура', 'Цена', 'Источник', 'Регистратор']);
		}
		for (const table of ['Обороты', 'ОстаткиИОбороты']) {
			await run(select(stock('', `РегистрНакопления.Товары.${table}`), `${filter} И Ост.КоличествоОборот > 0 И Ост.Период = &Дата`),
				[[filter]], ['Склад', 'Период', 'КоличествоОборот']);
		}
		for (const [table, expected] of [['ФактическийПериодДействия', true], ['Неподтвержденная', false]] as const) {
			await run(select(`РегистрРасчета.Начисления.${table}() КАК Начисления`, 'Начисления.Регистратор = &Док И Начисления.Сотрудник = &Сотрудник',
				'Начисления.Сотрудник'), expected ? [['Начисления.Регистратор = &Док', 'move', 'Условие', 'Начисления'],
				['Начисления.Сотрудник = &Сотрудник', 'move', 'Условие', 'Начисления']] : [], ['Регистратор', 'Сотрудник']);
		}
		await run(select('РегистрНакопления.Товары КАК Ост', filter), []);
	});

	test('S12: специальные бухгалтерские параметры и правильное имя внутри аргумента', async () => {
		const source = (table: string, args = '') => `РегистрБухгалтерии.Учет.${table}(${args}) КАК Учет`;
		const account = 'Учет.Счет = &Счет';
		const corAccount = 'Учет.КорСчет = &КорСчет';
		const debit = 'Учет.СчетДт = &Дт';
		const credit = 'Учет.СчетКт = &Кт';
		const debitCredit = 'Учет.СчетДт, Учет.СчетКт';
		await run(select(source('Остатки'), account, 'Учет.Счет'), [[account, 'move', 'УсловиеСчета', 'Учет']], ['Счет']);
		await run('SELECT A.* FROM AccountingRegister.Учет.Balance() AS A WHERE A.Account IN (&Accounts)',
			[['A.Account IN (&Accounts)', 'move', 'AccountCondition', 'Учет']], ['Счет']);
		await run(select(source('Обороты'), corAccount, 'Учет.КорСчет'), [[corAccount, 'move', 'УсловиеКорСчета', 'Учет']], ['КорСчет']);
		await run(select(source('Обороты', ',,,,,, КорСчет = &КорСчет'), corAccount, 'Учет.КорСчет'), [], ['КорСчет']);
		await run(select(source('ОборотыДтКт'), `${debit} И ${credit}`, debitCredit),
			[[debit, 'move', 'УсловиеСчетаДт', 'Учет'], [credit, 'move', 'УсловиеСчетаКт', 'Учет']], ['СчетДт', 'СчетКт']);
		await run(select(source('ОборотыДтКт'), `${debit} ИЛИ ${credit}`, debitCredit), [], ['СчетДт', 'СчетКт']);
		const subaccount = 'Учет.Субконто1 = &Товар';
		const extDimension = 'ЗНАЧЕНИЕ(ПланВидовХарактеристик.ВидыАналитики.Товар)';
		for (const [table, args] of [['Остатки', ',,'], ['Обороты', ',,,,'], ['ОстаткиИОбороты', ',,,,,']]) {
			await run(select(source(table, `${args} ${extDimension}`), subaccount, 'Учет.Субконто1'),
				[[subaccount, 'move', 'Условие', 'Учет']], ['Субконто1']);
		}
		for (const argument of ['', '&ВидыСубконто', extDimension.replace('ВидыАналитики', 'ДругойПлан'),
			extDimension.replace('.Товар)', '.ПустаяСсылка)')]) {
			await run(select(source('Обороты', `,,, Счет = &Счет, ${argument}`), subaccount, 'Учет.Субконто1'), [], ['Субконто1']);
		}
		const organization = 'Учет.Организация = &Орг';
		await run(select(source('ДвиженияССубконто'), organization, 'Учет.Организация'),
			[[organization, 'move', 'Условие', 'Учет']], ['Организация']);
		await run(select(source('ДвиженияССубконто', ',,,, &Предел'), organization, 'Учет.Организация'), [], ['Организация']);
	});

	test('#53: одинаковый состав двух планов не меняет объявление Субконто1', async () => {
		const query = select('РегистрБухгалтерии.Учет.Остатки(,, ЗНАЧЕНИЕ(ПланВидовХарактеристик.ВидыАналитики.Товар)) КАК Учет',
			'Учет.Субконто1 = &Товар', 'Учет.Субконто1');
		const text = moduleText(`Запрос.Текст = ${literal(query)};`);
		const syntax = await analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
		const plans = ['cfg:Characteristic.ВидыАналитики', 'cfg:Characteristic.ДругойПлан'];
		const typeCompositions = plans.map(source => ({ source, types: ['xs:string'] }));
		for (const plan of plans) {
			const result = await analyzeQuerySemantics(syntax, token, async parts => {
				const schema = await readVirtualTableFixture(parts);
				assert.ok(schema);
				return { ...schema, typeCompositions, fields: schema.fields.map(field =>
					field.name === 'Субконто1' ? { ...field, type: { typeSets: [plan] } } : field) };
			}, undefined, ['conditions']);
			const checked = await rule.check(contextFor(result));
			assert.ok(Array.isArray(checked) || 'issues' in checked);
			const issues = ('issues' in checked ? checked.issues : checked) as readonly RuleIssue[];
			assert.deepEqual(issues.map(issue => sourceText(text, issue.location.range)), plan === plans[0] ? ['Учет.Субконто1 = &Товар'] : []);
		}
	});

	test('S14: вложенные области, ОБЪЕДИНИТЬ и пакет', async () => {
		const nested = select(`(${select(stock(), filter)}) КАК Ост`, 'Ост.Склад = &Внешний');
		const union = `${select(stock(), 'Ост.Склад = &Первый')} ОБЪЕДИНИТЬ ВСЕ ${select(stock(), 'Ост.Склад = &Второй')}`;
		await run(`${nested}; ${union}; ${select('Последовательность.Заказы.Границы КАК Г', 'Г.Регистратор = &Док', 'Г.Регистратор')}`,
			[[filter], ['Ост.Склад = &Первый'], ['Ост.Склад = &Второй']], ['Склад', 'Регистратор']);
	});

	test('S15: полнота схемы и неоднозначность не блокируют квалифицированные обращения', async () => {
		await run(select(`${stock()}, ${document}`, 'Склад = &Склад'), [['Склад = &Склад']]);
		for (const other of [catalog, 'РегистрНакопления.Неизвестный.Остатки() КАК Н']) {
			const query = select(`${stock()}, ${other}`, 'Склад = &Склад');
			const { semantic } = await run(query, []);
			assert.equal(semantic.packages[0].scopes[0].where?.fields[0].kind, 'unknown');
			await run(select(`${stock()}, ${other}`, filter), [[filter]]);
		}
		await run(select(`${stock()}, РегистрНакопления.Неизвестный.Остатки() КАК Н`, `Н.Склад = &Склад И ${filter}`), [[filter]]);
	});

	test('S16: координаты CRLF, кавычки и английский запрос; динамический текст и сломанный пакет', async () => {
		const escaped = 'Ост.Артикул = "A""Б"';
		const query = `ВЫБРАТЬ Ост.Артикул\nИЗ ${stock()}\n// комментарий; ГДЕ Ложь\nГДЕ ${escaped}`;
		const english = 'SELECT B.Склад FROM AccumulationRegister.Товары.Balance() AS B WHERE B.Склад = &Warehouse';
		const text = moduleText([`Запрос.Текст = ${literal(query)};`, `Динамика = ${literal(english)} + Суффикс;`,
			`Ошибка = ${literal(`${english}; ВЫБРАТЬ Код ИЗ`)};`, `Other.Text = ${literal(english)};`].join('\n\t')).replaceAll('\n', '\r\n');
		const { issues } = await runModule(text, [[escaped], ['B.Склад = &Warehouse', 'move', 'Condition', 'B']], ['Артикул', 'Склад'], 2, 1);
		assert.deepEqual(issues[0].location.range.start, { line: 4, character: 6 });
	});

	test('S16: дубли ПО/ГДЕ одного обращения и одинаковые отборы разных обращений', async () => {
		const same = await run(select(`${catalog} ВНУТРЕННЕЕ СОЕДИНЕНИЕ ${stock()} ПО ${joinKey} И ${filter}`, filter), [[filter, 'keep']]);
		assert.match(same.issues[0].message, /ГДЕ/u);
		assert.match(same.issues[0].message, /ПО/u);
		await run(select(`${stock()}, ${balances}() КАК Второй`, `${filter} И Второй.Склад = &Склад`),
			[[filter], ['Второй.Склад = &Склад', 'move', 'Условие', 'Второй']]);
	});
});
