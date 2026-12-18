/**
 * Кэш ответов md-sparrow по отпечатку исходного кода.
 *
 * Отпечаток складывается из описаний объектов во всех корнях раскладки:
 * изменился хоть один файл, и ответ читается у md-sparrow заново. Файлы кэша
 * лежат в хранилище рабочей области VS Code, а не в проекте.
 *
 * @module mdSparrowCache
 */

import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { logger } from '../../shared/logger';
import { directoryKey, externalDirectory, resolveProjectLayout } from '../../shared/projectLayout';
import { sourceDirectory } from '../../shared/objectPaths';
import { fileStatVersion } from '../../shared/fileVersion';
import type { MdSparrowRuntime } from './mdSparrowBootstrap';

const log = logger.scope('md-sparrow');

/** Версия формата кэша: меняется вместе с формой ответа. */
const CACHE_FORMAT_VERSION = 4;

/** Файлы, по которым меняется ответ: описания объектов, форм, схем компоновки и правил поддержки обеих раскладок. */
const DESCRIPTOR_EXTENSIONS = new Set([
	'.xml',
	'.mdo',
	'.form',
	'.dcs',
	'.distr',
	'.bin',
	// Проект EDT держит права роли и командный интерфейс подсистемы отдельными файлами
	'.rights',
	'.cmi',
]);

/** Сколько каталогов читается одновременно: обход конфигурации иначе занимает секунды. */
const WALK_WIDTH = 32;

/** Сколько ответов на объекты держим в памяти: панель ходит по дереву туда-сюда. */
const MEMORY_LIMIT = 100;

/** Ответы на файлы объектов: живут в памяти сеанса, проверяются отпечатком файлов. */
const memory = new Map<string, { fingerprint: string; value: unknown }>();

interface CacheEntry<T> {
	readonly version: number;
	readonly fingerprint: string;
	readonly payload: T;
}

/**
 * Корни исходного кода рабочей области: конфигурации, расширения и внешние объекты, тестовые тоже.
 *
 * @param workspaceRoot - Корень рабочей области
 */
export async function sourceRoots(workspaceRoot: string): Promise<string[]> {
	const layout = await resolveProjectLayout(workspaceRoot);
	const sources = [
		...(layout.configuration ? [layout.configuration] : []),
		...layout.others,
		...layout.extensions,
		...layout.testExtensions,
	].map(sourceDirectory);
	const externals = [...layout.processors, ...layout.reports, ...layout.testProcessors].map(externalDirectory);
	return [...new Set([...sources, ...externals])];
}

/**
 * Описания в каталоге и ниже: каталоги читаются пачками, порядок в ответе не важен.
 */
export async function walkDescriptorFiles(root: string, visit: (file: string) => Promise<void>, options?: {
	include(file: string, entry: Dirent): boolean;
	check(): void;
	onDirectoryError(error: unknown): void;
}): Promise<void> {
	let level = [root];
	while (level.length > 0) {
		const next: string[] = [];
		for (let start = 0; start < level.length; start += WALK_WIDTH) {
			options?.check();
			await Promise.all(
				level.slice(start, start + WALK_WIDTH).map(async (directory) => {
					let entries: Dirent[];
					try {
						entries = await fs.readdir(directory, { withFileTypes: true });
					} catch (error) {
						options?.onDirectoryError(error);
						return;
					}
					const files: string[] = [];
					for (const entry of entries) {
						const file = path.join(directory, entry.name);
						if (options && !options.include(file, entry)) { continue; }
						if (entry.isDirectory()) {
							next.push(file);
						} else if (entry.isFile() && DESCRIPTOR_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
							files.push(file);
						}
					}
					await Promise.all(files.map(visit));
				})
			);
		}
		level = next;
	}
}

async function descriptorsIn(root: string, versionOf: (file: string) => Promise<string>): Promise<Array<readonly [file: string, version: string]>> {
	const found: Array<readonly [string, string]> = [];
	await walkDescriptorFiles(root, async (file) => {
		try {
			found.push([file, await versionOf(file)]);
		} catch {
			/* файл исчез между обходом и чтением: отпечаток изменится при следующем обходе */
		}
	});
	return found;
}

/**
 * Отпечаток исходного кода: пути, размеры и время изменения описаний плюс соль.
 *
 * @param workspaceRoot - Корень рабочей области
 * @param salt - Что ещё меняет ответ: версия md-sparrow, параметры запроса
 */
export async function sourceFingerprint(workspaceRoot: string, salt: readonly string[]): Promise<string> {
	const roots = await sourceRoots(workspaceRoot);
	const descriptors = (await Promise.all(roots.map(root => descriptorsIn(root, async file => {
		const { size, mtimeMs } = await fs.stat(file);
		return `${size}|${mtimeMs}`;
	})))).flat();
	return descriptorFingerprint(salt, descriptors.map(
		([file, version]) => `${path.relative(workspaceRoot, file).split(path.sep).join('/')}|${version}`
	));
}

export function descriptorFingerprint(salt: readonly string[], lines: string[]): string {
	const hash = createHash('sha256');
	hash.update(`v${CACHE_FORMAT_VERSION}`);
	for (const item of salt) {
		hash.update(`\n${item}`);
	}
	// Порядок обхода зависит от планировщика, а отпечаток от него зависеть не должен
	lines.sort();
	for (const line of lines) {
		hash.update(`\n${line}`);
	}
	return hash.digest('hex');
}

