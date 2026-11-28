import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { stableHash, targetCompare, targetKeyOf } from '../core/identity';
import { bslSourceVersion, persistedVersion, readSnapshotText, SourceDataError } from '../core/sourceVersion';
import type {
	CodeStyleError, ProjectRef, SourceInventory, SourceProvider, SourceSelection, TargetDescriptor, TargetSnapshot,
} from '../core/types';
import {
	ensureSafeFile, filePath, fileUri, sourceForFile, sourceRoots, sameFile, trustedRoots, ownedPath, excludedDirectory, type TrustedRoots,
} from './projectSource';

export async function fileFingerprint(file: string): Promise<string> {
	return persistedVersion(fileUri(file));
}
export class BslSourceProvider implements SourceProvider {
	readonly kind = 'bsl' as const;

	async enumerate(project: ProjectRef, selection: SourceSelection, token: vscode.CancellationToken): Promise<SourceInventory> {
		const targets: TargetDescriptor[] = [];
		const errors: CodeStyleError[] = [];
		const visited = new Set<string>();
		let trusted: TrustedRoots;
		try { trusted = await trustedRoots(project); }
		catch (error) {
			return { targets: [], revision: '', complete: false,
				errors: [{ code: 'bslProjectUnavailable', projectKey: project.key, message: String(error) }] };
		}
		const roots = sourceRoots(project).filter((root) => !selection.sourceKeys || selection.sourceKeys.includes(root.key));
		let complete = true;
		const error = (code: string, file: string, problem: unknown): void => {
			complete = false;
			errors.push({ code, projectKey: project.key, message: file + ': ' + String(problem) });
		};
		const add = async (file: string): Promise<void> => {
			if (!/\.bsl$/i.test(file)) { return; }
			const source = sourceForFile(project, file);
			if (!source || !roots.some((root) => root.key === source.key) || excludedDirectory(project.root, path.dirname(file), trusted.directories)) {
				return;
			}
			const targetKey = targetKeyOf(source, this.kind, file);
			if (visited.has(targetKey)) { return; }
			if ((selection.files || selection.targetKeys) &&
				!selection.targetKeys?.includes(targetKey) &&
				!selection.files?.some((uri) => {
					const requested = filePath(uri);
					return requested !== undefined && sameFile(requested, file);
				})) { return; }
			visited.add(targetKey);
			try {
				const sourceVersion = await ensureSafeFile(project, file, source, trusted);
				targets.push({
					projectKey: project.key, sourceKey: source.key, targetKey, sourceKind: this.kind,
					uri: fileUri(file), sourceRoot: source.root, format: source.format, sourceVersion,
				});
			} catch (problem) { error('bslFileUnavailable', file, problem); }
		};
		if (selection.files || selection.targetKeys) {
			const files = [...(selection.files ?? []), ...(selection.targetKeys ?? []).map((key) => {
				const marker = '|bsl|', at = key.lastIndexOf(marker);
				return at < 0 ? '' : fileUri(key.slice(at + marker.length));
			})];
			for (const uri of files) {
				if (token.isCancellationRequested) { complete = false; break; }
				const file = filePath(uri);
				if (file) { await add(file); }
			}
		} else {
			for (const source of roots) {
				if (token.isCancellationRequested) { complete = false; break; }
				const seen = new Set<string>();
				const walk = async (directory: string): Promise<void> => {
					if (token.isCancellationRequested) { complete = false; return; }
					let real: string;
					try {
						real = await ownedPath(project, directory, source, trusted);
						if (seen.has(real)) { throw new Error('Повторный обход через символическую ссылку или цикл.'); }
						seen.add(real);
					} catch (problem) { error('bslDirectoryUnsafe', directory, problem); return; }
					let entries: import('node:fs').Dirent[];
					try { entries = await fs.readdir(directory, { withFileTypes: true }); }
					catch (problem) { error('bslEnumerate', directory, problem); return; }
					entries.sort((a, b) => a.name.localeCompare(b.name));
					for (const entry of entries) {
						if (token.isCancellationRequested) { complete = false; return; }
						const file = path.join(directory, entry.name);
						let isDir = entry.isDirectory(), isFile = entry.isFile();
						if (entry.isSymbolicLink()) {
							try {
								const stat = await fs.stat(file);
								isDir = stat.isDirectory();
								isFile = stat.isFile();
							} catch (problem) { error('bslSymlinkUnavailable', file, problem); continue; }
						}
						if (isDir) {
							if (!excludedDirectory(project.root, file, trusted.directories) &&
								sourceForFile(project, file)?.key === source.key) { await walk(file); }
						} else if (isFile && /\.bsl$/i.test(file)) {
							await add(file);
						}
					}
				};
				await walk(source.root);
			}
		}
		targets.sort(targetCompare);
		return { targets, complete, errors, revision: stableHash(...targets.map((target) => target.targetKey)) };
	}

	async read(project: ProjectRef, target: TargetDescriptor, token: vscode.CancellationToken): Promise<TargetSnapshot> {
		if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
		const file = filePath(target.uri);
		if (!file || project.key !== target.projectKey || target.sourceKind !== this.kind ||
			target.targetKey !== targetKeyOf({ key: target.sourceKey }, this.kind, file)) {
			throw new SourceDataError('unsupportedSource', 'BSL-цель больше не принадлежит источнику.');
		}
		const version = bslSourceVersion(target);
		const text = await readSnapshotText(target.uri);
		if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
		return { kind: this.kind, uri: target.uri, version, text };
	}
}
