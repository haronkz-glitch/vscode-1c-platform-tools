import * as path from 'node:path';
import * as vscode from 'vscode';
import { sameOrUnder } from '../../../shared/projectLayout';
import type { ProjectRef } from '../contracts/targets';
import { sourceInputs } from '../sources/freshness/inputs';
import type { PreparedProjectSources } from '../sources/project/sourcePaths';

const globSyntax = /[*?{\[!()]/;

/** Conservative, source-local proof for the existing recursive watcher. No extra I/O or watchers. */
export function uncertainWatchRoots(projectRoot: string, paths: PreparedProjectSources): string[] {
	const uncertain = new Set<string>();
	for (const source of paths.roots) {
		const resource = vscode.Uri.file(source.root);
		const base = vscode.workspace.getWorkspaceFolder(resource)?.uri.fsPath ?? projectRoot;
		const excludes = vscode.workspace.getConfiguration('files', resource).get<Record<string, boolean>>('watcherExclude', {});
		for (const [pattern, enabled] of Object.entries(excludes)) {
			if (!enabled) { continue; }
			const glob = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
			const parts = glob.split('/');
			// A literal hidden directory is excluded from Code Style even after wildcard path segments.
			if (parts.slice(0, -1).some(part => part.startsWith('.') && part !== '.' && part !== '..' && !globSyntax.test(part))) { continue; }
			const component = parts[0] === '**' ? parts[1] : undefined;
			// Default excludes (.git, node_modules, etc.) are outside the provider's admissible inputs.
			if (component && !globSyntax.test(component) && paths.excludedDirectory(path.join(source.root, component))) { continue; }
			const special = parts.findIndex(part => globSyntax.test(part));
			const prefix = (special < 0 ? parts : parts.slice(0, special)).join('/');
			const anchor = path.resolve(base, prefix || '.');
			if (!sameOrUnder(anchor, source.root) && !sameOrUnder(source.root, anchor)) { continue; }
			if (sameOrUnder(anchor, source.root) && paths.excludedDirectory(anchor)) { continue; }
			uncertain.add(sameOrUnder(anchor, source.root) ? anchor : source.root);
		}
	}
	return [...uncertain];
}

export function settingsObservation(project: ProjectRef, watching: boolean) {
	const paths = sourceInputs(project).paths;
	const roots = paths.roots;
	const unobservedRoots = watching ? uncertainWatchRoots(project.root, paths) : roots.map(s => s.root);
	const byKey = new Map(roots.map(s => [s.key, s.root]));
	return {
		unobservedRoots,
		route(key: string) {
			const root = byKey.get(key);
			return !!root && watching && !unobservedRoots.some(r => sameOrUnder(root, r) || sameOrUnder(r, root));
		},
		target(uri: string) {
			const file = vscode.Uri.parse(uri).fsPath;
			return watching && !!file && !unobservedRoots.some(r => sameOrUnder(file, r));
		},
	};
}
