import type { JsonObject, JsonValue } from './types';

/** JSON.stringify alone silently drops invalid fields. */
export function isJson(value: unknown, ancestors = new Set<object>(), depth = 0): value is JsonValue {
	if (value === null || typeof value === 'string' || typeof value === 'boolean') { return true; }
	if (typeof value === 'number') { return Number.isFinite(value); }
	if (typeof value !== 'object' || depth > 100 || ancestors.has(value)) { return false; }
	const prototype = Object.getPrototypeOf(value);
	if (Array.isArray(value) ? prototype !== Array.prototype
		: prototype !== Object.prototype && prototype !== null) { return false; }
	ancestors.add(value);
	try {
		const keys = Reflect.ownKeys(value);
		if (keys.some((key) => typeof key !== 'string')) { return false; }
		if (Array.isArray(value) && (value.length > 100000 || keys.length !== value.length + 1 ||
			keys.some((key) => key !== 'length' &&
				(typeof key !== 'string' || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length)))) {
			return false;
		}
		for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
			if ((!descriptor.enumerable && !(Array.isArray(value) && key === 'length')) ||
				!('value' in descriptor) || !isJson(descriptor.value, ancestors, depth + 1)) { return false; }
		}
		return true;
	} finally { ancestors.delete(value); }
}

export function isJsonObject(value: unknown): value is JsonObject {
	return typeof value === 'object' && value !== null && !Array.isArray(value) && isJson(value);
}

export function copyJson<T extends JsonValue>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

export function objectFields(input: JsonValue, name: string, keys: readonly string[]): JsonObject {
	if (!isJsonObject(input)) { throw new Error(`${name}: ожидается JSON-объект.`); }
	for (const key of Object.keys(input)) {
		if (!keys.includes(key)) { throw new Error(`${name}: неизвестное поле ${key}.`); }
	}
	return input;
}
