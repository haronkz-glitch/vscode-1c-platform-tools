import type { BslMetadataAttribute } from '../core/types';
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

export function bslStandardAttributes(kind: string, name: string, properties: Record<string, unknown>): BslMetadataAttribute[] {
	const profile = profiles.get(kind);
	if (!profile) { return []; }
	const self = `cfg:${kind}Ref.${name}`;
	const owners = Array.isArray(properties.owners) ? properties.owners.flatMap(value => {
		if (typeof value !== 'string') { return []; }
		const [type, name] = value.split('.');
		const family = normalizeMetadataObjectType(type);
		return name && profiles.has(family) ? [`cfg:${family}Ref.${name}`] : [];
	}) : [];
	return `${ref} ${profile}`.split(' ').flatMap(entry => {
		const [alias, name] = entry.split(':');
		if ((alias === 'Parent' && kind !== 'ChartOfAccounts' || alias === 'IsFolder') && properties.hierarchical === false ||
			alias === 'Owner' && owners.length === 0 ||
			alias === 'Code' && String(properties.codeLength) === '0' ||
			alias === 'Description' && String(properties.descriptionLength) === '0' ||
			alias === 'Number' && String(properties.numberLength) === '0') { return []; }
		const types = alias === 'Ref' || alias === 'Parent' ? [self] : alias === 'Owner' ? owners : [];
		if (alias === 'HeadTask' && typeof properties.task === 'string' && properties.task.startsWith('Task.')) {
			types.push(`cfg:TaskRef.${properties.task.slice('Task.'.length)}`);
		}
		return [{ name, aliases: [alias], types }];
	});
}
