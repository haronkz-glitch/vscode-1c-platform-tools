import type { BigIntStats } from 'node:fs';

/** A comparable revision for both md-sparrow inventories and individual source reads. */
export function fileStatVersion(stat: BigIntStats): string {
	return JSON.stringify([stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String));
}
