interface Cache<K, V> {
	get(key: K): V | undefined;
	has(key: K): boolean;
	set(key: K, value: V): void;
}

export function getOrCreate<K, V>(cache: Cache<K, V>, key: NoInfer<K>, create: NoInfer<(key: K) => V>): V {
	const cached = cache.get(key);
	if (cached !== undefined || cache.has(key)) { return cached as V; }
	const value = create(key);
	cache.set(key, value);
	return value;
}

export function createWeakCache<K extends object, V>(create: (key: K) => V) {
	let cache = new WeakMap<K, V>();
	return {
		getOrCreate: (key: K) => getOrCreate(cache, key, create),
		delete: (key: K) => cache.delete(key),
		clear() { cache = new WeakMap<K, V>(); },
	};
}
