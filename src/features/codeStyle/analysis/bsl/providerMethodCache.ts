import { createHash } from 'node:crypto';
import { createCache } from '../../cache/cache';
import type { DependencySnapshot } from '../../contracts/targets';
import type { ProviderIdentity } from './callRouting';
import type { CommonMethodIndex } from './callFacts';

const limit = 32;
/** A compact FIFO owned by one Compute instance. Failed and incomplete builds remain uncached. */
export function createProviderMethodCache() {
	const ready = createCache<string, CommonMethodIndex>();
	let count = 0;
	return (project: string, identity: ProviderIdentity | undefined, uri: string, snapshot: DependencySnapshot,
		check: () => void, build: () => CommonMethodIndex | undefined, digests: WeakMap<DependencySnapshot, string>) => {
		check();
		let digest = digests.get(snapshot);
		if (digest === undefined) {
			digest = createHash('sha256').update(snapshot.text).digest('hex');
			digests.set(snapshot, digest);
		}
		const key = JSON.stringify([project,identity?.sourceKey,identity?.targetKey,identity?.view,uri,snapshot.version,digest]);
		const cached = ready.peek(key);
		if (cached) { return cached; }
		const index = build();
		check();
		if (index?.complete) {
			ready.getOrCompute(key, () => index);
			if (++count > limit) {
				ready.delete(ready.entries().next().value![0]);
				count--;
			}
		}
		return index;
	};
}
