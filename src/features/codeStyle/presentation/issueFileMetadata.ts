import * as path from 'node:path';
import {
	commandModuleFileOf, configurationModuleFile, formModuleFileOf, METADATA_TYPES, moduleFileOf,
	nestedSubsystemFileOf, objectFileInDirectory, typeDirectory,
} from '../../../shared/objectPaths';
import { SINGLE_MODULES } from '../../diagnostics/metadataPathResolver';
import {
	metadataObjectDirectory, metadataTypeByDirectory, objectChildFromFilePath,
	objectModuleFilePath, objectModuleKindsForType, type ObjectModuleKind,
} from '../../metadata/metadataObjectPaths';
import { METADATA_OBJECT_SECTION_SOURCES_BY_TYPE, normalizeMetadataObjectType } from '../../metadata/metadataObjectSectionProfiles';
import { metadataNodeIconName, metadataObjectIconName } from '../../metadata/metadataTreeIcons';
import { getOrCreate } from '../core/cache';
import { keyOfPath } from '../core/identity';
import type { IssueTreeFileContext, SourceSettingsEntry } from '../core/types';
import type { ProjectRef } from '../contracts/targets';
import { filePath, prepareProjectSources, type PreparedProjectSources } from '../sources/project/projectSource';
import { describeSources } from '../sources/project/sourceSettings';

export interface IssueFileMetadata {
	readonly ownerKey: string;
	readonly objectType: string;
	readonly objectName: string;
	readonly objectLabel: string;
	readonly nameFromCanonicalPath?: true;
	readonly sourceKey: string;
	readonly sourcePath: string;
	readonly sourceDescription: string;
	readonly objectIcon?: string;
	readonly standalone: boolean;
	readonly kind: 'description' | 'module' | 'form' | 'command';
	readonly label: string;
	readonly order: number;
	readonly icon?: string;
}

type FileKind = Pick<IssueFileMetadata, 'kind' | 'label' | 'order' | 'icon'>;
type Target = IssueTreeFileContext['target'];

const ADDITIONAL_TYPE_LABELS = {
	Bot: 'Бот',
	ExternalDataSource: 'ВнешнийИсточникДанных',
	IntegrationService: 'СервисИнтеграции',
	Interface: 'Интерфейс',
	PaletteColor: 'ЦветПалитры',
	WebSocketClient: 'WebSocketКлиент',
};

const objectTypes = [
	...METADATA_TYPES.map(label => {
		const directory = typeDirectory(label)!;
		return { label, directory, type: metadataTypeByDirectory(directory)! };
	}),
	...Object.entries(ADDITIONAL_TYPE_LABELS).map(([type, label]) => ({
		type, label, directory: metadataObjectDirectory(type)!,
	})),
];
const typeByDirectory = new Map(objectTypes.map(type => [type.directory.toLowerCase(), type]));
const typeByName = new Map(objectTypes.flatMap(type => [[type.type, type], [type.label, type]] as const));

const MODULE_LABELS: Record<ObjectModuleKind | 'command', string> = {
	object: 'Модуль объекта',
	manager: 'Модуль менеджера',
	recordset: 'Модуль набора записей',
	valueManager: 'Модуль менеджера значения',
	module: 'Модуль',
	form: 'Модуль формы',
	command: 'Модуль команды',
};
const CONFIGURATION_MODULES = new Map([
	['ManagedApplicationModule.bsl', 'Модуль управляемого приложения'],
	['OrdinaryApplicationModule.bsl', 'Модуль обычного приложения'],
	['SessionModule.bsl', 'Модуль сеанса'],
	['ExternalConnectionModule.bsl', 'Модуль внешнего соединения'],
].map(([file, label], order) => [file.toLowerCase(), { file, label, order }]));
const SOURCE_LABELS: Record<SourceSettingsEntry['kind'], string> = {
	configuration: 'Конфигурация',
	extension: 'Расширение',
	processor: 'Внешняя обработка',
	report: 'Внешний отчёт',
};
const MODULE_ICON = metadataObjectIconName('CommonModule');
const COMMAND_ORDER = 10;
const FORM_ORDER = COMMAND_ORDER + 1;
const description: FileKind = { kind: 'description', label: '', order: FORM_ORDER + 1 };

