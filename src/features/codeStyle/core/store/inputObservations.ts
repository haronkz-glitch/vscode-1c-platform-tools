import { assertSavedCanonical } from '../sourceVersion';
import type { Freshness } from './freshness';
import type { CommitTicket } from './contracts';

type Observation = { target: number; file: number; saved?: boolean; version?: string | null; conflict?: boolean };

/** Valid only until the synchronous group has been applied. */
export class InputObservations {
	private readonly files = new Map<string, Observation>();

	constructor(private readonly freshness: Freshness, private readonly keyFor: (uri: string) => string) {}

	readonly observe = (uri: string): Observation => {
		let value = this.files.get(uri);
		if (!value) {
			value = { target: this.freshness.targetGenerationForKey(uri), file: this.freshness.fileGenerationForKey(uri) };
			this.files.set(uri, value);
		}
		return value;
	};

	saved(uri: string): boolean {
		const file = this.observe(this.keyFor(uri));
		if (file.saved === undefined) {
			try { assertSavedCanonical(this.keyFor(uri)); file.saved = true; }
			catch { file.saved = false; }
		}
		return file.saved;
	}

	private propose(ticket: CommitTicket, uri: string, version: string | null): void {
		const key = this.keyFor(uri);
		const file = this.observe(key);
		if (file.version === undefined) {
			file.version = version;
			file.conflict = this.freshness.conflicts(ticket.projectKey, key, version, ticket.sequence);
		} else if (file.version !== version) { file.conflict = true; }
	}

	add(ticket: CommitTicket): void {
		this.propose(ticket, ticket.target.uri, ticket.sourceVersion);
		for (const dep of ticket.dependencies) { this.propose(ticket, dep.uri, dep.version); }
	}

	confirm(ticket: CommitTicket, versions: Map<string, string | null>): boolean {
		const target = this.keyFor(ticket.target.uri);
		if (this.observe(target).conflict || ticket.dependencies.some(dep => this.observe(this.keyFor(dep.uri)).conflict)) { return false; }
		versions.set(target, ticket.sourceVersion);
		for (const dep of ticket.dependencies) { versions.set(this.keyFor(dep.uri), dep.version); }
		return true;
	}
}
