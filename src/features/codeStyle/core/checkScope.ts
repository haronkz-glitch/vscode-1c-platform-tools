import { formAt } from '../sources/forms/formPaths';
import { isMetadataFile, roleRightsOwner, storageIndexOwner } from '../sources/project/metadataFilePaths';
import * as path from 'node:path';
import { filePath, fileUri, repositoryOwner, sameOrUnderPathKey } from '../sources/project/sourcePaths';
import { sourceInputs } from '../sources/freshness/inputs';
import { keyOfPath } from './identity';
import type { CheckMode, ProjectGitSnapshot, RepositoryGitState } from './types';
import type { CodeStyleError, ProjectRef, SourceKind, SourceRef, TargetDescriptor } from '../contracts/targets';

export interface CheckScope {
	readonly mode?: CheckMode;
	readonly revision: number;
	readonly branchKey?: string;
	readonly changed?: ChangedTargets;
	readonly error?: CodeStyleError;
	readonly git?: ProjectGitSnapshot;
	readonly gitPending?: boolean;
}

export const gitBranch = (repo: RepositoryGitState) => [repo.repositoryKey, repo.state, repo.branch, repo.branch === '(detached)' ? repo.head : undefined];

type GitAdmission = { roots: readonly { key: string }[]; available: ReadonlySet<string>; blocked: readonly string[] };

export function gitAdmission(facts: GitAdmission) {
	const { roots, available, blocked } = facts;
	return {
		facts, key: JSON.stringify([roots.map(repo => [repo.key, available.has(repo.key)]), blocked]),
		allows: (file: string) => !blocked.some(root => sameOrUnderPathKey(file, root)) &&
			available.has(repositoryOwner(roots, file)?.key ?? ''),
	};
}

interface SourceChanges {
	source: SourceRef;
	bsl: Map<string, string>;
	forms: Map<string, string>;
	formChanges: Map<string, { path: string; exists: boolean }>;
	metadata: Map<string, boolean>;
	directories: Set<string>;
}

/** Build exact and ancestor indexes once. The same selection guards inventory, tickets and retained pairs. */
export class ChangedTargets {
	readonly pathCount: number;
	private readonly sources = new Map<string, SourceChanges>();

	constructor(private readonly project: ProjectRef, changes: Iterable<{ path: string; exists: boolean }>,
		private readonly admission?: { readonly facts?: GitAdmission; readonly key: string; readonly sourceKeys?: ReadonlyMap<string, string>; allows(fileKey: string): boolean },
		private readonly paths = sourceInputs(project).paths) {
		let count = 0;
		const seen = new Set<string>();
		for (const { path: file, exists } of changes) {
			const key = keyOfPath(file);
			if (seen.has(key) || !sameOrUnderPathKey(key, project.key) || paths.isExcludedRoot(key) || !this.available(key)) { continue; }
			seen.add(key);
			count++;
			const bsl = /\.bsl$/i.test(file);
			const source = paths.sourceForPathKey(key);
			if (!source || paths.excludedDirectory(file)) { continue; }
			const form = formAt(source, file);
			if (!form && (bsl ? !exists : !isMetadataFile(file))) { continue; }
			if (/\.rights$/i.test(file) && !roleRightsOwner(source, file) ||
				/\.aindex$/i.test(file) && !storageIndexOwner(source, file)) { continue; }
			let group = this.sources.get(source.key);
			if (!group) {
				group = { source, bsl: new Map(), forms: new Map(), formChanges: new Map(), metadata: new Map(), directories: new Set() };
				this.sources.set(source.key, group);
			}
			if (form) {
				group.formChanges.set(key, { path: file, exists });
				const content = keyOfPath(form.content);
				if (form.role === 'content' && !exists) { group.forms.delete(content); }
				else if (group.formChanges.get(content)?.exists !== false) { group.forms.set(content, form.content); }
			}
			if (bsl) { if (exists) { group.bsl.set(key, file); } continue; }
			if (!isMetadataFile(file)) { continue; }
			group.metadata.set(key, exists);
			const root = keyOfPath(source.root);
			for (let dir = path.dirname(key); !group.directories.has(dir); dir = path.dirname(dir)) {
				group.directories.add(dir);
				if (dir === root) { break; }
			}
		}
		this.pathCount = count;
	}

	exportFacts() {
		const changes = [...this.sources.values()].flatMap(group => [
			...group.formChanges.values(),
			...[...group.bsl.values()].filter(file => !group.formChanges.has(keyOfPath(file))).map(path => ({ path, exists: true })),
			...[...group.metadata].filter(([path]) => !group.formChanges.has(path)).map(([path, exists]) => ({ path, exists })),
		]);
		return { project: this.project, changes, admission: this.admission?.facts, sourceKeys: this.admission?.sourceKeys };
	}

