import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { canonicalFileUri } from './identity';
import { fileStatVersion } from '../../../shared/fileVersion';
import type { FileVersion, VersionCheck } from '../contracts/inputs';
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
export function batchFileVersion(fileVersion: FileVersion, verify?: VersionCheck): FileVersion {
	if (fileVersion.batch) { return fileVersion.batch(verify); }
	if (!verify) { return fileVersion; }
	const read: FileVersion = (uri, usage) => verifyFileVersion(fileVersion(uri, usage), uri, verify,
		() => verify === 'required' ? persistedVersion(uri) : persistedVersion(uri, false, true));
	read.observe = fileVersion.observe;
	return read;
}

/** Сначала подтверждаем исходный факт читателя, затем при необходимости сверяем его с диском. */
export async function verifyFileVersion(initial: Promise<string>, uri: string, verify: VersionCheck,
	current?: () => Promise<string | null>): Promise<string> {
	const stale = () => new SourceDataError('staleSource', 'Изменился вход метаданных.');
	let version: string | null;
	let missing: unknown;
	try { version = await initial; }
	catch (error) {
		if (verify === 'required' || (error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
		version = null;
		missing = error;
	}
	if (verify !== 'required' && verify.expected.get(uri) !== version) { throw stale(); }
	if (current) {
		let actual: string | null;
		try { actual = await current(); }
		catch (error) {
			if (verify === 'required' || (error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
			actual = null;
		}
		if (actual !== version) { throw stale(); }
	}
	if (version === null) { throw missing; }
	return version;
}

/** Compare against the same target and schema revisions that supplied the tree facts. */
export async function verifyDescriptorVersion(target: TargetDescriptor, read: (uri: string) => Promise<string> = persistedVersion): Promise<string> {
	const metadata = target.metadata;
	const targetVersion = await read(target.uri);
	if (metadata) {
		const configUri = vscode.Uri.file(metadata.configurationFile).toString();
		const configVersion = canonicalFileUri(configUri) === canonicalFileUri(target.uri)
			? targetVersion : await read(configUri);
		if (metadata.targetVersion !== targetVersion || metadata.configurationVersion !== configVersion) {
			throw new SourceDataError('staleSource', 'Изменились файлы, по которым построено описание metadata-цели.');
		}
	}
	return targetVersion;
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
