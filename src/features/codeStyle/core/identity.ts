import * as path from 'node:path';
import { compareText } from './stableIdentity';
export { compareText, stableHash, stableHashParts, stableIssueId } from './stableIdentity';
import { sourcePlatform } from './sourcePlatform';
import { directoryKey } from '../../../shared/projectLayout';
import type { ScanPair } from './types';
import type { ProjectRef, SourceRef, TargetDescriptor } from '../contracts/targets';

export const keyOfPath = (file: string): string => directoryKey(file);
export const pathKeyPrefix = (key: string): string => key.endsWith(path.sep) ? key : key + path.sep;
/** Normalize file URI spelling and Windows path case for indexing and dependency tracking. */
export function canonicalFileUri(uri: string): string {
	const parsed = sourcePlatform.filePath(uri, true);
	if (!parsed) { throw new Error('Ожидается файловый URI.'); }
	return sourcePlatform.fileUri(directoryKey(parsed));
}
export const projectKeyOf = (root: string): string => directoryKey(root);
export const sourceKeyOf = (project: Pick<ProjectRef, 'key'>, root: Pick<SourceRef, 'kind' | 'format' | 'root'>): string =>
	sourceKeyOfPathKey(project, root, keyOfPath(root.root));
export const sourceKeyOfPathKey = (project: Pick<ProjectRef, 'key'>, root: Pick<SourceRef, 'kind' | 'format'>, rootKey: string): string =>
	`${project.key}|${root.kind}|${root.format}|${rootKey}`;
export const targetKeyOf = (source: Pick<SourceRef, 'key'>, kind: string, uri: string): string =>
	targetKeyOfPathKey(source, kind, keyOfPath(uri));
export const targetKeyOfPathKey = (source: Pick<SourceRef, 'key'>, kind: string, fileKey: string): string =>
	`${source.key}|${kind}|${fileKey}`;

// Keep the spelling needed for module names without exposing a path in public scan selectors.
export const originalBslUris = new WeakMap<ScanPair, string>();

export function retryPair(pair: ScanPair): ScanPair {
	const selected = { ruleId: pair.ruleId, targetKey: pair.targetKey };
	const uri = originalBslUris.get(pair);
	if (uri) { originalBslUris.set(selected, uri); }
	return selected;
}

export function targetCompare(a: TargetDescriptor, b: TargetDescriptor): number {
	return compareText(a.sourceKey, b.sourceKey) || compareText(a.targetKey, b.targetKey);
}
