import { normalizeMetadataObjectType } from '../../metadata/metadataObjectSectionProfiles';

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
const registers = new Map([
	['InformationRegister', `Period:Период ${records}`],
	['AccumulationRegister', `Period:Период ${records}`],
	['AccountingRegister', `Period:Период ${records}`],
	['CalculationRegister', `RegistrationPeriod:ПериодРегистрации ${records}`],
]);

const primitives = new Map([
	['Code', 'xs:string'], ['Description', 'xs:string'], ['Date', 'xs:dateTime'], ['DeletionMark', 'xs:boolean'],
	['IsFolder', 'xs:boolean'], ['Predefined', 'xs:boolean'], ['Posted', 'xs:boolean'], ['Completed', 'xs:boolean'],
	['Started', 'xs:boolean'], ['Executed', 'xs:boolean'], ['DataVersion', 'xs:base64Binary'],
	['PredefinedDataName', 'xs:string'], ['Order', 'xs:decimal'], ['OffBalance', 'xs:boolean'],
	['ReceivedNo', 'xs:decimal'], ['SentNo', 'xs:decimal'], ['ExchangeDate', 'xs:dateTime'],
	['Period', 'xs:dateTime'], ['RegistrationPeriod', 'xs:dateTime'], ['Active', 'xs:boolean'], ['LineNumber', 'xs:decimal'],
]);

export function bslStandardAttributes(kind: string, name: string, properties: Readonly<Record<string, unknown>>):
	{ readonly fields: readonly { readonly name: string; readonly aliases: readonly string[]; readonly types: readonly string[] }[];
		readonly complete: boolean } {
	const object = profiles.get(kind), register = registers.get(kind);
	const profile = object ? `${ref} ${object}` : register;
	if (!profile) { return { fields: [], complete: ['DataProcessor', 'Report', 'CommonModule'].includes(kind) }; }
	let complete = register === undefined;
	const self = `cfg:${kind}Ref.${name}`;
	const owners = Array.isArray(properties.owners) ? properties.owners.flatMap(value => {
		if (typeof value !== 'string') { return []; }
		const [type, name] = value.split('.');
		const family = normalizeMetadataObjectType(type);
		return name && profiles.has(family) ? [`cfg:${family}Ref.${name}`] : [];
	}) : [];
	const fields = profile.split(' ').flatMap(entry => {
		const [alias, name] = entry.split(':');
		const length = alias === 'Code' ? 'codeLength' : alias === 'Description' ? 'descriptionLength' : alias === 'Number' ? 'numberLength' : undefined;
		let available: boolean | undefined = true;
		if (length && (kind !== 'Task' || alias !== 'Description')) {
			const value = properties[length];
			available = typeof value === 'string' && /^\d+$/u.test(value) || typeof value === 'number' ? Number(value) > 0 : undefined;
		} else if (alias === 'Parent' && kind !== 'ChartOfAccounts' || alias === 'IsFolder') {
			available = typeof properties.hierarchical === 'boolean' ? properties.hierarchical : undefined;
		} else if (alias === 'Owner') {
			available = Array.isArray(properties.owners) ? owners.length > 0 : undefined;
		} else if (kind === 'InformationRegister') {
			available = alias === 'Period' ? typeof properties.periodicity === 'string' ? properties.periodicity !== 'NONPERIODICAL' : undefined :
				typeof properties.writeMode === 'string' ? properties.writeMode === 'RECORDER_SUBORDINATE' : undefined;
		}
		if (available === undefined) { complete = false; }
		if (!available) { return []; }
		const types = alias === 'Ref' || alias === 'Parent' ? [self] : alias === 'Owner' ? owners : [];
		if (alias === 'HeadTask' && typeof properties.task === 'string' && properties.task.startsWith('Task.')) {
			types.push(`cfg:TaskRef.${properties.task.slice('Task.'.length)}`);
		}
		const primitive = primitives.get(alias);
		if (primitive) { types.push(primitive); }
		return [{ name, aliases: [alias], types }];
	});
	return { fields, complete };
}
