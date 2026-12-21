import type { KnownBatchResult, KnownReadItem, KnownReadValue, Resource } from '../core/requests/targetData';
import { checkCancellation } from '../core/sourceError';
import type { CancellationToken } from 'vscode';

export class KnownReads {
	private active = 0;
	private readonly waiting: (() => void)[] = [];

	async run(requests: readonly KnownReadItem[], token: CancellationToken,
		read: (item: KnownReadItem) => Promise<Resource<KnownReadValue>>): Promise<KnownBatchResult> {
		const settledOrder: number[] = [];
		const items: Resource<KnownReadValue>[] = [];
		const settled = await Promise.allSettled(requests.map(async (request, i) => {
			const limited = request.kind === 'readQueryTable' || request.kind === 'readQueryType';
			if (limited) {
				if (this.active < 4) { this.active++; }
				else { await new Promise<void>(resolve => this.waiting.push(resolve)); }
			}
			try {
				checkCancellation(token);
				items[i] = await read(request);
				settledOrder.push(i);
			} finally {
				if (limited) {
					const next = this.waiting.shift();
					if (next) { next(); } else { this.active--; }
				}
			}
		}));
		checkCancellation(token);
		for (const result of settled) { if (result.status === 'rejected') { throw result.reason; } }
		return { kind: 'knownBatchResult', items, settledOrder };
	}
}
