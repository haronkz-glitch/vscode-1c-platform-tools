import { isStaleSource } from '../core/sourceError';
import { deleteIfCurrent, getOrCreate } from './internal';

type Compute<K, V> = (key: K) => V;
type Lazy<K, V> = { getOrCompute(key: K, compute: Compute<K, V>): V };
type Bound<K, V> = { getOrCompute(key: K): V };
type Reset<K> = { delete(key: K): void; clear(): void };
type Strong<K, V> = Reset<K> & {
	peek(key: K): V | undefined;
	values(): IterableIterator<V>;
	entries(): IterableIterator<[K, V]>;
};

export function createCache<K, V>(): Lazy<K, V> & Strong<K, V>;
export function createCache<K, V>(compute: Compute<K, V>): Bound<K, V> & Strong<K, V>;
export function createCache<K, V>(compute?: Compute<K, V>) {
	const cache = new Map<K, V>();
	return {
		getOrCompute: (key: K, create?: Compute<K, V>) => getOrCreate(cache, key, compute ?? create!),
		peek: (key: K) => cache.get(key),
		values: () => cache.values(),
		entries: () => cache.entries(),
		delete: (key: K) => cache.delete(key),
		clear: () => cache.clear(),
	};
}

export function createWeakCache<K extends object, V>(): Lazy<K, V> & Reset<K>;
export function createWeakCache<K extends object, V>(compute: Compute<K, V>): Bound<K, V> & Reset<K>;
export function createWeakCache<K extends object, V>(compute?: Compute<K, V>) {
	let cache = new WeakMap<K, V>();
	return {
		getOrCompute: (key: K, create?: Compute<K, V>) => getOrCreate(cache, key, compute ?? create!),
		delete: (key: K) => cache.delete(key),
		clear() { cache = new WeakMap<K, V>(); },
	};
}

type SourceEntry = Promise<unknown> | { readonly result: Promise<unknown> };

function resultOf(entry: SourceEntry) {
	return 'result' in entry ? entry.result : entry;
}

export function createSourceCache<K extends string, V extends SourceEntry>(retryOn: (error: unknown) => boolean = error => !isStaleSource(error)) {
	const cache = new Map<K, V>();
	return {
		peek: (key: K) => cache.get(key),
		values: () => cache.values(),
		seedIfAbsent(key: K, create: () => V): void {
			getOrCreate(cache, key, create);
		},
		getOrCompute(key: K, compute: Compute<K, V>): V {
			return getOrCreate(cache, key, () => {
				const entry = compute(key);
				void resultOf(entry).catch(error => {
					if (retryOn(error)) { deleteIfCurrent(cache, key, entry); }
				});
				return entry;
			});
		},
	};
}
