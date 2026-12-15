import * as path from 'node:path';
import { keyOfPath } from '../../core/identity';
import type { ProjectRef } from '../../contracts/targets';
import { baseConfigurations, edtProjectDirectory } from './sourceOwnership';
import type { PreparedProjectSources } from './projectSource';

export function edtBindings(project: ProjectRef, paths: PreparedProjectSources) {
	const files = new Map<string, { directory: string; pattern: string }>();
	const owners = new Map<string, string | undefined>();
	const roots = paths.roots.filter(root => root.format === 'edt');
	if (roots.some(root => root.kind !== 'configuration')) {
		const resolveBase = baseConfigurations(project, paths, 'edt');
		for (const root of roots) {
			const directory = edtProjectDirectory(project, root);
			if (!directory) { continue; }
			const pattern = root.kind === 'configuration' ? '.project' : 'DT-INF/PROJECT.PMF';
			files.set(keyOfPath(path.join(directory, pattern)), { directory, pattern });
			if (root.kind !== 'configuration') { owners.set(root.key, resolveBase(root, directory)?.key); }
		}
	}
	return { files, owners };
}

export function changedBindings(paths: PreparedProjectSources, before: ReturnType<typeof edtBindings>, after: ReturnType<typeof edtBindings>) {
	const affected = new Set<string>();
	for (const root of paths.roots) {
		const previous = before.owners.get(root.key), current = after.owners.get(root.key);
		if (previous === current) { continue; }
		affected.add(root.key);
		if (root.kind !== 'extension') { continue; }
		// Неподтверждённый владелец расширения влияет на полноту состава каждой потенциальной базы.
		if (!previous || !current) {
			for (const base of paths.roots) {
				if (base.format === 'edt' && base.kind === 'configuration') { affected.add(base.key); }
			}
		} else {
			affected.add(previous);
			affected.add(current);
		}
	}
	return affected;
}
