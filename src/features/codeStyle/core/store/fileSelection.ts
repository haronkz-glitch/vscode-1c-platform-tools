import { isObjectDescription } from '../../sources/project/metadataFilePaths';
import { sameOrUnder } from '../../../../shared/projectLayout';
import type { ProjectRef, TargetDescriptor } from '../../contracts/targets';
import { ChangedTargets } from '../checkScope';
import { filePath } from '../../sources/project/sourcePaths';
import { canonicalFileUri } from '../identity';

export type Selector = { kind: 'directory'; file: string } | { kind: 'metadata'; file: string; project: ProjectRef };
export type Selection = { uris: Set<string>; projects: Set<string>; indexed: boolean; directoryInputs?: Map<string, { scopes: Set<string>; indexed: boolean }> };
export function selection(): Selection { return { uris: new Set(), projects: new Set(), indexed: false }; }
export function mergeSelection(into: Selection, from: Selection) {
	for (const uri of from.uris) { into.uris.add(uri); }
	for (const project of from.projects) { into.projects.add(project); }
	into.indexed ||= from.indexed;
	if (from.directoryInputs) {
		for (const [uri, entry] of from.directoryInputs) {
			const input = directoryInput(into, uri);
			for (const project of entry.scopes) { input.scopes.add(project); }
			input.indexed ||= entry.indexed;
		}
	}
	return into;
}

function directoryInput(found: Selection, uri: string) {
	const inputs = found.directoryInputs ??= new Map();
	let entry = inputs.get(uri);
	if (!entry) { inputs.set(uri, entry = { scopes: new Set<string>(), indexed: false }); }
	return entry;
}

/** A child recreated while a directory selection was pending is not part of that deletion. */
export function omitRecreated(found: Selection, survives: (uri: string) => boolean): Selection {
	const remaining = selection();
	for (const uri of found.uris) {
		if (survives(uri)) { continue; }
		remaining.uris.add(uri);
		const input = found.directoryInputs?.get(uri);
		if (!input) { continue; }
		for (const project of input.scopes) { remaining.projects.add(project); }
		remaining.indexed ||= input.indexed;
	}
	return remaining;
}

/** Bounded collector shared by the initial snapshots and transient first readers, not a history of paths. */
export class FileSelector {
	readonly found = selection();
	private readonly changed?: ChangedTargets;
	constructor(readonly query: Selector) {
		if (query.kind === 'metadata') { this.changed = new ChangedTargets(query.project, [{ path: query.file, exists: true }]); }
	}
	matches(uri: string, target?: TargetDescriptor): boolean {
		const file = filePath(uri);
		if (!file) { return false; }
		const { query, changed } = this;
		if (query.kind === 'directory') { return sameOrUnder(file, query.file); }
		if (target) { return target.projectKey === query.project.key && target.sourceKind === 'metadata' && changed!.allows(target); }
		// Only consider actual inputs, never a related presentation location. An owner must contain the
		// changed child in its metadata object directory, not simply have an XML extension.
		const source = changed!.sourceForFile(file);
		return !!source && isObjectDescription(source, file) && changed!.allowsFile(source, 'metadata', file);
	}
	add(uri: string, project?: string, indexed = false) {
		uri = canonicalFileUri(uri);
		this.found.uris.add(uri);
		this.found.indexed ||= indexed;
		if (this.query.kind === 'directory') {
			const input = directoryInput(this.found, uri);
			input.indexed ||= indexed;
			if (project) { input.scopes.add(project); }
		}
		if (project) { this.found.projects.add(project); }
	}
	input(uri: string, project: string) { if (this.matches(uri)) { this.add(uri, project); } }
	target(target: TargetDescriptor) { if (this.matches(target.uri, target)) { this.add(target.uri, target.projectKey); } }
}
