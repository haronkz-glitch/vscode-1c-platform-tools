import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { fileStatVersion } from '../../../shared/fileVersion';
import { sourceDirectory } from '../../../shared/objectPaths';
import {
	externalDirectory, externalEntry, projectLayoutFailures, resolveProjectLayout, sameOrUnder, sourceEntry,
	type ExternalRoot, type SourceRoot,
} from '../../../shared/projectLayout';
import {
	deepestProject, listCandidates, listProjects, projectRootKey, projectsSnapshot,
	type ProjectCandidate, type WorkspaceProject, type WorkspaceProjectsSnapshot,
} from '../../../shared/workspaceProjects';
import { keyOfPath, projectKeyOf, sourceKeyOfPathKey } from '../core/identity';
import type { ProjectRef, SourceRef } from '../core/types';

type KnownRoot = WorkspaceProject | ProjectCandidate;

export function codeStyleProjectRoots(snapshot: WorkspaceProjectsSnapshot): readonly KnownRoot[] {
	const roots = new Map<string, KnownRoot>();
	for (const project of [...snapshot.projects, ...snapshot.candidates.filter(candidate => candidate.kind !== 'extraConfiguration')]) {
		const key = projectRootKey(project.root);
		if (!roots.has(key)) { roots.set(key, project); }
	}
	const extra = snapshot.candidates.filter(candidate => candidate.kind === 'extraConfiguration')
		.sort((a, b) => a.root.length - b.root.length);
	for (const candidate of extra) {
		if (!deepestProject([...roots.values()], candidate.root)) {
			roots.set(projectRootKey(candidate.root), candidate);
		}
	}
	return [...roots.values()];
}

function exactProject(root: string, projects: readonly KnownRoot[]): KnownRoot | undefined {
	const key = projectRootKey(root);
	return projects.find(project => projectRootKey(project.root) === key);
}

export function knownSettingsProject(root: string, snapshot = projectsSnapshot()): KnownRoot | undefined {
	return path.isAbsolute(root) ? exactProject(root, codeStyleProjectRoots(snapshot)) : undefined;
}

export function settingsProjectForSelection(root: string, snapshot = projectsSnapshot()): KnownRoot | undefined {
	if (!path.isAbsolute(root)) { return undefined; }
	const projects = codeStyleProjectRoots(snapshot);
	return exactProject(root, projects) ??
		(snapshot.candidates.some(item => item.kind === 'extraConfiguration' && projectRootKey(item.root) === projectRootKey(root))
			? deepestProject(projects, root) : undefined);
}

async function knownProjects(): Promise<readonly KnownRoot[]> {
	const snapshot = projectsSnapshot();
	if (snapshot.complete) { return codeStyleProjectRoots(snapshot); }
	const [projects, candidates] = await Promise.all([listProjects(), listCandidates()]);
	return codeStyleProjectRoots({ projects, candidates, complete: true });
}

export async function resolveSettingsProjectRoot(root: string): Promise<Pick<ProjectRef, 'key' | 'root'>> {
	const project = path.isAbsolute(root) && exactProject(root, await knownProjects());
	if (!project) { throw new Error('Проект отсутствует среди известных проектов и кандидатов.'); }
	return { key: projectKeyOf(project.root), root: path.resolve(project.root) };
}

async function makeProject(ref: KnownRoot, known: readonly KnownRoot[]): Promise<ProjectRef> {
	const excludedRoots = known.filter((other) =>
		projectRootKey(other.root) !== projectRootKey(ref.root) && sameOrUnder(other.root, ref.root)
	).map((other) => path.resolve(other.root));
	const layout = await resolveProjectLayout(ref.root);
	const rootConfiguration = ref.configuration;
	const candidate = !('subProject' in ref);
	const failures = projectLayoutFailures(layout);
	const useFallback = rootConfiguration && (!layout.configuration || (candidate && !sameOrUnder(layout.configuration.dir, ref.root)));
	return { key: projectKeyOf(ref.root), root: path.resolve(ref.root), candidate, excludedRoots,
		layout: useFallback ? { ...layout, configuration: rootConfiguration } : layout,
		...(failures.length && { layoutFailures: failures }) };
}
/** Never silently fall back to the active project or workspace folder. */
export async function projectByExplicitRoot(root: string): Promise<ProjectRef | undefined> {
	if (!path.isAbsolute(root)) { return undefined; }
	const known = await knownProjects();
	const exact = exactProject(root, known);
	return exact ? makeProject(exact, known) : undefined;
}
export async function projectForFile(uri: string): Promise<ProjectRef | undefined> {
	const parsed = vscode.Uri.parse(uri);
	if (parsed.scheme !== 'file') { return undefined; }
	const known = await knownProjects();
	const ref = deepestProject(known, parsed.fsPath);
	return ref ? makeProject(ref, known) : undefined;
}
export async function projectsForWorkspace(): Promise<readonly ProjectRef[]> {
	return Promise.all((await workspaceProjectResolutions()).map(project => project.resolve()));
}

/** Exposes the discovered identities before their independent layouts finish resolving. */
export async function workspaceProjectResolutions(): Promise<readonly { key: string; resolve(): Promise<ProjectRef> }[]> {
	const known = await knownProjects();
	return known.map(ref => ({ key: projectKeyOf(ref.root), resolve: () => makeProject(ref, known) }));
}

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
export function fileUri(file: string): string { return vscode.Uri.file(file).toString(); }
export function filePath(uri: string): string | undefined {
	try {
		const parsed = vscode.Uri.parse(uri);
		return parsed.scheme === 'file' ? parsed.fsPath : undefined;
	} catch { return undefined; }
}
// Ext is deliberately allowed: Designer stores real modules there.
const SKIP = ['node_modules', 'oscript_modules', '.git', '.vscode', 'out', 'build', 'dist', 'target', 'coverage'];
const segmentKey = (segment: string): string => process.platform === 'win32' ? segment.toLowerCase() : segment;

