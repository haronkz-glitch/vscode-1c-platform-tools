import * as path from 'node:path';
import { sourceDirectory } from '../../../../shared/objectPaths';
import {
	externalDirectory, externalEntry, sourceEntry,
	type ExternalRoot, type SourceRoot,
} from '../../../../shared/projectLayout';
import { keyOfPath, pathKeyPrefix, sourceKeyOfPathKey } from '../../core/identity';
import type { ProjectRef, SourceRef } from '../../contracts/targets';

import { sourcePlatform } from '../../core/sourcePlatform';
export const fileUri = (file: string) => sourcePlatform.fileUri(file);
export function filePath(uri: string, strict = false) {
	try { return sourcePlatform.filePath(uri, strict); } catch { return undefined; }
}
const excludedDirectories = (project: ProjectRef) => sourcePlatform.directories(project);

type SourceCandidate = Omit<SourceRef, 'projectKey' | 'key'>;

function sourceFromConfiguration(root: SourceRoot): SourceCandidate {
	return {
		root: path.resolve(sourceDirectory(root)), kind: root.isExtension ? 'extension' : 'configuration',
		format: root.format, entry: sourceEntry(root),
	};
}
function sourceFromExternal(root: ExternalRoot): SourceCandidate {
	return {
		root: externalDirectory(root), kind: root.kind, format: root.format, entry: externalEntry(root),
	};
}
/** The original ProjectLayout defines all supported roots, including test and external roots. */
function collectSourceRoots(project: ProjectRef, rootKey: string, excluded: readonly string[]) {
	const layout = project.layout;
	const configurations = [
		...(layout.configuration ? [layout.configuration] : []),
		...layout.others, ...layout.extensions, ...layout.testExtensions,
	];
	const externals = [...layout.processors, ...layout.reports, ...layout.testProcessors];
	const sources = [...configurations.map(sourceFromConfiguration), ...externals.map(sourceFromExternal)];
	const unique = new Map<string, { source: SourceRef; rootKey: string }>();
	for (const source of sources) {
		const key = keyOfPath(source.root);
		if (sameOrUnderPathKey(key, rootKey) && !excluded.some(root => sameOrUnderPathKey(key, root))) {
			const sourceKey = sourceKeyOfPathKey(project, source, key);
			unique.set(sourceKey, { source: { ...source, projectKey: project.key, key: sourceKey }, rootKey: key });
		}
	}
	return [...unique.values()].sort((a, b) => a.source.key.localeCompare(b.source.key));
}
export function sourceRoots(project: ProjectRef): readonly SourceRef[] {
	return prepareProjectSources(project).roots;
}
/** The most specific source wins when roots happen to be nested. */
export function sourceForFile(project: ProjectRef, file: string): SourceRef | undefined {
	return prepareProjectSources(project).sourceForFile(file);
}
const segmentKey = (segment: string): string => process.platform === 'win32' ? segment.toLowerCase() : segment;
const admitChild = Symbol('admitChild');

function relativeWithin(relative: string): boolean {
	return !relative.startsWith('..') && !path.isAbsolute(relative);
}
export function sameOrUnderPathKey(fileKey: string, rootKey: string): boolean {
	return relativeWithin(path.relative(rootKey, fileKey));
}
export function excludedDirectory(root: string, directory: string, names: ReadonlySet<string>): boolean {
	const relative = path.relative(root, directory);
	if (!relativeWithin(relative)) { return true; }
	let prefix = '';
	for (const part of relative.split(path.sep)) {
		const key = segmentKey(part);
		prefix = prefix ? prefix + '/' + key : key;
		if (key.startsWith('.') || names.has(key) || names.has(prefix)) { return true; }
	}
	return false;
}

/** Logical layout shared by the providers. Code Style uses logical admission for source files. */
export class PreparedProjectSources {
	readonly roots: readonly SourceRef[];
	private readonly logicalRoots: ReturnType<typeof collectSourceRoots>;
	private readonly excludedKeys: readonly string[];
	private entries?: ReadonlyMap<string, SourceRef>;
	private directories?: ReadonlySet<string>;

	constructor(private readonly project: ProjectRef) {
		this.excludedKeys = project.excludedRoots.map(keyOfPath);
		this.logicalRoots = collectSourceRoots(project, keyOfPath(project.root), this.excludedKeys);
		this.roots = this.logicalRoots.map(entry => entry.source);
	}

	isExcludedRoot(fileKey: string): boolean {
		return this.excludedKeys.some(root => sameOrUnderPathKey(fileKey, root));
	}

