import { persistedVersion } from '../sourceVersion';
import type { InventoryChange } from '../../contracts/inputs';
import type { Basis } from './contracts';

type Version = string | null;
type Counts = Map<Version, number>;
interface Expectations {
	revision:number;
	readonly all: Counts;
	readonly groups: Map<Version, Set<string>>;
	readonly skips: Map<Version, Set<string>>;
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

function observationKeys(basis?: Basis): Set<string> {
	const keys = new Set<string>();
	if (!basis) { return keys; }
	for (const dep of basis.ticket.dependencies) {
		if (!dep.inventory) { continue; }
		const root = basis.uris.keys.get(dep.uri);
		const add = (key: string) => keys.add(JSON.stringify([basis.ticket.projectKey, root, key]));
		add('inventory');
		if (!dep.usages?.length) { add('*'); }
		for (const usage of dep.usages ?? []) {
			switch (usage.reason) {
				case 'all': add('*'); break;
				case 'kind': case 'content': add(usage.reason + ':' + usage.kind); break;
				case 'lookup':
					if (usage.name) { add('name:' + usage.name); }
					if (usage.key) { add('key:' + usage.key); }
					break;
			}
		}
	}
	return keys;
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
	private serial=0;
	private readonly versions = new Map<string, Map<string, Expectations>>();
	private readonly observations = new Map<string, Set<string>>();
	private readonly skippedObservations = new Map<string, Set<string>>();
	private readonly known = new Map<string, Observation>();

	changed?: (uri: string) => void;

	update(id: string, skip: boolean, before?: Basis, after?: Basis): void {
		if (before && after && before.uris === after.uris &&
			before.ticket.dependencies === after.ticket.dependencies &&
			before.ticket.projectKey === after.ticket.projectKey &&
			before.ticket.sourceVersion === after.ticket.sourceVersion &&
			before.stale === after.stale && before.observed === after.observed &&
			before.confirmed === after.confirmed && before.superseded === after.superseded) {
			return;
		}

		const reverse = skip ? this.skippedByUri : this.byUri;
		for (const uri of before?.uris.indexed ?? []) {
			if (!after?.uris.indexed.has(uri)) {
				link(reverse, uri, id, false);
				if (!reverse.has(uri)) { this.changed?.(uri); }
			}
		}
		for (const uri of after?.uris.indexed ?? []) {
			if (!before?.uris.indexed.has(uri)) {
				if (!reverse.has(uri)) { this.changed?.(uri); }
				link(reverse, uri, id, true);
			}
		}
		const observations = skip ? this.skippedObservations : this.observations;
		if (before?.ticket.dependencies !== after?.ticket.dependencies) {
			const old = observationKeys(before), next = observationKeys(after);
			for (const key of old) { if (!next.has(key)) { link(observations, key, id, false); } }
			for (const key of next) { if (!old.has(key)) { link(observations, key, id, true); } }
		}
		const project = (after ?? before)!.ticket.projectKey;
		const oldRefs = references(before), newRefs = references(after);
		for (const uri of new Set([...oldRefs.keys(), ...newRefs.keys()])) {
			const old = oldRefs.get(uri), next = newRefs.get(uri);
			const was = before?.observed && !before.superseded?.has(uri) ? old?.[0] : undefined;
			const now = after?.observed && !after.superseded?.has(uri) ? next?.[0] : undefined;
			const confirmed = Number(!!after?.confirmed && now !== undefined && now !== '') -
				Number(!!before?.confirmed && was !== undefined && was !== '');
			if (was !== now || confirmed) {
				const previous = this.changed && this.knownSourceVersion(uri);
				let observation = this.known.get(uri);
				if (!observation) { this.known.set(uri, observation = { counts: new Map(), current: 0 }); }
				if (was !== now) {
					if (was !== undefined && was !== '') { count(observation.counts, was, -1); }
					if (now !== undefined && now !== '') { count(observation.counts, now, 1); }
				}
				observation.current += confirmed;
				if (!observation.counts.size) { this.known.delete(uri); }
				if (this.changed && previous !== this.knownSourceVersion(uri)) { this.changed(uri); }
			}

			const prior = before?.stale ? undefined : old;
			const live = after?.stale ? undefined : next;
			if (prior === live || (prior && prior.length === live?.length && prior.every((v, i) => v === live[i]))) { continue; }
			let files = this.versions.get(project);
			if (!files) { this.versions.set(project, files = new Map()); }
			let file = files.get(uri);
			if (!file) { files.set(uri, file = { revision:0, all: new Map(), groups: new Map(), skips: new Map() }); }
			file.revision=++this.serial;
			if (prior?.[0] !== live?.[0]) {
				const groups = skip ? file.skips : file.groups;
				if (prior && prior[0] !== '') { link(groups, prior[0], id, false); }
				if (live && live[0] !== '') { link(groups, live[0], id, true); }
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

	hasInventory(change: InventoryChange): boolean {
		const key = JSON.stringify([change.projectKey, change.root, 'inventory']);
		return this.observations.has(key) || this.skippedObservations.has(key);
	}

	observed(change: InventoryChange, skip: boolean, includeContent = true): Set<string> {
		const { projectKey, root, name, kind, key } = change;
		const index = skip ? this.skippedObservations : this.observations;
		const result = new Set<string>();
		const keys = change.contentOnly ? [] : ['*', 'kind:' + kind, 'name:' + name, 'key:' + key];
		if (includeContent) { keys.push('content:' + kind); }
		for (const group of keys) {
			for (const id of index.get(JSON.stringify([projectKey, root, group])) ?? []) { result.add(id); }
		}
		return result;
	}

	*mismatches(key: string, uri: string, actual: Version | undefined, skip = false): Iterable<string> {
		const file = this.versions.get(key)?.get(uri);
		const groups = skip ? file?.skips : file?.groups;
		if (!groups || (groups.size === 1 && actual !== undefined && groups.has(actual))) { return; }
		for (const [version, ids] of groups) {
			if (actual !== version) { yield* ids; }
		}
	}

	async changedVersionUris(key:string,current:()=>boolean,read:<T>(fn:()=>T)=>T=fn=>fn()): Promise<string[]> {
		// A save may remove and reinsert the URI while a stat of this or another file is pending.
		const files=read(()=>Array.from(this.versions.get(key)??[],([uri,file])=>({
			uri,revision:file.revision,expected:file.all.size===1?file.all.keys().next().value:undefined,
		})));
		const changed: typeof files = [];
		for (const input of files) {
			if (!current()) { return []; }
			const { uri, expected } = input;
			try { if (expected !== undefined && expected === await persistedVersion(uri, true, true)) { continue; } }
			catch { /* Unreadable inputs are treated as changed. */ }
			changed.push(input);
		}
		if (!current()) { return []; }
		return read(()=>changed.filter(({uri,revision})=>this.versions.get(key)?.get(uri)?.revision===revision).map(input=>input.uri));
	}

	clear(): void {
		this.byUri.clear();
		this.skippedByUri.clear();
		this.versions.clear();
		this.known.clear();
		this.observations.clear(); this.skippedObservations.clear();
	}
}
