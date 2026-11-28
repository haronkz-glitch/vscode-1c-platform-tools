import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { canonicalFileUri } from './identity';
import { fileStatVersion } from '../../../shared/fileVersion';
import type { TargetDescriptor } from './types';
export { freezeSnapshot } from './freezeSnapshot';

/** Source read failures must not become ordinary rule failures. */
export class SourceDataError extends Error {
	constructor(readonly code: string, message: string) {
		super(message);
		this.name = 'SourceDataError';
	}
}
export function sourceError(error: unknown, code = 'sourceReadFailed'): SourceDataError {
	if (error instanceof SourceDataError) { return error; }
	return new SourceDataError(code, error instanceof Error ? error.message : String(error));
}
export function assertSaved(uri: string): void {
	const key = canonicalFileUri(uri);
	if (vscode.workspace.textDocuments.some((document) =>
		document.uri.scheme === 'file' && canonicalFileUri(document.uri.toString()) === key && document.isDirty)) {
		throw new SourceDataError('dirtySource', 'Документ содержит несохранённые изменения.');
	}
}
export function bslSourceVersion(target: TargetDescriptor): string {
	if (!target.sourceVersion) { throw new SourceDataError('sourceReadFailed', 'У BSL-цели отсутствует исходная версия.'); }
	return target.sourceVersion;
}
/** Compare against the same target and schema revisions that supplied the tree facts. */
export async function verifyDescriptorVersion(target: TargetDescriptor, allowDirty = false): Promise<string> {
	const metadata = target.metadata;
	const targetVersion = await persistedVersion(target.uri, allowDirty);
	if (metadata) {
		const configUri = vscode.Uri.file(metadata.configurationFile).toString();
		const configVersion = canonicalFileUri(configUri) === canonicalFileUri(target.uri)
			? targetVersion : await persistedVersion(configUri, allowDirty);
		if (metadata.targetVersion !== targetVersion || metadata.configurationVersion !== configVersion) {
			throw new SourceDataError('staleSource', 'Изменились файлы, по которым построено описание metadata-цели.');
		}
	}
	return targetVersion;
}
/** File metadata is a cheap source revision. No full BSL read for descriptor-only rules. */
export async function persistedVersion(uri: string, allowDirty = false): Promise<string> {
	const canonical = canonicalFileUri(uri);
	if (!allowDirty) { assertSaved(canonical); }
	const parsed = vscode.Uri.parse(canonical);
	let stat: import('node:fs').BigIntStats;
	try { stat = await fs.stat(parsed.fsPath, { bigint: true }); }
	catch (error) { throw sourceError(error); }
	if (!allowDirty) { assertSaved(canonical); }
	if (!stat.isFile()) { throw new SourceDataError('unsupportedSource', 'Ожидался файл источника.'); }
	return fileStatVersion(stat);
}
/** Read an enumerated BSL target without a second stat; its batch verifies the revision. */
export async function readSnapshotText(uri: string): Promise<string> {
	assertSaved(uri);
	const resource = vscode.Uri.parse(uri);
	const bytes = await fs.readFile(resource.fsPath);
	return vscode.workspace.decode(bytes, { uri: resource });
}
/** Decode the bytes whose revision we checked, even while an editor awaits an external change. */
export async function readPersisted(uri: string, initialVersion?: string): Promise<{ text: string; version: string }> {
	const canonical = canonicalFileUri(uri);
	const start = initialVersion ?? await persistedVersion(canonical);
	const text = await readSnapshotText(canonical);
	if (await persistedVersion(canonical) !== start) {
		throw new SourceDataError('staleSource', 'Источник изменился во время чтения.');
	}
	return { text, version: start };
}
