import { queryPackages } from './queryNameFixture';
import type { QueryPackagesSelection } from '../../features/codeStyle/contracts/query';
import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import type { QueryMetadataAnalysisResult, QuerySemanticPackage } from '../../features/codeStyle/analysis/sdbl/semanticTypes';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { validateRule } from '../../features/codeStyle/core/ruleCatalog/validateRule';
import { analyzeModule, analyzeNames, conflicts, balance, items, pairedSources, partners, queryLiteral, queryModule, rangeText, token, uri } from './queryNameFixture';
import { ruleCancellation } from './ruleCancellation';

type Context = ReturnType<typeof ruleCancellation> & {
	sdbl: {
		packages(options: QueryPackagesSelection): Promise<ReturnType<typeof queryPackages>>;
	};
};
type Rule = Omit<RuleDefinition, 'check'> & { check(context: Context): ReturnType<RuleDefinition['check']> };

const rule = createRequire(__filename)(path.resolve(__dirname, '../../..', 'user-rules', 'query-ambiguous-field.js')) as Rule;

function contextFor(result: QueryMetadataAnalysisResult): Context {
	return { ...ruleCancellation(token), sdbl: { packages: async options => {
		assert.deepEqual(options, { include: { semantics: { facts: ['nameProblems'] } } });
		return queryPackages(result, options);
	} } };
}

