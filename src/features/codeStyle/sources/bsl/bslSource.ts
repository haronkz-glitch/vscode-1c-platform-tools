import * as fs from 'node:fs/promises';
import { fileStatVersion } from '../../../../shared/fileVersion';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { stableHash, stableHashParts, targetCompare, targetKeyOf, targetKeyOfPathKey } from '../../core/identity';
import { bslSourceVersion, persistedVersion, readSnapshotText, SourceDataError } from '../../core/sourceVersion';
import type { MetadataSourceProvider } from '../metadata/metadataSource';
import type { QueryMetadataSource } from '../metadata/queries/queryMetadataSource';
import type { CodeStyleError, ProjectRef, TargetDescriptor, TargetSnapshot } from '../../contracts/targets';
import type { SourceInventory, SourceProvider, SourceSelection, WorkerBslReadPlan } from '../../contracts/sourceProvider';
import {
	filePath, fileUri, prepareProjectSources, type PreparedProjectSources, type TrustedRoots,
} from '../project/projectSource';

type Candidate = ReturnType<PreparedProjectSources['resolve']>;
const isBslFile = (file: string): boolean => /\.bsl$/i.test(file);

export async function fileFingerprint(file: string): Promise<string> {
	return persistedVersion(fileUri(file));
}
export class BslSourceProvider implements SourceProvider {
	readonly kind = 'bsl' as const;
	readonly readCommonModuleFlags?: SourceProvider['readCommonModuleFlags'];
	readonly listMetadata?: SourceProvider['listMetadata'];
	readonly readMetadataOwner?: SourceProvider['readMetadataOwner'];
	readonly readMetadataMembers?: SourceProvider['readMetadataMembers'];
	readonly resolveMetadataType?: SourceProvider['resolveMetadataType'];
	readonly readMetadataProperties?: SourceProvider['readMetadataProperties'];
	readonly readMetadataRelations?: SourceProvider['readMetadataRelations'];
	readonly readQueryTable?: SourceProvider['readQueryTable'];
	readonly readQueryFieldType?: SourceProvider['readQueryFieldType'];

	constructor(metadata?: MetadataSourceProvider, queryMetadata?: QueryMetadataSource) {
		if (metadata) {
			this.readCommonModuleFlags = metadata.readCommonModuleFlags.bind(metadata);
			this.listMetadata = metadata.listMetadata;
			this.readMetadataOwner = metadata.readMetadataOwner;
			this.readMetadataMembers = metadata.readMetadataMembers;
			this.resolveMetadataType = metadata.resolveMetadataType;
			this.readMetadataProperties = metadata.readMetadataProperties;
			this.readMetadataRelations = metadata.readMetadataRelations;
		}
		if (queryMetadata) {
			this.readQueryTable = queryMetadata.read.bind(queryMetadata);
			this.readQueryFieldType = queryMetadata.fieldType.bind(queryMetadata);
		}
	}

