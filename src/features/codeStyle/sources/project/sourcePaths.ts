import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileStatVersion } from '../../../../shared/fileVersion';
import { sourceDirectory } from '../../../../shared/objectPaths';
import {
	externalDirectory, externalEntry, sameOrUnder, sourceEntry,
	type ExternalRoot, type SourceRoot,
} from '../../../../shared/projectLayout';
import { keyOfPath, sourceKeyOfPathKey } from '../../core/identity';
import { assertSavedCanonical } from '../../core/sourceVersion';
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

export interface TrustedRoots {
	readonly projectReal: string;
	readonly sources: readonly { source: SourceRef; real: string; key: string; unavailable: boolean }[];
	readonly aliased: ReadonlySet<string>;
	readonly excluded: readonly string[];
	readonly directories: ReadonlySet<string>;
}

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
		return {
			boundaries: new Set([...this.excludedKeys, ...this.logicalRoots.map(root => root.rootKey)]),
			names: this.directories ??= excludedDirectories(this.project),
		};
	}

	/** The parent has already passed admission during traversal. */
	walkChildren() {
		const { boundaries, names } = this.walkScope();
		return (fileKey: string, name: string) => !name.startsWith('.') && !boundaries.has(fileKey) &&
			!names.has(segmentKey(name)) && !names.has(path.relative(this.project.root, fileKey).split(path.sep).join('/'));
	}

	/** A child of an admitted directory only needs its name, relative path and any boundary at that entry checked. */
	walkOwnedChildKeys(excluded: Set<string>) {
		const { boundaries, names } = this.walkScope();
		return (directory: string, owner: string) => {
			const key = keyOfPath(directory);
			const keyPrefix = key.endsWith(path.sep) ? key : key + path.sep;
			const relative = segmentKey(path.relative(this.project.root, directory).split(path.sep).join('/'));
			const relativePrefix = relative ? relative + '/' : '';
			return (name: string): string | undefined => {
				const nameKey = segmentKey(name);
				const childKey = keyPrefix + nameKey;
				if (nameKey.startsWith('.') || names.has(nameKey) || names.has(relativePrefix + nameKey) ||
					boundaries.has(childKey) && this.sourceForPathKey(childKey)?.key !== owner) {
					excluded.add(childKey);
					return undefined;
				}
				return childKey;
			};
		};
	}

	resolve(file: string, owner?: SourceRef): ResolvedSourcePath {
		return new ResolvedSourcePath(file, this, owner);
	}

	ownedUris() {
		let roots: Promise<TrustedRoots> | undefined;
		const check = async (uri: string, expected: string | undefined, saved: boolean) => {
			const file = filePath(uri, saved);
			const candidate = file ? this.resolve(file) : undefined;
			const source = candidate?.source;
			if (!candidate || !source || (expected !== undefined && expected !== source.key)) {
				throw new Error('URI не относится к ожидаемому источнику проекта.');
			}
			const key = saved && fileUri(candidate.key);
			if (key) { assertSavedCanonical(key); }
			try {
				roots ??= this.trustedRoots().catch(unconfirmedPath);
				return await candidate.verifyFile(source, await roots);
			} finally {
				if (key) { assertSavedCanonical(key); }
			}
		};
		return {
			ensure: (uri: string, expected?: string) => check(uri, expected, false),
			saved: (uri: string, expected?: string) => check(uri, expected, true),
		};
	}

	async trustedRoots(): Promise<TrustedRoots> {
		const project = this.project;
		const projectReal = await fs.realpath(project.root);
		const physical = async (root: string): Promise<string | undefined> => {
			try { return await fs.realpath(root); }
			catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
				return undefined;
			}
		};
		const fallback = (root: string) => path.resolve(projectReal, path.relative(project.root, root));
		const [sources, excluded] = await Promise.all([
			Promise.all(this.logicalRoots.map(async ({ source, rootKey }) => {
				const actual = rootKey === project.key ? projectReal : await physical(source.root);
				const real = actual ?? fallback(source.root);
				const key = keyOfPath(real);
				return { source, real, key, unavailable: !actual };
			})),
			Promise.all(project.excludedRoots.map(async root => keyOfPath(await physical(root) ?? fallback(root)))),
		]);
		const keys = new Set<string>(), aliased = new Set<string>();
		for (const { key } of sources) {
			if (keys.has(key)) { aliased.add(key); }
			keys.add(key);
		}
		return { projectReal, sources: sources.sort((a, b) => b.real.length - a.real.length), aliased,
			excluded, directories: excludedDirectories(project) };
	}

	ownedPath(file: string, source: SourceRef, trusted: TrustedRoots): Promise<string> {
		return this.resolve(file).ownedPath(source, trusted);
	}
}

