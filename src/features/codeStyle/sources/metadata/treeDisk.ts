import { createHash, randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type * as vscode from 'vscode';
import { fileStatVersion } from '../../../../shared/fileVersion';
import type { MdSparrowRuntime } from '../../../metadata/mdSparrowBootstrap';
import type { ProjectMetadataTreeDto } from '../../../metadata/metadataTreeService';
import type { ProjectRef } from '../../contracts/targets';
import { keyOfPath, stableHash } from '../../core/identity';
import type { MetadataTreeScope } from './metadataTreeScope';

const extensions = new Set(['.xml', '.mdo', '.form', '.dcs', '.distr', '.bin', '.rights', '.cmi']);
const format = 4;

export function validTree(value: unknown): value is ProjectMetadataTreeDto {
	const tree = value as Partial<ProjectMetadataTreeDto> | null;
	return typeof tree?.projectRoot === 'string' && typeof tree.mainSchemaVersion === 'string' &&
		typeof tree.mainSchemaVersionFlag === 'string' && Array.isArray(tree.sources);
}

async function readCachedEntry(file: string) {
	try {
		const entry = JSON.parse(await fs.readFile(file, 'utf8'));
		if (entry.version === format && typeof entry.fingerprint === 'string' && validTree(entry.payload)) {
			return { fingerprint: entry.fingerprint as string, payload: entry.payload as ProjectMetadataTreeDto };
		}
	} catch { /* Missing or corrupt entries are rebuilt. */ }
}

function descriptorFingerprint(salt: string[], lines: string[]) {
	return createHash('sha256').update(['v' + format, ...salt, ...lines.sort()].join('\n')).digest('hex');
}

async function runtimeSalt(runtime: MdSparrowRuntime) {
	if (runtime.releaseTag) { return runtime.releaseTag; }
	try {
		const { size, mtimeMs } = await fs.stat(runtime.jarPath);
		return [runtime.jarPath, size, mtimeMs].join('|');
	} catch { return runtime.jarPath; }
}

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

export type TreeReader = (project: Pick<ProjectRef, 'key' | 'root'>, scope: MetadataTreeScope, token: vscode.CancellationToken,
	current?: () => void) => Promise<{ tree: ProjectMetadataTreeDto; versions: Map<string, string> }>;

export async function readTreeDisk(environment: {
	storage: string;
	support: boolean;
	check(): void;
	runtime(): Promise<MdSparrowRuntime>;
	read(runtime: MdSparrowRuntime, params: Awaited<ReturnType<typeof metadataTreeInventoryParams>>):
		Promise<{ tree: ProjectMetadataTreeDto; runtime: MdSparrowRuntime }>;
}, ...[project, scope, , current]: Parameters<TreeReader>) {
	const root = path.normalize(path.resolve(project.root));
	const { support, storage } = environment;
	const check = () => { environment.check(); current?.(); };
	check();
	const params = await metadataTreeInventoryParams(root, scope, storage);
	check();
	const runtime = await environment.runtime();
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
		await Promise.all(scope.roots.map(async dir => {
			const pending = [dir];
			while (pending.length) {
				check();
				await Promise.all(pending.splice(0, 32).map(async directory => {
					const entries = await fs.readdir(directory, { withFileTypes: true });
					const childKey = scope.walkChildren(dir, directory);
					await Promise.all(entries.map(async entry => {
						const key = childKey(entry.name);
						if (key === undefined) { return; }
						if (entry.isSymbolicLink()) {
							throw new Error('Не удалось подтвердить состав дерева метаданных через ссылку: ' + path.join(directory, entry.name));
						}
						if (entry.isDirectory()) { pending.push(path.join(directory, entry.name)); return; }
						if (!entry.isFile() || !extensions.has(path.extname(entry.name).toLowerCase())) { return; }
						const file = path.join(directory, entry.name);
						const version = fileStatVersion(await fs.stat(file, { bigint: true }));
						versions?.set(key, version);
						lines.push(path.relative(root, file).split(path.sep).join('/') + '|' + version);
					}));
				}));
			}
		}));
		check();
		return lines;
	};
	const entry = await readCachedEntry(file);
	const versions = new Map<string, string>();
	const fingerprint = descriptorFingerprint(salt(runtimeVersion), await descriptorLines(versions));
	await checkRuntime(runtime, runtimeVersion);
	check();
	if (entry?.fingerprint === fingerprint) { return { tree: entry.payload, versions }; }
	const { tree, runtime: usedRuntime } = await environment.read(runtime, params);
	check();
	const usedVersion = usedRuntime === runtime ? runtimeVersion : usedRuntime.releaseTag ?? runtimeVersion;
	scope.validate();
	const after = await descriptorLines();
	if (descriptorFingerprint(salt(runtimeVersion), after) !== fingerprint) { throw new MetadataTreeChangedError(); }
	await checkRuntime(usedRuntime, usedVersion);
	check();
	const savedFingerprint = usedVersion === runtimeVersion ? fingerprint : descriptorFingerprint(salt(usedVersion), after);
	const temporary = `${file}.${randomUUID()}.tmp`;
	let written = false;
	try {
		try {
			await fs.mkdir(path.dirname(file), { recursive: true });
			await fs.writeFile(temporary, JSON.stringify({ version: format, fingerprint: savedFingerprint, payload: tree }));
		} catch (error) { console.warn('Кэш не записан', error); return { tree, versions }; }
		await checkRuntime(usedRuntime, usedVersion);
		check();
		try {
			// Проверка поколения и замена файла выполняются без промежуточного await.
			renameSync(temporary, file);
			written = true;
		} catch (error) { console.warn(`кэш не записан ${file}: ${String(error)}`); }
	} finally {
		if (!written) { await fs.rm(temporary, { force: true }).catch(() => undefined); }
	}
	check();
	return { tree, versions };
}
