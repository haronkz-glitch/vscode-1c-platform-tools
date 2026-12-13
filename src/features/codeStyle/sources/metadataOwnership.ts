import * as path from 'node:path';
import { externalEntry } from '../../../shared/projectLayout';
import { edtBaseProjectOf } from '../../edt/edtSourceBridge';
import { edtProjectName } from '../../edt/edtRunner';
import type { ProjectRef, SourceRef, TargetDescriptor } from '../core/types';
import { filePath, prepareProjectSources, sameFile, type PreparedProjectSources } from './projectSource';

export function bslSource(project: ProjectRef, target: TargetDescriptor, paths = prepareProjectSources(project)): SourceRef | undefined {
	const file = filePath(target.uri);
	const source = file && paths.sourceForFile(file);
	return target.sourceKind === 'bsl' && target.projectKey === project.key && source && source.key === target.sourceKey &&
		sameFile(target.sourceRoot, source.root) ? source : undefined;
}

export function baseConfiguration(project: ProjectRef, source: SourceRef, paths: PreparedProjectSources): SourceRef | undefined {
	const candidates = paths.roots.filter(root => root.kind === 'configuration' && root.format === source.format);
	if (source.format !== 'edt') { return candidates.length === 1 ? candidates[0] : undefined; }
	if (!candidates.length) { return undefined; }
	const external = [...project.layout.processors, ...project.layout.reports, ...project.layout.testProcessors]
		.find(entry => sameFile(externalEntry(entry), source.entry));
	const directory = source.kind === 'extension' ? path.dirname(source.root) : external?.dir;
	if (!directory) { return undefined; }
	const base = edtBaseProjectOf(directory, {
		configurations: candidates.map(root => path.dirname(root.root)), projectName: edtProjectName, strict: true,
	});
	return base ? candidates.find(root => sameFile(path.dirname(root.root), base)) : undefined;
}

export function compositionSources(project: ProjectRef, source: SourceRef, paths: PreparedProjectSources, local?: string) {
	const base = source.kind === 'configuration' ? source : baseConfiguration(project, source, paths);
	const roots = base ? [base] : source.kind === 'extension' ? [source] : [];
	const unconfirmedSources = new Set<string>();
	for (const root of paths.roots) {
		if (!base || root.kind !== 'extension' || root.format !== base.format || local && root.key !== local) { continue; }
		const owner = baseConfiguration(project, root, paths);
		if (!owner) { unconfirmedSources.add(root.key); }
		else if (owner.key === base.key) { roots.push(root); }
	}
	return { roots: local ? roots.filter(root => root.key === local) : roots, unconfirmedSources };
}
