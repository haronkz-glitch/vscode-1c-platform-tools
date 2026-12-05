import type { QueryName } from '../../features/codeStyle/analysis/sdbl/types';
import type { QueryTableField, QueryTableSchema } from '../../features/codeStyle/analysis/sdbl/queryTableSchema';

const catalogRef = 'cfg:CatalogRef.Товары';
const documentRef = 'cfg:DocumentRef.Заказ';
const accountRef = 'cfg:ChartOfAccountsRef.Типовой';
const number = 'xs:decimal';
const date = 'xs:dateTime';
const string = 'xs:string';

function field(name: string, kind: string, type: string, nameEn = name) {
	return { name, nameEn, kind, type: { types: [type], typeSets: [] } };
}

function dimension(name: string, type = catalogRef) {
	return field(name, 'dimension', type);
}

const period = { name: 'Период', nameEn: 'Period', kind: 'period' };
const condition = { name: 'Условие', nameEn: 'Condition', kind: 'condition' };
const turnoverParameters = [
	{ name: 'НачалоПериода', nameEn: 'BeginOfPeriod', kind: 'periodStart' },
	{ name: 'КонецПериода', nameEn: 'EndOfPeriod', kind: 'periodEnd' },
	{ name: 'Периодичность', nameEn: 'Periodicity', kind: 'periodicity' },
];
const method = { name: 'МетодДополнения', nameEn: 'PeriodAdjustment', kind: 'method' };
const periodField = field('Период', 'standard', date, 'Period');
const recorder = field('Регистратор', 'standard', documentRef, 'Recorder');
const stockObject = 'РегистрНакопления.Товары';
const pricesObject = 'РегистрСведений.Цены';
const accountingObject = 'РегистрБухгалтерии.Учет';
const payrollObject = 'РегистрРасчета.Начисления';
const stockDimensions = [dimension('Номенклатура'), dimension('Склад'), dimension('Организация'), dimension('ДатаПоставки', date),
	dimension('Артикул', string), dimension('ЧисловойКлюч', number), dimension('СкладОтправитель'), dimension('СкладПолучатель')];
const balance = { ...field('КоличествоОстаток', 'resource', number, 'КоличествоBalance'), source: 'Количество' };
const turnover = { ...field('КоличествоОборот', 'resource', number, 'КоличествоTurnover'), source: 'Количество' };
const priceFields = [dimension('Номенклатура'), field('Цена', 'resource', number), field('Источник', 'attribute', documentRef),
	periodField, recorder];
const organization = { ...dimension('Организация'), balance: true };
const account = field('Счет', 'standard', accountRef, 'Account');
const corAccount = field('КорСчет', 'standard', accountRef, 'BalancedAccount');
const debit = field('СчетДт', 'standard', accountRef, 'AccountDr');
const credit = field('СчетКт', 'standard', accountRef, 'AccountCr');
const sum = { ...field('СуммаОборот', 'resource', number), source: 'Сумма', balance: true };
const subaccount = { ...field('Субконто1', 'standard', catalogRef, 'ExtDimension1'),
	type: { types: [], typeSets: ['cfg:Characteristic.ВидыАналитики'] } };
const accountCondition = { name: 'УсловиеСчета', nameEn: 'AccountCondition', kind: 'account' };
const subaccounts = { name: 'Субконто', nameEn: 'ExtDimensions', kind: 'extDimensions' };

function table(object: string, objectKind: string, fields: readonly QueryTableField[]) {
	return { name: object, object, objectKind, kind: 'main' as const, complete: true, fields, parameters: [] };
}

function virtualTable(object: string, objectKind: string, name: string, nameEn: string,
	fields: readonly QueryTableField[], parameters: readonly typeof condition[]) {
	return { ...table(object, objectKind, fields), kind: 'virtual' as const, name: `${object}.${name}`, nameEn, parameters };
}

