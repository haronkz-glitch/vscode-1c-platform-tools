const boolean = (value: unknown) => typeof value === 'boolean';
const oneOf = (...values: string[]) => (value: unknown) => typeof value === 'string' && values.includes(value);
const codeType = oneOf('STRING', 'NUMBER');
export const validLength = (value: unknown) => (typeof value === 'string' && /^\d+$/u.test(value) || typeof value === 'number') &&
	Number.isSafeInteger(Number(value)) && Number(value) >= 0;

/** Validate the declaration before any normalization can discard malformed alternatives. */
export function validTypeDescription(value: unknown): boolean {
	if (!value || typeof value !== 'object' || Array.isArray(value)) { return false; }
	const raw = value as Record<string, unknown>;
	const parts = ['types', 'typeIds', 'typeSets'];
	const qualifiers = ['stringQualifiers', 'numberQualifiers', 'dateQualifiers'];
	return Object.entries(raw).every(([key, entry]) => entry === undefined ||
		parts.includes(key) && Array.isArray(entry) &&
			[...entry].every(name => typeof name === 'string' && !!name.trim()) ||
		qualifiers.includes(key) && !!entry && typeof entry === 'object' && !Array.isArray(entry) &&
			Object.values(entry).every(value => value === undefined || typeof value === 'string' ||
				typeof value === 'number' && Number.isFinite(value))) &&
		parts.some(part => Array.isArray(raw[part]) && raw[part].length > 0);
}

export const propertyChecks = {
	'constant.type': validTypeDescription,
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

export type MetadataPropertyPath = keyof typeof propertyChecks | `scalars.${string}`;
export const metadataIdentifier = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;
const reserved = /^(?:uuid|objectBelonging|extendedConfigurationObject|prototype|constructor|__proto__)$/iu;

export function validPropertyPath(path: unknown): path is MetadataPropertyPath {
	if (typeof path !== 'string') { return false; }
	if (Object.hasOwn(propertyChecks, path)) { return true; }
	if (!path.startsWith('scalars.')) { return false; }
	const field = path.slice('scalars.'.length);
	return metadataIdentifier.test(field) && !reserved.test(field);
}
