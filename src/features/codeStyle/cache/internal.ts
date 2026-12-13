interface Storage<K, V> {
	get(key: K): V | undefined;
	has(key: K): boolean;
	set(key: K, value: V): void;
	delete(key: K): boolean;
}

export function getOrCreate<K, V>(cache: Storage<K, V>, key: K, create: (key: K) => V,
	usable?: (value: V) => boolean): V {
	const cached = cache.get(key);
	if ((cached !== undefined || cache.has(key)) && (!usable || usable(cached as V))) { return cached as V; }
	const value = create(key);
	cache.set(key, value);
	return value;
}

export function deleteIfCurrent<K, V>(cache: Storage<K, V>, key: K, entry: V): void {
	if (cache.get(key) === entry) { cache.delete(key); }
}
