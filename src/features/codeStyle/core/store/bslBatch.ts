import type { CommitEntry } from './contracts';
import { canonicalFileUri } from '../identity';

export function bslBatchUriResolver(): (uri: string) => string {
	const keys = new Map<string, string>();
	return (uri) => {
		let key = keys.get(uri);
		if (key === undefined) { key = canonicalFileUri(uri); keys.set(uri, key); }
		return key;
	};
}

export function validateBslBatch(entries: readonly CommitEntry[], keyFor: (uri: string) => string): string {
	const first = entries[0].ticket;
	const moduleUri = keyFor(first.target.uri);
	const rules = new Set<string>();
	for (const { ticket } of entries) {
		if (ticket.target.sourceKind !== 'bsl' || ticket.project.key !== first.projectKey ||
			ticket.projectKey !== first.projectKey || ticket.target.projectKey !== first.projectKey ||
			ticket.target.targetKey !== first.target.targetKey || keyFor(ticket.target.uri) !== moduleUri ||
			ticket.runId !== first.runId || ticket.sequence !== first.sequence || rules.has(ticket.ruleId)) {
			throw new Error('Ожидались результаты разных правил одного запуска для одного BSL-модуля.');
		}
		rules.add(ticket.ruleId);
	}
	return moduleUri;
}

export function requiresBslVersion(entry: CommitEntry): boolean {
	return entry.status === 'completed' || (entry.status === 'skipped' && Boolean(entry.ticket.sourceVersion));
}
