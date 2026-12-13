import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import type { QueryMetadataAnalysisResult } from '../../features/codeStyle/analysis/sdbl/semanticTypes';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { validateRule } from '../../features/codeStyle/core/ruleCatalog/validateRule';
import { analyzeModule, balance, items, pairedSources, partners, queryLiteral, queryModule, rangeText, token, uri } from './queryNameFixture';
import { ruleCancellation } from './ruleCancellation';

type Context = ReturnType<typeof ruleCancellation> & {
	analyzeQuerySemantics(options: { facts: ['nameProblems'] }): Promise<QueryMetadataAnalysisResult>;
};
type Rule = Omit<RuleDefinition, 'check'> & { check(context: Context): ReturnType<RuleDefinition['check']> };

const rule = createRequire(__filename)(path.resolve(__dirname, '../../..', 'user-rules', 'query-ambiguous-field.js')) as Rule;

function contextFor(result: QueryMetadataAnalysisResult): Context {
	return { ...ruleCancellation(token), analyzeQuerySemantics: async options => {
		assert.deepEqual(options, { facts: ['nameProblems'] });
		return result;
	} };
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
		const text = queryModule(`ВЫБРАТЬ Номенклатура.Ссылка ИЗ ${items} КАК Номенклатура\n` +
			`ЛЕВОЕ СОЕДИНЕНИЕ ${balance}() КАК Ост ПО Номенклатура.Ссылка = Ост.Номенклатура`);
		const result = await analyzeModule(text);
		assert.equal(result.status, 'ready');
		assert.deepEqual(result.model.skippedPackages, []);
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

	test('R35 S13: отсутствующее поле, невыясненная схема, обычная ссылка и декларации', async () => {
		const result = await analyzeModule(queryModule(`ВЫБРАТЬ Н.Несуществующее, &Параметр, 1, Н.Поставщик.Код ИЗ ${items} КАК Н;\n` +
			'ВЫБРАТЬ 1 КАК Имя, 2 КАК Имя ИЗ Неизвестный КАК Н, Другой КАК Н; ВЫБРАТЬ Неизвестное ИЗ Источник'));
		assert.equal(result.status, 'ready');
		assert.deepEqual(result.model.skippedPackages, []);
		assert.deepEqual(result.packages[0].nameProblems?.map(problem => problem.kind), ['not-found', 'indeterminate']);
		const checked = await rule.check(contextFor(result));
		assert.ok('issues' in checked);
		assert.deepEqual(checked.issues, []);
		assert.deepEqual(checked.unchecked?.map(reason => reason.code), ['query-names-incomplete']);
	});

	test('R35 S13: ошибки деклараций источников не классифицируются как неоднозначные поля', async () => {
		const result = await analyzeModule(queryModule(`ВЫБРАТЬ Код ИЗ ${items} КАК Н, ${partners} КАК Н;\n` +
			'ВЫБРАТЬ Код ИЗ (ВЫБРАТЬ 1 КАК Код), (ВЫБРАТЬ 2 КАК Код)'));
		assert.equal(result.status, 'ready');
		assert.deepEqual(result.model.skippedPackages, []);
		assert.deepEqual(result.packages[0].scopes.filter(scope => scope.sources.length === 2).map(scope => scope.fields[0].kind),
			['unknown', 'unknown']);
		const checked = await rule.check(contextFor(result));
		assert.ok('issues' in checked);
		assert.deepEqual(checked.issues, []);
		assert.deepEqual(checked.unchecked?.map(reason => reason.code), ['query-names-incomplete']);
	});

	test('R35 S12: составное обращение выделяет неоднозначное основание один раз', async () => {
		const text = queryModule(`ВЫБРАТЬ ВЫРАЗИТЬ(Поставщик КАК Справочник.Контрагенты).Несуществующее ИЗ ${items} КАК Н, ${items} КАК М`);
		const result = await analyzeModule(text);
		assert.equal(result.status, 'ready');
		assert.deepEqual(result.model.skippedPackages, []);
		const issues = await rule.check(contextFor(result));
		assert.ok(Array.isArray(issues));
		assert.deepEqual(issues.map(issue => rangeText(text, issue.location.range)), ['Поставщик']);
	});

	test('R35 S14: метаданные правила, совместимость публичного API и отмена', async () => {
		validateRule(rule);
		assert.deepEqual([rule.version, rule.minPlatformToolsVersion, rule.requires],
			['1.2.0', '0.9.40-rev9', ['analyzeQuerySemantics', 'checkCancellation']]);
		assert.deepEqual([rule.apiVersion, rule.id, rule.title, rule.area, rule.category, rule.defaultSeverity,
			rule.defaultEnabled, rule.sourceKinds, rule.options],
		[2, 'query-ambiguous-field', 'Неоднозначное поле в запросе', 'queries', 'reliability', 'error', true, ['bsl'], undefined]);
		assert.throws(() => validateRule({ ...rule, minPlatformToolsVersion: '999.0.0' }), /minPlatformToolsVersion/u);
		assert.throws(() => validateRule({ ...rule, requires: ['unknown'] }), /requires/u);
		const ready = await analyzeModule(queryModule('ВЫБРАТЬ 1 КАК Результат'));
		assert.equal(ready.status, 'ready');
		assert.deepEqual(await rule.check(contextFor(ready)), []);
		assert.deepEqual(await rule.check(contextFor({ ...ready, packages: [] })), []);
		const noQueries = await analyzeModule('Процедура Тест()\nКонецПроцедуры');
		assert.equal(noQueries.status, 'ready');
		assert.deepEqual(noQueries.packages, []);
		assert.deepEqual(await rule.check(contextFor(noQueries)), []);
		const skipped = await analyzeModule('Процедура Тест()');
		assert.equal(skipped.status, 'skipped');
		assert.deepEqual(await rule.check(contextFor(skipped)), { status: 'skipped' });
		const failure = new Error('Ошибка чтения схемы');
		await assert.rejects(async () => rule.check({
			...ruleCancellation(token), analyzeQuerySemantics: async () => { throw failure; },
		}), error => error === failure);
		await assert.rejects(async () => rule.check({
			...ruleCancellation({ isCancellationRequested: true }),
			analyzeQuerySemantics: async () => assert.fail('API вызван после отмены'),
		}), { code: 'cancelled' });
		let cancelled = false;
		await assert.rejects(async () => rule.check({
			...ruleCancellation({ get isCancellationRequested() { return cancelled; } }),
			analyzeQuerySemantics: async () => { cancelled = true; return ready; },
		}), { code: 'cancelled' });
	});
});
