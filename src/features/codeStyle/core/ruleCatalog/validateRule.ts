import { RULE_AREAS, RULE_CATEGORIES, SEVERITIES } from '../../contracts/diagnostics';
import { RULE_CONTEXT_METHODS, type RuleDefinition, type RuleOptionDefinition } from '../../contracts/rule';
import { SOURCE_KINDS } from '../../contracts/targets';
import { comparePlatformToolsVersions, PLATFORM_TOOLS_VERSION, validRuleVersion } from './ruleVersions';

const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
	typeof value === 'string' && list.includes(value as T);
const validText = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' &&
	(Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const optionRecord = (value: unknown): value is Record<string, unknown> => record(value) &&
	Reflect.ownKeys(value).every(key => {
		const field = Object.getOwnPropertyDescriptor(value, key)!;
		return typeof key === 'string' && field.enumerable && Object.hasOwn(field, 'value');
	});
const validReference = (value: unknown): boolean => record(value) && validText(value.title) &&
	typeof value.url === 'string' && /^https?:\/\/[^/?#]/i.test(value.url) &&
	!/[\s\\\p{Cc}]/u.test(value.url) && URL.canParse(value.url) &&
	(value.points === undefined || (Array.isArray(value.points) && Array.from(value.points).every(validText)));
export function validOptionValue(schema: RuleOptionDefinition, value: unknown): value is string | number | boolean {
	switch (schema.type) {
		case 'number': return typeof value === 'number' && Number.isFinite(value) &&
			(!schema.integer || Number.isInteger(value)) &&
			(schema.min === undefined || value >= schema.min) && (schema.max === undefined || value <= schema.max);
		case 'enum': return typeof value === 'string' && schema.choices?.includes(value) === true;
		default: return typeof value === schema.type;
	}
}

const validOption = (option: unknown): boolean => {
	if (!optionRecord(option) || !Object.hasOwn(option, 'type') || !Object.hasOwn(option, 'default')) { return false; }
	if (!oneOf(['boolean', 'string', 'number', 'enum'], option.type)) { return false; }
	const fields = ['type', 'default', 'title', 'description',
		...(option.type === 'enum' ? ['choices'] : option.type === 'number' ? ['min', 'max', 'integer'] : [])];
	if (Object.keys(option).some(key => !fields.includes(key)) ||
		fields.some(key => key in option && !Object.hasOwn(option, key))) { return false; }
	if (['title', 'description'].some(key => Object.hasOwn(option, key) && !validText(option[key]))) { return false; }
	if (option.type === 'number') {
		if (Object.hasOwn(option, 'integer') && typeof option.integer !== 'boolean') { return false; }
		for (const key of ['min', 'max']) {
			if (Object.hasOwn(option, key) && (!Number.isFinite(option[key]) || (option.integer && !Number.isInteger(option[key])))) {
				return false;
			}
		}
	}
	if (option.type === 'enum' && (!Array.isArray(option.choices) || !option.choices.length ||
		!Array.from(option.choices).every(validText) || new Set(option.choices).size !== option.choices.length)) { return false; }
	return validOptionValue(option as unknown as RuleOptionDefinition, option.default);
};

export function validateRule(definition: unknown, path?: string): asserts definition is RuleDefinition {
	const rule = record(definition) ? definition : undefined;
	const id = typeof rule?.id === 'string' && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(rule.id) ? rule.id : undefined;
	function invalid(field: string, reason: string): never {
		throw new Error(`Некорректное определение правила Code Style: ${id ?? path ?? 'без ID'}. ${field} — ${reason}.`);
	}
	if (!rule || rule.apiVersion !== 2) {
		const actual = definition && typeof definition === 'object' && 'apiVersion' in definition ? definition.apiVersion : undefined;
		const found = typeof actual === 'string' ? JSON.stringify(actual) :
			typeof actual === 'object' && actual !== null ? 'объект' : String(actual);
		invalid('apiVersion', `ожидается один плоский объект с числом 2, получено ${found}`);
	}
	if ('rule' in rule || 'rules' in rule) { invalid('rule', 'ожидается одно правило без вложенной оболочки'); }
	if (!id) { invalid('id', 'ожидается идентификатор из строчных латинских букв, цифр и дефисов'); }
	if (!validRuleVersion(rule.version)) { invalid('version', 'ожидается версия X.Y.Z'); }
	for (const field of ['title', 'description', 'documentation', 'changes', 'platformVersion']) {
		if (field === 'platformVersion' && rule[field] === undefined) { continue; }
		if (!validText(rule[field])) { invalid(field, 'ожидается непустая строка'); }
	}
	if (!oneOf(RULE_AREAS, rule.area)) { invalid('area', 'неизвестная область'); }
	if (!oneOf(RULE_CATEGORIES, rule.category)) { invalid('category', 'неизвестная категория'); }
	if (!oneOf(SEVERITIES, rule.defaultSeverity)) { invalid('defaultSeverity', 'неизвестная важность'); }
	if (typeof rule.defaultEnabled !== 'boolean') { invalid('defaultEnabled', 'ожидается логическое значение'); }
	if (!Array.isArray(rule.sourceKinds) || !rule.sourceKinds.length ||
		!Array.from(rule.sourceKinds).every(kind => oneOf(SOURCE_KINDS, kind)) ||
		new Set(rule.sourceKinds).size !== rule.sourceKinds.length) {
		invalid('sourceKinds', 'ожидается непустой список видов источников без повторов');
	}
	if (rule.prefetch !== undefined && (!Array.isArray(rule.prefetch) ||
		!Array.from(rule.prefetch).every(input => oneOf(['target', 'configuration'], input)) ||
		new Set(rule.prefetch).size !== rule.prefetch.length)) {
		invalid('prefetch', 'ожидается список входов target или configuration без повторов');
	}
	if (rule.references !== undefined && (!Array.isArray(rule.references) || !Array.from(rule.references).every(validReference))) {
		invalid('references', 'ожидаются ссылки HTTP или HTTPS с заголовками и необязательными пунктами');
	}
	if (rule.showSuccessBadge !== undefined && typeof rule.showSuccessBadge !== 'boolean') {
		invalid('showSuccessBadge', 'ожидается логическое значение');
	}
	if ('execution' in rule && !oneOf(['worker', 'host'], rule.execution)) {
		invalid('execution', 'недопустимый режим исполнения, ожидается worker или host');
	}
	for (const field of ['check', 'supportsMetadataObjectType', 'supportsTarget', 'fix']) {
		if ((field === 'check' || rule[field] !== undefined) && typeof rule[field] !== 'function') {
			invalid(field, 'ожидается функция');
		}
	}
	if (rule.options !== undefined) {
		if (!optionRecord(rule.options)) { invalid('options', 'ожидается словарь параметров'); }
		for (const [name, value] of Object.entries(rule.options)) {
			if (!/^[a-z][a-zA-Z0-9]*$/.test(name)) { invalid('options', 'недопустимое имя параметра'); }
			if (!validOption(value)) { invalid('options.' + name, 'ошибка схемы или значения по умолчанию'); }
		}
	}

	if (!Array.isArray(rule.requires)) { invalid('requires', 'ожидается список методов контекста'); }
	const required = new Set<string>();
	for (let index = 0; index < rule.requires.length; index++) {
		const method = rule.requires[index];
		if (!Object.hasOwn(rule.requires, index) || !validText(method)) {
			invalid(`requires[${index}]`, 'ожидается непустое имя метода');
		}
		if (required.has(method)) { invalid('requires', 'повторяется метод ' + method); }
		required.add(method);
	}
	const minimum = rule.minPlatformToolsVersion;
	const order = typeof minimum === 'string' ? comparePlatformToolsVersions(PLATFORM_TOOLS_VERSION, minimum) : undefined;
	if (order === undefined) {
		invalid('minPlatformToolsVersion', `ожидается версия X.Y.Z или X.Y.Z-revN, установлена ${PLATFORM_TOOLS_VERSION}`);
	}
	if (order < 0) {
		invalid('minPlatformToolsVersion', `установлена версия ${PLATFORM_TOOLS_VERSION}, требуется ${minimum}`);
	}
	const missing = [...required].filter(method => !oneOf(RULE_CONTEXT_METHODS, method));
	if (missing.length) { invalid('requires', 'нет методов ' + missing.join(', ')); }
}
