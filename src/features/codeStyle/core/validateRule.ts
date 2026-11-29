import { RULE_AREAS, RULE_CATEGORIES, SEVERITIES, SOURCE_KINDS } from './types';
import type { RuleDefinition, RuleOptionDefinition } from './types';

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

export function validateRule(definition: RuleDefinition): void {
	if (!definition || typeof definition.id !== 'string' || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(definition.id) ||
		!validText(definition.title) || !validText(definition.description) ||
		(definition.references !== undefined && (!Array.isArray(definition.references) ||
			!Array.from(definition.references).every(validReference))) ||
		!oneOf(RULE_AREAS, definition.area) || !oneOf(RULE_CATEGORIES, definition.category) ||
		!oneOf(SEVERITIES, definition.defaultSeverity) || typeof definition.defaultEnabled !== 'boolean' ||
		!Array.isArray(definition.sourceKinds) || definition.sourceKinds.length === 0 ||
		!Array.from(definition.sourceKinds).every((kind) => oneOf(SOURCE_KINDS, kind)) ||
		new Set(definition.sourceKinds).size !== definition.sourceKinds.length ||
		(definition.prefetch !== undefined && (!Array.isArray(definition.prefetch) ||
			!Array.from(definition.prefetch).every(input => oneOf(['target', 'configuration'], input)) ||
			new Set(definition.prefetch).size !== definition.prefetch.length)) ||
		typeof definition.check !== 'function' ||
		(definition.showSuccessBadge !== undefined && typeof definition.showSuccessBadge !== 'boolean') ||
		(definition.supportsMetadataObjectType !== undefined && typeof definition.supportsMetadataObjectType !== 'function') ||
		(definition.supportsTarget !== undefined && typeof definition.supportsTarget !== 'function') ||
		(definition.fix !== undefined && typeof definition.fix !== 'function') ||
		(definition.options !== undefined && (!optionRecord(definition.options) ||
			Object.entries(definition.options).some(([name, value]) => !/^[a-z][a-zA-Z0-9]*$/.test(name) || !validOption(value))))) {
		throw new Error('Некорректное определение правила Code Style: ' + (definition?.id ?? 'без ID'));
	}
}
