import * as savedRule from '../../features/codeStyle/core/ruleCatalog/savedRule';
import { queryPackages } from './queryNameFixture';
import type { QueryPackagesSelection } from '../../features/codeStyle/contracts/query';
import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import * as ruleContract from '../../features/codeStyle/contracts/rule';
import * as targetsContract from '../../features/codeStyle/contracts/targets';
import * as diagnosticsContract from '../../features/codeStyle/contracts/diagnostics';
import * as versions from '../../features/codeStyle/core/ruleCatalog/ruleVersions';
import * as ruleValidation from '../../features/codeStyle/core/ruleCatalog/validateRule';
import type { QueryMetadataAnalysisResult } from '../../features/codeStyle/analysis/sdbl/semanticTypes';
import { loadSubject } from './loadSubject';
import { analyzeModule, itemRef, items, partners, queryLiteral, queryModule, rangeText, readSchema, token } from './queryNameFixture';
import { ruleCancellation } from './ruleCancellation';

const id = 'query-composite-reference-field-coverage';
type Context = ReturnType<typeof ruleCancellation> & {
	sdbl: {
		packages(options: QueryPackagesSelection): Promise<ReturnType<typeof queryPackages>>;
	};
};
type Rule = Omit<ruleContract.RuleDefinition, 'check'> & { check(context: Context): ReturnType<ruleContract.RuleDefinition['check']> };
const ruleFile = path.resolve(__dirname, '../../..', 'user-rules', id + '.js');
const subject = () => createRequire(__filename)(ruleFile) as Rule;

function contextFor(result: QueryMetadataAnalysisResult, cancellation = token): Context {
	return { ...ruleCancellation(cancellation), sdbl: { packages: async options => {
		assert.deepEqual(options, { include: { semantics: { facts: ['memberAccesses'] } } });
		return queryPackages(result, options);
	} } };
}

const source = `ИЗ ${items} КАК Н`;
const value = 'Н.СмешаннаяСсылка';
const onlyPartner = 'ТолькоУКонтрагента';
const allowed = `${value} ССЫЛКА ${partners}`;
const itemOnly = `${value} ССЫЛКА ${items}`;
const select = (field: string, where = '') => `ВЫБРАТЬ ${value}.${field} ${source}${where ? ` ГДЕ ${where}` : ''}`;
const none = /^$/u;

