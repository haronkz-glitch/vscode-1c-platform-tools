import { isDeepStrictEqual } from 'node:util';
import type { PairResult, ScanResult } from '../types';
import { copyScanPair } from './scanSummary';

const blockSize = 128;
type Header = Omit<ScanResult, 'pairs' | 'actualTargets'>;
type Profile = Pick<PairResult, 'ruleId' | 'sourceKey' | 'status'>;

/** Repeated rule/source/status and absent reasons do not cost one object per historic pair. */
class PairBlock {
	private readonly targets: string[] = [];
	private readonly counts: number[] = [];
	private readonly profiles: { fields: Profile; order: readonly string[] }[] = [];
	private readonly codes: Uint8Array;
	private extras?: Map<number, string>;

	constructor(rows: readonly PairResult[]) {
		this.codes = new Uint8Array(rows.length);
		const indices = new Map<string, number>();
		for (const [i, row] of rows.entries()) {
			const { targetKey, issues, ruleId, status, sourceKey, ...extra } = row;
			const profile = { ruleId, status, ...(sourceKey !== undefined && { sourceKey }) };
			const order = Object.keys(row);
			const key = JSON.stringify([profile, order]);
			let code = indices.get(key);
			if (code === undefined) { code = this.profiles.length; indices.set(key, code); this.profiles.push({ fields: profile, order }); }
			this.codes[i] = code; this.targets.push(targetKey); this.counts.push(issues);
			if (Object.keys(extra).length) { (this.extras ??= new Map()).set(i, JSON.stringify(extra)); }
		}
	}
	*rows(): IterableIterator<PairResult> {
		for (let i = 0; i < this.codes.length; i++) {
			const { fields, order } = this.profiles[this.codes[i]], extra = this.extras?.get(i);
			const values = { ...fields, targetKey: this.targets[i], issues: this.counts[i], ...(extra && JSON.parse(extra)) };
			yield Object.fromEntries(order.map(k => [k, values[k]])) as unknown as PairResult;
		}
	}
}
const blocksOf = new WeakMap<ScanResult, readonly PairBlock[]>();
const active = (scan: Header) => scan.status === 'queued' || scan.status === 'running';

/** No links to an earlier scan. Each header owns a bounded list of reusable independent column blocks. */
export class PackedScan {
	private constructor(private readonly header: Header, readonly targets: readonly string[], private readonly blocks: readonly PairBlock[]) {}

	static from(scan: ScanResult, previous?: PackedScan) {
		// Preserve their original key positions with placeholders, without triggering the lazy pairs getter.
		const values = Object.fromEntries(Object.keys(scan).map(k => [k,
			k === 'pairs' || k === 'actualTargets' ? null : scan[k as keyof ScanResult]]));
		const header = JSON.parse(JSON.stringify(values)) as Header;
		const targets = previous && isDeepStrictEqual(previous.targets, scan.actualTargets) ? previous.targets : scan.actualTargets.slice();
		const known = blocksOf.get(scan);
		const blocks: PairBlock[] = [];
		const append = (block: PairBlock) => {
			const old = previous?.blocks[blocks.length];
			blocks.push(old && (old === block || isDeepStrictEqual(old, block)) ? old : block);
		};
		if (known) { for (const block of known) { append(block); } }
		else {
			const pairs = scan.pairs;
			for (let i = 0; i < pairs.length; i += blockSize) { append(new PairBlock(pairs.slice(i, i + blockSize).map(copyScanPair))); }
		}
		return new PackedScan(header, targets, previous && previous.blocks.length === blocks.length &&
			blocks.every((b, i) => b === previous.blocks[i]) ? previous.blocks : blocks);
	}
	get projectKey() { return this.header.projectKey; }
	get active() { return active(this.header); }
	with(patch: Partial<Header>) { return new PackedScan({ ...this.header, ...patch }, this.targets, this.blocks); }
	view(): ScanResult {
		// Memo lives in the transient read, not in retained history. Header-only projections never unfold pairs.
		const blocks = this.blocks;
		let pairs: PairResult[] | undefined;
		const scan: ScanResult = { ...this.header, actualTargets: this.targets,
			get pairs() {
				if (!pairs) { pairs = []; for (const block of blocks) { for (const row of block.rows()) { pairs.push(row); } } }
				return pairs;
			} };
		blocksOf.set(scan, blocks);
		return scan;
	}
}

export class ScanHistory {
	private readonly entries = new Map<string, PackedScan>();
	record(scan: ScanResult): string[] {
		const keys = new Set([scan.projectKey]), replaced = this.entries.get(scan.runId);
		if (replaced) { keys.add(replaced.projectKey); }
		let previous: PackedScan | undefined;
		if (!active(scan)) {
			for (const item of this.entries.values()) {
				if (item.projectKey === scan.projectKey && !item.active) { previous = item; }
			}
		}
		this.entries.set(scan.runId, PackedScan.from(scan, previous));
		if (this.entries.size > 100) {
			for (const [id, item] of this.entries) {
				if (!item.active) { this.entries.delete(id); keys.add(item.projectKey); break; }
			}
		}
		return [...keys];
	}
	clear(key: string, stale = false) {
		for (const [id, scan] of this.entries) {
			if (scan.projectKey !== key) { continue; }
			if (stale) { this.entries.set(id, scan.with({ inventoryCurrent: false, complete: false, status: 'stale' })); }
			else { this.entries.delete(id); }
		}
	}
	get(runId: string) { return this.entries.get(runId)!.view(); }
	*values() { for (const scan of this.entries.values()) { yield scan.view(); } }
	dispose() { this.entries.clear(); }
}