	sourceForPathKey(fileKey: string): SourceRef | undefined {
		if (this.isExcludedRoot(fileKey)) { return undefined; }
		let owner: SourceRef | undefined;
		for (const { source, rootKey } of this.logicalRoots) {
			if ((!owner || source.root.length > owner.root.length) && sameOrUnderPathKey(fileKey, rootKey)) { owner = source; }
		}
		return owner;
	}

	sourceForFile(file: string): SourceRef | undefined {
		return this.sourceForPathKey(keyOfPath(file));
	}

	sourceByEntry(file: string): SourceRef | undefined {
		if (!this.entries) {
			const entries = new Map<string, SourceRef>();
			for (const source of this.roots) {
				const key = keyOfPath(source.entry);
				if (!entries.has(key)) { entries.set(key, source); }
			}
			this.entries = entries;
		}
		return this.entries.get(keyOfPath(file));
	}

	excludedDirectory(file: string, names = this.directories ??= excludedDirectories(this.project)): boolean {
		return excludedDirectory(this.project.root, file, names);
	}

	private walkScope() {
		const boundaries = new Set([...this.excludedKeys, ...this.logicalRoots.map(root => root.rootKey)]);
		const names = this.directories ??= excludedDirectories(this.project);
		let prefix: string | undefined;
		let exact: Set<string> | undefined;
		for (const name of names) {
			if (!name.includes('/')) { continue; }
			prefix ??= pathKeyPrefix(keyOfPath(this.project.root));
			// Relative exclusions are literal. Resolving them would collapse repeated separators and "..".
			(exact ??= new Set<string>()).add(prefix + name.replaceAll('/', path.sep));
		}
		return { boundaries, names, exact };
	}

	/** Only for immediate entries of an admitted directory with its confirmed owner. */
	walkChildren() {
		const { boundaries, names, exact } = this.walkScope();
		const childKey = (prefix: string, name: string) => {
			if (name.startsWith('.')) { return; }
			const segment = segmentKey(name);
			if (names.has(segment)) { return; }
			const key = prefix + segment;
			return exact?.has(key) || boundaries.has(key) ? undefined : key;
		};
		return {
			childKey,
			file: (directory: string, prefix: string, name: string, owner: SourceRef) => {
				const key = childKey(prefix, name);
				if (key === undefined) { return; }
				return ResolvedSourcePath[admitChild](path.join(directory, name), key, this, owner);
			},
		};
	}

	/** Metadata also records rejected keys and checks the actual owner at a boundary. */
	walkOwnedChildKeys(excluded: Set<string>) {
		const { boundaries, names, exact } = this.walkScope();
		return (owner: string) => (prefix: string, name: string): string | undefined => {
			const segment = segmentKey(name);
			const key = prefix + segment;
			if (segment.startsWith('.') || names.has(segment) || exact?.has(key) ||
				boundaries.has(key) && this.sourceForPathKey(key)?.key !== owner) {
				excluded.add(key);
				return undefined;
			}
			return key;
		};
	}

	resolve(file: string): ResolvedSourcePath {
		return ResolvedSourcePath.resolve(file, this);
	}
}

export function prepareProjectSources(project: ProjectRef): PreparedProjectSources {
	return new PreparedProjectSources(project);
}

export class ResolvedSourcePath {
	private canonical?: string;
	get uri(): string { return this.canonical ??= fileUri(this.key); }

	private constructor(readonly file: string, readonly key: string, private readonly paths: PreparedProjectSources,
		private owner?: SourceRef | null, private isExcluded?: boolean) {}

	static resolve(file: string, paths: PreparedProjectSources): ResolvedSourcePath {
		return new ResolvedSourcePath(file, keyOfPath(file), paths);
	}

	static [admitChild](file: string, key: string, paths: PreparedProjectSources, owner: SourceRef): ResolvedSourcePath {
		return new ResolvedSourcePath(file, key, paths, owner, false);
	}

	get source(): SourceRef | undefined {
		if (this.owner === undefined) { this.owner = this.paths.sourceForPathKey(this.key) ?? null; }
		return this.owner ?? undefined;
	}

	get excluded(): boolean {
		return this.isExcluded ??= this.paths.excludedDirectory(this.file);
	}

	admit(expected?: string): SourceRef {
		const source = this.source;
		if (!source || expected !== undefined && source.key !== expected || this.excluded) {
			throw new Error('Путь вне разрешённой области источника.');
		}
		return source;
	}
}

export function sameFile(left: string, right: string): boolean { return keyOfPath(left) === keyOfPath(right); }

export function repositoryOwner<T extends { key: string }>(repositories: Iterable<T>, fileKey: string): T | undefined {
	let owner: T | undefined;
	for (const repository of repositories) {
		if ((!owner || repository.key.length > owner.key.length) && sameOrUnderPathKey(fileKey, repository.key)) {
			owner = repository;
		}
	}
	return owner;
}
