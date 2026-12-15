import { persistedVersion } from '../sourceVersion';
import type { Basis } from './contracts';

type Version = string | null;
type Counts = Map<Version, number>;
interface Expectations {
	readonly all: Counts;
	readonly groups: Map<Version, Set<string>>;
}
interface Observation {
	readonly counts: Counts;
	current: number;
}

function count(counts: Counts, version: Version, delta: number): void {
	const next = (counts.get(version) ?? 0) + delta;
	if (next) { counts.set(version, next); }
	else { counts.delete(version); }
}

export function link<K>(map: Map<K, Set<string>>, key: K, id: string, add: boolean): void {
	let ids = map.get(key);
	if (add) {
		if (!ids) { map.set(key, ids = new Set()); }
		ids.add(id);
	} else if (ids?.delete(id) && !ids.size) { map.delete(key); }
}

function references(basis?: Basis): Map<string, Version[]> {
	const refs = new Map<string, Version[]>();
	if (!basis) { return refs; }
	const { ticket, uris } = basis;
	refs.set(uris.target, [ticket.sourceVersion]);
	for (const dep of ticket.dependencies) {
		const uri = uris.keys.get(dep.uri)!;
		const values = refs.get(uri);
		if (values) { values.push(dep.version); }
		else { refs.set(uri, [dep.version]); }
	}
	return refs;
}

/** A watcher needs consensus across the window, Git needs all live versions, BSL the first per pair. */
export class InputIndex {
	readonly byUri = new Map<string, Set<string>>();
	readonly skippedByUri = new Map<string, Set<string>>();
	private readonly versions = new Map<string, Map<string, Expectations>>();
	private readonly known = new Map<string, Observation>();

	update(id: string, skip: boolean, before?: Basis, after?: Basis): void {
		const reverse = skip ? this.skippedByUri : this.byUri;
		for (const uri of before?.uris.indexed ?? []) {
			if (!after?.uris.indexed.has(uri)) { link(reverse, uri, id, false); }
		}
		for (const uri of after?.uris.indexed ?? []) {
			if (!before?.uris.indexed.has(uri)) { link(reverse, uri, id, true); }
		}
		const project = (after ?? before)!.ticket.projectKey;
		const oldRefs = references(before), newRefs = references(after);
		for (const uri of new Set([...oldRefs.keys(), ...newRefs.keys()])) {
			const old = oldRefs.get(uri), next = newRefs.get(uri);
			const was = before?.observed ? old?.[0] : undefined;
			const now = after?.observed ? next?.[0] : undefined;
			const confirmed = Number(!!after?.confirmed && now !== undefined && now !== '') -
				Number(!!before?.confirmed && was !== undefined && was !== '');
			if (was !== now || confirmed) {
				let observation = this.known.get(uri);
				if (!observation) { this.known.set(uri, observation = { counts: new Map(), current: 0 }); }
				if (was !== now) {
					if (was !== undefined && was !== '') { count(observation.counts, was, -1); }
					if (now !== undefined && now !== '') { count(observation.counts, now, 1); }
				}
				observation.current += confirmed;
				if (!observation.counts.size) { this.known.delete(uri); }
			}

			const prior = before?.stale ? undefined : old;
			const live = after?.stale ? undefined : next;
			if (prior === live || (prior && prior.length === live?.length && prior.every((v, i) => v === live[i]))) { continue; }
			let files = this.versions.get(project);
			if (!files) { this.versions.set(project, files = new Map()); }
			let file = files.get(uri);
			if (!file) { files.set(uri, file = { all: new Map(), groups: new Map() }); }
			if (!skip && prior?.[0] !== live?.[0]) {
				if (prior && prior[0] !== '') { link(file.groups, prior[0], id, false); }
				if (live && live[0] !== '') { link(file.groups, live[0], id, true); }
			}
			for (const version of prior ?? []) { if (version !== '') { count(file.all, version, -1); } }
			for (const version of live ?? []) { if (version !== '') { count(file.all, version, 1); } }
			if (!file.all.size) { files.delete(uri); }
			if (!files.size) { this.versions.delete(project); }
		}
	}

	knownSourceVersion(uri: string): string | undefined {
		const observation = this.known.get(uri);
		return observation?.current && observation.counts.size === 1 ? observation.counts.keys().next().value ?? undefined : undefined;
	}

	*mismatches(key: string, uri: string, actual: Version | undefined): Iterable<string> {
		const file = this.versions.get(key)?.get(uri);
		if (!file || (file.groups.size === 1 && actual !== undefined && file.groups.has(actual))) { return; }
		for (const [version, ids] of file.groups) {
			if (actual !== version) { yield* ids; }
		}
	}

	async changedVersionUris(key: string, current: () => boolean): Promise<string[]> {
		// A save may remove and reinsert the URI while a stat of this or another file is pending.
		const files = Array.from(this.versions.get(key) ?? [], ([uri, file]) => ({
			uri, file, expected: file.all.size === 1 ? file.all.keys().next().value : undefined,
		}));
		const changed: typeof files = [];
		for (const input of files) {
			if (!current()) { return []; }
			const { uri, expected } = input;
			try { if (expected !== undefined && expected === await persistedVersion(uri, true, true)) { continue; } }
			catch { /* Unreadable inputs are treated as changed. */ }
			changed.push(input);
		}
		if (!current()) { return []; }
		const live = this.versions.get(key);
		return changed.filter(({ uri, file, expected }) => live?.get(uri) === file &&
			(file.all.size > 1 || (expected !== undefined && file.all.has(expected)))).map(input => input.uri);
	}

	clear(): void {
		this.byUri.clear();
		this.skippedByUri.clear();
		this.versions.clear();
		this.known.clear();
	}
}
