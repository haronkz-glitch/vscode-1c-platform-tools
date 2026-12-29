import type { CommitResult } from './store/contracts';
import type { PairResult } from './types';

export type BslSaves = Map<string, (accepted?: readonly PairResult[]) => void>;

/** Only the Store fence guarantees contiguous rows per target, even after currentScan filters them. */
export function finishBslSaves(saves: BslSaves, pairs: readonly PairResult[]): void {
	if (saves.size <= 1) {
		for (const [targetKey, fallback] of saves) { fallback(pairs.filter(pair => pair.targetKey === targetKey)); }
		return;
	}
	const ranges = new Map<string, { start: number; end: number }>();
	for (let start = 0; start < pairs.length;) {
		const { targetKey } = pairs[start];
		let end = start + 1;
		while (end < pairs.length && pairs[end].targetKey === targetKey) { end++; }
		if (saves.has(targetKey)) { ranges.set(targetKey, { start, end }); }
		start = end;
	}
	for (const [targetKey, fallback] of saves) {
		const range = ranges.get(targetKey);
		fallback(range ? pairs.slice(range.start, range.end) : []);
	}
}

export function unconfirmedBslRules(ids: readonly string[], accepted?: readonly PairResult[], local?: readonly CommitResult[]): string[] {
	const results = accepted ?? local ?? [];
	const confirmed = (result: PairResult | CommitResult) =>
		(accepted !== undefined || 'applied' in result && result.applied) &&
		(result.status === 'completed' || result.status === 'skipped');
	if (ids.length <= 1) {
		return ids.filter(id => !results.some(result => result.ruleId === id && confirmed(result)));
	}
	const confirmedIds = new Set<string>();
	for (const result of results) {
		if (confirmed(result)) { confirmedIds.add(result.ruleId); }
	}
	return ids.filter(id => !confirmedIds.has(id));
}
