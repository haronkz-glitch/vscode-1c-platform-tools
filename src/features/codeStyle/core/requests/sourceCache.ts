import { getOrCreate } from '../cache';
import { isStaleSource } from '../sourceError';

type SourceEntry = Promise<unknown> | { readonly result: Promise<unknown> };

function resultOf(entry: SourceEntry) {
	return 'result' in entry ? entry.result : entry;
}

export function getOrCreateSource<V extends SourceEntry>(cache: Map<string, V>, key: string, create: NoInfer<() => V>): V {
	return getOrCreate(cache, key, () => {
		const entry = create();
		void resultOf(entry).catch(error => {
			if (!isStaleSource(error) && cache.get(key) === entry) { cache.delete(key); }
		});
		return entry;
	});
}
