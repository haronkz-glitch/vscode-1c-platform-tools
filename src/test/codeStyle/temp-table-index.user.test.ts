import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { analyzeQueries } from '../../features/codeStyle/analysis/sdbl/analyzeQueries';
import { analyzeQuerySemantics } from '../../features/codeStyle/analysis/sdbl/analyzeQuerySemantics';
import { unwrapGroups } from '../../features/codeStyle/analysis/sdbl/syntax/queryExpressions';
import type { QueryExpression } from '../../features/codeStyle/analysis/sdbl/syntax/types';
import type { QuerySemanticAnalysisResult, QuerySemanticPackage } from '../../features/codeStyle/analysis/sdbl/semanticTypes';
import type { RangeDto, RuleCheckResult, RuleIssue } from '../../features/codeStyle/contracts/diagnostics';
import type { RuleContext, RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { validateRule } from '../../features/codeStyle/core/ruleCatalog/validateRule';
import { ruleCancellation } from './ruleCancellation';

type Context = ReturnType<typeof ruleCancellation> & {
	analyzeQuerySemantics(): Promise<QuerySemanticAnalysisResult>;
	settings: Pick<RuleContext['settings'], 'options'>;
	unwrapQueryGroups(expression: QueryExpression): QueryExpression;
};

type Rule = Omit<RuleDefinition, 'check'> & { check(context: Context): Promise<RuleCheckResult> };
const rule = createRequire(__filename)(path.resolve(__dirname, '../../..', 'user-rules', 'temp-table-index.js')) as Rule;
const uri = 'file:///workspace/Module.bsl';
const token = { isCancellationRequested: false };
const defaults = Object.fromEntries(Object.entries(rule.options ?? {}).map(([id, option]) => [id, option.default]));
const create = 'ВЫБРАТЬ И.Код, И.Склад, И.Дата, И.Сумма, И.Имя ПОМЕСТИТЬ ВТ ИЗ Источник КАК И';
const read = 'ВЫБРАТЬ ВТ.Код ИЗ ВТ';
const lookup = `${read} ГДЕ ВТ.Код = &Код`;

function literal(query: string): string {
	return `"${query.replaceAll('"', '""').replaceAll('\n', '\n\t|')}"`;
}

function moduleText(body: string): string {
	return `Процедура Выполнить()\n\t${body}\nКонецПроцедуры`;
}

function queryModule(query: string): string {
	return moduleText(`Запрос.Текст = ${literal(query)};`);
}

function contextFor(text: string, minRows?: number, cancellation = token) {
	let analysis: QuerySemanticAnalysisResult | undefined;
	let count = 0;
	const methods = ruleCancellation(cancellation);
	const context: Context = {
		...methods,
		unwrapQueryGroups: expression => unwrapGroups(expression, methods.checkCancellation),
		settings: { options: minRows === undefined ? defaults : { minRowsForIndex: minRows } },
		async analyzeQuerySemantics(...args) {
			assert.deepEqual(args, []);
			count++;
			const syntax = await analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
			analysis = await analyzeQuerySemantics(syntax, token);
			return analysis;
		},
	};
	return { context, get analysis() { return analysis; }, get count() { return count; } };
}

async function ready(text: string, { minRows, packages = 1, skipped = 0 }: { minRows?: number; packages?: number; skipped?: number } = {}) {
	const run = contextFor(text, minRows);
	const result = await rule.check(run.context);
	assert.equal(run.count, 1);
	const analysis = run.analysis;
	assert.equal(analysis?.status, 'ready', text);
	assert.equal(analysis.model.uri, uri);
	assert.equal(analysis.model.skippedPackages.length, skipped, JSON.stringify(analysis.model.skippedPackages));
	assert.equal(analysis.model.packages.length, packages, text);
	assert.equal(analysis.packages.length, packages, text);
	assert.ok(Array.isArray(result), JSON.stringify(result));
	return { packages: analysis.packages, issues: result as readonly RuleIssue[] };
}

function stateBindings(pkg: QuerySemanticPackage) {
	return pkg.scopes.flatMap(scope => scope.sources.flatMap(source => source.tempTableStateId === undefined ? [] : [source.tempTableStateId]));
}

function indices(pkg: QuerySemanticPackage) {
	return pkg.tempTables[0].indexes.map(index => ({ unique: index.unique, fields: index.fields.map(field => {
		assert.equal(field.kind, 'name');
		return field.segments.map(segment => segment.text).join('.');
	}) }));
}

function rangeOfName(text: string, line: number, name: string, marker: string): RangeDto {
	const lineText = text.split('\n')[line];
	const start = lineText.indexOf(marker) + marker.length;
	assert.ok(lineText.includes(marker));
	assert.equal(lineText.slice(start, start + name.length), name);
	return { start: { line, character: start }, end: { line, character: start + name.length } };
}

const reasons = {
	missing: /^Временная таблица (.+): отсутствует индекс(?=[.:\s]|$)/iu,
	composition: /^Временная таблица (.+): ни один индекс не содержит необходимый набор полей/iu,
	order: /^Временная таблица (.+): неправильный порядок полей индекса/iu,
};
const fields = ['Код', 'Склад', 'Дата', 'Сумма', 'Имя', 'Code', 'Store'];

function assertIssue(issue: RuleIssue, { name = 'ВТ', cause = 'missing', required }: {
	name?: string; cause?: keyof typeof reasons; required: readonly string[];
}) {
	const match = issue.message.match(reasons[cause]);
	assert.equal(match?.[1], name, issue.message);
	const description = issue.message.slice(issue.message.indexOf(':') + 1);
	assert.deepEqual(fields.filter(field => new RegExp(`(?<![\\p{L}\\p{N}_])${field}(?![\\p{L}\\p{N}_])`, 'iu').test(description)).sort(),
		[...required].sort(), issue.message);
}

suite('Пользовательское правило «Корректное индексирование временных таблиц»', () => {
	test('Поставка: ID, классификация, единственный параметр и ссылки на стандарты', () => {
		validateRule(rule);
		assert.deepEqual([rule.version, rule.minPlatformToolsVersion, rule.requires],
			['1.1.0', '0.9.40-rev8', ['analyzeQuerySemantics', 'unwrapQueryGroups', 'checkCancellation']]);
		assert.match(rule.documentation, /minRowsForIndex/u);
		assert.deepEqual({ apiVersion: rule.apiVersion, id: rule.id, title: rule.title, area: rule.area, sourceKinds: rule.sourceKinds,
			category: rule.category, defaultSeverity: rule.defaultSeverity, defaultEnabled: rule.defaultEnabled }, {
			apiVersion: 2, id: 'temp-table-index', title: 'Корректное индексирование временных таблиц', area: 'queries',
			sourceKinds: ['bsl'], category: 'performance', defaultSeverity: 'warning', defaultEnabled: true,
		});
		assert.deepEqual(rule.options, { minRowsForIndex: { type: 'number', title: 'Минимальное количество записей для индексирования',
			default: 1000, integer: true, min: 1 } });
		assert.deepEqual(rule.references?.flatMap(reference => reference.title.match(/\b\d{3}\b/u) ?? []).sort(), ['652', '658', '726', '777']);
	});

	test('Извлечение: присваивания и конструктор, многострочный литерал, кавычки, комментарии и точные координаты', async () => {
		const query = `ВЫБРАТЬ И.Код, "точка с запятой; ПОМЕСТИТЬ \"\"ВТ\"\"" КАК Имя\nПОМЕСТИТЬ ВТ ИЗ Источник КАК И\n// ПОМЕСТИТЬ Ложная;\n;\n${lookup}`;
		const good = `${create}; ${lookup}`;
		const text = moduleText([
			`Запрос.Текст = ${literal(query)};`,
			`Текст = ${literal(good)};`,
			`Объект = Новый Запрос(${literal(good)});`,
			`Динамический = ${literal(good)} + Суффикс;`,
			`Преобразованный = СтрЗаменить(${literal(good)}, "старый", "новый");`,
			`// Комментарий = ${literal(good)};`,
			'Строка = "ПО ПОЛЮ; ПОМЕСТИТЬ ВТ";',
		].join('\n\t'));
		const { packages, issues } = await ready(text, { packages: 3 });
		assert.deepEqual(packages.map(pkg => pkg.package.instructions.length), [2, 2, 2]);
		assert.equal(issues.length, 3);
		for (const issue of issues) { assertIssue(issue, { required: ['Код'] }); }
		assert.deepEqual(issues.map(issue => issue.location), [2, 6, 7].map(line => ({ uri, range: rangeOfName(text, line, 'ВТ', 'ПОМЕСТИТЬ ') })));
	});

	test('Извлечение: ненадёжный пакет целиком исключён, соседний остаётся доступным', async () => {
		const text = moduleText(`Первый = ${literal(`${create}; ${lookup}; ВЫБРАТЬ Код ИЗ`)};\n\tВторой = ${literal(`${create}; ${lookup}`)};`);
		const { issues } = await ready(text, { skipped: 1 });
		assert.equal(issues.length, 1);
		assert.deepEqual(issues[0].location, { uri, range: rangeOfName(text, 2, 'ВТ', 'ПОМЕСТИТЬ ') });
	});

	test('Извлечение: одноимённые ВТ в разных пакетах и отдельный текст только с чтением', async () => {
		const text = moduleText(`Первый = ${literal(`${create}; ${lookup}`)};\n\tВторой = ${literal(lookup)};` +
			`\n\tТретий = ${literal(`${create} ИНДЕКСИРОВАТЬ ПО Код; ${lookup}`)};`);
		const { packages, issues } = await ready(text, { packages: 3 });
		assert.deepEqual(packages.map(stateBindings), [[packages[0].tempTables[0].id], [], [packages[2].tempTables[0].id]]);
		assert.deepEqual(indices(packages[2]), [{ unique: false, fields: ['Код'] }]);
		assert.equal(issues.length, 1);
		assert.deepEqual(issues[0].location, { uri, range: rangeOfName(text, 1, 'ВТ', 'ПОМЕСТИТЬ ') });
	});

	const selectCode = 'ВЫБРАТЬ И.Код ПОМЕСТИТЬ ВТ ИЗ';
	const bounds: readonly [string, string, number | null, number?][] = [
		['ПЕРВЫЕ 999', create.replace('ВЫБРАТЬ', 'ВЫБРАТЬ ПЕРВЫЕ 999'), 999],
		['ПЕРВЫЕ 1000', create.replace('ВЫБРАТЬ', 'ВЫБРАТЬ ПЕРВЫЕ 1000'), 1000],
		['Порог проекта 999', create.replace('ВЫБРАТЬ', 'ВЫБРАТЬ ПЕРВЫЕ 999'), 999, 999],
		['Порог проекта 1001', create.replace('ВЫБРАТЬ', 'ВЫБРАТЬ ПЕРВЫЕ 1000'), 1000, 1001],
		['Константа без ИЗ', 'ВЫБРАТЬ 42 КАК Код ПОМЕСТИТЬ ВТ', 1],
		['Параметр без ИЗ', 'ВЫБРАТЬ &Код КАК Код ПОМЕСТИТЬ ВТ', 1],
		['Ссылка справочника', `${selectCode} Справочник.Склад КАК И ГДЕ И.Ссылка = &Ссылка`, 1],
		['Ref документа слева от поля', 'SELECT S.Code AS Код INTO ВТ FROM Document.Invoice AS S WHERE &Ref = S.Ref', 1],
		['Ссылка табличной части', `${selectCode} Документ.Покупка.Товары КАК И ГДЕ И.Ссылка = &Ссылка`, null],
		['Регистратор регистра', `${selectCode} РегистрНакопления.Запасы КАК И ГДЕ И.Регистратор = &Документ`, null],
		['Произвольный реквизит', `${selectCode} Справочник.Склад КАК И ГДЕ И.Код = &Код`, null],
		['В по массиву ссылок', `${selectCode} Справочник.Склад КАК И ГДЕ И.Ссылка В (&Ссылки)`, null],
		['Ссылка и дополнительный источник', `${selectCode} Справочник.Склад КАК И, Прочие КАК П ГДЕ И.Ссылка = &Ссылка`, null],
		['Ссылка и соединение', `${selectCode} Справочник.Склад КАК И ВНУТРЕННЕЕ СОЕДИНЕНИЕ Прочие КАК П ПО И.Код = П.Код ГДЕ И.Ссылка = &Ссылка`, null],
		['Ссылка и обход через ИЛИ', `${selectCode} Справочник.Склад КАК И ГДЕ И.Ссылка = &Ссылка ИЛИ И.Код = &Код`, null],
		['Ссылка сравнивается с полем текущей строки', `${selectCode} Справочник.Склад КАК И ГДЕ И.Ссылка = И.ДругаяСсылка`, null],
		['Ссылка из вложенной выборки', `${selectCode} (ВЫБРАТЬ И.Код, И.Ссылка ИЗ Справочник.Склад КАК И) КАК И ГДЕ И.Ссылка = &Ссылка`, null],
		['Ссылка виртуальной таблицы', `${selectCode} РегистрНакопления.Остатки.Остатки(&Период) КАК И ГДЕ И.Ссылка = &Ссылка`, null],
		['Агрегат без группировки', 'ВЫБРАТЬ КОЛИЧЕСТВО(*) КАК Код ПОМЕСТИТЬ ВТ ИЗ Источник', 1],
		['Агрегат вместе с неагрегированным полем', 'ВЫБРАТЬ И.Код, КОЛИЧЕСТВО(*) КАК Сумма ПОМЕСТИТЬ ВТ ИЗ Источник КАК И', null],
		['Все поля группировки фиксированы', `${selectCode} Источник КАК И ГДЕ И.Код = &Код И И.Имя = &Имя СГРУППИРОВАТЬ ПО И.Код, И.Имя`, 1],
		['Отсутствует отбор полей группировки', `${selectCode} Источник КАК И СГРУППИРОВАТЬ ПО И.Код`, null],
		['Только часть полей группировки фиксирована', `${selectCode} Источник КАК И ГДЕ И.Код = &Код СГРУППИРОВАТЬ ПО И.Код, И.Имя`, null],
		['ИЛИ допускает несколько групп', `${selectCode} Источник КАК И ГДЕ И.Код = &А ИЛИ И.Код = &Б СГРУППИРОВАТЬ ПО И.Код`, null],
		['ПО внешнего соединения и группировка', `${selectCode} Источник КАК И ЛЕВОЕ СОЕДИНЕНИЕ Прочие КАК П ПО И.Код = &Код СГРУППИРОВАТЬ ПО И.Код`, null],
		['Наследование границы', `ВЫБРАТЬ ПЕРВЫЕ 7 И.Код ПОМЕСТИТЬ Предыдущая ИЗ Источник КАК И; ${selectCode} Предыдущая КАК И`, 7],
		['Граница ВТ не наследуется при соединении', `ВЫБРАТЬ ПЕРВЫЕ 7 И.Код ПОМЕСТИТЬ Предыдущая ИЗ Источник КАК И; ${selectCode} Предыдущая КАК И ВНУТРЕННЕЕ СОЕДИНЕНИЕ Прочие КАК П ПО И.Код = П.Код`, null],
		['ПЕРВЫЕ применимо независимо от неизвестной границы входной ВТ', `${create.replace('ПОМЕСТИТЬ ВТ', 'ПОМЕСТИТЬ Предыдущая')}; ${selectCode.replace('ВЫБРАТЬ', 'ВЫБРАТЬ ПЕРВЫЕ 3')} Предыдущая КАК И`, 3],
		['Меньшая применимая граница', 'ВЫБРАТЬ ПЕРВЫЕ 999 И.Код ПОМЕСТИТЬ ВТ ИЗ Справочник.Склад КАК И ГДЕ И.Ссылка = &Ссылка', 1],
		['ОБЪЕДИНИТЬ суммирует две известные границы', `${create.replace('ВЫБРАТЬ', 'ВЫБРАТЬ ПЕРВЫЕ 7')} ОБЪЕДИНИТЬ ВЫБРАТЬ ПЕРВЫЕ 8 И.Код, И.Склад, И.Дата, И.Сумма, И.Имя ИЗ Источник КАК И`, 15],
		['ОБЪЕДИНИТЬ ВСЕ с неизвестной второй ветвью', `${create.replace('ВЫБРАТЬ', 'ВЫБРАТЬ ПЕРВЫЕ 7')} ОБЪЕДИНИТЬ ВСЕ ВЫБРАТЬ И.Код, И.Склад, И.Дата, И.Сумма, И.Имя ИЗ Источник КАК И`, null],
		['Исключение по ссылке не переносится на вторую ветвь', `${selectCode} Справочник.Склад КАК И ГДЕ И.Ссылка = &Ссылка ОБЪЕДИНИТЬ ВСЕ ВЫБРАТЬ И.Код ИЗ Источник КАК И`, null],
	];
	for (const [name, creation, bound, minRows] of bounds) {
		test(`Граница: ${name}`, async () => {
			const result = await ready(queryModule(`${creation}; ${lookup}`), { minRows });
			const [pkg] = result.packages;
			const state = pkg.tempTables.find(table => table.name.text === 'ВТ');
			assert.ok(state);
			assert.equal(state.rowUpperBound, bound);
			assert.equal(stateBindings(pkg).at(-1), state.id);
			assert.equal(result.issues.length, bound === null || bound >= (minRows ?? 1000) ? 1 : 0);
		});
	}

	const usages: readonly [string, string, readonly (readonly string[])[], number?][] = [
		['Чтение целиком', read, []],
		['ОБЪЕДИНИТЬ и ОБЪЕДИНИТЬ ВСЕ без условий', `${read} ОБЪЕДИНИТЬ ${read} ОБЪЕДИНИТЬ ВСЕ ${read}`, [], 3],
		['Квалифицированное поле с разным регистром', `${read} ГДЕ вТ.кОд = &Код`, [['Код']]],
		['Однозначное неполное имя и параметр слева', `${read} ГДЕ &Код = Код`, [['Код']]],
		['Неквалифицированное поле при неизвестных колонках другого источника', `${read}, Прочие КАК П ГДЕ Код = &Код И ВТ.Склад = &Склад`, [['Склад']]],
		['ПО и ГДЕ у одного обращения', `${read} ВНУТРЕННЕЕ СОЕДИНЕНИЕ Прочие КАК П ПО ВТ.Код = П.Код ГДЕ ВТ.Склад = &Склад`, [['Код', 'Склад']]],
		['Обе стороны самосоединения с разными псевдонимами', 'ВЫБРАТЬ А.Код ИЗ ВТ КАК А ЛЕВОЕ СОЕДИНЕНИЕ ВТ КАК Б ПО А.Код = Б.Склад', [['Код'], ['Склад']], 2],
		['Независимые ветви объединения', `${lookup} ОБЪЕДИНИТЬ ВСЕ ${read} ГДЕ ВТ.Склад = &Склад`, [['Код'], ['Склад']], 2],
		['В с параметром набора', `${read} ГДЕ ВТ.Код В (&Коды)`, [['Код']]],
		['ИЛИ равенств по одному полю', `${read} ГДЕ ВТ.Код = &А ИЛИ &Б = ВТ.Код`, [['Код']]],
		['ИЛИ разных полей', `${read} ГДЕ ВТ.Код = &А ИЛИ ВТ.Склад = &Б`, []],
		['Необязательная группа после И', `${read} ГДЕ ВТ.Код = &А И (ВТ.Склад = &Б ИЛИ ВТ.Имя = &В)`, [['Код']]],
		['ИЛИ не приводится к равенствам', `${read} ГДЕ ВТ.Код = &А ИЛИ ВТ.Код > &Б`, []],
		['Четыре диапазонных сравнения и обратный операнд', `${read} ГДЕ ВТ.Код > &А И ВТ.Склад >= &Б И &В > ВТ.Сумма И ВТ.Дата <= &Г`, [['Код', 'Склад', 'Сумма', 'Дата']]],
		['МЕЖДУ', `${read} ГДЕ ВТ.Дата МЕЖДУ &Начало И &Конец`, [['Дата']]],
		['МЕЖДУ с одной независимой границей', `${read} ГДЕ ВТ.Код МЕЖДУ ВТ.Склад И &Максимум`, [['Код']]],
		['МЕЖДУ с двумя границами текущей строки', `${read} ГДЕ ВТ.Код МЕЖДУ ВТ.Склад И ВТ.Склад + &Прибавка`, []],
		['Обратное МЕЖДУ с двумя полями ВТ', `${read} ГДЕ &Значение МЕЖДУ ВТ.Код И ВТ.Склад`, [['Код', 'Склад']]],
		['ПОДОБНО с фиксированным началом', `${read} ГДЕ ВТ.Имя ПОДОБНО "АБВ%"`, [['Имя']]],
		['ПОДОБНО с экранированным процентом', `${read} ГДЕ ВТ.Имя ПОДОБНО "!%АБВ%" СПЕЦСИМВОЛ "!"`, [['Имя']]],
		['ПОДОБНО со скобочным шаблоном в начале', `${read} ГДЕ ВТ.Имя ПОДОБНО "[АБ]В%"`, []],
		['ПОДОБНО со скобочным отрицанием в начале', `${read} ГДЕ ВТ.Имя ПОДОБНО "[^А]БВ%"`, []],
		['ПОДОБНО с обычным ^ вне скобок', `${read} ГДЕ ВТ.Имя ПОДОБНО "^АБВ%"`, [['Имя']]],
		['ПОДОБНО с обычным ] вне скобок', `${read} ГДЕ ВТ.Имя ПОДОБНО "]АБВ%"`, [['Имя']]],
		['ПОДОБНО с экранированной открывающей скобкой', `${read} ГДЕ ВТ.Имя ПОДОБНО "![АБ]%" СПЕЦСИМВОЛ "!"`, [['Имя']]],
		['ПОДОБНО с процентом в начале', `${read} ГДЕ ВТ.Имя ПОДОБНО "%АБВ"`, []],
		['ПОДОБНО с подчёркиванием в начале', `${read} ГДЕ ВТ.Имя ПОДОБНО "_АБВ%"`, []],
		['ПОДОБНО с неизвестным шаблоном', `${read} ГДЕ ВТ.Имя ПОДОБНО &Шаблон`, []],
		['ПОДОБНО с необходимым неизвестным спецсимволом', `${read} ГДЕ ВТ.Имя ПОДОБНО "АБВ%" СПЕЦСИМВОЛ &Спецсимвол`, []],
		['НЕ ПОДОБНО', `${read} ГДЕ ВТ.Имя НЕ ПОДОБНО "АБВ%"`, []],
		['НЕ В с параметром набора', `${read} ГДЕ ВТ.Код НЕ В (&Коды)`, []],
		['НЕ МЕЖДУ', `${read} ГДЕ ВТ.Дата НЕ МЕЖДУ &Начало И &Конец`, []],
		['Отрицание равенства', `${read} ГДЕ НЕ (ВТ.Код = &Код)`, []],
		['Неравенство <>', `${read} ГДЕ ВТ.Код <> &Код`, []],
		['Функция над полем', `${read} ГДЕ ЕСТЬNULL(ВТ.Код, 0) = &Код`, []],
		['Арифметика над полем', `${read} ГДЕ ВТ.Код + 1 = &Код`, []],
		['Равенство в ВЫБОР', `${read} ГДЕ ВЫБОР КОГДА ВТ.Код = &Код ТОГДА 1 ИНАЧЕ 0 КОНЕЦ = 1`, []],
		['Два поля текущей строки', `${read} ГДЕ ВТ.Код = ВТ.Склад`, []],
		['Второй операнд зависит от текущей строки', `${read} ГДЕ ВТ.Код = ВТ.Склад + &Прибавка`, []],
		['Разыменование через точку', `${read} ГДЕ ВТ.Код.Имя = &Имя`, []],
		['Непосредственный отбор вложенной выборки', `ВЫБРАТЬ Д.Код ИЗ (${lookup}) КАК Д`, [['Код']]],
		['Нет трассировки проекции вложенной выборки', `ВЫБРАТЬ Д.Код ИЗ (${read}) КАК Д ГДЕ Д.Код = &Код`, []],
		['Одиночный В по проекции', `ВЫБРАТЬ П.Код ИЗ Прочие КАК П ГДЕ П.Код В (${read})`, [['Код']]],
		['Составной В с внутренним условием', 'ВЫБРАТЬ П.Код ИЗ Прочие КАК П ГДЕ (П.Склад, П.Код) В (ВЫБРАТЬ ВТ.Склад, ВТ.Код ИЗ ВТ ГДЕ ВТ.Имя = &Имя)', [['Склад', 'Код', 'Имя']]],
		['Положительный В внутри ПО', `ВЫБРАТЬ А.Код ИЗ Прочие КАК А ВНУТРЕННЕЕ СОЕДИНЕНИЕ Источник КАК Б ПО А.Код В (${read})`, [['Код']]],
		['В с вычисляемой проекцией', 'ВЫБРАТЬ П.Код ИЗ Прочие КАК П ГДЕ П.Код В (ВЫБРАТЬ ВТ.Код + 1 ИЗ ВТ)', []],
		['НЕ В сохраняет внутренний отбор', `ВЫБРАТЬ П.Код ИЗ Прочие КАК П ГДЕ П.Код НЕ В (${read} ГДЕ ВТ.Склад = &Склад)`, [['Склад']]],
		['В внутри НЕ сохраняет внутренний отбор', `ВЫБРАТЬ П.Код ИЗ Прочие КАК П ГДЕ НЕ (П.Код В (${read} ГДЕ ВТ.Склад = &Склад))`, [['Склад']]],
		['В в необязательном ИЛИ сохраняет внутренний отбор', `ВЫБРАТЬ П.Код ИЗ Прочие КАК П ГДЕ П.Код В (${read} ГДЕ ВТ.Склад = &Склад) ИЛИ П.Код = &Значение`, [['Склад']]],
		['В с одинаковым псевдонимом в разных областях', 'ВЫБРАТЬ Т.Код ИЗ Прочие КАК Т ГДЕ Т.Код В (ВЫБРАТЬ Т.Код ИЗ ВТ КАК Т)', [['Код']]],
		['В с объединением сопоставляется с каждой ветвью', `ВЫБРАТЬ П.Код ИЗ Прочие КАК П ГДЕ П.Код В (${read} ОБЪЕДИНИТЬ ВСЕ ВЫБРАТЬ ВТ.Склад ИЗ ВТ)`, [['Код'], ['Склад']], 2],
	];
	for (const [name, usage, expected, accesses = 1] of usages) {
		test(`Поля: ${name}`, async () => {
			const { packages: [pkg], issues } = await ready(queryModule(`${create}; ${usage}`));
			const [state] = pkg.tempTables;
			assert.equal(state.rowUpperBound, null);
			assert.deepEqual(state.columns.names.map(column => column.text), fields.slice(0, 5));
			assert.deepEqual(stateBindings(pkg), Array<number>(accesses).fill(state.id));
			const predicates = pkg.scopes.flatMap(scope => scope.where ? [scope.where] : []);
			if (usage.includes('ГДЕ')) {
				assert.ok(predicates.some(predicate => predicate.required.length && predicate.fields.length));
			}
			if (usage.includes('ПОДОБНО')) {
				const [expression] = predicates[0].required;
				assert.equal(expression.kind, 'like');
				assert.equal(expression.negated, usage.includes('НЕ ПОДОБНО'));
				assert.equal(expression.pattern.kind, usage.includes('&Шаблон') ? 'parameter' : 'literal');
				assert.equal(expression.escape?.kind, usage.includes('&Спецсимвол') ? 'parameter' : usage.includes('СПЕЦСИМВОЛ') ? 'literal' : undefined);
			}
			if (usage.includes('МЕЖДУ')) {
				const [expression] = predicates[0].required;
				assert.equal(expression.kind, 'between');
				assert.equal(expression.negated, usage.includes('НЕ МЕЖДУ'));
			}
			if (usage.includes('Код = &Код И ВТ.Склад')) {
				assert.deepEqual(pkg.scopes[1].where?.fields.map(field => field.kind), ['unknown', 'direct']);
			}
			if (usage.includes('ВТ.Код.Имя')) { assert.equal(pkg.scopes[1].where?.fields[0].kind, 'dereference'); }
			if (usage.includes('В (ВЫБРАТЬ')) {
				const memberships = pkg.scopes.flatMap(scope => scope.memberships);
				assert.ok(memberships.length > 0);
				assert.ok(memberships.every(membership => membership.branches.every(branch => branch.pairs !== null)));
			}
			assert.equal(issues.length, expected.length, JSON.stringify(issues));
			for (const [index, required] of expected.entries()) { assertIssue(issues[index], { required }); }
		});
	}

	test('Поля: английский запрос, имена колонок первой ветви и индекс в конце объединения', async () => {
		const text = queryModule('SeLeCt S.A AS Code, S.B AS Store InTo Temp FROM Source AS S ' +
			'UNION ALL SELECT S.C AS Other, S.D AS Another FROM Source AS S INDEX BY Code; SELECT T.Code FROM temp AS T WHERE T.cOdE = &Code');
		const { packages: [pkg], issues } = await ready(text);
		const [state] = pkg.tempTables;
		assert.deepEqual(state.columns.names.map(name => name.text), ['Code', 'Store']);
		assert.deepEqual(stateBindings(pkg), [state.id]);
		assert.deepEqual(indices(pkg), [{ unique: false, fields: ['Code'] }]);
		assert.deepEqual(issues, []);
	});

	test('Поля: неизвестные пары одной ветви В оставляют только её внутренний отбор', async () => {
		const usage = 'ВЫБРАТЬ П.Код ИЗ Прочие КАК П ГДЕ (П.Код, П.Имя) В (ВЫБРАТЬ Т.Код, Т.Имя ИЗ ВТ КАК Т ' +
			'ОБЪЕДИНИТЬ ВСЕ ВЫБРАТЬ Т.Код, Н.* ИЗ ВТ КАК Т, Неизвестный КАК Н ГДЕ Т.Имя = &Имя)';
		const { packages: [pkg], issues } = await ready(queryModule(`${create}; ${usage}`));
		assert.deepEqual(stateBindings(pkg), Array<number>(2).fill(pkg.tempTables[0].id));
		const membership = pkg.scopes[1].where?.memberships[0];
		assert.ok(membership);
		assert.deepEqual(membership.branches.map(branch => branch.pairs?.length ?? null), [2, null]);
		assert.equal(issues.length, 2);
		assertIssue(issues[0], { required: ['Код', 'Имя'] });
		assertIssue(issues[1], { required: ['Имя'] });
	});

	const twoEqualities = `${read} ГДЕ ВТ.Код = &Код И ВТ.Склад = &Склад`;
	const equalityRanges = `${read} ГДЕ ВТ.Код = &Код И ВТ.Дата >= &Дата И ВТ.Сумма > &Сумма`;
	const indexed: readonly [string, readonly string[][], string, keyof typeof reasons | null, readonly string[], (readonly boolean[])?][] = [
		['Отсутствует индекс', [], twoEqualities, 'missing', ['Код', 'Склад']],
		['Отсутствует Склад в индексе', [['Код', 'Имя']], twoEqualities, 'composition', ['Код', 'Склад']],
		['Разрыв префикса посторонним полем', [['Код', 'Имя', 'Склад']], twoEqualities, 'order', ['Код', 'Склад']],
		['Допустимая перестановка равенств', [['Склад', 'Код']], twoEqualities, null, []],
		['Дополнительное поле после префикса', [['Склад', 'Код', 'Сумма']], twoEqualities, null, []],
		['Два отдельных индекса не заменяют составной', [['Код'], ['Склад']], twoEqualities, 'composition', ['Код', 'Склад']],
		['Подходящий уникальный набор среди других', [['Склад', 'Код'], ['Имя']], twoEqualities, null, [], [true, false]],
		['Уникальный набор с неверным порядком', [['Имя', 'Код', 'Склад'], ['Имя']], twoEqualities, 'order', ['Код', 'Склад'], [true, false]],
		['Один из диапазонов сразу после равенства, Дата', [['Код', 'Дата']], equalityRanges, null, []],
		['Другой диапазон сразу после равенства, Сумма', [['Код', 'Сумма']], equalityRanges, null, []],
		['Диапазон перед равенством', [['Дата', 'Код']], equalityRanges, 'order', ['Код', 'Дата', 'Сумма']],
		['Диапазон отсутствует, указываются варианты', [['Код', 'Имя']], equalityRanges, 'composition', ['Код', 'Дата', 'Сумма']],
		['Из двух наборов причина о порядке при наличии состава', [['Код'], ['Сумма', 'Код']], equalityRanges, 'order', ['Код', 'Дата', 'Сумма']],
		['Диапазон сразу после пустой группы равенств', [['Дата', 'Сумма']], `${read} ГДЕ ВТ.Дата >= &Дата И ВТ.Сумма > &Сумма`, null, []],
		['Единственное поле должно быть первым', [['Имя', 'Код']], lookup, 'order', ['Код']],
		['Поле диапазона совпадает с полем равенства', [['Код']], `${lookup} И ВТ.Код > &ДругойКод`, null, []],
	];
	for (const [name, sets, usage, cause, required, uniqueness] of indexed) {
		test(`Индексы: ${name}`, async () => {
			const index = sets.length === 0 ? '' : sets.length === 1 ? ` ИНДЕКСИРОВАТЬ ПО ${sets[0].join(', ')}` :
				` ИНДЕКСИРОВАТЬ ПО НАБОРАМ (${sets.map((set, i) => `(${set.join(', ')})${uniqueness?.[i] ? ' УНИКАЛЬНО' : ''}`).join(', ')})`;
			const { packages: [pkg], issues } = await ready(queryModule(`${create}${index}; ${usage}`));
			assert.deepEqual(indices(pkg), sets.map((fields, i) => ({ unique: uniqueness?.[i] ?? false, fields })));
			assert.deepEqual(stateBindings(pkg), [pkg.tempTables[0].id]);
			assert.ok(pkg.scopes[1].where?.required.length && pkg.scopes[1].where.fields.every(field => field.kind === 'direct'));
			assert.equal(issues.length, cause ? 1 : 0, JSON.stringify(issues));
			if (cause) { assertIssue(issues[0], { cause, required }); }
			if (required.includes('Сумма')) { assert.match(issues[0].message, /одно из полей/iu); }
		});
	}

	for (const [name, index, expected] of [
		['Составной индекс удовлетворяет только использованию по первому полю', 'ИНДЕКСИРОВАТЬ ПО Код, Склад', 1],
		['Отдельные наборы подходят разным использованиям', 'ИНДЕКСИРОВАТЬ ПО НАБОРАМ ((Код), (Склад))', 0],
	] as const) {
		test(`Индексы: ${name}`, async () => {
			const { packages: [pkg], issues } = await ready(queryModule(`${create} ${index}; ${lookup}; ${read} ГДЕ ВТ.Склад = &Склад`));
			assert.deepEqual(stateBindings(pkg), Array<number>(2).fill(pkg.tempTables[0].id));
			assert.deepEqual(indices(pkg), expected ? [{ unique: false, fields: ['Код', 'Склад'] }] :
				[{ unique: false, fields: ['Код'] }, { unique: false, fields: ['Склад'] }]);
			assert.equal(issues.length, expected, JSON.stringify(issues));
			if (expected) { assertIssue(issues[0], { cause: 'order', required: ['Склад'] }); }
		});
	}

	test('Индексы: малый размер освобождает и при индексе по другому полю', async () => {
		const { packages: [pkg], issues } = await ready(queryModule(`${create.replace('ВЫБРАТЬ', 'ВЫБРАТЬ ПЕРВЫЕ 1')} ИНДЕКСИРОВАТЬ ПО Имя; ${lookup}`));
		assert.equal(pkg.tempTables[0].rowUpperBound, 1);
		assert.deepEqual(indices(pkg), [{ unique: false, fields: ['Имя'] }]);
		assert.deepEqual(stateBindings(pkg), [pkg.tempTables[0].id]);
		assert.deepEqual(issues, []);
	});

	const smallCreate = 'ВЫБРАТЬ ПЕРВЫЕ 999 И.Код ПОМЕСТИТЬ ВТ ИЗ Источник КАК И';
	const idAfterAppend = 'ВЫБРАТЬ 1 КАК Код ДОБАВИТЬ ВТ';

	test('Жизненный цикл: до ДОБАВИТЬ то же требование освобождается по малой границе', async () => {
		const { packages: [pkg], issues } = await ready(queryModule(`${smallCreate}; ${lookup}; ${idAfterAppend}`));
		const [before, after] = pkg.tempTables;
		assert.deepEqual([before.rowUpperBound, after.rowUpperBound], [999, 1000]);
		assert.deepEqual(stateBindings(pkg), [before.id]);
		assert.deepEqual(issues, []);
	});

	test('Жизненный цикл: порог после ДОБАВИТЬ, неизвестная добавка, УНИЧТОЖИТЬ и одинаковые требования независимо', async () => {
		const text = queryModule([smallCreate, lookup, idAfterAppend, lookup, lookup, 'УНИЧТОЖИТЬ ВТ', smallCreate,
			'ВЫБРАТЬ И.Код ДОБАВИТЬ ВТ ИЗ Источник КАК И', lookup].join(';\n'));
		const { packages: [pkg], issues } = await ready(text);
		const [before, after, recreated, unknown] = pkg.tempTables;
		assert.deepEqual(pkg.tempTables.map(table => table.rowUpperBound), [999, 1000, 999, null]);
		assert.deepEqual(stateBindings(pkg), [before.id, after.id, after.id, unknown.id]);
		assert.deepEqual(pkg.tempTables.map(table => table.createInstructionIndex), [0, 0, 6, 6]);
		assert.notDeepEqual(before.name.range, recreated.name.range);
		assert.equal(issues.length, 2);
		for (const [index, line] of [1, 7].entries()) {
			assertIssue(issues[index], { required: ['Код'] });
			assert.deepEqual(issues[index].location, { uri, range: rangeOfName(text, line, 'ВТ', 'ПОМЕСТИТЬ ') });
		}
	});

	test('Жизненный цикл: чтение в ДОБАВИТЬ видит исходную границу, исходный индекс сохраняется', async () => {
		const text = queryModule(`${smallCreate} ИНДЕКСИРОВАТЬ ПО Код; ВЫБРАТЬ ВТ.Код ДОБАВИТЬ ВТ ИЗ ВТ ГДЕ ВТ.Код = &Код; ${lookup}`);
		const { packages: [pkg], issues } = await ready(text);
		const [before, after] = pkg.tempTables;
		assert.deepEqual([before.rowUpperBound, after.rowUpperBound], [999, 1998]);
		assert.deepEqual(stateBindings(pkg), [before.id, after.id]);
		assert.deepEqual(after.indexes, before.indexes);
		assert.deepEqual(indices(pkg), [{ unique: false, fields: ['Код'] }]);
		assert.deepEqual(issues, []);
	});

	test('Дедупликация: перестановка равенств, повтор поля, совпадение E/R и независимое второе требование', async () => {
		const text = queryModule([create, twoEqualities, `${read} ГДЕ ВТ.Склад = &Склад И ВТ.Код = &Код И ВТ.Код > &Нижняя`,
			`${twoEqualities} И ВТ.Код = &Другой`, `${read} ГДЕ ВТ.Склад = &Склад`, `${read} ГДЕ ВТ.Склад = &ДругойСклад`].join('; '));
		const { packages: [pkg], issues } = await ready(text);
		assert.deepEqual(stateBindings(pkg), Array<number>(5).fill(pkg.tempTables[0].id));
		assert.equal(issues.length, 2);
		assertIssue(issues[0], { required: ['Код', 'Склад'] });
		assertIssue(issues[1], { required: ['Склад'] });
	});

	test('Штатный пропуск неполного BSL', async () => {
		const run = contextFor('Процедура Выполнить()');
		assert.deepEqual(await rule.check(run.context), { status: 'skipped' });
		assert.equal(run.count, 1);
		assert.equal(run.analysis?.status, 'skipped');
	});

	test('Ошибка или отмена анализа сохраняются', async () => {
		const context = contextFor('').context;
		for (const error of [new Error('Ошибка анализа'), Object.assign(new Error('Отмена'), { code: 'cancelled' })]) {
			await assert.rejects(rule.check({ ...context, analyzeQuerySemantics: async () => { throw error; } }), actual => actual === error);
		}
	});

	test('Отмена при обходе пакета прерывает обработку модели', async () => {
		let readsAfterAnalysis = 0;
		const run = contextFor(queryModule(`${create}; ${twoEqualities}; ${equalityRanges}`), undefined, {
			get isCancellationRequested(): boolean { return run.analysis?.status === 'ready' && ++readsAfterAnalysis >= 4; },
		});
		await assert.rejects(rule.check(run.context), { code: 'cancelled' });
		assert.equal(run.count, 1);
		assert.equal(readsAfterAnalysis, 4);
	});

	test('Английское ADD достигает порога и меняет состояние ВТ для чтения', async () => {
		const text = moduleText(`Query.Text = ${literal('SELECT TOP 999 S.Code INTO Temp FROM Catalog.Items AS S;\n' +
			'SELECT 1 AS Code ADD Temp;\nSELECT T.Code FROM Temp AS T WHERE T.Code = &Code')};`);
		const { packages: [pkg], issues } = await ready(text, { minRows: 1000 });
		assert.equal(pkg.package.instructions.length, 3);
		assert.deepEqual(pkg.tempTables.map(state => state.rowUpperBound), [999, 1000]);
		const [before, after] = pkg.tempTables;
		assert.equal(before.createInstructionIndex, after.createInstructionIndex);
		assert.notEqual(before.id, after.id);
		assert.deepEqual(stateBindings(pkg), [after.id]);
		assert.equal(pkg.scopes[2].sources[0].tempTableStateId, after.id);
		assert.equal(issues.length, 1);
		assertIssue(issues[0], { name: 'Temp', required: ['Code'] });
		assert.deepEqual(issues[0].location, { uri, range: rangeOfName(text, 1, 'Temp', 'INTO ') });
	});

	test('Литерал внутри вложенного вызова StrReplace исключается до разбора', async () => {
		const text = moduleText(`Query.Text = StrReplace(Identity(${literal(`${selectCode} Источник КАК И;\n${lookup}`)}), "ВТ", "Таблица");`);
		const { packages, issues } = await ready(text, { packages: 0, skipped: 0 });
		assert.deepEqual(packages, []);
		assert.deepEqual(issues, []);
	});

	for (const [name, clause] of [
		['ИЛИ с тем же значением Ссылки', 'Справочник.Товары КАК И ГДЕ И.Ссылка = &Ссылка ИЛИ И.Ссылка = &Ссылка'],
		['ИЛИ с тем же значением поля группировки', 'Источник КАК И ГДЕ И.Код = &Код ИЛИ И.Код = &Код СГРУППИРОВАТЬ ПО И.Код'],
		['Ссылка сравнивается с независимым вызовом ЕСТЬNULL', 'Справочник.Товары КАК И ГДЕ И.Ссылка = ЕСТЬNULL(&Ссылка, &Резерв)'],
		['Поле группировки сравнивается с независимым вызовом ЕСТЬNULL', 'Источник КАК И ГДЕ И.Код = ЕСТЬNULL(&Код, &Резерв) СГРУППИРОВАТЬ ПО И.Код'],
	] as const) {
		test(`Граница ВТ в одну строку: ${name}`, async () => {
			const { packages: [pkg], issues } = await ready(queryModule(`${selectCode} ${clause}; ${lookup}`));
			const [state] = pkg.tempTables;
			assert.deepEqual(stateBindings(pkg), [state.id]);
			assert.equal(pkg.scopes[0].where?.expression.kind, 'binary');
			assert.equal(state.rowUpperBound, 1);
			assert.deepEqual(state.indexes, []);
			assert.deepEqual(issues, []);
		});
	}

	const ambiguousUsage = 'SELECT T.Code FROM Temp AS T, Source1 AS S1, Source2 AS S2 WHERE T.Code = Other';
	test('Неоднозначное поле за пределами полной схемы ВТ даёт требование к индексу', async () => {
		const text = queryModule(`SELECT S.Code INTO Temp FROM Source AS S;\n${ambiguousUsage}`);
		const { packages: [pkg], issues } = await ready(text);
		const [state] = pkg.tempTables;
		assert.deepEqual(stateBindings(pkg), [state.id]);
		assert.equal(state.columns.complete, true);
		assert.deepEqual(state.columns.names.map(name => name.text), ['Code']);
		const { where, sources: [t, s1, s2] } = pkg.scopes[1];
		assert.ok(where);
		const [left, right] = where.fields;
		assert.equal(left.kind, 'direct');
		assert.equal(left.sourceId, t.id);
		assert.equal(right.kind, 'unknown');
		const { expression } = where;
		assert.equal(expression.kind, 'binary');
		const possible = where.operands.find(operand => operand.expression === expression.right)?.possibleSourceIds;
		assert.equal(possible?.length, 2);
		assert.deepEqual(new Set(possible), new Set([s1.id, s2.id]));
		assert.equal(issues.length, 1);
		assertIssue(issues[0], { name: 'Temp', required: ['Code'] });
		assert.deepEqual(issues[0].location, { uri, range: rangeOfName(text, 1, 'Temp', 'INTO ') });
	});

	for (const [projection, complete] of [['S.Code, S.Other', true], ['S.Code, S.*', false]] as const) {
		test(`Возможная зависимость от ВТ с проекцией ${projection} исключает требование к индексу`, async () => {
			const { packages: [pkg], issues } = await ready(queryModule(`SELECT ${projection} INTO Temp FROM Source AS S; ${ambiguousUsage}`));
			const [state] = pkg.tempTables;
			assert.equal(state.columns.complete, complete);
			assert.deepEqual(stateBindings(pkg), [state.id]);
			const { where, sources: [t] } = pkg.scopes[1];
			assert.ok(where);
			const { expression } = where;
			assert.equal(expression.kind, 'binary');
			const possible = where.operands.find(operand => operand.expression === expression.right)?.possibleSourceIds;
			assert.ok(possible?.includes(t.id));
			assert.deepEqual(issues, []);
		});
	}

	test('Неизвестная зависимость в новой модели не считается ошибкой совместимости', async () => {
		const { packages: [pkg], issues } = await ready(queryModule(`${create}; ${read} ГДЕ ВТ.Код = Скрытый.Код`));
		const where = pkg.scopes[1].where;
		assert.ok(where);
		const { expression } = where;
		assert.equal(expression.kind, 'binary');
		assert.equal(where.operands.find(operand => operand.expression === expression.right)?.possibleSourceIds, null);
		assert.deepEqual(issues, []);
	});

	test('Контракт API 2 проверяется при загрузке, вложенные скобки снимаются при проверке запроса', async () => {
		assert.throws(() => validateRule({ ...rule, minPlatformToolsVersion: '999.0.0' }), /minPlatformToolsVersion/u);
		assert.throws(() => validateRule({ ...rule, requires: ['unknown'] }), /requires/u);
		const { packages: [pkg], issues } = await ready(queryModule(`${create}; ${read} ГДЕ ((ВТ.Код)) = &Код`));
		const where = pkg.scopes[1].where;
		assert.ok(where);
		assert.equal(where.expression.kind, 'binary');
		assert.equal(where.expression.left.kind, 'group');
		assert.equal(where.expression.left.expression.kind, 'group');
		assert.ok(where.operands.length);
		assert.deepEqual(issues.map(issue => issue.message), ['Временная таблица ВТ: отсутствует индекс с необходимыми полями: Код.']);
	});
});
