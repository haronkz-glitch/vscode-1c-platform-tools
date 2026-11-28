import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { fileStatVersion } from '../../../shared/fileVersion';
import { sourceDirectory } from '../../../shared/objectPaths';
import {
	externalDirectory, externalEntry, resolveProjectLayout, sameOrUnder, sourceEntry,
	type ExternalRoot, type SourceRoot,
} from '../../../shared/projectLayout';
import {
	listCandidates, listProjects, projectRootKey, projectsSnapshot, sameProjectRoot,
	type ProjectCandidate, type WorkspaceProject,
} from '../../../shared/workspaceProjects';
import { keyOfPath, projectKeyOf, sourceKeyOf } from '../core/identity';
import type { ProjectRef, SourceRef } from '../core/types';

type KnownRoot = { root: string; candidate: boolean; configuration?: SourceRoot };

export function knownSettingsProject(root: string, snapshot = projectsSnapshot()): WorkspaceProject | ProjectCandidate | undefined {
	if (!path.isAbsolute(root)) { return undefined; }
	return snapshot.projects.find(project => sameProjectRoot(root, project.root)) ??
		snapshot.candidates.find(candidate => sameProjectRoot(root, candidate.root));
}

async function knownProjects(): Promise<KnownRoot[]> {
	const snapshot = projectsSnapshot();
	const resolved = snapshot.complete
		? snapshot
		: { projects: await listProjects(), candidates: await listCandidates() };
	const projects = resolved.projects;
	const candidates = resolved.candidates;
	const refs: KnownRoot[] = [
		...projects.map((item: WorkspaceProject) => ({ root: item.root, candidate: false, configuration: item.configuration })),
		...candidates.map((item: ProjectCandidate) => ({ root: item.root, candidate: true, configuration: item.configuration })),
	];
	return refs.filter((ref, index) => refs.findIndex((other) => projectRootKey(other.root) === projectRootKey(ref.root)) === index);
}
function mostSpecific(known: readonly KnownRoot[], file: string): KnownRoot | undefined {
	return known.filter((ref) => sameOrUnder(file, ref.root))
		.sort((a, b) => b.root.length - a.root.length)[0];
}
async function makeProject(ref: KnownRoot, known: readonly KnownRoot[]): Promise<ProjectRef> {
	const excludedRoots = known.filter((other) =>
		projectRootKey(other.root) !== projectRootKey(ref.root) && sameOrUnder(other.root, ref.root)
	).map((other) => path.resolve(other.root));
	const layout = await resolveProjectLayout(ref.root);
	const rootConfiguration = ref.configuration;
	if (rootConfiguration && (!layout.configuration || (ref.candidate && !sameOrUnder(layout.configuration.dir, ref.root)))) {
		return { key: projectKeyOf(ref.root), root: path.resolve(ref.root), candidate: ref.candidate, excludedRoots, layout: { ...layout, configuration: rootConfiguration } };
	}
	return { key: projectKeyOf(ref.root), root: path.resolve(ref.root), candidate: ref.candidate, excludedRoots, layout };
}
/** Never silently fall back to the active project or workspace folder. */
export async function projectByExplicitRoot(root: string): Promise<ProjectRef | undefined> {
	const known = await knownProjects();
	const exact = known.find((entry) => projectRootKey(entry.root) === projectRootKey(root));
	return exact ? makeProject(exact, known) : undefined;
}
export async function projectForFile(uri: string): Promise<ProjectRef | undefined> {
	const parsed = vscode.Uri.parse(uri);
	if (parsed.scheme !== 'file') { return undefined; }
	const known = await knownProjects();
	const ref = mostSpecific(known, parsed.fsPath);
	return ref ? makeProject(ref, known) : undefined;
}
export async function projectsForWorkspace(): Promise<readonly ProjectRef[]> {
	const known = await knownProjects();
	return Promise.all(known.map((ref) => makeProject(ref, known)));
}