	static fromFacts({ project, changes, admission, sourceKeys }: ReturnType<ChangedTargets['exportFacts']>) {
		return new ChangedTargets(project, changes, admission && { ...gitAdmission(admission), sourceKeys });
	}

	sourceForFile(file: string): SourceRef | undefined {
		return this.paths.excludedDirectory(path.dirname(file)) ? undefined : this.paths.sourceForFile(file);
	}

	private available(fileKey: string): boolean { return this.admission?.allows(fileKey) ?? true; }

	hasCandidates(enabled: (key: string) => boolean): boolean {
		return [...this.sources.keys()].some(enabled);
	}

	hasSource(key: string, kind: SourceKind): boolean {
		const group = this.sources.get(key);
		return Boolean(kind === 'bsl' ? group?.bsl.size : kind === 'form' ? group?.forms.size : kind === 'metadata' && group?.metadata.size);
	}

	metadataChanges() {
		const paths = [...this.sources.values()].flatMap(group => [...group.metadata].map(([path, exists]) => ({ path, exists })));
		return { paths, admission: this.admission?.facts };
	}

	formFiles(sourceKeys: readonly string[]): string[] {
		return sourceKeys.flatMap(key => [...(this.sources.get(key)?.forms.values() ?? [])].map(fileUri));
	}

	bslFiles(sourceKeys: readonly string[]): string[] {
		const uris: string[] = [];
		for (const key of sourceKeys) {
			for (const file of this.sources.get(key)?.bsl.values() ?? []) { uris.push(fileUri(file)); }
		}
		return uris;
	}

	allows(target: TargetDescriptor): boolean {
		const group = this.sources.get(target.sourceKey);
		const file = group && filePath(target.uri);
		return Boolean(group && file && this.allowsFile(group.source, target.sourceKind, file, target.isSourceRoot));
	}

	allowsFile(source: SourceRef, kind: SourceKind, file: string, isRoot?: boolean): boolean {
		const group = this.sources.get(source.key);
		if (!group) { return false; }
		const key = keyOfPath(file);
		if (!this.available(key) || this.paths.excludedDirectory(path.dirname(file)) || this.paths.sourceForPathKey(key)?.key !== source.key) { return false; }
		if (kind === 'bsl') { return group.bsl.has(key); }
		if (kind === 'form') { return group.forms.has(key); }
		if (kind !== 'metadata' || !/\.(xml|mdo)$/i.test(key)) { return false; }
		const exact = group.metadata.get(key);
		if (exact !== undefined) { return exact; } // An absent description takes precedence over changed children.
		const entry = key === keyOfPath(source.entry);
		const external = source.kind === 'report' || source.kind === 'processor';
		if (isRoot || (entry && !external)) { return false; }
		const directory = entry && external ? keyOfPath(source.root) :
			source.format === 'edt' ? path.dirname(key) : key.slice(0, -path.extname(key).length);
		return group.directories.has(directory);
	}

	sameSelection(other: ChangedTargets, enabled: (key: string) => boolean): boolean {
		const a = this.admission?.sourceKeys, b = other.admission?.sourceKeys;
		if ((!a || !b) && this.admission?.key !== other.admission?.key) { return false; }
		for (const key of new Set([...this.sources.keys(), ...other.sources.keys(), ...(a?.keys() ?? []), ...(b?.keys() ?? [])])) {
			if (!enabled(key)) { continue; }
			if (!this.sameSourceKind(other, key, 'form') || !this.sameSourceKind(other, key, 'bsl') || !this.sameSourceKind(other, key, 'metadata')) { return false; }
		}
		return true;
	}

	sameSourceKind(other: ChangedTargets, key: string, kind: SourceKind): boolean {
		const before = this.admission?.sourceKeys, after = other.admission?.sourceKeys;
		if (before && after && before.get(key) !== after.get(key)) { return false; }
		const a = this.sources.get(key), b = other.sources.get(key);
		if (kind === 'form') {
			return (a?.forms.size ?? 0) === (b?.forms.size ?? 0) && ![...(a?.forms.keys() ?? [])].some(file => !b?.forms.has(file));
		}
		if (kind === 'bsl') {
			return (a?.bsl.size ?? 0) === (b?.bsl.size ?? 0) && ![...(a?.bsl.keys() ?? [])].some(file => !b?.bsl.has(file));
		}
		if (kind === 'metadata') {
			return (a?.metadata.size ?? 0) === (b?.metadata.size ?? 0) &&
				![...(a?.metadata ?? [])].some(([file, exists]) => b?.metadata.get(file) !== exists);
		}
		return true;
	}
}
