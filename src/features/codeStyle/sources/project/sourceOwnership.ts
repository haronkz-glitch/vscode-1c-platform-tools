import { formAt } from '../forms/formPaths';
import { targetKeyOf } from '../../core/identity';
import { sourceInputs } from '../freshness/inputs';
import { createCache, createWeakCache } from '../../cache/cache';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { externalEntry } from '../../../../shared/projectLayout';
import { baseProjectOfManifest, samePath } from '../../../edt/edtSourceBridge';
import type { ProjectRef, SourceRef, TargetDescriptor } from '../../contracts/targets';
import { filePath, sameFile, type PreparedProjectSources } from './sourcePaths';

export function bslSource(project: ProjectRef, target: TargetDescriptor, paths = sourceInputs(project).paths): SourceRef | undefined {
	const accepted = sourceInputs(project).descriptors.get(target);
	if (accepted) { return accepted.source; }
	const file = filePath(target.uri);
	const source = file && paths.sourceForFile(file);
	if (!file || !source || source.key !== target.sourceKey || target.projectKey !== project.key || !sameFile(target.sourceRoot, source.root)) {
		return undefined;
	}
	if (target.sourceKind === 'bsl') { return source; }
	if (target.sourceKind !== 'form' || !target.form || !target.metadata || target.targetKey !== targetKeyOf(source, 'form', file) ||
		!sameFile(target.metadata.configurationFile, source.entry) || !sameFile(target.metadata.objectFile, file)) { return undefined; }
	return formAt(source, file)?.role === 'content' ? source : undefined;
}

export function edtProjectDirectory(project: ProjectRef, source: SourceRef): string | undefined {
	if (source.kind === 'configuration' || source.kind === 'extension') { return path.dirname(source.root); }
	return [...project.layout.processors, ...project.layout.reports, ...project.layout.testProcessors]
		.find(entry => sameFile(externalEntry(entry), source.entry))?.dir;
}

function edtProjectName(directory: string) {
	try {
		const description = readFileSync(path.join(directory, '.project'), 'utf8');
		return description.match(/<name>([^<]+)<\/name>/)?.[1]?.trim() || path.basename(directory);
	} catch { return path.basename(directory); }
}

function strictEdtBase(projectDir: string, configurations: readonly string[], projectName: (dir: string) => string): string | undefined {
	if (configurations.some(dir => samePath(dir, projectDir))) { return undefined; }
	let named: string | undefined;
	try { named = baseProjectOfManifest(readFileSync(path.join(projectDir, 'DT-INF', 'PROJECT.PMF'), 'utf8')); }
	catch { /* Without a manifest the extension is matched by its directory name. */ }
	const matches = named === undefined
		? configurations.filter(dir => path.basename(projectDir).startsWith(path.basename(dir) + '.'))
		: configurations.filter(dir => projectName(dir) === named);
	return matches.length === 1 ? matches[0] : undefined;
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
		const base = strictEdtBase(directory, configurations, names.getOrCompute);
		return base ? candidates[configurations.indexOf(base)] : undefined;
	};
}

const bindings = createWeakCache((project: ProjectRef) => {
	const { paths } = sourceInputs(project);
	const resolve = baseConfigurations(project, paths, 'edt');
	return createCache((source: SourceRef) => resolve(source));
});

export function baseConfiguration(project: ProjectRef, source: SourceRef, paths: PreparedProjectSources): SourceRef | undefined {
	return source.format === 'edt' ? bindings.getOrCompute(project).getOrCompute(source) :
		baseConfigurations(project, paths, source.format)(source);
}

export function compositionSources(project: ProjectRef, source: SourceRef, paths: PreparedProjectSources, local?: string) {
	const resolveBase = source.format === 'edt' ? bindings.getOrCompute(project).getOrCompute :
		baseConfigurations(project, paths, source.format);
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
