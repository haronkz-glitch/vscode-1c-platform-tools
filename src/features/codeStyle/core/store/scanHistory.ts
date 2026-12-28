import { isDeepStrictEqual } from 'node:util';
import type { ScanResult } from '../types';
import { copyScan } from './scanSummary';

/** Owned JSON snapshots; consecutive equal terminal runs share only their immutable payloads. */
export class ScanHistory {
	private readonly entries = new Map<string, ScanResult>();

	record(scan: ScanResult): string[] {
		const owned = copyScan(scan), keys = new Set([scan.projectKey]);
		const active = (s: ScanResult) => s.status === 'queued' || s.status === 'running';
		if (!active(owned)) {
			let previous: ScanResult | undefined;
			for (const item of this.entries.values()) {
				if (item.projectKey === scan.projectKey && !active(item)) { previous = item; }
			}
			if (previous) {
				this.entries.set(scan.runId, { ...owned,
					pairs: isDeepStrictEqual(previous.pairs, owned.pairs) ? previous.pairs : owned.pairs,
					actualTargets: isDeepStrictEqual(previous.actualTargets, owned.actualTargets) ? previous.actualTargets : owned.actualTargets });
			} else { this.entries.set(scan.runId, owned); }
		} else { this.entries.set(scan.runId, owned); }
		if (this.entries.size > 100) {
			for (const [id, item] of this.entries) {
				if (!active(item)) { this.entries.delete(id); keys.add(item.projectKey); break; }
			}
		}
		return [...keys];
	}
	clear(key: string, stale = false) {
		for (const [id, scan] of this.entries) {
			if (scan.projectKey !== key) { continue; }
			if (stale) { this.entries.set(id, { ...scan, inventoryCurrent: false, complete: false, status: 'stale' }); }
			else { this.entries.delete(id); }
		}
	}
	/** Internal snapshots are never published directly; projections own their output. */
	values() { return this.entries.values(); }
	dispose() { this.entries.clear(); }
}
