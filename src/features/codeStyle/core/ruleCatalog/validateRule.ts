import { RULE_AREAS, RULE_CATEGORIES, SEVERITIES } from '../../contracts/diagnostics';
import { RULE_CONTEXT_METHODS, type RuleDefinition, type RuleOptionDefinition } from '../../contracts/rule';
import { SOURCE_KINDS } from '../../contracts/targets';
import type { RuleSettingsDefinition } from '../types';
import { comparePlatformToolsVersions, PLATFORM_TOOLS_VERSION, validRuleVersion } from './ruleVersions';
import { record, removedRuleMethods, savedRuleSettings } from './savedRule';

const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
	typeof value === 'string' && list.includes(value as T);
const validText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value);
const ownValue = (value: object, key: string): unknown => Object.getOwnPropertyDescriptor(value, key)?.value;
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

function apiVersionError(label: string, actual: unknown): Error {
	const found = typeof actual === 'string' ? JSON.stringify(actual) :
		typeof actual === 'object' && actual !== null ? 'объект' : String(actual);
	const hint = actual === 2 ? ' Повторно загрузите скрипт API 3 с тем же ID.' : '';
	return new Error(`Некорректное определение правила Code Style: ${label}. apiVersion — ожидается один плоский объект с числом 3, получено ${found}.${hint}`);
}

function validateSettings(rule: Record<string, unknown>, invalid: (field: string, reason: string) => never):
	asserts rule is Record<string, unknown> & Omit<RuleSettingsDefinition, 'id'> {
	if (!oneOf(RULE_AREAS, rule.area)) { invalid('area', 'неизвестная область'); }
	if (!oneOf(RULE_CATEGORIES, rule.category)) { invalid('category', 'неизвестная категория'); }
	if (!oneOf(SEVERITIES, rule.defaultSeverity)) { invalid('defaultSeverity', 'неизвестная важность'); }
	if (typeof rule.defaultEnabled !== 'boolean') { invalid('defaultEnabled', 'ожидается логическое значение'); }
	if (rule.options !== undefined) {
		if (!optionRecord(rule.options)) { invalid('options', 'ожидается словарь параметров'); }
		for (const [name, value] of Object.entries(rule.options)) {
			if (!/^[a-z][a-zA-Z0-9]*$/.test(name)) { invalid('options', 'недопустимое имя параметра'); }
			if (!validOption(value)) { invalid('options.' + name, 'ошибка схемы или значения по умолчанию'); }
		}
	}
}

export function inactiveRuleIdentity(value: unknown) {
	if (!record(value) || 'rule' in value || 'rules' in value) { return; }
	const api = ownValue(value, 'apiVersion'), id = ownValue(value, 'id');
	const removed = api === 3 ? removedRuleMethods(value, validId(id) ? id : undefined) : [];
	if (api !== 2 && !removed.length) { return; }
	const title = ownValue(value, 'title'), version = ownValue(value, 'version');
	if (!validId(id) || !validText(title) || typeof version !== 'string' ||
		!validRuleVersion(version) || typeof ownValue(value, 'check') !== 'function') { return; }
	const removedInfo = removed.length ? ` В requires указаны удалённые методы: ${removed.join(', ')}.` : '';
	try {
		const settings = savedRuleSettings(value, id);
		validateSettings(settings, (field, issue) => { throw new Error(`${field} — ${issue}.`); });
		const reason = api === 2 ? apiVersionError(id, 2).message :
			`Правило Code Style ${id} неактивно.${removedInfo} Загрузите актуальный скрипт API 3 с тем же ID.`;
		return { id, title, version, reason, settings };
	} catch (error) {
		const reason = `Нельзя заменить правило Code Style ${id}. ${error instanceof Error ? error.message : String(error)}${removedInfo}`;
		return { id, title, version, reason };
	}
}

export function validateRule(definition: unknown, path?: string): asserts definition is RuleDefinition {
	const rule = record(definition) ? definition : undefined;
	const object = definition && typeof definition === 'object' ? definition : undefined;
	const rawId = object && ownValue(object, 'id');
	const id = validId(rawId) ? rawId : undefined;
	function invalid(field: string, reason: string): never {
		throw new Error(`Некорректное определение правила Code Style: ${id ?? path ?? 'без ID'}. ${field} — ${reason}.`);
	}
	const actual = object && ownValue(object, 'apiVersion');
	if (!rule || actual !== 3) {
		throw apiVersionError(id ?? path ?? 'без ID', actual);
	}
	if ('rule' in rule || 'rules' in rule) { invalid('rule', 'ожидается одно плоское правило API 3, получена вложенная оболочка'); }
	if (!id) { invalid('id', 'ожидается идентификатор из строчных латинских букв, цифр и дефисов'); }
	if (!validRuleVersion(rule.version)) { invalid('version', 'ожидается версия X.Y.Z'); }
	for (const field of ['title', 'description', 'documentation', 'changes', 'platformVersion']) {
		if (field === 'platformVersion' && rule[field] === undefined) { continue; }
		if (!validText(rule[field])) { invalid(field, 'ожидается непустая строка'); }
	}
	validateSettings(rule, invalid);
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
	if ('execution' in rule && rule.execution !== 'worker') {
		invalid('execution', 'укажите worker или удалите поле');
	}
	for (const field of ['check', 'supportsMetadataObjectType', 'supportsTarget', 'fix']) {
		if ((field === 'check' || rule[field] !== undefined) && typeof rule[field] !== 'function') {
			invalid(field, 'ожидается функция');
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
