import { SOURCE_KINDS, type SourceKind } from '../contracts/targets';

/** FIFO within a kind; an empty kind never holds up another. */
export class KindQueues<K, T> {
	private readonly queues = new Map(SOURCE_KINDS.map(kind => [kind, new Map<K, T>()]));
	private cursor = 0;

	add(kind: SourceKind, id: K, item: T) { this.queues.get(kind)!.set(id, item); }
	remove(id: K) {
		for (const queue of this.queues.values()) { if (queue.delete(id)) { return true; } }
		return false;
	}
	removeWhere(test: (value: T) => boolean) {
		for (const queue of this.queues.values()) {
			for (const [id, item] of queue) { if (test(item)) { queue.delete(id); } }
		}
	}
	hasWork() { return [...this.queues.values()].some(queue => queue.size); }
	take(allowed: (value: T) => boolean, skip?: (value: T) => boolean) {
		for (let i = 0; i < SOURCE_KINDS.length; i++) {
			const index = (this.cursor + i) % SOURCE_KINDS.length;
			const queue = this.queues.get(SOURCE_KINDS[index])!;
			const first = queue.entries().next();
			if (first.done) { continue; }
			const [id, item] = first.value;
			if (skip?.(item)) { queue.delete(id); i--; continue; }
			if (!allowed(item)) { return; }
			queue.delete(id);
			this.cursor = (index + 1) % SOURCE_KINDS.length;
			return item;
		}
	}
}

export function canAdmit(limit: number, active: ReadonlyMap<unknown, { limit: number }>): boolean {
	if (active.size >= limit) { return false; }
	for (const item of active.values()) { if (active.size >= item.limit) { return false; } }
	return true;
}