	async enumerate(project: ProjectRef, selection: SourceSelection, token: vscode.CancellationToken): Promise<SourceInventory> {
		if (selection.sourceKeys?.length === 0) {
			return { targets: [], errors: [], revision: stableHash(), complete: true };
		}
		const targets: TargetDescriptor[] = [];
		const errors: CodeStyleError[] = [];
		const visited = new Set<string>();
		let paths: PreparedProjectSources;
		let trusted: TrustedRoots;
		try {
			paths = prepareProjectSources(project);
			trusted = await paths.trustedRoots();
		}
		catch (error) {
			return { targets: [], revision: '', complete: false,
				errors: [{ code: 'bslProjectUnavailable', projectKey: project.key, message: String(error) }] };
		}
		const sourceKeys = selection.sourceKeys && new Set(selection.sourceKeys);
		const partial = selection.files !== undefined || selection.targetKeys !== undefined;
		const targetKeys = selection.targetKeys && new Set<string>();
		const roots = paths.roots.filter((root) => !sourceKeys || sourceKeys.has(root.key));
		let complete = true;
		const error = (sourceKey: string, code: string, file: string, problem: unknown): void => {
			complete = false;
			errors.push({ code, projectKey: project.key, sourceKey, ...(code === 'bslFileUnavailable' && { path: file }),
				message: file + ': ' + String(problem) });
		};
		const add = async (candidate: Candidate, listedFile = false, version?: string): Promise<void> => {
			const { file } = candidate;
			const source = candidate.source;
			if (!source || (sourceKeys && !sourceKeys.has(source.key)) || paths.excludedDirectory(path.dirname(file))) {
				return;
			}
			const targetKey = targetKeyOfPathKey(source, this.kind, candidate.key);
			if (visited.has(targetKey) || (partial && !listedFile && !targetKeys?.has(targetKey))) { return; }
			visited.add(targetKey);
			try {
				const sourceVersion = version ?? await candidate.ensureSafeFile(source, trusted);
				targets.push({
					projectKey: project.key, sourceKey: source.key, targetKey, sourceKind: this.kind,
					uri: fileUri(file), sourceRoot: source.root, format: source.format, sourceVersion,
				});
			} catch (problem) { error(source.key, 'bslFileUnavailable', file, problem); }
		};
		if (partial) {
			const candidates = new Map<string, { candidate: Candidate; listedFile: boolean }>();
			const collect = (uri: string, listedFile: boolean): void => {
				const file = filePath(uri);
				if (!file || !isBslFile(file)) { return; }
				const candidate = paths.resolve(file);
				if (!candidates.has(candidate.key)) {
					candidates.set(candidate.key, { candidate, listedFile });
				}
			};
			for (const uri of selection.files ?? []) {
				if (token.isCancellationRequested) { break; }
				collect(uri, true);
			}
			for (const key of selection.targetKeys ?? []) {
				if (token.isCancellationRequested) { break; }
				if (targetKeys?.has(key)) { continue; }
				targetKeys?.add(key);
				const marker = '|bsl|', at = key.lastIndexOf(marker);
				if (at >= 0) { collect(fileUri(key.slice(at + marker.length)), false); }
			}
			for (const { candidate, listedFile } of candidates.values()) {
				if (token.isCancellationRequested) { complete = false; break; }
				await add(candidate, listedFile);
			}
			if (token.isCancellationRequested && ((selection.files?.length ?? 0) > 0 || (selection.targetKeys?.length ?? 0) > 0)) {
				complete = false;
			}
		} else {
			for (const source of roots) {
				if (token.isCancellationRequested) { complete = false; break; }
				const seen = new Set<string>();
				const walk = async (candidate: Candidate, isRoot = false, checked?: string): Promise<void> => {
					if (token.isCancellationRequested) { complete = false; return; }
					const directory = candidate.file;
					if (!isRoot && (candidate.excluded || candidate.source?.key !== source.key)) { return; }
					let real: string;
					try {
						real = checked ?? await candidate.ownedPath(source, trusted);
						if (seen.has(real)) { throw new Error('Повторный обход через символическую ссылку или цикл.'); }
						seen.add(real);
					} catch (problem) { error(source.key, 'bslDirectoryUnsafe', directory, problem); return; }
					let entries: import('node:fs').Dirent[];
					try { entries = await fs.readdir(real, { withFileTypes: true }); }
					catch (problem) { error(source.key, 'bslEnumerate', directory, problem); return; }
					entries.sort((a, b) => a.name.localeCompare(b.name));
					for (const entry of entries) {
						if (token.isCancellationRequested) { complete = false; return; }
						const file = path.join(directory, entry.name);
						if (entry.isSymbolicLink()) {
							const link = paths.resolve(file);
							if (link.excluded || link.source?.key !== source.key) { continue; }
							try {
								const real = await link.ownedPath(source, trusted);
								const stat = await fs.stat(real, { bigint: true });
								if (stat.isDirectory()) { await walk(link, false, real); }
								else if (stat.isFile() && isBslFile(file)) { await add(link, false, fileStatVersion(stat)); }
							} catch (problem) { error(source.key, 'bslSymlinkUnavailable', file, problem); continue; }
						} else if (entry.isDirectory()) {
							await walk(paths.resolve(file));
						} else if (entry.isFile() && isBslFile(file)) {
							await add(paths.resolve(file));
						}
					}
				};
				await walk(paths.resolve(source.root), true);
			}
		}
		targets.sort(targetCompare);
		return { targets, complete, errors, revision: stableHashParts(targets.map((target) => target.targetKey)) };
	}

	async read(project: ProjectRef, target: TargetDescriptor, token: vscode.CancellationToken): Promise<TargetSnapshot> {
		if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
		const { version } = this.targetInput(project, target);
		const text = await readSnapshotText(target.uri);
		if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
		return { kind: this.kind, uri: target.uri, version, text };
	}

	prepareWorkerBslRead(project: ProjectRef, target: TargetDescriptor): WorkerBslReadPlan {
		const { fsPath } = this.targetInput(project, target);
		return { kind: 'bsl-file', fsPath };
	}

	private targetInput(project: ProjectRef, target: TargetDescriptor): { fsPath: string; version: string } {
		const fsPath = filePath(target.uri);
		if (!fsPath || project.key !== target.projectKey || target.sourceKind !== this.kind ||
			target.targetKey !== targetKeyOf({ key: target.sourceKey }, this.kind, fsPath)) {
			throw new SourceDataError('unsupportedSource', 'BSL-цель больше не принадлежит источнику.');
		}
		return { fsPath, version: bslSourceVersion(target) };
	}
}
