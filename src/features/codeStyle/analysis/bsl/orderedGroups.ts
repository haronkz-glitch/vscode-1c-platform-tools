/** Append in source order. A selection never needs to revisit unselected groups. */
export function appendGroup<K, T>(groups: Map<K, T[]>, key: K, item: T): void {
	const group = groups.get(key);
	if (group) { group.push(item); }
	else { groups.set(key, [item]); }
}

export function mergeGroups<K, T>(groups: ReadonlyMap<K, readonly T[]>, keys: readonly K[],
	compare: (a: T, b: T) => number, check: () => void): readonly T[] {
	const selected: (readonly T[])[] = [];
	for (const key of keys) {
		check();
		const group = groups.get(key);
		if (group?.length) { selected.push(group); }
	}
	function merge(from: number, end: number): readonly T[] {
		if (end - from === 1) { return selected[from]; }
		const middle = (from + end) >>> 1;
		const left = merge(from, middle), right = merge(middle, end);
		const result: T[] = [];
		let a = 0, b = 0;
		while (a < left.length || b < right.length) {
			check();
			result.push(b === right.length || a < left.length && compare(left[a], right[b]) < 0 ? left[a++] : right[b++]);
		}
		return result;
	}
	return selected.length ? merge(0, selected.length) : [];
}
