import * as path from 'node:path';
import { externalEntry, sourceEntry } from '../../../../shared/projectLayout';
import { keyOfPath } from '../../core/identity';
import type { ProjectRef, SourceRef } from '../../contracts/targets';
import type { SourceSettingsState } from '../../core/types';
import { projectByExplicitRoot, sourceRoots } from './projectSource';

export async function resolveSettingsProject(root: string): Promise<ProjectRef> {
	const project = path.isAbsolute(root) && await projectByExplicitRoot(root);
	if (!project) { throw new Error('Проект отсутствует среди известных проектов и кандидатов.'); }
	return project;
}

export function describeSources(project: ProjectRef, disabled: readonly string[], roots: readonly SourceRef[] = sourceRoots(project)): SourceSettingsState {
	const layout = project.layout;
	const names = new Map<string, string>();
	const primary = layout.configuration && keyOfPath(sourceEntry(layout.configuration));
	for (const root of [layout.configuration, ...layout.extensions, ...layout.testExtensions, ...layout.others]) {
		if (root) { names.set(keyOfPath(sourceEntry(root)), root.name.trim() || path.basename(root.dir) || root.dir); }
	}
	for (const root of [...layout.processors, ...layout.reports, ...layout.testProcessors]) {
		names.set(keyOfPath(externalEntry(root)), root.name.trim() || path.basename(root.dir) || root.dir);
	}
	const off = new Set(disabled);
	return { projectKey: project.key, sources: roots.map(({ key, ...source }) => {
		const entry = keyOfPath(source.entry);
		return { ...source, sourceKey: key, name: names.get(entry) ?? source.root,
			primary: source.kind === 'configuration' && entry === primary, enabled: !off.has(key) };
	}) };
}
