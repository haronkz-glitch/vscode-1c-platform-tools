/** Виды объектов языка запросов из cf-md-query-tables и OBJECT_KINDS редактора СКД. */
interface QueryObjectKind {
	readonly ru: string;
	readonly en: string;
	readonly ref?: string;
}

const objectKinds: readonly QueryObjectKind[] = [
	{ ru: 'Справочник', en: 'Catalog', ref: 'CatalogRef' },
	{ ru: 'Документ', en: 'Document', ref: 'DocumentRef' },
	{ ru: 'ЖурналДокументов', en: 'DocumentJournal' },
	{ ru: 'Перечисление', en: 'Enum', ref: 'EnumRef' },
	{ ru: 'ПланВидовХарактеристик', en: 'ChartOfCharacteristicTypes', ref: 'ChartOfCharacteristicTypesRef' },
	{ ru: 'ПланСчетов', en: 'ChartOfAccounts', ref: 'ChartOfAccountsRef' },
	{ ru: 'ПланВидовРасчета', en: 'ChartOfCalculationTypes', ref: 'ChartOfCalculationTypesRef' },
	{ ru: 'ПланОбмена', en: 'ExchangePlan', ref: 'ExchangePlanRef' },
	{ ru: 'БизнесПроцесс', en: 'BusinessProcess', ref: 'BusinessProcessRef' },
	{ ru: 'Задача', en: 'Task', ref: 'TaskRef' },
	{ ru: 'РегистрСведений', en: 'InformationRegister' },
	{ ru: 'РегистрНакопления', en: 'AccumulationRegister' },
	{ ru: 'РегистрБухгалтерии', en: 'AccountingRegister' },
	{ ru: 'РегистрРасчета', en: 'CalculationRegister' },
	{ ru: 'Константа', en: 'Constant' },
	{ ru: 'КритерийОтбора', en: 'FilterCriterion' },
	{ ru: 'Последовательность', en: 'Sequence' },
];

export function queryTableObjectKind(name: string): QueryObjectKind | undefined {
	const key = name.toUpperCase();
	return objectKinds.find(kind => kind.ru.toUpperCase() === key || kind.en.toUpperCase() === key);
}
