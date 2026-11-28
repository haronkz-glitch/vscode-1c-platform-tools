/** Freeze nested, plain snapshot data shared by checks. */
export function freezeSnapshot<T>(value: T): T {
	if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
		for (const item of Object.values(value)) { freezeSnapshot(item); }
		Object.freeze(value);
	}
	return value;
}