suite('Code Style: пользовательское правило query-ambiguous-field', () => {
	test('#53: звёздочка в ВТ и повторный псевдоним в самосоединении', async () => {
		const text = queryModule(`ВЫБРАТЬ Н.* ПОМЕСТИТЬ ВТ ИЗ ${items} КАК Н;\nВЫБРАТЬ Код ИЗ ВТ КАК Н, ВТ КАК М`);
		const result = await analyzeModule(text);
		assert.equal(result.status, 'ready');
		const issues = await rule.check(contextFor(result));
		assert.ok(Array.isArray(issues));
		assert.deepEqual(issues.map(issue => rangeText(text, issue.location.range)), ['Код']);
		assert.match(issues[0].message, /«Н» и «М»/u);
	});

	test('R35 S12–13: независимые диапазоны в CRLF, удвоенные кавычки и изолированный пропуск', async () => {
		const text = [
			'Процедура Тест()',
			'А = "ВЫБРАТЬ (";',
			`Б = ${queryLiteral(`ВЫБРАТЬ "😀" КАК Текст, кОд ИЗ ${pairedSources}\nГДЕ Код = &Код`)};`,
			'В = "ВЫБРАТЬ Код" + Текст;',
			'Г = "SELECT cOdE FROM cAtAlOg.Номенклатура AS A, CATALOG.Контрагенты AS B";',
			'КонецПроцедуры',
		].join('\n').replaceAll('\n', '\r\n');
		const result = await analyzeModule(text);
		assert.equal(result.status, 'ready');
		assert.equal(result.packages.length, 2);
		assert.deepEqual(result.model.skippedPackages.map(item => item.reason), ['parse-error']);
		const issues = await rule.check(contextFor(result));
		assert.ok(Array.isArray(issues));
		assert.deepEqual(issues.map(({ location, fix }) => [location.uri, rangeText(text, location.range), fix]),
			[[uri, 'кОд', undefined], [uri, 'Код', undefined], [uri, 'cOdE', undefined]]);
		assert.deepEqual(issues.map(issue => issue.location.range), [
			{ start: { line: 2, character: 31 }, end: { line: 2, character: 34 } },
			{ start: { line: 3, character: 6 }, end: { line: 3, character: 9 } },
			{ start: { line: 5, character: 12 }, end: { line: 5, character: 16 } },
		]);
		assert.equal(issues[0].message, 'Неоднозначное поле «кОд». Поле доступно в источниках «Н» и «К». ' +
			'Укажите однозначный псевдоним нужного источника. При необходимости назначьте такой псевдоним.');
	});

	test('R35 S03/S12: отдельные употребления конфликтующего квалификатора и рекомендация', async () => {
		const query = `ВЫБРАТЬ Номенклатура.Ссылка ИЗ ${items} КАК Номенклатура\n` +
			`ЛЕВОЕ СОЕДИНЕНИЕ ${balance}() КАК Ост ПО Номенклатура.Ссылка = Ост.Номенклатура`;
		const { pkg, text, result } = await analyzeNames(query);
		assert.deepEqual(conflicts(pkg).map(problem => [problem.section, problem.reason]),
			[['select', 'qualifier-field-conflict'], ['join', 'qualifier-field-conflict']]);
		for (const problem of conflicts(pkg)) {
			const qualified = problem.candidates.find(candidate => candidate.interpretation === 'qualified');
			assert.deepEqual(qualified?.qualifier, ['Номенклатура']);
			assert.equal(qualified.qualifierKind, 'explicit-alias');
			assert.ok(qualified.declarationRange);
			assert.ok(problem.candidates.some(candidate => candidate.sourceLabel === 'Ост' && candidate.fieldPath[0] === 'Номенклатура'));
		}
		const control = await analyzeNames(query.replaceAll('КАК Номенклатура', 'КАК НомИсточник').replaceAll('Номенклатура.Ссылка', 'НомИсточник.Ссылка'));
		assert.deepEqual(control.pkg.nameProblems, []);
		const issues = await rule.check(contextFor(result));
		assert.ok(Array.isArray(issues));
		assert.deepEqual(issues.map(({ location }) => rangeText(text, location.range)), ['Номенклатура.Ссылка', 'Номенклатура.Ссылка']);
		assert.equal(issues[1].location.range.start.line, issues[0].location.range.start.line + 1);
		for (const issue of issues) {
			assert.match(issue.message, /Номенклатура\.Ссылка/u);
			assert.match(issue.message, /«Ост»/u);
			assert.match(issue.message, /Переименуйте .*псевдоним/u);
			assert.equal(issue.fix, undefined);
		}
		const { nameProblems } = result.packages[0];
		assert.ok(nameProblems);
		assert.deepEqual(await rule.check(contextFor({
			...result, packages: [{ ...result.packages[0], nameProblems: [...nameProblems, nameProblems[0]] }],
		})), issues);
	});

	for (const [name, query, facts, expected] of [
		['отсутствующее поле, невыясненная схема, обычная ссылка и декларации',
			`ВЫБРАТЬ Н.Несуществующее, &Параметр, 1, Н.Поставщик.Код ИЗ ${items} КАК Н;\n` +
				'ВЫБРАТЬ 1 КАК Имя, 2 КАК Имя ИЗ Неизвестный КАК Н, Другой КАК Н; ВЫБРАТЬ Неизвестное ИЗ Источник',
			(pkg: QuerySemanticPackage) => pkg.nameProblems?.map(problem => problem.kind), ['not-found', 'indeterminate']],
		['ошибки деклараций источников не классифицируются как неоднозначные поля',
			`ВЫБРАТЬ Код ИЗ ${items} КАК Н, ${partners} КАК Н;\n` +
				'ВЫБРАТЬ Код ИЗ (ВЫБРАТЬ 1 КАК Код), (ВЫБРАТЬ 2 КАК Код)',
			(pkg: QuerySemanticPackage) => pkg.scopes.filter(scope => scope.sources.length === 2).map(scope => scope.fields[0].kind), ['unknown', 'unknown']],
	] as const) {
		test('R35 S13: ' + name, async () => {
			const { pkg, result } = await analyzeNames(query);
			assert.deepEqual(facts(pkg), expected);
			const checked = await rule.check(contextFor(result));
			assert.ok('issues' in checked);
			assert.deepEqual(checked.issues, []);
			assert.deepEqual(checked.unchecked?.map(reason => reason.code), ['query-names-incomplete']);
		});
	}

	test('R35 S12: составное обращение выделяет неоднозначное основание один раз', async () => {
		const text = queryModule(`ВЫБРАТЬ ВЫРАЗИТЬ(Поставщик КАК Справочник.Контрагенты).Несуществующее ИЗ ${items} КАК Н, ${items} КАК М`);
		const result = await analyzeModule(text);
		assert.equal(result.status, 'ready');
		assert.deepEqual(result.model.skippedPackages, []);
		const issues = await rule.check(contextFor(result));
		assert.ok(Array.isArray(issues));
		assert.deepEqual(issues.map(issue => rangeText(text, issue.location.range)), ['Поставщик']);
	});

	test('R35 S14: метаданные правила, готовые и пропущенные результаты, отмена', async () => {
		validateRule(rule);
		assert.deepEqual([rule.version, rule.minPlatformToolsVersion, rule.requires],
			['1.3.1', '0.9.40-rev19', ['sdbl.packages', 'checkCancellation']]);
		assert.deepEqual([rule.apiVersion, rule.id, rule.title, rule.area, rule.category, rule.defaultSeverity,
			rule.defaultEnabled, rule.sourceKinds, rule.options],
		[3, 'query-ambiguous-field', 'Неоднозначное поле в запросе', 'queries', 'reliability', 'error', true, ['bsl'], undefined]);
		const ready = await analyzeModule(queryModule('ВЫБРАТЬ 1 КАК Результат'));
		assert.equal(ready.status, 'ready');
		assert.deepEqual(await rule.check(contextFor(ready)), []);
		const noQueries = await analyzeModule('Процедура Тест()\nКонецПроцедуры');
		assert.equal(noQueries.status, 'ready');
		assert.deepEqual(noQueries.packages, []);
		assert.deepEqual(await rule.check(contextFor(noQueries)), []);
		const skipped = await analyzeModule('Процедура Тест()');
		assert.equal(skipped.status, 'skipped');
		assert.deepEqual(await rule.check(contextFor(skipped)), { status: 'skipped' });
		const failure = new Error('Ошибка чтения схемы');
		await assert.rejects(async () => rule.check({
			...ruleCancellation(token), sdbl: { packages: async () => { throw failure; } },
		}), error => error === failure);
		await assert.rejects(async () => rule.check({
			...ruleCancellation({ isCancellationRequested: true }),
			sdbl: { packages: async () => assert.fail('API вызван после отмены') },
		}), { code: 'cancelled' });
		let cancelled = false;
		await assert.rejects(async () => rule.check({
			...ruleCancellation({ get isCancellationRequested() { return cancelled; } }),
			sdbl: { packages: async options => { cancelled = true; return queryPackages(ready, options); } },
		}), { code: 'cancelled' });
	});
});
