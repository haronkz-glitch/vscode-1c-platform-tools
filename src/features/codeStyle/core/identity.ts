import { createHash } from 'node:crypto';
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
	`${project.key}|${root.kind}|${root.format}|${keyOfPath(root.root)}`;
export const targetKeyOf = (source: Pick<SourceRef, 'key'>, kind: string, uri: string): string =>
	`${source.key}|${kind}|${keyOfPath(uri)}`;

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
export function normalizeIssueLocation({ uri, range }: IssueLocation): IssueLocation {
	const { start, end } = range;
	const first = { line: start.line, character: start.character };
	const last = { line: end.line, character: end.character };
	if (typeof uri !== 'string' || !uri.startsWith('file:') ||
		![first.line, first.character, last.line, last.character].every(n => Number.isSafeInteger(n) && n >= 0) ||
		last.line < first.line || (last.line === first.line && last.character < first.character)) {
		throw new Error('Правило вернуло некорректную локацию.');
	}
	return { uri: canonicalFileUri(uri), range: { start: first, end: last } };
}
export function stableHash(...parts: readonly string[]): string {
	return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
}
export function stableIssueId(ruleId: string, target: TargetDescriptor, anchor: string, occurrence: number): string {
	return stableHash(target.projectKey, target.sourceKey, target.targetKey, ruleId, anchor, String(occurrence));
}
export function compareText(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}
export function targetCompare(a: TargetDescriptor, b: TargetDescriptor): number {
	return compareText(a.sourceKey, b.sourceKey) || compareText(a.targetKey, b.targetKey);
}
