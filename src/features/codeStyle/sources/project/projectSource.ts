import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	resolveProjectLayout, sameOrUnder,
} from '../../../../shared/projectLayout';
import {
	deepestProject, listCandidates, listProjects, projectRootKey, projectsSnapshot,
	type ProjectCandidate, type WorkspaceProject, type WorkspaceProjectsSnapshot,
} from '../../../../shared/workspaceProjects';
import { keyOfPath, projectKeyOf } from '../../core/identity';
import { sourcePlatform } from '../../core/sourcePlatform';
export * from './sourcePaths';
import type { ProjectRef } from '../../contracts/targets';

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

async function knownProjects(waitForDiscovery = false): Promise<readonly KnownRoot[]> {
	const snapshot = projectsSnapshot();
	if (snapshot.complete && !waitForDiscovery) { return codeStyleProjectRoots(snapshot); }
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
	const useFallback = rootConfiguration && (!layout.configuration || (candidate && !sameOrUnder(layout.configuration.dir, ref.root)));
	return { key: projectKeyOf(ref.root), root: path.resolve(ref.root), candidate, excludedRoots,
		layout: useFallback ? { ...layout, configuration: rootConfiguration } : layout };
}
/** Never silently fall back to the active project or workspace folder. */
export async function projectByExplicitRoot(root: string): Promise<ProjectRef | undefined> {
	if (!path.isAbsolute(root)) { return undefined; }
	const known = await knownProjects();
	const exact = exactProject(root, known);
	return exact ? makeProject(exact, known) : undefined;
}
export async function projectsForWorkspace(): Promise<readonly ProjectRef[]> {
	return Promise.all((await workspaceProjectResolutions()).map(project => project.resolve()));
}

/** Exposes the discovered identities before their independent layouts finish resolving. */
export async function workspaceProjectResolutions(waitForDiscovery = false): Promise<readonly { key: string; resolve(): Promise<ProjectRef> }[]> {
	const known = await knownProjects(waitForDiscovery);
	return known.map(ref => ({ key: projectKeyOf(ref.root), resolve: () => makeProject(ref, known) }));
}

export function excludedDirectories(project: ProjectRef): ReadonlySet<string> {
	const cfg = vscode.workspace.getConfiguration('1c-platform-tools', vscode.Uri.file(project.root));
	const configured = cfg.get<string[]>('artifacts.exclude', []);
	const output = path.resolve(project.root, cfg.get<string>('path.out', 'build'));
	const relativeOutput = path.relative(project.root, output);
	return new Set([...SKIP, relativeOutput, ...configured].map((name) =>
		segmentKey(name.replace(/\\/g, '/').replace(/^\.\/|\/$/g, ''))).filter(Boolean));
}
// Ext is deliberately allowed: Designer stores real modules there.
const SKIP = ['node_modules', 'oscript_modules', '.git', '.vscode', 'out', 'build', 'dist', 'target', 'coverage'];
const segmentKey = (segment: string): string => process.platform === 'win32' ? segment.toLowerCase() : segment;


sourcePlatform.directories = excludedDirectories;
sourcePlatform.fileUri = file => vscode.Uri.file(file).toString();
sourcePlatform.filePath = (uri, strict) => {
	const parsed = vscode.Uri.parse(uri, strict);
	return parsed.scheme === 'file' ? parsed.fsPath : undefined;
};
sourcePlatform.dirty = key => vscode.workspace.textDocuments.some(document =>
	document.isDirty && document.uri.scheme === 'file' && sourcePlatform.fileUri(keyOfPath(document.uri.fsPath)) === key);
sourcePlatform.decode = (bytes, uri) => vscode.workspace.decode(bytes, { uri: vscode.Uri.parse(uri) });