/**
 * Отметка сборки md-sparrow для отпечатка.
 *
 * Локальный jar живёт по одному пути и меняется при пересборке, поэтому одного
 * пути мало: берётся ещё размер и время изменения файла.
 *
 * @param runtime - Найденная сборка md-sparrow
 */
export async function runtimeSalt(runtime: MdSparrowRuntime): Promise<string> {
	if (runtime.releaseTag) {
		return runtime.releaseTag;
	}
	try {
		const stat = await fs.stat(runtime.jarPath);
		return `${runtime.jarPath}|${stat.size}|${stat.mtimeMs}`;
	} catch {
		return runtime.jarPath;
	}
}

/**
 * Отпечаток заданных файлов: чего нет на диске, то входит в отпечаток отсутствием.
 *
 * @param files - Файлы, от которых зависит ответ
 * @param salt - Что ещё меняет ответ: версия сборки, параметры запроса
 */
export async function fileFingerprint(
	files: readonly string[],
	salt: readonly string[],
	directories: readonly string[] = []
): Promise<string> {
	const versionOf = async (file: string) => fileStatVersion(await fs.stat(file, { bigint: true }));
	const stats = await Promise.all(
		files.map(async (file) => {
			try {
				return `${file}|${await versionOf(file)}`;
			} catch {
				return `${file}|нет`;
			}
		})
	);
	for (const directory of await Promise.all(directories.map(dir => descriptorsIn(dir, versionOf)))) {
		for (const [file, version] of directory) {
			stats.push(`${file}|${version}`);
		}
	}
	return descriptorFingerprint(salt, stats);
}

/**
 * Ответ из памяти сеанса, пока файлы не менялись.
 *
 * Ответы на объекты в хранилище не пишутся: их много, а перечитываются они
 * дешевле, чем дерево целиком.
 *
 * @param key - Что запрашивали: операция и файл
 * @param files - Файлы, от которых зависит ответ
 * @param salt - Что ещё меняет ответ
 * @param read - Чтение у md-sparrow
 * @param cacheable - Стоит ли запоминать ответ
 * @param directories - Каталоги, описания в которых тоже меняют ответ
 */
export async function cachedByFiles<T>(
	key: string,
	files: readonly string[],
	salt: readonly string[],
	read: () => Promise<T>,
	cacheable: (value: T) => boolean,
	directories: readonly string[] = []
): Promise<T> {
	const fingerprint = await fileFingerprint(files, salt, directories);
	const known = memory.get(key);
	if (known && known.fingerprint === fingerprint) {
		return known.value as T;
	}
	const value = await read();
	if (!cacheable(value)) {
		memory.delete(key);
		return value;
	}
	if (memory.size >= MEMORY_LIMIT) {
		const oldest = memory.keys().next();
		if (!oldest.done) {
			memory.delete(oldest.value);
		}
	}
	memory.set(key, { fingerprint, value });
	return value;
}

/** Забывает ответы сеанса: после правки объекта его файл читается заново. */
export function forgetCachedReads(): void {
	memory.clear();
}

/**
 * Файл кэша в хранилище рабочей области VS Code.
 *
 * @param context - Контекст расширения
 * @param name - Имя ответа, например `project-metadata-tree`
 * @param workspaceRoot - Корень проекта: у каждого проекта свой файл
 * @param configurationDir - Каталог конфигурации проекта: у каждой конфигурации проекта свой файл
 */
export function cacheFilePath(
	context: vscode.ExtensionContext,
	name: string,
	workspaceRoot: string,
	configurationDir?: string
): string {
	const storage = context.storageUri ?? context.globalStorageUri;
	const hash = createHash('sha1').update(directoryKey(workspaceRoot));
	if (configurationDir !== undefined) {
		hash.update(`\n${directoryKey(path.resolve(workspaceRoot, configurationDir))}`);
	}
	const key = hash.digest('hex').slice(0, 8);
	return path.join(storage.fsPath, 'md-sparrow-cache', `${name}-${key}.json`);
}

/**
 * Записанный ответ и отпечаток, при котором он получен.
 *
 * Отпечаток отдаётся вместе с ответом, поэтому считать его на пустом кэше не
 * нужно: первое чтение идёт к md-sparrow без ожидания обхода.
 *
 * @param file - Файл кэша
 * @param valid - Проверка формы ответа
 */
export async function readCachedEntry<T>(
	file: string,
	valid: (payload: unknown) => payload is T
): Promise<{ fingerprint: string; payload: T } | undefined> {
	try {
		const entry = JSON.parse(await fs.readFile(file, 'utf8')) as Partial<CacheEntry<unknown>>;
		if (entry.version === CACHE_FORMAT_VERSION && typeof entry.fingerprint === 'string' && valid(entry.payload)) {
			return { fingerprint: entry.fingerprint, payload: entry.payload };
		}
	} catch {
		/* кэша нет или он не читается: ответ берётся у md-sparrow */
	}
	return undefined;
}

/**
 * Записывает ответ в кэш; неудача записи ответ не отменяет.
 *
 * @param file - Файл кэша
 * @param fingerprint - Отпечаток исходного кода
 * @param payload - Ответ md-sparrow
 */
export async function writeCached<T>(file: string, fingerprint: string, payload: T): Promise<void> {
	try {
		await fs.mkdir(path.dirname(file), { recursive: true });
		const entry: CacheEntry<T> = { version: CACHE_FORMAT_VERSION, fingerprint, payload };
		await fs.writeFile(file, JSON.stringify(entry), 'utf8');
	} catch (error) {
		log.warn(`кэш не записан ${file}: ${error instanceof Error ? error.message : String(error)}`);
	}
}
