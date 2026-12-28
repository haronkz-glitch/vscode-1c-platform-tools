import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { analyzeQueries } from '../../features/codeStyle/analysis/sdbl/analyzeQueries';
import { analyzeQuerySemantics } from '../../features/codeStyle/analysis/sdbl/analyzeQuerySemantics';
import type { QueryTableField, QueryTableSchema, ReadQuerySchema } from '../../features/codeStyle/analysis/sdbl/queryTableSchema';
import type { QuerySemanticPackage, QuerySemanticAnalysisResult } from '../../features/codeStyle/analysis/sdbl/semanticTypes';
import type { RangeDto } from '../../features/codeStyle/contracts/diagnostics';

import type { KnownReadValue, RequestSource } from '../../features/codeStyle/core/requests/targetData';
import { targetQuerySemantics } from '../../features/codeStyle/ruleApi/targetQuerySemantics';

import { targetQueryResults } from '../../features/codeStyle/ruleApi/queryResults';
import { normalizeQueryPackagesSelection } from '../../features/codeStyle/ruleApi/querySelection';
import type { QueryPackagesSelection } from '../../features/codeStyle/contracts/query';

export function queryPackages(analysis: QuerySemanticAnalysisResult | Awaited<ReturnType<typeof analyzeQueries>>,
	options: QueryPackagesSelection) {
	return targetQueryResults(() => {})(analysis, normalizeQueryPackagesSelection(options));
}

export function scalarFixture(source: RequestSource): RequestSource {
	return async (id, req) => {
		if (req.kind !== 'readKnownBatch') { return source(id, req); }
		const settledOrder: number[] = [];
		const items = await Promise.all(req.items.map(async (item, index) => {
			const value = await source(id, item) as KnownReadValue;
			settledOrder.push(index);
			return { ok: true as const, value };
		}));
		return { kind: 'knownBatchResult', items, settledOrder };
	};
}

export function scalarQueryFixture(cancel: typeof token, source: RequestSource) {
	return targetQuerySemantics(cancel, scalarFixture(source));
}

export const uri = 'file:///query.bsl';
export const token = { isCancellationRequested: false };
export const items = 'Справочник.Номенклатура';
export const partners = 'Справочник.Контрагенты';
export const goods = 'Документ.Поставка.Товары';
export const balance = 'РегистрНакопления.ОстаткиТоваров.Остатки';
export const turnovers = 'РегистрНакопления.ОстаткиТоваров.Обороты';
export const itemRef = 'cfg:CatalogRef.Номенклатура';
export const partnerRef = 'cfg:CatalogRef.Контрагенты';
export const pairedSources = `${items} КАК Н ВНУТРЕННЕЕ СОЕДИНЕНИЕ ${partners} КАК К ПО Н.Поставщик = К.Ссылка`;

const field = (name: string, type: string, nameEn?: string, kind = 'attribute'): QueryTableField =>
	({ name, nameEn, type: { types: [type], typeSets: [] }, kind });
