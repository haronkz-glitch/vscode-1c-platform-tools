/** Виды объектов языка запросов из cf-md-query-tables и OBJECT_KINDS редактора СКД. */
interface QueryObjectKind {
	readonly ru: string;
	readonly en: string;
	readonly folder: string;
	readonly ref?: string;
}

const objectKinds: readonly QueryObjectKind[] = [
	{ ru: 'Справочник', en: 'Catalog', folder: 'Catalogs', ref: 'CatalogRef' },
	{ ru: 'Документ', en: 'Document', folder: 'Documents', ref: 'DocumentRef' },
	{ ru: 'ЖурналДокументов', en: 'DocumentJournal', folder: 'DocumentJournals' },
	{ ru: 'Перечисление', en: 'Enum', folder: 'Enums', ref: 'EnumRef' },
	{ ru: 'ПланВидовХарактеристик', en: 'ChartOfCharacteristicTypes', folder: 'ChartsOfCharacteristicTypes', ref: 'ChartOfCharacteristicTypesRef' },
	{ ru: 'ПланСчетов', en: 'ChartOfAccounts', folder: 'ChartsOfAccounts', ref: 'ChartOfAccountsRef' },
	{ ru: 'ПланВидовРасчета', en: 'ChartOfCalculationTypes', folder: 'ChartsOfCalculationTypes', ref: 'ChartOfCalculationTypesRef' },
	{ ru: 'ПланОбмена', en: 'ExchangePlan', folder: 'ExchangePlans', ref: 'ExchangePlanRef' },
	{ ru: 'БизнесПроцесс', en: 'BusinessProcess', folder: 'BusinessProcesses', ref: 'BusinessProcessRef' },
	{ ru: 'Задача', en: 'Task', folder: 'Tasks', ref: 'TaskRef' },
	{ ru: 'РегистрСведений', en: 'InformationRegister', folder: 'InformationRegisters' },
	{ ru: 'РегистрНакопления', en: 'AccumulationRegister', folder: 'AccumulationRegisters' },
	{ ru: 'РегистрБухгалтерии', en: 'AccountingRegister', folder: 'AccountingRegisters' },
	{ ru: 'РегистрРасчета', en: 'CalculationRegister', folder: 'CalculationRegisters' },
	{ ru: 'Константа', en: 'Constant', folder: 'Constants' },
	{ ru: 'КритерийОтбора', en: 'FilterCriterion', folder: 'FilterCriteria' },
	{ ru: 'Последовательность', en: 'Sequence', folder: 'Sequences' },
];

/** Имя станет именем файла, поэтому разрешён только идентификатор. */
export const queryObjectIdentifier = /^[\p{L}_][\p{L}\p{N}_]*$/u;

export function queryTableObjectKind(name: string): QueryObjectKind | undefined {
	const key = name.toUpperCase();
	return objectKinds.find(kind => kind.ru.toUpperCase() === key || kind.en.toUpperCase() === key);
}

export function queryReferenceObject(typeName: string): { readonly kind: QueryObjectKind; readonly name: string } | undefined {
	const match = /^[A-Za-z0-9]+:([A-Za-z]+Ref)\.(.+)$/.exec(typeName);
	if (!match || !queryObjectIdentifier.test(match[2])) { return undefined; }
	const kind = objectKinds.find(candidate => candidate.ref === match[1]);
	return kind && { kind, name: match[2] };
}