function sourceFromConfiguration(project: ProjectRef, root: SourceRoot): SourceRef {
	const candidate: Omit<SourceRef, 'projectKey' | 'key'> = {
		root: path.resolve(sourceDirectory(root)), kind: root.isExtension ? 'extension' : 'configuration',
		format: root.format, entry: sourceEntry(root),
	};
	return { ...candidate, projectKey: project.key, key: sourceKeyOf(project, candidate) };
}
function sourceFromExternal(project: ProjectRef, root: ExternalRoot): SourceRef {
	const candidate: Omit<SourceRef, 'projectKey' | 'key'> = {
		root: externalDirectory(root), kind: root.kind, format: root.format, entry: externalEntry(root),
	};
	return { ...candidate, projectKey: project.key, key: sourceKeyOf(project, candidate) };
}
/** The original ProjectLayout defines all supported roots, including test and external roots. */
export function sourceRoots(project: ProjectRef): readonly SourceRef[] {
	const layout = project.layout;
	const configurations = [
		...(layout.configuration ? [layout.configuration] : []),
		...layout.others, ...layout.extensions, ...layout.testExtensions,
	];
	const externals = [...layout.processors, ...layout.reports, ...layout.testProcessors];
	const sources = [...configurations.map((root) => sourceFromConfiguration(project, root)),
		...externals.map((root) => sourceFromExternal(project, root))];
	const unique = new Map(sources.filter((source) =>
		sameOrUnder(source.root, project.root)
			&& !project.excludedRoots.some((root) => sameOrUnder(source.root, root))
	).map((source) => [source.key, source]));
	return [...unique.values()].sort((a, b) => a.key.localeCompare(b.key));
}
/** The most specific source wins when roots happen to be nested. */
export function sourceForFile(project: ProjectRef, file: string): SourceRef | undefined {
	if (project.excludedRoots.some((root) => sameOrUnder(file, root))) { return undefined; }
	return [...sourceRoots(project)].filter((root) => sameOrUnder(file, root.root))
		.sort((a, b) => b.root.length - a.root.length)[0];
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
	readonly sources: readonly { source: SourceRef; real: string }[];
	readonly excluded: readonly string[];
	readonly directories: ReadonlySet<string>;
}
export async function trustedRoots(project: ProjectRef): Promise<TrustedRoots> {
	const projectReal = await fs.realpath(project.root);
	const physical = async (root: string): Promise<string> => {
		try { return await fs.realpath(root); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
			return path.resolve(projectReal, path.relative(project.root, root));
		}
	};
	const [sources, excluded] = await Promise.all([
		Promise.all(sourceRoots(project).map(async (source) => ({ source, real: await physical(source.root) }))),
		Promise.all(project.excludedRoots.map(physical)),
	]);
	return { projectReal, sources: sources.sort((a, b) => b.real.length - a.real.length),
		excluded, directories: excludedDirectories(project) };
}
export function excludedDirectory(root: string, directory: string, names: ReadonlySet<string>): boolean {
	if (!sameOrUnder(directory, root)) { return true; }
	const parts = path.relative(root, directory).split(path.sep).map(segmentKey);
	return parts.some((part, index) => part.startsWith('.') || names.has(part) || names.has(parts.slice(0, index + 1).join('/')));
}
export function isExcludedBslFile(project: ProjectRef, file: string): boolean {
	return excludedDirectory(project.root, path.dirname(file), excludedDirectories(project));
}
/** Verify both the logical owner and the owner reached through junctions. */
export async function ownedPath(project: ProjectRef, file: string, source: SourceRef, trusted: TrustedRoots): Promise<string> {
	if (sourceForFile(project, file)?.key !== source.key || excludedDirectory(project.root, file, trusted.directories)) {
		throw new Error('Путь вне разрешённой области источника.');
	}
	const real = await fs.realpath(file);
	const owners = trusted.sources.filter((entry) => sameOrUnder(real, entry.real));
	if (owners[0]?.source.key !== source.key || (owners[1] && sameFile(owners[0].real, owners[1].real)) ||
		trusted.excluded.some((root) => sameOrUnder(real, root)) ||
		excludedDirectory(trusted.projectReal, real, trusted.directories)) {
		throw new Error('Символическая ссылка выходит за разрешённую область источника.');
	}
	return real;
}
export async function ensureSafeFile(
	project: ProjectRef, file: string, source: SourceRef, trusted?: TrustedRoots
): Promise<string> {
	const real = await ownedPath(project, file, source, trusted ?? await trustedRoots(project));
	const stat = await fs.stat(real, { bigint: true });
	if (!stat.isFile()) { throw new Error('Ожидался обычный файл.'); }
	return fileStatVersion(stat);
}
export async function ensureOwnedUri(project: ProjectRef, uri: string, expectedSourceKey?: string): Promise<string> {
	const file = filePath(uri);
	const source = file && sourceForFile(project, file);
	if (!file || !source || (expectedSourceKey !== undefined && expectedSourceKey !== source.key)) {
		throw new Error('URI не относится к ожидаемому источнику проекта.');
	}
	return ensureSafeFile(project, file, source);
}
export function sameFile(left: string, right: string): boolean { return keyOfPath(left) === keyOfPath(right); }