function excludedDirectories(project: ProjectRef): ReadonlySet<string> {
	const cfg = vscode.workspace.getConfiguration('1c-platform-tools', vscode.Uri.file(project.root));
	const configured = cfg.get<string[]>('artifacts.exclude', []);
	const output = path.resolve(project.root, cfg.get<string>('path.out', 'build'));
	const relativeOutput = path.relative(project.root, output);
	return new Set([...SKIP, relativeOutput, ...configured].map((name) =>
		segmentKey(name.replace(/\\/g, '/').replace(/^\.\/|\/$/g, ''))).filter(Boolean));
}
export interface TrustedRoots {
	readonly projectReal: string;
	readonly sources: readonly { source: SourceRef; real: string; key: string }[];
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
export function isExcludedBslFile(project: ProjectRef, file: string): boolean {
	return excludedDirectory(project.root, path.dirname(file), excludedDirectories(project));
}

/** Local to one enumeration. Files still need their own physical check. */
export class PreparedProjectSources {
	readonly roots: readonly SourceRef[];
	private readonly logicalRoots: ReturnType<typeof collectSourceRoots>;
	private readonly excludedKeys: readonly string[];
	private entries?: ReadonlyMap<string, SourceRef>;

	constructor(private readonly project: ProjectRef, private directories?: ReadonlySet<string>) {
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

	excludedDirectory(file: string): boolean {
		return excludedDirectory(this.project.root, file, this.directories ??= excludedDirectories(this.project));
	}

	resolve(file: string): ResolvedSourcePath {
		return new ResolvedSourcePath(file, this);
	}

	async trustedRoots(): Promise<TrustedRoots> {
		const project = this.project;
		const projectReal = await fs.realpath(project.root);
		const physical = async (root: string): Promise<string> => {
			try { return await fs.realpath(root); }
			catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
				return path.resolve(projectReal, path.relative(project.root, root));
			}
		};
		const [sources, excluded] = await Promise.all([
			Promise.all(this.roots.map(async source => {
				const real = await physical(source.root);
				return { source, real, key: keyOfPath(real) };
			})),
			Promise.all(project.excludedRoots.map(async root => keyOfPath(await physical(root)))),
		]);
		const keys = new Set<string>(), aliased = new Set<string>();
		for (const { key } of sources) {
			if (keys.has(key)) { aliased.add(key); }
			keys.add(key);
		}
		return { projectReal, sources: sources.sort((a, b) => b.real.length - a.real.length), aliased,
			excluded, directories: this.directories ??= excludedDirectories(project) };
	}

	ownedPath(file: string, source: SourceRef, trusted: TrustedRoots): Promise<string> {
		return this.resolve(file).ownedPath(source, trusted);
	}

	ensureSafeFile(file: string, source: SourceRef, trusted: TrustedRoots): Promise<string> {
		return this.resolve(file).ensureSafeFile(source, trusted);
	}
}

export function prepareProjectSources(project: ProjectRef): PreparedProjectSources {
	return new PreparedProjectSources(project);
}

class ResolvedSourcePath {
	readonly key: string;
	private owner?: SourceRef | null;
	private isExcluded?: boolean;

	constructor(readonly file: string, private readonly paths: PreparedProjectSources) {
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
		if (this.source?.key !== source.key || this.excluded) {
			throw new Error('Путь вне разрешённой области источника.');
		}
		const real = await fs.realpath(this.file);
		const key = keyOfPath(real);
		const owner = trusted.sources.find(entry => sameOrUnderPathKey(key, entry.key));
		if (owner?.source.key !== source.key || trusted.aliased.has(owner.key) ||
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
}

export function trustedRoots(project: ProjectRef): Promise<TrustedRoots> {
	return prepareProjectSources(project).trustedRoots();
}
/** Verify both the logical owner and the owner reached through junctions. */
export async function ownedPath(project: ProjectRef, file: string, source: SourceRef, trusted: TrustedRoots): Promise<string> {
	return new PreparedProjectSources(project, trusted.directories).ownedPath(file, source, trusted);
}
export async function ensureSafeFile(
	project: ProjectRef, file: string, source: SourceRef, trusted?: TrustedRoots
): Promise<string> {
	const prepared = new PreparedProjectSources(project, trusted?.directories);
	return prepared.ensureSafeFile(file, source, trusted ?? await prepared.trustedRoots());
}
export async function ensureOwnedUri(project: ProjectRef, uri: string, expectedSourceKey?: string): Promise<string> {
	const file = filePath(uri);
	if (!file) { throw new Error('URI не относится к ожидаемому источнику проекта.'); }
	const prepared = prepareProjectSources(project);
	const candidate = prepared.resolve(file);
	const source = candidate.source;
	if (!source || (expectedSourceKey !== undefined && expectedSourceKey !== source.key)) {
		throw new Error('URI не относится к ожидаемому источнику проекта.');
	}
	return candidate.ensureSafeFile(source, await prepared.trustedRoots());
}
export function sameFile(left: string, right: string): boolean { return keyOfPath(left) === keyOfPath(right); }
