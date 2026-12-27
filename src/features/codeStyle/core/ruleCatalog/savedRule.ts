import { comparePlatformToolsVersions } from './ruleVersions';

// Словарь #124 применяется только к сохранённым скриптам при восстановлении.
const removed = new Set([
	'analyzeBslCalls', 'analyzeBslExports', 'analyzeBslNames', 'analyzeBslLayout', 'analyzeBslFlow',
	'analyzeQuerySyntax', 'analyzeQuerySemantics', 'moduleInfo', 'readCommonModuleFlags', 'unwrapQueryGroups',
]);
const retained = new Set([
	'read', 'readConfiguration', 'readRelated', 'analyzeForm', 'analyzeWords', 'checkCancellation',
	'metadata.list', 'metadata.properties', 'metadata.storageStructure', 'metadata.relations', 'metadata.owner',
	'metadata.members', 'metadata.resolveType', 'metadata.resolveMember', 'metadata.resolveMembers', 'metadata.roleRights',
]);

function data(value: object, key: string, path = key): unknown {
	const field = Object.getOwnPropertyDescriptor(value, key);
	if (field && !Object.hasOwn(field, 'value')) { throw new Error(`${path} — ожидается поле данных без геттера или сеттера.`); }
	return field?.value;
}

function strings(values: readonly unknown[], path: string): string[] {
	const copy: string[] = [];
	for (let index = 0; index < values.length; index++) {
		const field = `${path}[${index}]`;
		const value = data(values, String(index), field);
		if (typeof value !== 'string') { throw new Error(`${field} — ожидается строка.`); }
		copy.push(value);
	}
	return copy;
}

export function removedRuleMethods(rule: object, id?: string): string[] {
	const prefix = id ? id + '.' : '';
	const minimum = data(rule, 'minPlatformToolsVersion', prefix + 'minPlatformToolsVersion');
	const requires = data(rule, 'requires', prefix + 'requires');
	if (!Array.isArray(requires)) { return []; }
	const methods = strings(requires, prefix + 'requires');
	const order = typeof minimum === 'string' ? comparePlatformToolsVersions('0.9.40-rev23', minimum) : undefined;
	if (order === undefined || order < 0 || new Set(methods).size !== methods.length ||
		methods.some(method => !removed.has(method) && !retained.has(method))) { return []; }
	return methods.filter(method => removed.has(method));
}

export const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' &&
	(Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

function copyFields(value: unknown, path: string): Record<string, unknown> {
	if (!record(value)) { throw new Error(`${path} — ожидается объект.`); }
	return Object.fromEntries(Reflect.ownKeys(value).map(key => {
		if (typeof key !== 'string' || !Object.prototype.propertyIsEnumerable.call(value, key)) {
			throw new Error(`${path} — ожидаются перечислимые строковые поля.`);
		}
		return [key, data(value, key, path + '.' + key)];
	}));
}

// До проверки каталога отделяем данные от модуля, включая массивы с собственными методами.
export function savedRuleSettings(rule: object, id: string) {
	const raw = data(rule, 'options');
	const options = raw === undefined ? {} : copyFields(raw, 'options');
	for (const [key, value] of Object.entries(options)) {
		const option = copyFields(value, 'options.' + key);
		if (Array.isArray(option.choices)) {
			option.choices = strings(option.choices, `options.${key}.choices`);
		}
		options[key] = option;
	}
	return {
		id, area: data(rule, 'area'), category: data(rule, 'category'), defaultSeverity: data(rule, 'defaultSeverity'),
		defaultEnabled: data(rule, 'defaultEnabled'), options,
	};
}
