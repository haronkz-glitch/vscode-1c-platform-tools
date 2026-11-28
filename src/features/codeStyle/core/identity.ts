import { compareText } from './stableIdentity';
import { normalizeLocation } from './normalizeIssues';
export { compareText, stableHash, stableIssueId } from './stableIdentity';
import * as vscode from 'vscode';
import * as path from 'node:path';
import { directoryKey, sameOrUnder } from '../../../shared/projectLayout';
import type { IssueLocation, ProjectRef, SourceRef, TargetDescriptor } from './types';

export const keyOfPath = (file: string): string => directoryKey(file);
/** Normalize file URI spelling and Windows path case for indexing and dependency tracking. */
export function canonicalFileUri(uri: string): string {
	const parsed = vscode.Uri.parse(uri, true);
	if (parsed.scheme !== 'file') { throw new Error('Ожидается файловый URI.'); }
	return vscode.Uri.file(directoryKey(parsed.fsPath)).toString();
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

export function within(file: string, root: string): boolean {
	return sameOrUnder(file, root);
}
export function safeResolve(root: string, candidate: string): string {
	const resolved = path.resolve(root, candidate);
	if (!within(resolved, root)) {
		throw new Error('Путь выходит за границу источника.');
	}
	return resolved;
}
export function normalizeIssueLocation(location: IssueLocation): IssueLocation {
	return normalizeLocation(location, canonicalFileUri);
}
export function targetCompare(a: TargetDescriptor, b: TargetDescriptor): number {
	return compareText(a.sourceKey, b.sourceKey) || compareText(a.targetKey, b.targetKey);
}