function moduleKind(label: string, order: number, icon = MODULE_ICON): FileKind {
	return { kind: 'module', label, order, icon };
}

function result(source: SourceSettingsEntry, ownerKey: string, type: string, objectType: string,
	objectName: string, standalone: boolean, fileKind: FileKind): IssueFileMetadata {
	const objectLabel = `${objectType}.${objectName}`;
	return {
		...fileKind, ownerKey, objectType, objectName, objectLabel, standalone,
		sourceKey: source.sourceKey, sourcePath: source.root,
		sourceDescription: source.primary ? 'Основная конфигурация' : `${SOURCE_LABELS[source.kind]}: ${source.name}`,
		objectIcon: metadataObjectIconName(type),
	};
}

function configurationFile(file: string, fileKey: string, source: SourceSettingsEntry): IssueFileMetadata | undefined {
	const type = source.kind === 'extension' ? 'Extension' : 'Configuration';
	const objectType = SOURCE_LABELS[source.kind];
	const ownerKey = keyOfPath(source.entry);
	if (fileKey === ownerKey) {
		return result(source, ownerKey, type, objectType, source.name, false, description);
	}
	const module = CONFIGURATION_MODULES.get(path.basename(file).toLowerCase());
	if (module && keyOfPath(configurationModuleFile(source.root, source.format, module.file)) === fileKey) {
		return result(source, ownerKey, type, objectType, source.name, false, moduleKind(module.label, module.order));
	}
	return undefined;
}

function metadataFileKind(file: string, fileKey: string, entry: string, type: string, label: string): FileKind | undefined {
	if (fileKey === keyOfPath(entry)) { return description; }
	const matches = (expected: string) => keyOfPath(expected) === fileKey;
	const single = SINGLE_MODULES[label];
	if (single) {
		return matches(moduleFileOf(entry, single))
			? moduleKind(single === 'command' ? MODULE_LABELS.command : MODULE_LABELS.module, 0,
				single === 'command' ? metadataNodeIconName('command') : MODULE_ICON)
			: undefined;
	}
	const kinds: readonly ObjectModuleKind[] = type === 'ExternalReport' || type === 'ExternalDataProcessor'
		? ['object'] : objectModuleKindsForType(type);
	const order = kinds.findIndex(kind => matches(objectModuleFilePath(entry, kind)));
	if (order !== -1) {
		const kind = kinds[order];
		return moduleKind(MODULE_LABELS[kind], order, kind === 'form' ? metadataNodeIconName('form') : MODULE_ICON);
	}
	const child = objectChildFromFilePath(entry, file);
	if (!child || !METADATA_OBJECT_SECTION_SOURCES_BY_TYPE[type]?.includes(child.sectionKind)) { return undefined; }
	if (child.sectionKind === 'commands' && matches(commandModuleFileOf(entry, child.name))) {
		return { kind: 'command', label: `Команда.${child.name}`, order: COMMAND_ORDER, icon: metadataNodeIconName('command') };
	}
	if (child.sectionKind === 'forms' && matches(formModuleFileOf(entry, child.name))) {
		return { kind: 'form', label: `Форма.${child.name}`, order: FORM_ORDER, icon: metadataNodeIconName('form') };
	}
	return undefined;
}

function externalFile(file: string, fileKey: string, source: SourceSettingsEntry): IssueFileMetadata | undefined {
	const type = source.kind === 'processor' ? 'ExternalDataProcessor' : 'ExternalReport';
	const label = source.kind === 'processor' ? 'ВнешняяОбработка' : 'ВнешнийОтчет';
	const fileKind = metadataFileKind(file, fileKey, source.entry, type, label);
	return fileKind && result(source, keyOfPath(source.entry), type, label, source.name, false, fileKind);
}