export function prepareProjectSources(project: ProjectRef): PreparedProjectSources {
	return new PreparedProjectSources(project);
}

export class ResolvedSourcePath {
	private canonical?: string;
	get uri(): string { return this.canonical ??= fileUri(this.key); }
	readonly key: string;
	private owner?: SourceRef | null;
	private isExcluded?: boolean;

	constructor(readonly file: string, private readonly paths: PreparedProjectSources, owner?: SourceRef) {
		this.owner = owner;
		this.key = keyOfPath(file);
	}

	get source(): SourceRef | undefined {
		if (this.owner === undefined) { this.owner = this.paths.sourceForPathKey(this.key) ?? null; }
		return this.owner ?? undefined;
	}

	get excluded(): boolean {
		return this.isExcluded ??= this.paths.excludedDirectory(this.file);
	}

	async ownedPath(source: SourceRef, trusted: TrustedRoots): Promise<string> {
		this.admit(source.key);
		return this.checkOwner(source, trusted, await fs.realpath(this.file));
	}

	admit(expected?: string): SourceRef {
		const source = this.source;
		if (!source || expected !== undefined && source.key !== expected || this.excluded) {
			throw new Error('Путь вне разрешённой области источника.');
		}
		return source;
	}

	private checkOwner(source: SourceRef, trusted: TrustedRoots, real: string): string {
		const key = keyOfPath(real);
		const owner = trusted.sources.find(entry => sameOrUnderPathKey(key, entry.key));
		if (owner?.source.key !== source.key || owner.unavailable || trusted.aliased.has(owner.key) ||
			trusted.excluded.some(root => sameOrUnderPathKey(key, root)) ||
			excludedDirectory(trusted.projectReal, real, trusted.directories)) {
			throw new Error('Символическая ссылка выходит за разрешённую область источника.');
		}
		return real;
	}

	async ensureSafeFile(source: SourceRef, trusted: TrustedRoots): Promise<string> {
		const real = await this.ownedPath(source, trusted);
		const stat = await fs.stat(real, { bigint: true });
		if (!stat.isFile()) { throw new Error('Ожидался обычный файл.'); }
		return fileStatVersion(stat);
	}

	async verifyFile(source: SourceRef, trusted: TrustedRoots): Promise<string> {
		try { return await this.ensureSafeFile(source, trusted); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
		}
		// Подтверждаем предка до последнего lstat, чтобы заметить появление файла за время проверки.
		let parent = path.dirname(this.file);
		while (!sameFile(parent, source.root)) {
			if (!sameOrUnder(parent, source.root)) { throw new Error('Путь вне разрешённой области источника.'); }
			try { await fs.lstat(parent); break; }
			catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
				parent = path.dirname(parent);
			}
		}
		await this.paths.ownedPath(parent, source, trusted).catch(unconfirmedPath);
		await fs.lstat(this.file);
		return this.ensureSafeFile(source, trusted).catch(unconfirmedPath);
	}
}

function unconfirmedPath(error: unknown): never {
	if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
	throw new Error('Не подтверждён физический путь зависимости.');
}

export function ensureOwnedUri(project: ProjectRef, uri: string, expectedSourceKey?: string): Promise<string> {
	return prepareProjectSources(project).ownedUris().ensure(uri, expectedSourceKey);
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