suite('Code Style #50: разыменование полей составного типа', () => {
	test('ID-050-04-0001: узкий вызов требует rev19 и отклоняется на rev18', async () => {
		const script = subject();
		assert.deepEqual([script.id, script.apiVersion, script.version, script.minPlatformToolsVersion, script.area, script.category,
			script.defaultEnabled, script.defaultSeverity, script.sourceKinds, script.options],
		[id, 3, '1.2.1', '0.9.40-rev19', 'queries', 'reliability', true, 'warning', ['bsl'], undefined]);
		assert.ok(script.requires.includes('sdbl.packages') && script.requires.includes('checkCancellation'));
		assert.equal(script.fix, undefined);
		assert.doesNotThrow(() => ruleValidation.validateRule(script));
		const old = await loadSubject<typeof ruleValidation>('core/ruleCatalog/validateRule.ts', {
			'../../contracts/rule': ruleContract, '../../contracts/targets': targetsContract, '../../contracts/diagnostics': diagnosticsContract,
			'./savedRule': savedRule,
			'./ruleVersions': { ...versions, PLATFORM_TOOLS_VERSION: '0.9.40-rev18' },
		});
		assert.throws(() => old.validateRule(script), /minPlatformToolsVersion.*rev19/u);
	});

	const cases = [
		['покрытие части ссылок', select(onlyPartner), onlyPartner, /1\s*(?:из|\/)\s*2/u],
		['отсутствие у всех', select('НетТакогоПоля'), 'НетТакогоПоля', /отсутств|нет|не найден/u],
		['покрытие всех без сужения', select('Код'), '', none],
		['сужение до одного с доступом у исключённого', select('Код', allowed), 'Код', /ВЫРАЗИТЬ.*Контрагенты/u],
		['исключённый тип без члена', select(onlyPartner, allowed), '', none],
		['ИЛИ с неограниченной ветвью', select('Код', `${allowed} ИЛИ Н.Код = &Код`), '', none],
		['ИЛИ со всеми допустимыми типами', select('Код', `(${allowed} ИЛИ ${itemOnly})`), '', none],
		['противоречие', select('Код', `${allowed} И ${itemOnly}`), '', none],
		['отрицательное условие', select('Код', `НЕ (${itemOnly})`), 'Код', /ВЫРАЗИТЬ.*Контрагенты/u],
		['явное приведение', `ВЫБРАТЬ ВЫРАЗИТЬ(${value} КАК ${partners}).Код ${source} ГДЕ ${allowed}`, '', none],
		['сужение в ветви ВЫБОР', `ВЫБРАТЬ ВЫБОР КОГДА ${allowed} ТОГДА ${value}.Код ИНАЧЕ NULL КОНЕЦ ${source}`,
			'Код', /ВЫРАЗИТЬ.*Контрагенты/u],
		['сохраняемая сторона внешнего ПО', `ВЫБРАТЬ ${value}.Код ${source}
			ЛЕВОЕ СОЕДИНЕНИЕ ${items} КАК М ПО ${allowed}`, '', none],
		['самосоединение, условие другого источника', `ВЫБРАТЬ ${value}.${onlyPartner} ${source}
			ВНУТРЕННЕЕ СОЕДИНЕНИЕ ${items} КАК М ПО Н.Код = М.Код ГДЕ М.СмешаннаяСсылка ССЫЛКА ${partners}`,
			onlyPartner, /1\s*(?:из|\/)\s*2/u],
		['две ветви одной позиции объединения', `ВЫБРАТЬ Н.Ссылка КАК Основание ПОМЕСТИТЬ ВТ ${source}
			ОБЪЕДИНИТЬ ВСЕ ВЫБРАТЬ К.Ссылка ИЗ ${partners} КАК К;
			ВЫБРАТЬ ВТ.Основание.${onlyPartner} ИЗ ВТ`, onlyPartner, /1\s*(?:из|\/)\s*2/u],
		['одиночные ссылки', `ВЫБРАТЬ Н.Поставщик.Код, ${value} ${source}`, '', none],
		['неизвестный параметр объединения', `ВЫБРАТЬ Н.Ссылка КАК Основание ПОМЕСТИТЬ ВТ ${source}
			ОБЪЕДИНИТЬ ВСЕ ВЫБРАТЬ &Параметр;
			ВЫБРАТЬ ВТ.Основание.${onlyPartner} ИЗ ВТ`, '', none],
		['новая версия ВТ после уничтожения', `ВЫБРАТЬ ${value} КАК Основание ПОМЕСТИТЬ ВТ ${source};
			УНИЧТОЖИТЬ ВТ;
			ВЫБРАТЬ Н.Поставщик КАК Основание ПОМЕСТИТЬ ВТ ${source};
			ВЫБРАТЬ ВТ.Основание.Код ИЗ ВТ`, '', none],
	] as const;
	for (const [name, query, expected, message] of cases) {
		test(`ID-050-03: ${name}`, async () => {
			const text = queryModule(query);
			const result = await analyzeModule(text);
			assert.equal(result.status, 'ready');
			assert.deepEqual(result.model.skippedPackages, []);
			const checked = await subject().check(contextFor(result));
			assert.ok(Array.isArray(checked) || 'issues' in checked);
			const issues = 'issues' in checked ? checked.issues : checked;
			assert.deepEqual(issues.map(({ location }) => rangeText(text, location.range)), expected ? [expected] : []);
			if (expected) {
				assert.match(issues[0].message, message);
				assert.equal(issues[0].fix, undefined);
			}
		});
	}

	test('ID-050-03: неизвестный остаток, ссылка с числом и ссылка с NULL', async () => {
		for (const [types, typeIds, where, expected] of [
			[[itemRef, 'xs:decimal'], [], '', 1], [[itemRef, 'v8:Null'], [], '', 0], [[itemRef], ['unresolved'], '', 0],
			[[itemRef, 'xs:decimal'], [], itemOnly, 0], [[itemRef, 'xs:decimal'], [], `НЕ (${itemOnly})`, 1],
		] as const) {
			const text = queryModule(select('Код', where));
			const result = await analyzeModule(text, async path => {
				const table = await readSchema(path);
				return table?.name === items ? { ...table, fields: table.fields.map(field => field.name === 'СмешаннаяСсылка'
					? { ...field, type: { types, typeIds } } : field) } : table;
			});
			const checked = await subject().check(contextFor(result));
			assert.ok(Array.isArray(checked) || 'issues' in checked);
			if (typeIds.length) {
				assert.ok('issues' in checked);
				assert.deepEqual(checked.unchecked?.map(reason => reason.code), ['query-member-access-incomplete']);
			}
			const issues = 'issues' in checked ? checked.issues : checked;
			assert.equal(issues.length, expected);
			if (expected) {
				assert.match(issues[0].message, /нессылоч/iu);
				assert.doesNotMatch(issues[0].message, /0\s*(?:из|\/)\s*1/u);
			}
		}
	});

	test('ID-050-03: три ссылки, обработка двух и исключение неизвестной схемы', async () => {
		const third = 'Справочник.Группы';
		const thirdRef = 'cfg:CatalogRef.Группы';
		const partnerRef = 'cfg:CatalogRef.Контрагенты';
		const read = (complete: boolean) => async (path: readonly string[]) => {
			const table = await readSchema(path);
			if (path[1]?.toLowerCase() === 'группы') {
				const sample = await readSchema(items.split('.'));
				return complete && sample ? { ...sample, name: third, nameEn: 'Catalog.Группы', object: third } : undefined;
			}
			return table?.name === items ? { ...table, fields: table.fields.map(field => field.name === 'СмешаннаяСсылка'
				? { ...field, type: { types: [itemRef, partnerRef, thirdRef] } } : field) } : table;
		};
		const narrowed = `${allowed} ИЛИ ${itemOnly}`;
		const optimized = await subject().check(contextFor(await analyzeModule(queryModule(select('Код', narrowed)), read(true))));
		assert.ok(Array.isArray(optimized));
		assert.equal(optimized.length, 1);
		assert.match(optimized[0].message, /ВЫБОР.*ВЫРАЗИТЬ/u);
		assert.match(optimized[0].message, /Номенклатура/u);
		assert.match(optimized[0].message, /Контрагенты/u);
		const incomplete = await subject().check(contextFor(await analyzeModule(queryModule(select(onlyPartner)), read(false))));
		assert.ok('issues' in incomplete);
		assert.deepEqual(incomplete.issues, []);
		assert.deepEqual(incomplete.unchecked?.map(reason => reason.code), ['query-member-access-incomplete']);
		const known = await subject().check(contextFor(await analyzeModule(queryModule(select(onlyPartner, narrowed)), read(false))));
		assert.ok(Array.isArray(known));
		assert.equal(known.length, 1);
		assert.match(known[0].message, /1\s*(?:из|\/)\s*2/u);
	});

	test('ID-050-05-0001: частичный пропуск пакетов, точный диапазон CRLF и отсутствие дубля псевдонима', async () => {
		const text = [
			'Процедура Тест()',
			'А = "ВЫБРАТЬ (";',
			`Б = ${queryLiteral(`ВЫБРАТЬ "😀" КАК Текст,\n${value}.${onlyPartner} КАК К ${source}\nУПОРЯДОЧИТЬ ПО К`)};`,
			'КонецПроцедуры',
		].join('\r\n').replace(/(?<!\r)\n/gu, '\r\n');
		const result = await analyzeModule(text);
		assert.equal(result.status, 'ready');
		assert.deepEqual(result.model.skippedPackages.map(({ reason }) => reason), ['parse-error']);
		const issues = await subject().check(contextFor(result));
		assert.ok(Array.isArray(issues));
		assert.deepEqual(issues.map(({ location }) => [location.range.start.line, rangeText(text, location.range)]), [[3, onlyPartner]]);
		const skipped = await analyzeModule('Процедура Тест()');
		assert.equal(skipped.status, 'skipped');
		assert.deepEqual(await subject().check(contextFor(skipped)), { status: 'skipped' });
		await assert.rejects(async () => subject().check(contextFor(result, { isCancellationRequested: true })), /отмен/iu);
	});
});