function validName(name: string | undefined): name is string {
	return !!name && name !== '.' && name !== '..' && !/[\\/]/.test(name);
}

function nestedSubsystem(parts: string[], entry: string, fileKey: string, source: SourceSettingsEntry,
	objectType: string): IssueFileMetadata | undefined {
	for (let index = 2; index + 1 < parts.length && parts[index].toLowerCase() === parts[0].toLowerCase(); index += 2) {
		const part = parts[index + 1];
		const name = source.format === 'designer' && index + 2 === parts.length
			? path.basename(part, path.extname(part)) : part;
		if (!validName(name)) { return undefined; }
		entry = nestedSubsystemFileOf(entry, name);
		if (keyOfPath(entry) === fileKey) {
			return result(source, fileKey, 'Subsystem', objectType, name, false, description);
		}
	}
	return undefined;
}

function metadataFile(file: string, fileKey: string, source: SourceSettingsEntry, target: Target): IssueFileMetadata | undefined {
	const knownType = target?.objectType && typeByName.get(normalizeMetadataObjectType(target.objectType));
	if (knownType && validName(target?.name)) {
		const entry = path.join(source.root, objectFileInDirectory(source.format, knownType.directory, target.name));
		if (fileKey === keyOfPath(entry)) {
			const standalone = knownType.type === 'CommonForm' || !!SINGLE_MODULES[knownType.label];
			return result(source, fileKey, knownType.type, knownType.label, target.name, standalone, description);
		}
	}
	const parts = path.relative(source.root, file).split(path.sep);
	const type = typeByDirectory.get(parts[0].toLowerCase());
	const name = parts.length === 2 && source.format === 'designer'
		? path.basename(parts[1], path.extname(parts[1])) : parts[1];
	if (!type || !validName(name)) { return undefined; }
	const entry = path.join(source.root, objectFileInDirectory(source.format, type.directory, name));
	if (type.type === 'Subsystem' && parts.length > 3) {
		return nestedSubsystem(parts, entry, fileKey, source, type.label);
	}
	const fileKind = metadataFileKind(file, fileKey, entry, type.type, type.label);
	const standalone = type.type === 'CommonForm' || !!SINGLE_MODULES[type.label];
	return fileKind && result(source, keyOfPath(entry), type.type, type.label, name, standalone, fileKind);
}

/** Классификатор панели использует готовый снимок проекта и не обращается к файлам. */
export function createIssueFileClassifier(): (uri: string, context?: IssueTreeFileContext) => IssueFileMetadata | undefined {
	const projects = new WeakMap<ProjectRef, {
		readonly paths: PreparedProjectSources;
		readonly sources: ReadonlyMap<string, SourceSettingsEntry>;
	}>();
	return (uri, context) => {
		const file = context && filePath(context.target?.uri ?? context.uri ?? uri);
		if (!context || !file) { return undefined; }
		const { project, target } = context;
		const prepared = getOrCreate(projects, project, () => {
			const paths = prepareProjectSources(project);
			const { sources } = describeSources(project, [], paths.roots);
			return { paths, sources: new Map(sources.map(source => [source.sourceKey, source])) };
		});
		const fileKey = keyOfPath(file);
		const sourceKey = target?.sourceKey ?? prepared.paths.sourceForPathKey(fileKey)?.key;
		const source = sourceKey && prepared.sources.get(sourceKey);
		if (!source || target && (target.format !== source.format || keyOfPath(target.sourceRoot) !== keyOfPath(source.root))) {
			return undefined;
		}
		if (source.kind === 'processor' || source.kind === 'report') { return externalFile(file, fileKey, source); }
		const configuration = configurationFile(file, fileKey, source);
		if (configuration) { return configuration; }
		const metadata = metadataFile(file, fileKey, source, target);
		return metadata && process.platform === 'win32' && !target && !context.uri
			? { ...metadata, nameFromCanonicalPath: true } : metadata;
	};
}
