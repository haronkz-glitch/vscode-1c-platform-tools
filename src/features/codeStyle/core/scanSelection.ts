import { isMetadataFile, roleRightsOwner } from '../sources/project/metadataFilePaths';
import * as path from 'node:path';
import { filePath, fileUri, prepareProjectSources } from '../sources/project/projectSource';
import { canonicalFileUri, keyOfPath } from './identity';
import type { ChangedTargets } from './checkScope';
import { SOURCE_KINDS, type CodeStyleError, type ProjectRef, type SourceKind, type TargetDescriptor } from '../contracts/targets';
import type { RuleDefinition } from '../contracts/rule';
import type { ScanScope } from './types';

export function scanFileKind(file: string) {
	if (/\.bsl$/i.test(file)) { return 'bsl'; }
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
	const paths = prepareProjectSources(project);
	if (requested.mode === 'partial' && requested.files?.length) {
		// All selectors, coverage and missing-target checks operate on the same Role descriptor.
		requested = { ...requested, files: requested.files.map(uri => {
			const file = filePath(uri);
			if (!file || !/[\\/]Rights\.(xml|rights)$/i.test(file)) { return uri; }
			const source = paths.sourceForFile(file);
			const owner = source && roleRightsOwner(source, file);
			return owner && paths.sourceForFile(owner)?.key === source?.key ? fileUri(owner) : uri;
		}) };
	}
	const scanTarget = (key: string) => scanTargetPath(key, file => paths.sourceForFile(file)?.key);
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
			const descriptor = scanTarget(target);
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
		scanTarget,
		coverageSelectors(kind: SourceKind, route: { scope: ScanScope; sourceKeys: readonly string[] }) {
			if (route.scope.mode === 'full') { return; }
			const bySource = new Map(route.sourceKeys.map(key => [key, new Map<string, Set<string> | undefined>()]));
			for (const uri of route.scope.files ?? []) {
				const file = filePath(uri);
				if (!file || scanFileKind(file) !== kind) { continue; }
				const owner = paths.sourceForFile(file);
				if (owner) { bySource.get(owner.key)?.set(canonicalFileUri(uri), undefined); }
			}
			for (const key of route.scope.targetKeys ?? []) {
				const target = scanTarget(key);
				if (target?.kind === kind) { bySource.get(target.sourceKey)?.set(canonicalFileUri(fileUri(target.file)), undefined); }
			}
			for (const { ruleId, targetKey } of route.scope.pairs ?? []) {
				const target = scanTarget(targetKey);
				if (target?.kind !== kind) { continue; }
				const selectors = bySource.get(target.sourceKey);
				if (!selectors) { continue; }
				const uri = canonicalFileUri(fileUri(target.file));
				if (!selectors.has(uri)) { selectors.set(uri, new Set()); }
				selectors.get(uri)?.add(ruleId);
			}
			return bySource;
		},
		missing(scope: ScanScope, targets: readonly TargetDescriptor[]): CodeStyleError[] {
			if (scope.mode !== 'partial') { return []; }
			const foundFiles = new Set(targets.map(target => canonicalFileUri(target.uri)));
			const foundTargets = new Set(targets.map(target => target.targetKey));
			const errors: CodeStyleError[] = [];
			for (const uri of scope.files ?? []) {
				const normalized = tryFileUri(uri);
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
