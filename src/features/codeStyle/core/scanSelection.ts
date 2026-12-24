import { isFormContentPath } from '../sources/forms/formPaths';
import { isMetadataFile, roleRightsOwner } from '../sources/project/metadataFilePaths';
import * as path from 'node:path';
import { filePath, fileUri, type ResolvedSourcePath } from '../sources/project/sourcePaths';
import { sourceInputs } from '../sources/freshness/inputs';
import { canonicalFileUri, keyOfPath, originalBslUris } from './identity';
import type { ChangedTargets } from './checkScope';
import { SOURCE_KINDS, type CodeStyleError, type ProjectRef, type SourceKind, type TargetDescriptor } from '../contracts/targets';
import type { RuleDefinition } from '../contracts/rule';
import type { ScanScope } from './types';

export function scanFileKind(file: string) {
	if (/\.bsl$/i.test(file)) { return 'bsl'; }
	if (isFormContentPath(file)) { return 'form'; }
	if (isMetadataFile(file)) { return 'metadata'; }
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

function tryFileUri(uri: string): string | undefined {
	try { return canonicalFileUri(uri); } catch { return undefined; }
}

export function prepareRuleSelection(scope: ScanScope, selected: readonly RuleDefinition[]) {
	const files = scope.mode === 'partial' && scope.files?.length ? new Set(scope.files.map(tryFileUri)) : undefined;
	const targets = scope.mode === 'partial' && scope.targetKeys?.length ? new Set(scope.targetKeys) : undefined;
	const ruleIds = scope.ruleIds && new Set(scope.ruleIds);
	let pairs: Map<string, Set<string>> | undefined;
	for (const { targetKey, ruleId } of scope.pairs ?? []) {
		pairs ??= new Map();
		const rules = pairs.get(targetKey) ?? new Set<string>();
		rules.add(ruleId);
		pairs.set(targetKey, rules);
	}
	return (target: TargetDescriptor) => {
		const uri = files && tryFileUri(target.uri);
		const direct = scope.mode === 'full' || (uri && files?.has(uri)) || targets?.has(target.targetKey);
		const paired = pairs?.get(target.targetKey);
		return selected.filter(rule => rule.sourceKinds.includes(target.sourceKind) &&
			((direct && (!ruleIds || ruleIds.has(rule.id))) || paired?.has(rule.id)));
	};
}

/** Resolve owners against every logical root once, including disabled, nested sources. */
export function resolveScanSelection(project: ProjectRef, requested: ScanScope, changed?: ChangedTargets) {
	const { paths } = sourceInputs(project);
	const resolved = new Map<string, ResolvedSourcePath>();
	const files = new Map<string, { uri: string; owner?: string; kind?: SourceKind }>();
	const targets = new Map<string, ReturnType<typeof scanTargetPath>>();
	const scanTarget = (key: string) => {
		if (!targets.has(key)) {
			targets.set(key, scanTargetPath(key, file => {
				const candidate = paths.resolve(file);
				resolved.set(key, candidate);
				return candidate.source?.key;
			}));
		}
		return targets.get(key);
	};
	const known = new Map(paths.roots.map(root => [root.key, root]));
	const explicit = requested.sourceKeys && new Set(requested.sourceKeys);
	const unknown = requested.sourceKeys?.filter(key => !known.has(key)) ?? [];
	const owners = new Set<string>();
	const excludedFiles = new Set<string>(), excludedTargets = new Set<string>();
	if (requested.mode === 'partial') {
		const selected = requested.files?.map(uri => {
			const file = filePath(uri, true);
			if (!file) { return uri; }
			let candidate = paths.resolve(file);
			const source = candidate.source;
			if (source && /[\\/]Rights\.(xml|rights)$/i.test(file)) {
				const role = roleRightsOwner(source, file);
				const owner = role && paths.resolve(role);
				if (owner && owner.source?.key === source.key) {
					candidate = owner;
					uri = fileUri(owner.file);
				}
			}
			const kind = scanFileKind(candidate.file);
			resolved.set(uri, candidate);
			files.set(uri, { uri: candidate.uri, owner: source?.key, kind });
			if (source) {
				if (changed && kind && !changed.allowsFile(source, kind, candidate.file)) { excludedFiles.add(uri); }
				else { owners.add(source.key); }
			}
			return uri;
		});
		if (selected) { requested = { ...requested, files: selected }; }
		for (const pair of requested.pairs ?? []) {
			const uri = originalBslUris.get(pair);
			const file = uri && filePath(uri, true);
			const target = file && scanTarget(pair.targetKey);
			if (file && target && target.kind === 'bsl' && keyOfPath(file) === target.file) {
				resolved.set(pair.targetKey, paths.resolve(file));
			}
		}
		for (const target of new Set([...(requested.targetKeys ?? []), ...(requested.pairs ?? []).map(pair => pair.targetKey)])) {
			const descriptor = scanTarget(target);
			if (!descriptor) { continue; }
			const { file, sourceKey, kind } = descriptor;
			if (changed && kind === scanFileKind(file) && !changed.allowsFile(known.get(sourceKey)!, kind, file)) {
				excludedTargets.add(target);
			} else { owners.add(sourceKey); }
		}
	}
	const candidates = [...known.keys()].filter(key => (!explicit || explicit.has(key)) &&
		(requested.mode !== 'partial' || owners.has(key)));
	return {
		unknown, resolved,
		scanTarget,
		coverageSelectors(kind: SourceKind, route: { scope: ScanScope; sourceKeys: readonly string[] }) {
			if (route.scope.mode === 'full') { return; }
			const bySource = new Map(route.sourceKeys.map(key => [key, new Map<string, Set<string> | undefined>()]));
			for (const uri of route.scope.files ?? []) {
				const file = files.get(uri);
				if (file?.owner && file.kind === kind) { bySource.get(file.owner)?.set(file.uri, undefined); }
			}
			for (const key of route.scope.targetKeys ?? []) {
				const target = scanTarget(key);
				if (target?.kind === kind) { bySource.get(target.sourceKey)?.set(fileUri(target.file), undefined); }
			}
			for (const { ruleId, targetKey } of route.scope.pairs ?? []) {
				const target = scanTarget(targetKey);
				if (target?.kind !== kind) { continue; }
				const selectors = bySource.get(target.sourceKey);
				if (!selectors) { continue; }
				const uri = fileUri(target.file);
				if (!selectors.has(uri)) { selectors.set(uri, new Set()); }
				selectors.get(uri)?.add(ruleId);
			}
			return bySource;
		},
		missing(scope: ScanScope, found: readonly TargetDescriptor[]): CodeStyleError[] {
			if (scope.mode !== 'partial') { return []; }
			const foundFiles = new Set(found.map(target => canonicalFileUri(target.uri)));
			const foundTargets = new Set(found.map(target => target.targetKey));
			const errors: CodeStyleError[] = [];
			for (const uri of scope.files ?? []) {
				const normalized = files.get(uri)?.uri;
				if (!normalized) {
					errors.push({ code: 'unsupportedSource', projectKey: project.key, message: 'Ожидался файловый URI: ' + uri });
				} else if (!foundFiles.has(normalized)) {
					errors.push({ code: 'unknownTarget', projectKey: project.key, sourceKey: files.get(uri)?.owner,
						message: 'Файл не найден в выбранных источниках: ' + uri });
				}
			}
			for (const targetKey of [...(scope.targetKeys ?? []), ...(scope.pairs ?? []).map(pair => pair.targetKey)]) {
				if (!foundTargets.has(targetKey)) {
					errors.push({ code: 'unknownTarget', projectKey: project.key, sourceKey: targets.get(targetKey)?.sourceKey, targetKey,
						message: 'Цель не найдена в выбранном источнике.' });
				}
			}
			return errors;
		},
		select(enabled: (key: string) => boolean) {
			const allowed = (owner?: string) => !owner || enabled(owner);
			const scope = requested.mode === 'full' ? requested : { ...requested,
				files: requested.files?.filter(uri => allowed(files.get(uri)?.owner) && !excludedFiles.has(uri)),
				targetKeys: requested.targetKeys?.filter(key => allowed(targets.get(key)?.sourceKey) && !excludedTargets.has(key)),
				pairs: requested.pairs?.filter(pair => allowed(targets.get(pair.targetKey)?.sourceKey) && !excludedTargets.has(pair.targetKey)),
			};
			return { scope, sourceKeys: candidates.filter(enabled) };
		},
	};
}
