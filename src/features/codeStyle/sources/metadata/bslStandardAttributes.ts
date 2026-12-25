import { METADATA_OBJECT_SECTION_SOURCES_BY_TYPE, normalizeMetadataObjectType } from '../../../metadata/metadataObjectSectionProfiles';
import type { DeclaredMember } from '../../analysis/metadata/metadataMembers';
import type { MetadataTypeDescription } from '../../analysis/metadata/valueTypes';
import { numberingType, standardLength } from './composition/standardNumbering';

// Platform property names from the Syntax Assistant for the concrete reference families.
const ref = 'Ref:Ссылка DeletionMark:ПометкаУдаления DataVersion:ВерсияДанных';
const predefined = 'Predefined:Предопределенный PredefinedDataName:ИмяПредопределенныхДанных';
const named = 'Code:Код Description:Наименование';
const hierarchy = 'Parent:Родитель IsFolder:ЭтоГруппа';
const numbered = 'Date:Дата Number:Номер';
const profiles = new Map([
	['Catalog', `${named} ${predefined} ${hierarchy} Owner:Владелец`],
	['Document', `${numbered} Posted:Проведен`],
	['ExchangePlan', `${named} SentNo:НомерОтправленного ReceivedNo:НомерПринятого ThisNode:ЭтотУзел ExchangeDate:ДатаОбмена`],
	['ChartOfAccounts', `${named} ${predefined} Type:Вид OffBalance:Забалансовый Order:Порядок Parent:Родитель`],
	['ChartOfCharacteristicTypes', `${named} ${predefined} ${hierarchy} ValueType:ТипЗначения`],
	['ChartOfCalculationTypes', `${named} ${predefined} ActionPeriodIsBasic:ПериодДействияБазовый`],
	['BusinessProcess', `${numbered} HeadTask:ВедущаяЗадача Completed:Завершен Started:Стартован`],
	['Task', `${numbered} Description:Наименование BusinessProcess:БизнесПроцесс Executed:Выполнена RoutePoint:ТочкаМаршрута`],
]);
const records = 'Recorder:Регистратор LineNumber:НомерСтроки Active:Активность';
const periodic = new Set(['RECORDER_POSITION', 'SECOND', 'DAY', 'MONTH', 'QUARTER', 'YEAR']);
const registers = new Map([
	['InformationRegister', `Period:Период ${records}`],
	['AccumulationRegister', `Period:Период ${records}`],
	['AccountingRegister', `Period:Период ${records}`],
	['CalculationRegister', `RegistrationPeriod:ПериодРегистрации ${records}`],
]);

const primitives = new Map([
	['Description', 'xs:string'], ['Date', 'xs:dateTime'], ['DeletionMark', 'xs:boolean'],
	['IsFolder', 'xs:boolean'], ['Predefined', 'xs:boolean'], ['Posted', 'xs:boolean'], ['Completed', 'xs:boolean'],
	['Started', 'xs:boolean'], ['Executed', 'xs:boolean'], ['DataVersion', 'xs:base64Binary'],
	['PredefinedDataName', 'xs:string'], ['Order', 'xs:decimal'], ['OffBalance', 'xs:boolean'],
	['ReceivedNo', 'xs:decimal'], ['SentNo', 'xs:decimal'], ['ExchangeDate', 'xs:dateTime'],
	['Period', 'xs:dateTime'], ['RegistrationPeriod', 'xs:dateTime'], ['Active', 'xs:boolean'], ['LineNumber', 'xs:decimal'],
]);

export function bslStandardAttributes(kind: string, name: string, properties: Readonly<Record<string, unknown>>):
	{ readonly fields: readonly DeclaredMember[]; readonly complete: boolean } {
	const object = profiles.get(kind), register = registers.get(kind);
	const profile = object ? `${ref} ${object}` : register;
	if (!profile) { return { fields: [], complete: ['DataProcessor', 'Report', 'CommonModule'].includes(kind) }; }
	const self = `cfg:${kind}Ref.${name}`;
	const owners = Array.isArray(properties.owners) ? properties.owners.flatMap(value => {
		if (typeof value !== 'string') { return []; }
		const [type, name] = value.split('.');
		const family = normalizeMetadataObjectType(type);
		return name && profiles.has(family) ? [`cfg:${family}Ref.${name}`] : [];
	}) : [];
	const fields = profile.split(' ').flatMap(entry => {
		const [alias, name] = entry.split(':');
		const lengthKey = alias === 'Code' ? 'codeLength' : alias === 'Description' ? 'descriptionLength' : alias === 'Number' ? 'numberLength' : undefined;
		const length = standardLength(lengthKey && properties[lengthKey]);
		let available: boolean | undefined = true;
		if (lengthKey && (kind !== 'Task' || alias !== 'Description')) {
			available = length === undefined ? undefined : length > 0;
		} else if (alias === 'Parent' && kind !== 'ChartOfAccounts' || alias === 'IsFolder') {
			available = typeof properties.hierarchical === 'boolean' ? properties.hierarchical : undefined;
		} else if (alias === 'Owner') {
			available = Array.isArray(properties.owners) && properties.owners.length === owners.length ? owners.length > 0 : undefined;
		} else if (kind === 'InformationRegister') {
			const { informationRegisterPeriodicity, writeMode } = properties;
			available = alias === 'Period' ? informationRegisterPeriodicity === 'NONPERIODICAL' ? false :
				typeof informationRegisterPeriodicity === 'string' && periodic.has(informationRegisterPeriodicity) ? true : undefined :
				writeMode === 'RECORDER_SUBORDINATE' ? true : writeMode === 'INDEPENDENT' ? false : undefined;
		}
		if (available === false) { return []; }
		const description = (): MetadataTypeDescription => {
			if (alias === 'Recorder') { return {}; }
			if (alias === 'Code' || alias === 'Number') { return numberingType(alias, properties); }
			if (alias === 'Description') { return { types: ['xs:string'], ...(length !== undefined && { stringQualifiers: { length } }) }; }
			const types = alias === 'Ref' || alias === 'Parent' ? [self] : alias === 'Owner' ? owners : [];
			if (alias === 'HeadTask' && typeof properties.task === 'string' && properties.task.startsWith('Task.')) {
				types.push(`cfg:TaskRef.${properties.task.slice('Task.'.length)}`);
			}
			const primitive = primitives.get(alias);
			if (primitive) { types.push(primitive); }
			return { types };
		};
		return [{ name, aliases: [alias], kind: 'standardAttribute' as const, description,
			...(available === undefined && { availability: 'unknown' as const }) }];
	});
	return { fields, complete: register === undefined };
}

/** Ordinary metadata tabular section rows always have a line number. The caller
 * must first establish that the particular section exists in the effective object. */
export function bslTableRowStandards(kind: string): readonly DeclaredMember[] {
	return METADATA_OBJECT_SECTION_SOURCES_BY_TYPE[kind]?.includes('tabularSections')
		? [{ name: 'НомерСтроки', aliases: ['LineNumber'], kind: 'standardAttribute', description: () => ({ types: ['xs:decimal'] }) }]
		: [];
}