const catalog = (name: string, ref: string, fields: readonly QueryTableField[]): QueryTableSchema => ({
	name: `Справочник.${name}`, nameEn: `Catalog.${name}`, object: `Справочник.${name}`, objectKind: 'catalog',
	kind: 'main', complete: true, nestedTablesComplete: true, parameters: [], fields: [
		field('Ссылка', ref, 'Ref', 'standard'), field('Код', 'xs:string', 'Code', 'standard'),
		field('Наименование', 'xs:string', 'Description', 'standard'), ...fields,
		field('Представление', 'xs:string', 'Presentation', 'standard'),
	],
});
const supply = 'Документ.Поставка';
const goodsSchema: QueryTableSchema = {
	name: goods, nameEn: 'Document.Поставка.Товары', object: supply, objectKind: 'document', kind: 'tabularSection',
	complete: true, parameters: [], fields: [
		field('Номенклатура', itemRef), field('Количество', 'xs:decimal'),
		field('Ссылка', 'cfg:DocumentRef.Поставка', 'Ref', 'standard'),
	],
};
const register = 'РегистрНакопления.ОстаткиТоваров';
const balanceSchema: QueryTableSchema = {
	name: balance, nameEn: 'AccumulationRegister.ОстаткиТоваров.Balance', object: register,
	objectKind: 'accumulationRegister', kind: 'virtual', complete: true,
	fields: [field('Номенклатура', itemRef, undefined, 'dimension'),
		field('КоличествоОстаток', 'xs:decimal', undefined, 'resource')],
	parameters: [{ name: 'Период', nameEn: 'Period', kind: 'period' },
		{ name: 'Условие', nameEn: 'Condition', kind: 'condition' }],
};
const schemas: readonly QueryTableSchema[] = [
	catalog('Номенклатура', itemRef, [
		field('СамТовар', itemRef), field('Поставщик', partnerRef), field('Скаляр', 'xs:string'),
		{ ...field('СмешаннаяСсылка', itemRef), type: { types: [itemRef, partnerRef], typeSets: [] } },
	]),
	catalog('Контрагенты', partnerRef, [field('ТолькоУКонтрагента', 'xs:string')]),
	{
		name: supply, nameEn: 'Document.Поставка', object: supply, objectKind: 'document', kind: 'main',
		complete: true, parameters: [], fields: [field('Номер', 'xs:string', 'Number', 'standard')],
		nestedTables: [goodsSchema], nestedTablesComplete: true,
	},
	goodsSchema, balanceSchema,
	{
		...balanceSchema, name: turnovers, nameEn: 'AccumulationRegister.ОстаткиТоваров.Turnovers',
		parameters: [
			{ name: 'НачалоПериода', nameEn: 'BeginOfPeriod', kind: 'periodStart' },
			{ name: 'КонецПериода', nameEn: 'EndOfPeriod', kind: 'periodEnd' },
			{ name: 'Периодичность', nameEn: 'Periodicity', kind: 'periodicity' },
			...balanceSchema.parameters.slice(1),
		],
	},
];

export const readSchema: ReadQuerySchema = async parts => {
	const key = parts.join('.').toLowerCase();
	return schemas.find(schema => schema.name.toLowerCase() === key || schema.nameEn?.toLowerCase() === key);
};

export function queryLiteral(query: string) {
	return `"${query.replaceAll('"', '""').replaceAll('\n', '\n\t|')}"`;
}

export function queryModule(query: string) {
	return `Процедура Тест()\n\tЗапрос.Текст = ${queryLiteral(query)};\nКонецПроцедуры`;
}

export function rangeText(text: string, range: RangeDto) {
	const lines = text.split(/\r?\n/u);
	const { start, end } = range;
	if (start.line === end.line) { return lines[start.line].slice(start.character, end.character); }
	return [lines[start.line].slice(start.character), ...lines.slice(start.line + 1, end.line),
		lines[end.line].slice(0, end.character)].join('\n').replace(/\n\s*\|/gu, '\n');
}

export async function analyzeModule(text: string, read: ReadQuerySchema = readSchema) {
	const syntax = await analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
	return analyzeQuerySemantics(syntax, token, read);
}

export async function analyzeNames(query: string, read?: ReadQuerySchema) {
	const text = queryModule(query);
	const result = await analyzeModule(text, read);
	assert.equal(result.status, 'ready', query);
	assert.equal(result.nameResolutionVersion, 1);
	assert.deepEqual(result.model.skippedPackages, [], query);
	assert.equal(result.packages.length, 1, query);
	const [pkg] = result.packages;
	assert.ok(pkg.nameProblems);
	return { pkg, text, result };
}

export function conflicts(pkg: QuerySemanticPackage) {
	assert.ok(pkg.nameProblems);
	return pkg.nameProblems.filter(problem => problem.kind === 'ambiguous');
}
