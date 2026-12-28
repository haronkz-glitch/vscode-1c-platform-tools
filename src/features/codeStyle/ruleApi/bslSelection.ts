import { objectMap } from '../analysis/forms/selection';

const bad = (): never => { throw new TypeError('Недопустимый отбор сведений анализа.'); };

export function object(value: unknown, keys: readonly string[], nonempty = false): Record<string, unknown> {
	if (!objectMap(value)) { return bad(); }
	const own = Reflect.ownKeys(value);
	if (nonempty && !own.length) { return bad(); }
	const result: Record<string, unknown> = Object.create(null);
	for (const key of own) {
		if (typeof key !== 'string' || !keys.includes(key)) { return bad(); }
		const field = value[key];
		if (field === undefined) { return bad(); }
		result[key] = field;
	}
	return result;
}

export function names(value: unknown, options?: readonly string[]): string[] {
	if (!Array.isArray(value)) { return bad(); }
	const result = new Map<string, string>();
	for (let i = 0; i < value.length; i++) {
		const s = value[i];
		if (!Object.hasOwn(value, i) || typeof s !== 'string' || !s.trim() || (options && !options.includes(s))) { return bad(); }
		if (!result.has(s.toLowerCase())) { result.set(s.toLowerCase(), s); }
	}
	return [...result.values()];
}

export function noExtraArgs(extra: readonly unknown[]): void {
	if (extra.length) { bad(); }
}
