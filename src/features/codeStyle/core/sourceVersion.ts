import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { canonicalFileUri } from './identity';
import { fileStatVersion } from '../../../shared/fileVersion';
import type { TargetDescriptor } from '../contracts/targets';
export { freezeSnapshot } from './freezeSnapshot';

import { SourceDataError, sourceError } from './sourceError';
export { SourceDataError, sourceError } from './sourceError';
export function assertSaved(uri: string): void {
	assertSavedCanonical(canonicalFileUri(uri));
}
export function assertSavedCanonical(key: string): void {
	if (vscode.workspace.textDocuments.some((document) =>
		document.isDirty && document.uri.scheme === 'file' && canonicalFileUri(document.uri.toString()) === key)) {
		throw new SourceDataError('dirtySource', 'Документ содержит несохранённые изменения.');
	}
}
export function bslSourceVersion(target: TargetDescriptor): string {
	if (!target.sourceVersion) { throw new SourceDataError('sourceReadFailed', 'У BSL-цели отсутствует исходная версия.'); }
	return target.sourceVersion;
}
/** File metadata is a cheap source revision. No full BSL read for descriptor-only rules. */
export function persistedVersion(uri: string, option?: boolean | import('../contracts/inputs').Usage): Promise<string>;
export function persistedVersion(uri: string, allowDirty: boolean, optional: true): Promise<string | null>;
export async function persistedVersion(uri: string, option: boolean | import('../contracts/inputs').Usage = false, optional = false): Promise<string | null> {
	const allowDirty = option === true;
	const canonical = canonicalFileUri(uri);
	if (!allowDirty) { assertSavedCanonical(canonical); }
	const parsed = vscode.Uri.parse(canonical);
	let stat: import('node:fs').BigIntStats;
	try { stat = await fs.stat(parsed.fsPath, { bigint: true }); }
	catch (error) {
		if (!optional || (error as NodeJS.ErrnoException).code !== 'ENOENT') { throw sourceError(error); }
		if (!allowDirty) { assertSavedCanonical(canonical); }
		return null;
	}
	if (!allowDirty) { assertSavedCanonical(canonical); }
	if (!stat.isFile()) { throw new SourceDataError('unsupportedSource', 'Ожидался файл источника.'); }
	return fileStatVersion(stat);
}
/** Read the admitted file directly. Store checks the captured generation on publication. */
export async function readSnapshotText(uri: string): Promise<string> {
	const resource = vscode.Uri.parse(uri);
	const bytes = await fs.readFile(resource.fsPath);
	return vscode.workspace.decode(bytes, { uri: resource });
}
