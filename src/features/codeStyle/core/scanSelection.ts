import * as path from 'node:path';
import { filePath, prepareProjectSources } from '../sources/projectSource';
import { canonicalFileUri, keyOfPath } from './identity';
import type { ChangedTargets } from './checkScope';
import { SOURCE_KINDS, type CodeStyleError, type ProjectRef, type ScanScope, type TargetDescriptor } from './types';

export function scanFileKind(file: string) {
	if (/\.bsl$/i.test(file)) { return 'bsl'; }
	if (/\.(xml|mdo)$/i.test(file)) { return 'metadata'; }
	return undefined;
}

export function scanTargetPath(targetKey: string, sourceKeyOf: (file: string) => string | undefined) {
	// A path can contain separators as well as a complete kind marker.
	for (let end = targetKey.lastIndexOf('|'); end > 0; end = targetKey.lastIndexOf('|', end - 1)) {
		const kind = SOURCE_KINDS.find(kind => targetKey.startsWith('|' + kind + '|', end));
		if (!kind) { continue; }
		const sourceKey = targetKey.slice(0, end);
		const file = targetKey.slice(end + kind.length + 2);
		if (path.isAbsolute(file) && keyOfPath(file) === file && sourceKeyOf(file) === sourceKey) {
			return { file, sourceKey, kind };
		}
	}
}

/** Resolve owners against every logical root once, including disabled, nested sources. */
export function resolveScanSelection(project: ProjectRef, requested: ScanScope, changed?: ChangedTargets) {
	const paths = prepareProjectSources(project);
	const known = new Map(paths.roots.map(root => [root.key, root]));
	const explicit = requested.sourceKeys && new Set(requested.sourceKeys);
	const unknown = requested.sourceKeys?.filter(key => !known.has(key)) ?? [];
	const fileOwners = new Map<string, string | undefined>();
	const targetOwners = new Map<string, string | undefined>();
	const owners = new Set<string>();
	const excludedFiles = new Set<string>(), excludedTargets = new Set<string>();
	if (requested.mode === 'partial') {
		for (const uri of requested.files ?? []) {
			const file = filePath(uri);
			const source = file ? paths.sourceForFile(file) : undefined;
			const owner = source?.key;
			fileOwners.set(uri, owner);
			if (changed && source && file) {
				const kind = scanFileKind(file);
				if (kind && !changed.allowsFile(source, kind, file)) {
					excludedFiles.add(uri);
					continue;
				}
			}
			if (owner) { owners.add(owner); }
		}
		for (const target of new Set([...(requested.targetKeys ?? []), ...(requested.pairs ?? []).map(pair => pair.targetKey)])) {
			const descriptor = scanTargetPath(target, file => paths.sourceForFile(file)?.key);
			if (!descriptor) { continue; }
			const { file, sourceKey, kind } = descriptor;
			targetOwners.set(target, sourceKey);
			if (changed && kind === scanFileKind(file) && !changed.allowsFile(known.get(sourceKey)!, kind, file)) {
				excludedTargets.add(target);
			} else { owners.add(sourceKey); }
		}
	}
	const candidates = [...known.keys()].filter(key => (!explicit || explicit.has(key)) &&
		(requested.mode !== 'partial' || owners.has(key)));
	return {
		unknown,
		sourceForFile: (file: string) => paths.sourceForFile(file),
		missing(scope: ScanScope, targets: readonly TargetDescriptor[]): CodeStyleError[] {
			if (scope.mode !== 'partial') { return []; }
			const foundFiles = new Set(targets.map(target => canonicalFileUri(target.uri)));
			const foundTargets = new Set(targets.map(target => target.targetKey));
			const errors: CodeStyleError[] = [];
			for (const uri of scope.files ?? []) {
				let normalized: string | undefined;
				try { normalized = canonicalFileUri(uri); } catch { /* Report unsupported below. */ }
				if (!normalized || !filePath(normalized)) {
					errors.push({ code: 'unsupportedSource', projectKey: project.key, message: 'Ожидался файловый URI: ' + uri });
				} else if (!foundFiles.has(normalized)) {
					errors.push({ code: 'unknownTarget', projectKey: project.key, sourceKey: fileOwners.get(uri),
						message: 'Файл не найден в выбранных источниках: ' + uri });
				}
			}
			for (const targetKey of [...(scope.targetKeys ?? []), ...(scope.pairs ?? []).map(pair => pair.targetKey)]) {
				if (!foundTargets.has(targetKey)) {
					errors.push({ code: 'unknownTarget', projectKey: project.key, sourceKey: targetOwners.get(targetKey), targetKey,
						message: 'Цель не найдена в выбранном источнике.' });
				}
			}
			return errors;
		},
		select(enabled: (key: string) => boolean) {
			const allowed = (owner?: string) => !owner || enabled(owner);
			const scope = requested.mode === 'full' ? requested : { ...requested,
				files: requested.files?.filter(uri => allowed(fileOwners.get(uri)) && !excludedFiles.has(uri)),
				targetKeys: requested.targetKeys?.filter(key => allowed(targetOwners.get(key)) && !excludedTargets.has(key)),
				pairs: requested.pairs?.filter(pair => allowed(targetOwners.get(pair.targetKey)) && !excludedTargets.has(pair.targetKey)),
			};
			return { scope, sourceKeys: candidates.filter(enabled) };
		},
	};
}