const tables: readonly QueryTableSchema[] = [
	table(stockObject, 'accumulationRegister', [...stockDimensions, field('Количество', 'resource', number), recorder, periodField]),
	virtualTable(stockObject, 'accumulationRegister', 'Остатки', 'AccumulationRegister.Товары.Balance',
		[...stockDimensions, balance], [period, condition]),
	virtualTable(stockObject, 'accumulationRegister', 'Обороты', 'AccumulationRegister.Товары.Turnovers',
		[...stockDimensions, turnover, periodField, recorder], [...turnoverParameters, condition]),
	virtualTable(stockObject, 'accumulationRegister', 'ОстаткиИОбороты', 'AccumulationRegister.Товары.BalanceAndTurnovers',
		[...stockDimensions, turnover, periodField, recorder], [...turnoverParameters, method, condition]),
	...(['СрезПервых', 'СрезПоследних'] as const).map(name => virtualTable(pricesObject, 'informationRegister', name,
		`InformationRegister.Цены.${name === 'СрезПервых' ? 'SliceFirst' : 'SliceLast'}`, priceFields, [period, condition])),
	virtualTable(accountingObject, 'accountingRegister', 'Остатки', 'AccountingRegister.Учет.Balance',
		[organization, account, subaccount, field('СуммаОстаток', 'resource', number)], [period, accountCondition, subaccounts, condition]),
	virtualTable(accountingObject, 'accountingRegister', 'Обороты', 'AccountingRegister.Учет.Turnovers',
		[organization, account, corAccount, subaccount, sum], [...turnoverParameters, accountCondition, subaccounts, condition,
			{ name: 'УсловиеКорСчета', nameEn: 'BalancedAccountCondition', kind: 'corAccount' }]),
	virtualTable(accountingObject, 'accountingRegister', 'ОстаткиИОбороты', 'AccountingRegister.Учет.BalanceAndTurnovers',
		[organization, account, subaccount, sum], [...turnoverParameters, method, accountCondition, subaccounts, condition]),
	virtualTable(accountingObject, 'accountingRegister', 'ОборотыДтКт', 'AccountingRegister.Учет.DrCrTurnovers',
		[organization, debit, credit, sum], [...turnoverParameters,
			{ name: 'УсловиеСчетаДт', nameEn: 'AccountDrCondition', kind: 'accountDr' },
			{ name: 'СубконтоДт', nameEn: 'ExtDimensionsDr', kind: 'extDimensionsDr' },
			{ name: 'УсловиеСчетаКт', nameEn: 'AccountCrCondition', kind: 'accountCr' },
			{ name: 'СубконтоКт', nameEn: 'ExtDimensionsCr', kind: 'extDimensionsCr' }, condition]),
	virtualTable(accountingObject, 'accountingRegister', 'ДвиженияССубконто', 'AccountingRegister.Учет.RecordsWithExtDimensions',
		[organization, debit, credit, recorder], [...turnoverParameters.slice(0, 2), condition,
			{ name: 'Порядок', nameEn: 'Order', kind: 'order' }, { name: 'Первые', nameEn: 'Top', kind: 'top' }]),
	virtualTable(payrollObject, 'calculationRegister', 'ФактическийПериодДействия', 'CalculationRegister.Начисления.ActualActionPeriod',
		[dimension('Сотрудник'), recorder], [condition]),
	virtualTable(payrollObject, 'calculationRegister', 'Неподтвержденная', 'CalculationRegister.Начисления.Other',
		[dimension('Сотрудник'), recorder], [condition]),
	table('Справочник.Товары', 'catalog', [field('Ссылка', 'standard', catalogRef, 'Ref'), field('Склад', 'attribute', catalogRef)]),
	table('Документ.Заказ', 'document', [field('Ссылка', 'standard', documentRef, 'Ref'), field('Организация', 'attribute', catalogRef)]),
	virtualTable('Последовательность.Заказы', 'sequence', 'Границы', 'Sequence.Заказы.Boundaries', [recorder], []),
];

export async function readVirtualTableFixture(name: QueryName) {
	return queryTableFixture(name.segments.map(segment => segment.text));
}

export function queryTableFixture(name: readonly string[]) {
	const key = name.join('.').toLowerCase();
	return tables.find(table => table.name.toLowerCase() === key || table.nameEn?.toLowerCase() === key);
}
