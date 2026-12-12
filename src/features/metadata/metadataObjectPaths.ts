import * as path from 'node:path';
import { formModuleFileOf, moduleFileOf, objectDirectoryOf } from '../../shared/objectPaths';
import { normalizeMetadataObjectType } from './metadataObjectSectionProfiles';

/** Вид модуля объекта метаданных, доступного для открытия из дерева. */
export type ObjectModuleKind =
	| 'object'
	| 'manager'
	| 'recordset'
	| 'valueManager'
	| 'module'
	| 'form';

/**
 * Виды модулей по нормализованному типу объекта (формат выгрузки конфигуратора:
 * модули лежат файлами в `<Объект>/Ext`). Набор фиксирован по типу — пункты меню
 * стабильны и не зависят от наличия файла модуля на диске. Проверено по реальной
 * выгрузке (БСП 3.1): модули нигде не объявляются в XML, только файлами в `Ext`.
 */
const OBJECT_MODULE_KINDS_BY_TYPE: Record<string, ObjectModuleKind[]> = {
	Catalog: ['object', 'manager'],
	Document: ['object', 'manager'],
	Report: ['object', 'manager'],
	DataProcessor: ['object', 'manager'],
	ChartOfCharacteristicTypes: ['object', 'manager'],
	ChartOfAccounts: ['object', 'manager'],
	ChartOfCalculationTypes: ['object', 'manager'],
	ExchangePlan: ['object', 'manager'],
	BusinessProcess: ['object', 'manager'],
	Task: ['object', 'manager'],
	InformationRegister: ['recordset', 'manager'],
	AccumulationRegister: ['recordset', 'manager'],
	AccountingRegister: ['recordset', 'manager'],
	CalculationRegister: ['recordset', 'manager'],
	Queue: ['manager'],
	DocumentJournal: ['manager'],
	Enum: ['manager'],
	FilterCriterion: ['manager'],
	SettingsStorage: ['manager'],
	Constant: ['valueManager', 'manager'],
	CommonModule: ['module'],
	HTTPService: ['module'],
	WebService: ['module'],
	CommonForm: ['form'],
};

/** Виды модулей, доступных для типа объекта метаданных (пусто — модулей нет). */
export function objectModuleKindsForType(objectType: string): ObjectModuleKind[] {
	return OBJECT_MODULE_KINDS_BY_TYPE[normalizeMetadataObjectType(objectType)] ?? [];
}

/** Абсолютный путь к файлу модуля объекта: раскладку решает формат файла описания. */
export function objectModuleFilePath(objectXmlFsPath: string, kind: ObjectModuleKind): string {
	if (kind === 'form') {
		return formModuleFileOf(objectXmlFsPath);
	}
	return moduleFileOf(objectXmlFsPath, kind === 'recordset' ? 'recordSet' : kind);
}

const METADATA_OBJECT_XML_SUBDIR_BY_TYPE: Record<string, string> = {
	Catalog: 'Catalogs',
	Constant: 'Constants',
	Enum: 'Enums',
	Document: 'Documents',
	DocumentJournal: 'DocumentJournals',
	Report: 'Reports',
	DataProcessor: 'DataProcessors',
	Task: 'Tasks',
	ChartOfAccounts: 'ChartsOfAccounts',
	ChartOfCharacteristicTypes: 'ChartsOfCharacteristicTypes',
	ChartOfCalculationTypes: 'ChartsOfCalculationTypes',
	CommonModule: 'CommonModules',
	SessionParameter: 'SessionParameters',
	ExchangePlan: 'ExchangePlans',
	FilterCriterion: 'FilterCriteria',
	EventSubscription: 'EventSubscriptions',
	ScheduledJob: 'ScheduledJobs',
	Queue: 'Queues',
	FunctionalOption: 'FunctionalOptions',
	FunctionalOptionsParameter: 'FunctionalOptionsParameters',
	DefinedType: 'DefinedTypes',
	SettingsStorage: 'SettingsStorages',
	CommonCommand: 'CommonCommands',
	CommandGroup: 'CommandGroups',
	CommonForm: 'CommonForms',
	CommonTemplate: 'CommonTemplates',
	CommonAttribute: 'CommonAttributes',
	CommonPicture: 'CommonPictures',
	XDTOPackage: 'XDTOPackages',
	WebService: 'WebServices',
	HTTPService: 'HTTPServices',
	Interface: 'Interfaces',
	WSReference: 'WSReferences',
	WebSocketClient: 'WebSocketClients',
	IntegrationService: 'IntegrationServices',
	Bot: 'Bots',
	StyleItem: 'StyleItems',
	Style: 'Styles',
	Language: 'Languages',
	PaletteColor: 'PaletteColors',
	DocumentNumerator: 'DocumentNumerators',
	Sequence: 'Sequences',
	InformationRegister: 'InformationRegisters',
	AccumulationRegister: 'AccumulationRegisters',
	AccountingRegister: 'AccountingRegisters',
	CalculationRegister: 'CalculationRegisters',
	BusinessProcess: 'BusinessProcesses',
	ExternalDataSource: 'ExternalDataSources',
	Role: 'Roles',
};

export function metadataObjectDirectory(objectType: string): string | undefined {
	return METADATA_OBJECT_XML_SUBDIR_BY_TYPE[normalizeMetadataObjectType(objectType)];
}

const METADATA_OBJECT_TYPE_BY_DIRECTORY = new Map(
	Object.entries({ Subsystem: 'Subsystems', ...METADATA_OBJECT_XML_SUBDIR_BY_TYPE })
		.map(([type, directory]) => [directory, type])
);

const TOP_LEVEL_TYPES = new Set(METADATA_OBJECT_TYPE_BY_DIRECTORY.values());

export function isMetadataObjectType(type: string): boolean {
	return TOP_LEVEL_TYPES.has(type);
}

export function metadataTypeByDirectory(directory: string): string | undefined {
	return METADATA_OBJECT_TYPE_BY_DIRECTORY.get(directory);
}

type ChildFileSection = 'forms' | 'commands' | 'templates';

/** Каталог раздела в выгрузке -> раздел объекта в дереве. */
const SECTION_KIND_BY_OBJECT_SUBDIR: Readonly<Record<string, ChildFileSection>> = {
	forms: 'forms',
	commands: 'commands',
	templates: 'templates',
};

/**
 * Узел объекта, которому принадлежит файл: раздел и имя.
 *
 * Выгрузка раскладывает формы, команды и макеты одинаково: `<Объект>/<Раздел>/<Имя>.xml` рядом с
 * каталогом `<Объект>/<Раздел>/<Имя>/…`, где лежат содержимое и модуль. Поэтому и файл описания,
 * и содержимое, и модуль ведут к одному узлу дерева.
 *
 * <p>У общей формы и общего модуля такого раздела нет - они сами объекты метаданных.
 */
export function objectChildFromFilePath(
	objectXmlAbs: string,
	fileAbs: string
): { readonly sectionKind: ChildFileSection; readonly name: string } | undefined {
	const dir = objectDirectoryOf(path.normalize(objectXmlAbs)) + path.sep;
	const file = path.normalize(fileAbs);
	if (!file.toLowerCase().startsWith(dir.toLowerCase())) {
		return undefined;
	}
	const parts = file.slice(dir.length).split(path.sep);
	const sectionKind = parts.length >= 2 ? SECTION_KIND_BY_OBJECT_SUBDIR[parts[0].toLowerCase()] : undefined;
	if (!sectionKind) {
		return undefined;
	}
	const name = parts[1].replace(/\.[^.]+$/, '');
	return name.length > 0 ? { sectionKind, name } : undefined;
}
