import { randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { fileStatVersion } from '../../../../shared/fileVersion';
import { logger } from '../../../../shared/logger';
import { ensureMdSparrowRuntime, type MdSparrowRuntime } from '../../../metadata/mdSparrowBootstrap';
import { descriptorFingerprint, readCachedEntry, runtimeSalt, walkDescriptorFiles, writeCached } from '../../../metadata/mdSparrowCache';
import { supportEnabled } from '../../../metadata/mdSparrowParams';
import { isProjectMetadataTreeDto, readProjectMetadataTree, type ProjectMetadataTreeDto } from '../../../metadata/metadataTreeService';
import type { ProjectRef } from '../../contracts/targets';
import { keyOfPath, stableHash } from '../../core/identity';
import { runtimeSettings } from './metadataReads';
import type { MetadataTreeScope } from './metadataTreeScope';

const log = logger.scope('metadata');

export class MetadataTreeChangedError extends Error {
	constructor() { super('Исходники изменились во время чтения дерева метаданных.'); }
}

/** Пустые списки запускают автопоиск md-sparrow, поэтому отсутствующим группам нужен пустой каталог. */
export async function metadataTreeInventoryParams(projectRoot: string, scope: MetadataTreeScope, storage: string) {
	scope.validate();
	const { cf, cfeDirs, epfDirs, erfDirs } = scope.dirs;
	const empty = path.join(storage, 'code-style', 'metadata-inventory', 'empty-source-directory');
	if (!cf || !cfeDirs.length || !epfDirs.length || !erfDirs.length) {
		await fs.mkdir(empty, { recursive: true });
		if (!(await fs.lstat(empty)).isDirectory() || (await fs.readdir(empty)).length > 0) {
			throw new Error('Ожидался пустой каталог кэша для отсутствующих источников.');
		}
	}
	const base = path.relative(scope.projectRoot, projectRoot) || '.';
	return { op: 'project-metadata-tree' as const, projectRoot: scope.projectRoot,
		cfDir: cf ?? empty, cfeDir: cfeDirs.length ? base : empty, epfDir: epfDirs.length ? base : empty,
		erfDir: erfDirs.length ? base : empty, cfeDirs, epfDirs, erfDirs };
}

export async function readMetadataTreeInventory(context: vscode.ExtensionContext, project: Pick<ProjectRef, 'key' | 'root'>,
	scope: MetadataTreeScope, token: vscode.CancellationToken, current?: () => void,
): Promise<{ tree: ProjectMetadataTreeDto; versions: Map<string, string> }> {
	const root = path.normalize(path.resolve(project.root));
	const settings = runtimeSettings(root);
	const support = supportEnabled();
	const check = (): void => {
		if (token.isCancellationRequested) { throw new vscode.CancellationError(); }
		current?.();
	};
	check();
	const checkSettings = (): void => {
		check();
		if (supportEnabled() !== support || runtimeSettings(root) !== settings) { throw new MetadataTreeChangedError(); }
	};
	const storage = (context.storageUri ?? context.globalStorageUri).fsPath;
	const params = await metadataTreeInventoryParams(root, scope, storage);
	check();
	const runtime = await ensureMdSparrowRuntime(context, root);
	check();
	const runtimeVersion = await runtimeSalt(runtime);
	const checkRuntime = async (selected: MdSparrowRuntime, expectedVersion: string): Promise<void> => {
		if (await runtimeSalt(selected) !== expectedVersion) { throw new MetadataTreeChangedError(); }
	};
	const route = JSON.stringify([project.key, keyOfPath(root), keyOfPath(scope.projectRoot), scope.anchorKey, scope.sourceKeys]);
	const file = path.join(storage, 'code-style', 'metadata-inventory', `${stableHash(route)}.json`);
	const salt = (version: string) => [route, version, `поддержка:${support}`, JSON.stringify(params)];
	const descriptorLines = async (versions?: Map<string, string>): Promise<string[]> => {
		const lines: string[] = [];
		await Promise.all(scope.roots.map(dir => walkDescriptorFiles(dir, async (file) => {
			const version = fileStatVersion(await fs.stat(file, { bigint: true }));
			versions?.set(keyOfPath(file), version);
			lines.push(`${path.relative(root, file).split(path.sep).join('/')}|${version}`);
		}, {
			check,
			include(file, entry) {
				if (!scope.includes(dir, file)) { return false; }
				if (entry.isSymbolicLink()) {
					throw new Error('Не удалось подтвердить состав дерева метаданных через ссылку: ' + file);
				}
				return true;
			},
			onDirectoryError(error) { throw error; },
		})));
		check();
		return lines;
	};
	const entry = await readCachedEntry(file, isProjectMetadataTreeDto);
	const versions = new Map<string, string>();
	const fingerprint = descriptorFingerprint(salt(runtimeVersion), await descriptorLines(versions));
	await checkRuntime(runtime, runtimeVersion);
	checkSettings();
	if (entry?.fingerprint === fingerprint) { return { tree: entry.payload, versions }; }
	const { tree, runtime: usedRuntime } = await readProjectMetadataTree(context, root, runtime, params, token);
	checkSettings();
	const usedVersion = usedRuntime === runtime ? runtimeVersion : usedRuntime.releaseTag ?? runtimeVersion;
	scope.validate();
	const after = await descriptorLines();
	if (descriptorFingerprint(salt(runtimeVersion), after) !== fingerprint) { throw new MetadataTreeChangedError(); }
	await checkRuntime(usedRuntime, usedVersion);
	checkSettings();
	const savedFingerprint = usedVersion === runtimeVersion ? fingerprint : descriptorFingerprint(salt(usedVersion), after);
	const temporary = `${file}.${randomUUID()}.tmp`;
	let written = false;
	try {
		await writeCached(temporary, savedFingerprint, tree);
		await checkRuntime(usedRuntime, usedVersion);
		checkSettings();
		try {
			// Проверка поколения и замена файла выполняются без промежуточного await.
			renameSync(temporary, file);
			written = true;
		} catch (error) { log.warn(`кэш не записан ${file}: ${String(error)}`); }
	} finally {
		if (!written) { await fs.rm(temporary, { force: true }).catch(() => undefined); }
	}
	checkSettings();
	return { tree, versions };
}
