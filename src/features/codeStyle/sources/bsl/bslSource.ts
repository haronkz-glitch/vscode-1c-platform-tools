import * as fs from 'node:fs/promises';
import { diskVersion, sourceInputs } from '../freshness/inputs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { stableHash, stableHashParts, targetCompare, targetKeyOf, targetKeyOfPathKey } from '../../core/identity';
import { bslSourceVersion, readSnapshotText, SourceDataError } from '../../core/sourceVersion';
import type { MetadataSourceProvider } from '../metadata/metadataSource';
import type { QueryMetadataSource } from '../metadata/queries/queryMetadataSource';
import type { CodeStyleError, ProjectRef, TargetDescriptor, TargetSnapshot } from '../../contracts/targets';
import type { SourceInventory, SourceInventoryBatches, SourceProvider, SourceSelection, WorkerBslReadPlan } from '../../contracts/sourceProvider';
import {
	filePath, fileUri, type PreparedProjectSources,
} from '../project/projectSource';

type Candidate = ReturnType<PreparedProjectSources['resolve']>;
const BSL_ENUMERATION_BATCH_SIZE = 16;
const isBslFile = (file: string): boolean => /\.bsl$/i.test(file);

export async function fileFingerprint(file: string): Promise<string> {
	return diskVersion(file);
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
		const iterator = this.enumerateCore(project, selection, token, false);
		let step = await iterator.next();
		while (!step.done) { step = await iterator.next(); }
		return step.value;
	}

	enumerateBatches(project: ProjectRef, selection: SourceSelection, token: vscode.CancellationToken): SourceInventoryBatches {
		return this.enumerateCore(project, selection, token, true);
	}

	private async *enumerateCore(project: ProjectRef, selection: SourceSelection, token: vscode.CancellationToken,
		emitBatches: boolean): SourceInventoryBatches {
		if (selection.sourceKeys?.length === 0) {
			return { targets: [], errors: [], revision: stableHash(), complete: true };
		}
		const targets: TargetDescriptor[] = [];
		const errors: CodeStyleError[] = [];
		const visited = new Set<string>();
		const inputs = sourceInputs(project);
		const { paths } = inputs;
		inputs.modules.clear();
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
		const add = async (candidate: Candidate, listedFile = false, owner?: typeof roots[number]): Promise<TargetDescriptor | undefined> => {
			const { file } = candidate;
			const source = owner ?? candidate.source;
			if (!source || (sourceKeys && !sourceKeys.has(source.key)) || !owner && candidate.excluded) {
				return;
			}
			const targetKey = targetKeyOfPathKey(source, this.kind, candidate.key);
			if (visited.has(targetKey) || (partial && !listedFile && !targetKeys?.has(targetKey))) { return; }
			visited.add(targetKey);
			try {
				const sourceVersion = await diskVersion(file, !!owner);
				const target = {
					projectKey: project.key, sourceKey: source.key, targetKey, sourceKind: this.kind,
					uri: fileUri(file), sourceRoot: source.root, format: source.format, sourceVersion,
				};
				inputs.accept(target, candidate);
				inputs.modules.set(candidate.key, sourceVersion);
				targets.push(target);
				return target;
			} catch (problem) { error(source.key, 'bslFileUnavailable', file, problem); }
		};
		if (partial) {
			const candidates = new Map<string, { candidate: Candidate; listedFile: boolean }>();
			const collect = (key: string, listedFile: boolean, fileKey?: string): void => {
				const resolved = selection.resolved?.get(key);
				const file = resolved?.file ?? fileKey ?? filePath(key, true);
				if (!file || !isBslFile(file)) { return; }
				const candidate = resolved ?? paths.resolve(file);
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
				if (at >= 0) { collect(key, false, key.slice(at + marker.length)); }
			}
			for (const { candidate, listedFile } of candidates.values()) {
				if (token.isCancellationRequested) { complete = false; break; }
				await add(candidate, listedFile);
			}
			if (token.isCancellationRequested && ((selection.files?.length ?? 0) > 0 || (selection.targetKeys?.length ?? 0) > 0)) {
				complete = false;
			}
		} else {
			const allows = paths.walkChildren();
			let batch: TargetDescriptor[] = [];
			for (const source of roots) {
				if (token.isCancellationRequested) { complete = false; break; }
				const root = paths.resolve(source.root);
				if (root.excluded || root.source?.key !== source.key) { continue; }
				async function* walk(directory: string): AsyncGenerator<readonly TargetDescriptor[], void, void> {
					if (token.isCancellationRequested) { complete = false; return; }
					let entries: import('node:fs').Dirent[];
					try { entries = await fs.readdir(directory, { withFileTypes: true }); }
					catch (problem) { error(source.key, 'bslEnumerate', directory, problem); return; }
					entries.sort((a, b) => a.name.localeCompare(b.name));
					for (const entry of entries) {
						if (token.isCancellationRequested) { complete = false; return; }
						if (!entry.isDirectory() && !(entry.isFile() && isBslFile(entry.name))) { continue; }
						const candidate = paths.resolve(path.join(directory, entry.name), source);
						if (!allows(candidate.key, entry.name)) { continue; }
						if (entry.isDirectory()) { yield* walk(candidate.file); continue; }
						const target = await add(candidate, false, source);
						if (!emitBatches || !target) { continue; }
						batch.push(target);
						if (batch.length === BSL_ENUMERATION_BATCH_SIZE && !token.isCancellationRequested) {
							yield batch;
							batch = [];
						}
					}
				}
				yield* walk(source.root);
			}
			if (token.isCancellationRequested) { complete = false; }
			else if (batch.length) { yield batch; }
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
		const accepted = sourceInputs(project).descriptors.get(target);
		if (accepted) { return { fsPath: accepted.file, version: bslSourceVersion(target) }; }
		const fsPath = filePath(target.uri);
		if (!fsPath || project.key !== target.projectKey || target.sourceKind !== this.kind ||
			target.targetKey !== targetKeyOf({ key: target.sourceKey }, this.kind, fsPath)) {
			throw new SourceDataError('unsupportedSource', 'BSL-цель больше не принадлежит источнику.');
		}
		sourceInputs(project).paths.resolve(fsPath).admit(target.sourceKey);
		return { fsPath, version: bslSourceVersion(target) };
	}
}
