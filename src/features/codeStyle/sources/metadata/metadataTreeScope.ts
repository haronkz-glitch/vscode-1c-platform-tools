import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { MetadataTreeScope } from '../../../metadata/metadataTreeService';
import type { ProjectRef, SourceRef } from '../../contracts/targets';
import { keyOfPath } from '../../core/identity';
import type { PreparedProjectSources, TrustedRoots } from '../project/projectSource';

/** EdtLayout.projects probes the workspace and its immediate children, including projects outside our layout. */
async function hasAutomaticEdtProject(root: string): Promise<boolean> {
	const isEdt = async (dir: string) => {
		try { return (await fs.stat(path.join(dir, 'src', 'Configuration', 'Configuration.mdo'))).isFile(); }
		catch (error) {
			if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) { return false; }
			throw error;
		}
	};
	if (await isEdt(root)) { return true; }
	const children = await fs.readdir(root, { withFileTypes: true });
	const directories = children.filter(child => child.isDirectory() || child.isSymbolicLink());
	return (await Promise.all(directories.map(child => isEdt(path.join(root, child.name))))).some(Boolean);
}

export interface TreeRoute {
	readonly anchor?: SourceRef;
	readonly roots: SourceRef[];
}

export class TreeValidationError extends Error {
	constructor(readonly failures: ReadonlyMap<SourceRef, unknown>) {
		super(String(failures.values().next().value));
	}
}

/** Designer accepts one configuration per call. EDT accepts an explicit configuration or extension as its anchor. */
export function treeRoutes(selected: readonly SourceRef[], primary: SourceRef | undefined): TreeRoute[] {
	const routes: TreeRoute[] = [];
	for (const format of ['designer', 'edt'] as const) {
		const configurations = selected.filter(s => s.format === format && s.kind === 'configuration');
		const extensions = selected.filter(s => s.format === format && s.kind === 'extension');
		const anchor = configurations.find(s => s === primary) ?? configurations[0] ?? (format === 'edt' ? extensions[0] : undefined);
		if (!anchor && !extensions.length) { continue; }
		routes.push({ anchor, roots: [...(anchor && anchor.kind === 'configuration' ? [anchor] : []), ...extensions] });
		for (const configuration of configurations) {
			if (configuration !== anchor) { routes.push({ anchor: configuration, roots: [configuration] }); }
		}
	}
	routes[0]?.roots.push(...selected.filter(s => s.kind === 'processor' || s.kind === 'report'));
	return routes;
}

export async function treeScope(project: ProjectRef, route: TreeRoute, paths: PreparedProjectSources,
	trusted: TrustedRoots): Promise<MetadataTreeScope> {
	const { roots, anchor } = route;
	let projectRoot = project.root;
	if (!anchor && (paths.roots.some(s => s.format === 'edt') || await hasAutomaticEdtProject(projectRoot))) {
		projectRoot = roots[0].root;
		await paths.ownedPath(projectRoot, roots[0], trusted);
		if (await hasAutomaticEdtProject(projectRoot)) {
			throw new Error('Нельзя ограничить автоматический выбор EDT для расширений конфигуратора: ' + projectRoot);
		}
	}
	const directory = (s: SourceRef): string => {
		const dir = s.format === 'edt' && (s.kind === 'configuration' || s.kind === 'extension') ? path.dirname(s.root) : s.root;
		return path.relative(projectRoot, dir).split(path.sep).join('/') || '.';
	};
	const owned = new Map(roots.map(s => [s.root, s.key]));
	return {
		projectRoot, sourceKeys: roots.map(s => s.key), roots: [...owned.keys()],
		dirs: { cf: anchor && directory(anchor), cfeDirs: roots.filter(s => s !== anchor && s.kind === 'extension').map(directory),
			epfDirs: roots.filter(s => s.kind === 'processor').map(directory), erfDirs: roots.filter(s => s.kind === 'report').map(directory) },
		includes: (root, file) => !paths.excludedDirectory(file) && paths.sourceForPathKey(keyOfPath(file))?.key === owned.get(root),
		validate: async () => {
			const current = await paths.trustedRoots(trusted);
			const results = await Promise.allSettled(roots.map(async source => {
				paths.resolve(source.root).checkRoot(source, current);
				await paths.ensureSafeFile(source.entry, source, current);
			}));
			const failures = new Map<SourceRef, unknown>();
			results.forEach((result, index) => {
				if (result.status === 'rejected') { failures.set(roots[index], result.reason); }
			});
			if (failures.size) { throw new TreeValidationError(failures); }
		},
	};
}
