import type { CommitTicket } from './issueStore';
import type { CodeStyleError } from '../contracts/targets';
import type { Issue, PropertyCoverage } from '../contracts/diagnostics';
import type { PairResult, PairStatus } from './types';
import { canonicalFileUri } from './identity';
import { persistedVersion } from './sourceVersion';
import { ensureOwnedUri } from '../sources/project/projectSource';

export interface CommitEntry extends PropertyCoverage {
	readonly ticket: CommitTicket;
	readonly status: PairStatus;
	readonly issues: readonly Issue[];
	readonly error?: CodeStyleError;
}
export interface CommitResult extends PairResult {
	readonly applied: boolean;
}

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

/** Owned by enumeration/Engine. Finish all dependency I/O before checking the module. */
export async function finalBslVersions(moduleUri: string, checked: readonly CommitEntry[],
	keyFor: (uri: string) => string): Promise<Map<string, string | null | undefined>> {
	// null confirms absence. Failed checks must never match a missing dependency.
	const versions = new Map<string, string | null | undefined>();
	if (!checked.length) { return versions; }
	const missing = new Set<string>();
	for (const { ticket } of checked) {
		for (const dependency of ticket.dependencies) {
			const uri = keyFor(dependency.uri);
			if (dependency.version === null) { missing.add(uri); }
			if (uri !== moduleUri) { versions.set(uri, undefined); }
		}
	}
	const verify = async (uri: string): Promise<void> => {
		if (missing.has(uri)) {
			try { versions.set(uri, await ensureOwnedUri(checked[0].ticket.project, uri)); }
			catch (error) { versions.set(uri, (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined); }
			return;
		}
		try { versions.set(uri, await persistedVersion(uri, false, true)); }
		catch { versions.set(uri, undefined); }
	};
	await Promise.all([...versions.keys()].map(verify));
	await verify(moduleUri);
	return versions;
}
