import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { normalizeMetadataObjectType } from './metadataObjectSectionProfiles';

export type MetadataNodeKind =
	| 'attribute'
	| 'tabularSection'
	| 'tabularAttribute'
	| 'form'
	| 'command'
	| 'template'
	| 'operation'
	| 'urlTemplate'
	| 'channel'
	| 'value'
	| 'column'
	| 'accountingFlag'
	| 'extDimensionAccountingFlag'
	| 'dimension'
	| 'resource'
	| 'recalculation'
	| 'addressingAttribute'
	| 'table'
	| 'cube'
	| 'function';

const ICON_BY_NODE_KIND: Record<MetadataNodeKind, string> = {
	attribute: 'attribute.svg',
	tabularSection: 'tabularSection.svg',
	tabularAttribute: 'attribute.svg',
	form: 'form.svg',
	command: 'command.svg',
	template: 'template.svg',
	operation: 'operation.svg',
	urlTemplate: 'urlTemplate.svg',
	channel: 'wsLink.svg',
	value: 'attribute.svg',
	column: 'column.svg',
	accountingFlag: 'accountingFlag.svg',
	extDimensionAccountingFlag: 'extDimensionAccountingFlag.svg',
	dimension: 'dimension.svg',
	resource: 'resource.svg',
	recalculation: 'sequence.svg',
	addressingAttribute: 'attribute.svg',
	table: 'tabularSection.svg',
	cube: 'catalog.svg',
	function: 'command.svg',
};

const METADATA_OBJECT_TYPE_ICON_BY_TYPE: Record<string, string> = {
	Configuration: 'configuration.svg',
	Extension: 'extension.svg',
	Subsystem: 'subsystem.svg',
	CommonModule: 'commonModule.svg',
	SessionParameter: 'sessionParameter.svg',
	Role: 'role.svg',
	CommonAttribute: 'attribute.svg',
	FilterCriterion: 'filterCriteria.svg',
	ExchangePlan: 'exchangePlan.svg',
	EventSubscription: 'eventSubscription.svg',
	ScheduledJob: 'scheduledJob.svg',
	Queue: 'queue.svg',
	FunctionalOption: 'functionalOption.svg',
	FunctionalOptionsParameter: 'functionalOptionsParameter.svg',
	DefinedType: 'enum.svg',
	CommonCommand: 'command.svg',
	CommandGroup: 'command.svg',
	CommonForm: 'form.svg',
	CommonTemplate: 'template.svg',
	CommonPicture: 'picture.svg',
	XDTOPackage: 'ws.svg',
	WebService: 'ws.svg',
	HTTPService: 'http.svg',
	WSReference: 'wsLink.svg',
	Interface: 'form.svg',
	WebSocketClient: 'wsLink.svg',
	IntegrationService: 'wsLink.svg',
	Bot: 'wsLink.svg',
	StyleItem: 'style.svg',
	Style: 'style.svg',
	Language: 'subsystem.svg',
	PaletteColor: 'style.svg',
	SettingsStorage: 'externalDataSource.svg',
	Constant: 'constant.svg',
	Catalog: 'catalog.svg',
	Document: 'document.svg',
	DocumentNumerator: 'documentNumerator.svg',
	Sequence: 'sequence.svg',
	DocumentJournal: 'documentJournal.svg',
	Enum: 'enum.svg',
	Report: 'report.svg',
	DataProcessor: 'dataProcessor.svg',
	ChartOfCharacteristicTypes: 'chartsOfCharacteristicType.svg',
	ChartOfAccounts: 'chartsOfAccount.svg',
	ChartOfCalculationTypes: 'chartsOfCalculationType.svg',
	InformationRegister: 'informationRegister.svg',
	AccumulationRegister: 'accumulationRegister.svg',
	AccountingRegister: 'accountingRegister.svg',
	CalculationRegister: 'calculationRegister.svg',
	BusinessProcess: 'businessProcess.svg',
	Task: 'task.svg',
	ExternalDataSource: 'externalDataSource.svg',
	ExternalReport: 'report.svg',
	ExternalDataProcessor: 'dataProcessor.svg',
};

export function metadataObjectIconName(objectType: string): string | undefined {
	return METADATA_OBJECT_TYPE_ICON_BY_TYPE[normalizeMetadataObjectType(objectType)];
}

export function metadataNodeIconName(nodeKind: MetadataNodeKind): string {
	return ICON_BY_NODE_KIND[nodeKind] ?? 'common.svg';
}

export function metadataSvgIcon(
	extensionUri: vscode.Uri,
	fileName: string
): { light: vscode.Uri; dark: vscode.Uri } {
	const lightFsPath = path.join(extensionUri.fsPath, 'resources', 'metadata-tree-icons', fileName);
	const darkFsPath = path.join(
		extensionUri.fsPath,
		'resources',
		'metadata-tree-icons',
		'dark',
		fileName
	);
	const lightUri = vscode.Uri.file(lightFsPath);
	const darkUri = fs.existsSync(darkFsPath) ? vscode.Uri.file(darkFsPath) : lightUri;
	return { light: lightUri, dark: darkUri };
}
