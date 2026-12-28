import * as assert from 'node:assert/strict';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { layoutFixture } from './layoutFixture';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { analyzeQueries } from '../../features/codeStyle/analysis/sdbl/analyzeQueries';
import { normalizeQueryPackagesSelection } from '../../features/codeStyle/ruleApi/querySelection';
import { targetQueryResults } from '../../features/codeStyle/ruleApi/queryResults';
import type { RuleContext, RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { targetBslLayout } from '../../features/codeStyle/ruleApi/targetBslLayout';
import { queryLiteral, rangeText } from './queryNameFixture';

const uri = 'file:///workspace/Module.bsl';
const token = { isCancellationRequested: false };
const cancel = () => {};
const loadRule = (name: string) => require(fixturePath('..', '..', '..', 'user-rules', name + '.js')) as RuleDefinition;
const rule = loadRule('complex-block-comments');

const defaults = { checkBlocks: true, checkQueries: true, minBlockStatements: 6, minQuerySources: 5, maxWrapperStatements: 3 };
type Options = Partial<typeof defaults>;
type Section = 'blocks' | 'queries';
const wrap = (body: string) => 'Процедура Тест()\n' + body + '\nКонецПроцедуры';
const commands = (count: number) => 'Work(); '.repeat(count).trimEnd();
const block = (body: string, inline = '') => `Если Готов Тогда${inline}\n${body}\nКонецЕсли;`;
const loop = (body: string) => `While Ready Do\n${body}\nEndDo;`;
const attempt = (body: string, except = '') => `Попытка\n${body}\nИсключение\n${except}\nКонецПопытки;`;
const note = '// Объяснение';
const notes = (n: number) => Array(n).fill(note).join('\n');
const textFor = (query: string) => 'Запрос.Текст = ' + queryLiteral(query) + ';';
const from = (count: number) => Array.from({ length: count }, (_, i) =>
	i === 0 ? 'Catalog.Items AS T0' : `JOIN Catalog.Items AS T${i} ON T0.Ref = T${i}.Ref`).join(' ');
const sql = (count: number) => 'SELECT T0.Ref FROM ' + from(count);

async function run(body: string, options: Options = {}, skip: readonly Section[] = []) {
	const text = wrap(body);
	const calls: Section[] = [];
	const layout = targetBslLayout(cancel);
	let parsed: ReturnType<typeof analyzeBsl> | undefined;
	const bsl = async () => parsed ??= analyzeBsl({ uri, version: 'fixture', text }, token);
	const skipped = { status: 'skipped', reason: 'incomplete' };
	const result = await rule.check({ settings: { options: { ...defaults, ...options } }, checkCancellation: cancel,
		bsl: { async blocks() {
			calls.push('blocks');
			if (skip.includes('blocks')) { return skipped; }
			const analysis = await bsl();
			return analysis.status === 'ready' ? layout.blocks(analysis.model) : analysis;
		} },
		sdbl: { async packages(options: unknown) {
			calls.push('queries');
			if (skip.includes('queries')) { return skipped; }
			const analysis = await bsl();
			return analysis.status === 'ready' ? targetQueryResults(cancel)(await analyzeQueries(analysis, token),
				normalizeQueryPackagesSelection(options), layout.indexFor(analysis.model)) : analysis;
		} },
	} as unknown as RuleContext);
	return { text, result, calls };
}

async function findings(body: string, options: Options = {}, skip: readonly Section[] = []) {
	const { result, text } = await run(body, options, skip);
	assert.ok(Array.isArray(result), JSON.stringify(result));
	for (const issue of result) { assert.equal(issue.location.uri, uri); }
	return result.map(issue => ({ anchor: issue.anchor as string, source: rangeText(text, issue.location.range), message: issue.message as string }));
}
const blocks = (body: string, options: Options = {}) => findings(body, { checkQueries: false, ...options });
const queries = (body: string, options: Options = {}) => findings(body, { checkBlocks: false, ...options });
type Found = Awaited<ReturnType<typeof findings>>;
function anchors(issues: Found) { return issues.map(issue => issue.anchor); }
function sources(issues: Found) { return issues.map(issue => issue.source); }

suite('Task109: пользовательские пояснения к блокам и запросам', () => {
	test('B1: включительный порог по собственным командам, не строкам или методу', async () => {
		for (const make of [block, loop, attempt]) {
			for (const n of [1, 3, 5]) { assert.deepEqual(await blocks(make(commands(n))), []); }
			const issues = await blocks(make(commands(6)));
			assert.deepEqual(anchors(issues), ['block:1:0:missing-comment']);
			assert.equal(issues[0].source, make('').split(/[ \n]/u)[0]);
			assert.match(issues[0].message, /6.*порог 6/u);
		}
		assert.deepEqual(await blocks(block('A = Some(\n\nX, Y);\n' + commands(4))), []);
		assert.deepEqual(await blocks(commands(30)), []);
	});

	test('B2/B6: допустимые оболочки и независимые пороги, включая ноль', async () => {
		const child = block(commands(6));
		const shell = (before: number, after: number, annotated = false) =>
			loop([commands(before), annotated ? note : '', child, commands(after)].filter(Boolean).join('\n'));
		for (const [before, after] of [[0, 0], [2, 1]]) {
			assert.deepEqual(await blocks(note + '\n' + shell(before, after)), []);
			assert.deepEqual(await blocks(shell(before, after, true)), []);
			const missing = await blocks(shell(before, after));
			assert.deepEqual(sources(missing), ['Если']);
			assert.match(missing[0].message, /общее.*цепочку/u);
		}
		assert.deepEqual(sources(await blocks(note + '\n' + shell(2, 2))), ['Если']);
		assert.deepEqual(sources(await blocks(shell(2, 3))), ['While', 'Если']);
		assert.deepEqual(sources(await blocks(note + '\n' + shell(2, 3))), ['Если']);
		assert.deepEqual(sources(await blocks(shell(0, 0), { minBlockStatements: 1, maxWrapperStatements: 0 })), ['Если']);
		assert.deepEqual(await blocks(note + '\n' + shell(2, 3), { minBlockStatements: 2, maxWrapperStatements: 6 }), []);
		assert.deepEqual(await blocks(child, { minBlockStatements: 8 }), []);
		assert.deepEqual(sources(await blocks(block(commands(8)), { minBlockStatements: 8 })), ['Если']);
	});

	test('B3: суммарный бюджет, два ребёнка, отдельные ветви, условная граница', async () => {
		const leaf = block(commands(6)), middle = loop(commands(2) + '\n' + leaf);
		assert.deepEqual(sources(await blocks(note + '\n' + loop(commands(2) + '\n' + middle))), ['Если']);
		assert.deepEqual(await blocks(loop(commands(2) + '\n' + note + '\n' + middle)), []);
		assert.deepEqual(await blocks(note + '\n' + loop(commands(1) + '\n' + middle)), []);
		assert.deepEqual(sources(await blocks(note + '\n' + loop(leaf + '\n' + leaf))), ['Если', 'Если']);
		assert.deepEqual(sources(await blocks(loop(leaf + '\n' + leaf + '\n' + commands(4)))), ['While', 'Если', 'Если']);
		for (const branched of [block(commands(3) + '\nИначе\n' + commands(3)), attempt(commands(4), commands(2))]) {
			assert.deepEqual(anchors(await blocks(branched)), ['block:1:0:missing-comment']);
			assert.deepEqual(await blocks(note + '\n' + loop(branched)), []);
		}
		assert.deepEqual(sources(await blocks(note + '\n' + attempt(leaf))), ['Если']);
		assert.deepEqual(sources(await blocks(note + '\n' + loop('#Если Клиент Тогда\n' + leaf + '\n#КонецЕсли'))), ['Если']);
	});

	test('B4: при пересечении bodyStart и before независимое пояснение не теряется', async () => {
		const parent = (before: string, inline = '', size = 6) => loop(before + '\n' + block(commands(size), inline) + '\n' + commands(5));
		assert.deepEqual(anchors(await blocks(parent(note))), ['block:1:0:missing-comment']);
		assert.deepEqual(await blocks(note + '\n' + parent(note)), []);
		assert.deepEqual(await blocks(parent(note, ' ' + note)), []);
		assert.deepEqual(await blocks(parent(note, '', 1)), []);
		const overlong = await blocks(parent(notes(4), ' ' + note));
		assert.deepEqual(anchors(overlong), ['comment:2:0:too-long']);
		assert.deepEqual(sources(overlong), [notes(4)]);
		assert.match(overlong[0].message, /блок «Цикл»/u);
		// Empty line breaks the child's before, but not parent's bodyStart.
		assert.deepEqual(sources(await blocks(parent(note + '\n'))), ['Если']);
	});

	test('B5: 1–3 строки, пустая //, избыточное пояснение, посторонние комментарии', async () => {
		const target = block(commands(6));
		for (const n of [1, 2, 3]) { assert.deepEqual(await blocks(notes(n) + '\n' + target), []); }
		const long = notes(2) + '\n//\n' + note;
		const issues = await blocks(long + '\n' + target);
		assert.deepEqual(sources(issues), [long]);
		assert.deepEqual(anchors(issues), ['comment:1:0:too-long']);
		assert.match(issues[0].message, /Сократите поясняющий комментарий.*4.*максимум 3/u);
		assert.deepEqual(sources(await blocks('//\n//\n//\n' + target)), ['Если']);
		assert.deepEqual(await blocks(notes(5) + '\n' + block(commands(6), ' ' + note)), []);
		assert.deepEqual(await blocks('// ' + 'х'.repeat(122) + '\n' + target), []);
		assert.deepEqual(sources(await blocks(block(commands(1) + '\n' + notes(5) + '\n' + commands(5)))), ['Если']);
		assert.deepEqual(await blocks('Если Check(\n A) Тогда ' + note + '\n' + commands(6) + '\nКонецЕсли;'), []);
		assert.deepEqual(sources(await blocks('Если A Тогда Work(); ' + note + '\n' + commands(5) + '\nКонецЕсли;')), ['Если']);
	});

	test('C1/C2: источники пакета, а не поля, aliases, параметры выражений или общие AST-узлы', async () => {
		const cases: [string, number][] = [
			[sql(4), 4], [sql(5), 5], [sql(2), 2],
			['SELECT ' + Array.from({ length: 40 }, (_, i) => 'T.F' + i).join(', ') + ' FROM Catalog.Items AS T', 1],
			['ВЫБРАТЬ Т.Номенклатура.Код ИЗ РегистрНакопления.Товары.Остатки(&Период,) КАК Т ' +
				'СОЕДИНЕНИЕ &Таблица КАК Д ПО Т.Номенклатура = Д.Номенклатура', 2],
			['SELECT T0.Ref AS Ref INTO Temp FROM ' + from(4) + '; SELECT Ref FROM Temp; DROP Temp', 5],
			['SELECT F FROM A UNION ALL SELECT F FROM B', 2],
			['SELECT X.F FROM (SELECT A.F FROM A JOIN B ON A.F = B.F) AS X', 2],
			['SELECT A.F FROM A WHERE A.F IN (SELECT B.F FROM B)', 2],
			['SELECT 1 AS Marker FROM A ORDER BY 1 IN (SELECT 1 FROM B)', 2],
		];
		for (const [query, count] of cases) {
			const target = textFor(query);
			const issues = await queries(target, { minQuerySources: count });
			assert.deepEqual(anchors(issues), ['query:1:0:missing-comment'], query);
			assert.deepEqual(sources(issues), ['Запрос'], query);
			assert.match(issues[0].message, new RegExp(`источников данных: ${count} .*порог ${count}`, 'u'), query);
			assert.deepEqual(await queries(target, { minQuerySources: count + 1 }), [], query);
		}
	});

	test('C3: пояснение к BSL-оператору, а не SQL или соседу; максимум на один оператор', async () => {
		const lit = queryLiteral(sql(5)), statement = 'Запрос.Текст = (\n' + lit + ');';
		for (const s of [statement, 'Q = Новый Запрос(' + lit + ');', 'Возврат ' + lit + ';']) {
			assert.deepEqual(await queries(note + '\n' + s), []);
		}
		assert.deepEqual(await queries('Запрос.Текст = ' + note + '\n' + lit + ';'), []);
		assert.deepEqual(await queries(textFor(sql(5)) + ' ' + note), []);
		assert.deepEqual(sources(await queries(notes(4) + '\n' + statement)), [notes(4)]);
		assert.deepEqual(sources(await queries(textFor('SELECT T0.Ref\n// это текст запроса\nFROM ' + from(5)))), ['Запрос']);
		assert.deepEqual(sources(await queries(statement + '\n' + note + '\nЗапрос.Выполнить();')), ['Запрос']);
		assert.deepEqual(sources(await queries('Work(); ' + note + '\n' + statement)), ['Запрос']);
		const args = (a: number, b: number) => `Use(${queryLiteral(sql(a))}, ${queryLiteral(sql(b))});`;
		assert.deepEqual(await queries(args(3, 3)), []);
		const twoInOne = await queries(args(5, 6));
		assert.deepEqual(sources(twoInOne), ['Use']);
		assert.match(twoInOne[0].message, /6.*порог 5/u);
		const twoStatements = textFor(sql(5)) + ' ' + textFor(sql(5));
		assert.deepEqual(anchors(await queries(twoStatements)), ['query:1:0:missing-comment',
			`query:1:${textFor(sql(5)).length + 1}:missing-comment`]);
	});

	test('C3: комментарий к любому подходящему пакету оператора, не только к максимальному', async () => {
		const args = (a: number, b: number, comment = true) =>
			`Use(${queryLiteral(sql(a))}, ${queryLiteral(sql(b))}, ${comment ? note : ''}\n0);`;
		for (const [a, b] of [[5, 5], [5, 6], [6, 5], [4, 6]]) {
			assert.deepEqual(await queries(args(a, b)), [], `${a}+${b}`);
		}
		// A comment scoped to a subthreshold argument must not explain its qualifying neighbour.
		for (const body of [args(6, 4), args(5, 6, false), args(6, 5, false)]) {
			const issues = await queries(body);
			assert.deepEqual(anchors(issues), ['query:1:0:missing-comment']);
			assert.match(issues[0].message, /6.*порог 5/u);
		}
	});

	test('C4: динамические/неразобранные литералы не подавляют соседнюю находку', async () => {
		const body = [textFor(sql(6)), textFor(sql(5)), 'Q = ' + queryLiteral(sql(6)) + ' + Extra;',
			'Q = "SELECT FROM (";', 'Если Check(' + queryLiteral(sql(6)) + ') Тогда', 'КонецЕсли;'].join('\n');
		assert.deepEqual(anchors(await queries(body, { minQuerySources: 6 })), ['query:1:0:missing-comment']);
	});

	test('C5: одна длинная группа для блока и запроса, две детали, опции независимы', async () => {
		const body = (n: number) => block(notes(n) + '\n' + textFor(sql(5)) + '\n' + commands(5));
		assert.deepEqual(await findings(body(2)), []);
		for (const [checkBlocks, checkQueries] of [[true, true], [true, false], [false, true]]) {
			const issues = await findings(body(4), { checkBlocks, checkQueries });
			assert.deepEqual(anchors(issues), ['comment:2:0:too-long']);
			assert.deepEqual(sources(issues), [notes(4)]);
			assert.equal(issues[0].message.includes('блок «Если»'), checkBlocks);
			assert.equal(issues[0].message.includes('источников данных 5'), checkQueries);
		}
	});

	test('Секции и skipped: нет анализа при двух выключенных, частичный ready не теряется', async () => {
		assert.deepEqual((await run('', { checkBlocks: false, checkQueries: false })).calls, []);
		assert.deepEqual((await run('')).calls, ['blocks', 'queries']);
		assert.deepEqual((await run('', { checkBlocks: false })).calls, ['queries']);
		assert.deepEqual((await run('', { checkQueries: false })).calls, ['blocks']);
		assert.deepEqual((await run('', {}, ['blocks', 'queries'])).result, { status: 'skipped' });
		const both = block(textFor(sql(5)) + '\n' + commands(5));
		assert.deepEqual(sources(await findings(both, {}, ['blocks'])), ['Запрос']);
		assert.deepEqual(sources(await findings(both, {}, ['queries'])), ['Если']);
	});

	test('Регрессия: 6 команд на 3 строках не требуют пустых краёв по прежнему правилу', async () => {
		const body = block(Array(3).fill('A(); B();').join('\n'));
		for (const before of ['', note + '\n']) {
			const src = '\n' + before + body + '\n';
			assert.deepEqual(sources(await blocks(src)), before ? [] : ['Если']);
			const snapshot = { uri, text: wrap(src), version: '1' };
			const result = await loadRule('block-blank-lines').check({
				settings: { options: { maxCompactLines: 3 } }, checkCancellation: cancel,
				bsl: layoutFixture(snapshot),
			} as unknown as RuleContext);
			assert.deepEqual(result, []);
		}
	});
});
