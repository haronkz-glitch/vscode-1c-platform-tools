import { validTypeDescription } from './metadataTypeValidation';

const boolean = (value: unknown) => typeof value === 'boolean';
const oneOf = (...values: string[]) => (value: unknown) => typeof value === 'string' && values.includes(value);
const codeType = oneOf('STRING', 'NUMBER');
export const validLength = (value: unknown) => (typeof value === 'string' && /^\d+$/u.test(value) || typeof value === 'number') &&
	Number.isSafeInteger(Number(value)) && Number(value) >= 0;

// Unlike a general resolveType request, a selected declaration must establish at least one alternative.
export function validSelectedTypeDescription(value: unknown): boolean {
	return validTypeDescription(value) &&
		!!(value.types?.length || value.typeIds?.length || value.typeSets?.length);
}

export const propertyChecks = {
	'constant.type': validSelectedTypeDescription,
	'catalog.codeLength': validLength,
	'catalog.codeType': codeType,
	'catalog.descriptionLength': validLength,
	'catalog.hierarchical': boolean,
	'catalog.hierarchyType': oneOf('HIERARCHY_FOLDERS_AND_ITEMS', 'HIERARCHY_OF_ITEMS'),
	'catalog.limitLevelCount': boolean,
	'catalog.levelCount': validLength,
	'catalog.foldersOnTop': boolean,
	'document.numberLength': validLength,
	'document.numberType': codeType,
	'document.posting': oneOf('ALLOW', 'DENY'),
	'document.postInPrivilegedMode': boolean,
	'document.unpostInPrivilegedMode': boolean,
	'register.writeMode': oneOf('INDEPENDENT', 'RECORDER_SUBORDINATE'),
	'register.informationRegisterPeriodicity': oneOf('NONPERIODICAL', 'RECORDER_POSITION', 'SECOND', 'DAY', 'MONTH', 'QUARTER', 'YEAR'),
	'commonModule.clientManagedApplication': boolean,
	'commonModule.clientOrdinaryApplication': boolean,
	'commonModule.server': boolean,
	'commonModule.serverCall': boolean,
	'commonModule.externalConnection': boolean,
	'commonModule.global': boolean,
	'commonModule.privileged': boolean,
	'commonModule.returnValuesReuse': oneOf('DONT_USE', 'DURING_REQUEST', 'DURING_SESSION'),
};

const listChoice = ['defaultListForm','defaultChoiceForm','auxiliaryListForm','auxiliaryChoiceForm'] as const;
const groupedListChoice = [...listChoice,'defaultFolderChoiceForm','auxiliaryFolderChoiceForm'] as const;
const formRoleFields = {
	catalog:groupedListChoice, chartOfCharacteristicTypes:groupedListChoice,
	document:listChoice, businessProcess:listChoice, chartOfAccounts:listChoice, chartOfCalculationTypes:listChoice,
	enumeration:listChoice, exchangePlan:listChoice, task:listChoice,
	register:['defaultListForm','auxiliaryListForm'], documentJournal:['defaultForm','auxiliaryForm'],
} as const;
type FormRolePath = { [K in keyof typeof formRoleFields]: `${K}.${(typeof formRoleFields)[K][number]}` }[keyof typeof formRoleFields];
const formRolePaths = new Set<string>(Object.entries(formRoleFields).flatMap(([block,fields])=>fields.map(f=>block+'.'+f)));
export const formRolePath = (path:string) => formRolePaths.has(path);
export function validFormRoleValue(kind:string,owner:string,path:string,value:unknown) {
	const block=path.split('.')[0];
	const supported=block==='register' ? ['InformationRegister','AccumulationRegister'].includes(kind)
		: block==='enumeration' ? kind==='Enum' || kind==='Enumeration' : block.toLowerCase()===kind.toLowerCase();
	if (!supported) { return false; }
	if (value===null || value==='') { return true; }
	return typeof value==='string' && (value.toLowerCase().startsWith(owner.toLowerCase()+'.form.') &&
		metadataIdentifier.test(value.slice(owner.length+6)) || /^CommonForm\.[_\p{L}][\p{L}\p{M}\p{N}_]*$/iu.test(value));
}
export type MetadataPropertyPath = keyof typeof propertyChecks | FormRolePath | `scalars.${string}`;
export const metadataIdentifier = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;
const reserved = /^(?:uuid|objectBelonging|extendedConfigurationObject|prototype|constructor|__proto__)$/iu;

export function validPropertyPath(path: unknown): path is MetadataPropertyPath {
	if (typeof path !== 'string') { return false; }
	if (Object.hasOwn(propertyChecks, path) || formRolePath(path)) { return true; }
	if (!path.startsWith('scalars.')) { return false; }
	const field = path.slice('scalars.'.length);
	return metadataIdentifier.test(field) && !reserved.test(field);
}
