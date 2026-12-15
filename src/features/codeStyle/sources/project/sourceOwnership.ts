import { createCache } from '../../cache/cache';
import * as path from 'node:path';
import { externalEntry } from '../../../../shared/projectLayout';
import { edtBaseProjectOf } from '../../../edt/edtSourceBridge';
import { edtProjectName } from '../../../edt/edtRunner';
import type { ProjectRef, SourceRef, TargetDescriptor } from '../../contracts/targets';
import { filePath, prepareProjectSources, sameFile, type PreparedProjectSources } from './projectSource';

export function bslSource(project: ProjectRef, target: TargetDescriptor, paths = prepareProjectSources(project)): SourceRef | undefined {
	const file = filePath(target.uri);
	const source = file && paths.sourceForFile(file);
	return target.sourceKind === 'bsl' && target.projectKey === project.key && source && source.key === target.sourceKey &&
		sameFile(target.sourceRoot, source.root) ? source : undefined;
}

export function edtProjectDirectory(project: ProjectRef, source: SourceRef): string | undefined {
	if (source.kind === 'configuration' || source.kind === 'extension') { return path.dirname(source.root); }
	return [...project.layout.processors, ...project.layout.reports, ...project.layout.testProcessors]
		.find(entry => sameFile(externalEntry(entry), source.entry))?.dir;
}

export function baseConfigurations(project: ProjectRef, paths: PreparedProjectSources, format: SourceRef['format']) {
	const candidates = paths.roots.filter(root => root.kind === 'configuration' && root.format === format);
	const configurations = candidates.map(root => path.dirname(root.root));
	const names = createCache(edtProjectName);
	return (source: SourceRef, directory?: string): SourceRef | undefined => {
		if (format !== 'edt') { return candidates.length === 1 ? candidates[0] : undefined; }
		if (!candidates.length || source.kind === 'configuration') { return undefined; }
		directory ??= edtProjectDirectory(project, source);
		if (!directory) { return undefined; }
		const base = edtBaseProjectOf(directory, { configurations, projectName: names.getOrCompute, strict: true });
		return base ? candidates[configurations.indexOf(base)] : undefined;
	};
}

export function baseConfiguration(project: ProjectRef, source: SourceRef, paths: PreparedProjectSources): SourceRef | undefined {
	return baseConfigurations(project, paths, source.format)(source);
}

export function compositionSources(project: ProjectRef, source: SourceRef, paths: PreparedProjectSources, local?: string) {
	const resolveBase = baseConfigurations(project, paths, source.format);
	const base = source.kind === 'configuration' ? source : resolveBase(source);
	const roots = base ? [base] : source.kind === 'extension' ? [source] : [];
	const unconfirmedSources = new Set<string>();
	for (const root of paths.roots) {
		if (!base || root.kind !== 'extension' || root.format !== base.format || local && root.key !== local) { continue; }
		const owner = root.key === source.key ? base : resolveBase(root);
		if (!owner) { unconfirmedSources.add(root.key); }
		else if (owner.key === base.key) { roots.push(root); }
	}
	return { roots: local ? roots.filter(root => root.key === local) : roots, unconfirmedSources };
}
