/**
 * Загрузка JSON-дерева метаданных из md-sparrow (`project-metadata-tree`).
 * @module metadataTreeService
 */

import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { clearMdSparrowJarCache, ensureMdSparrowRuntime } from './mdSparrowBootstrap';
import { isMdSparrowUnknownCommandError, MdSparrowOutdatedError } from './mdSparrowErrors';
import { logger } from '../../shared/logger';
import { detectedSourceDirs, type SourceDirs } from '../../shared/sourcePaths';
import { runMdSparrowParamsRead, supportEnabled, type MdSparrowParams } from './mdSparrowParams';
import { cacheFilePath, readCachedEntry, runtimeSalt, sourceFingerprint, writeCached, type FingerprintScope } from './mdSparrowCache';

const log = logger.scope('metadata');

export class MetadataTreeChangedError extends Error {}

/** Контракт с md-sparrow {@link io.github.yellowhammer.designerxml.cf.ProjectMetadataTreeDto}. */
export interface ProjectMetadataTreeDto {
	readonly projectRoot: string;
	readonly mainSchemaVersion: string;
	readonly mainSchemaVersionFlag: string;
	readonly sources: MetadataSourceDto[];
}

export interface MetadataSourceDto {
	readonly kind: string;
	readonly id: string;
	readonly label: string;
	readonly configurationXmlRelativePath: string;
	readonly metadataRootRelativePath: string;
	/** Версия выгрузки источника (`MetaDataObject/@version`); у внешних файлов пусто. */
	readonly schemaVersion?: string;
	/** Версия конфигурации или расширения (`Version`). Пусто у внешних отчётов и обработок. */
	readonly version?: string;
	/** Формат выгрузки читается md-sparrow; `false` у расширения чужого формата: состав пуст. */
	readonly schemaSupported?: boolean;
	/** Правило поддержки самого корня конфигурации: locked либо editable. */
	readonly support?: string;
	/** Возможность изменения включена конфигуратором: без неё правила не правятся. */
	readonly supportEditingEnabled?: boolean;
	/** Отпечаток правил поддержки на момент чтения дерева. */
	readonly supportGeneration?: string;
	readonly groups: MetadataGroupDto[];
}

export interface MetadataSubgroupDto {
	readonly id: string;
	readonly label: string;
	readonly iconHint: string;
	readonly items: MetadataItemDto[];
	readonly canAdd?: boolean;
}

export interface MetadataGroupDto {
	readonly id: string;
	readonly label: string;
	readonly iconHint: string;
	readonly items: MetadataItemDto[];
	readonly subgroups?: MetadataSubgroupDto[];
}

/** Что открывать по клику: контракт {@code MdObjectOpen.Target} из md-sparrow. */
export type MetadataOpenAction = 'form' | 'module' | 'properties';

export interface MetadataItemOpenDto {
	readonly action: MetadataOpenAction;
	readonly relativePath?: string;
	readonly moduleRelativePath?: string;
}

export interface MetadataItemDto {
	readonly objectType: string;
	readonly name: string;
	readonly relativePath: string;
	/** Принадлежность объекта расширения: `Adopted` у заимствованного; у конфигурации пусто. */
	readonly objectBelonging?: string;
	/** Поддержка поставщика: locked - изменение запрещено, editable - разрешено. */
	readonly support?: string;
	/** Синоним объекта: участвует в поиске по дереву. */
	readonly synonym?: string;
	/** Вид содержимого общего макета, определённый md-sparrow. */
	readonly templateContentKind?: string;
	/** Необязательная цель открытия из md-sparrow; клик в IDE работает и без неё. */
	readonly open?: MetadataItemOpenDto;
}

/** Абсолютные пути цели открытия: relativePath из дерева склеивается с корнем проекта. */
export interface MetadataObjectOpen {
	readonly action: MetadataOpenAction;
	readonly fsPath?: string;
	readonly moduleFsPath?: string;
}

/**
 * Переводит цель открытия из JSON дерева в абсолютные пути.
 *
 * @param dto Поле {@code open} объекта из md-sparrow.
 * @param workspaceRoot Корень проекта.
 * @returns Цель с абсолютными путями или {@code undefined}, если открывать нечего.
 */
export function resolveMetadataOpen(
	dto: MetadataItemOpenDto | undefined,
	workspaceRoot: string
): MetadataObjectOpen | undefined {
	if (!dto) {
		return undefined;
	}
	if (dto.action === 'properties') {
		return { action: 'properties' };
	}
	if ((dto.action !== 'form' && dto.action !== 'module') || !dto.relativePath) {
		return undefined;
	}
	return {
		action: dto.action,
		fsPath: path.join(workspaceRoot, dto.relativePath),
		moduleFsPath: dto.moduleRelativePath ? path.join(workspaceRoot, dto.moduleRelativePath) : undefined,
	};
}

/**
 * Дерево метаданных корня рабочей области: из кэша, пока исходный код не менялся, иначе от md-sparrow.
 */
export async function loadProjectMetadataTree(
	context: vscode.ExtensionContext,
	projectRoot: string,
	token?: vscode.CancellationToken,
	versions?: Map<string, string>,
	scope?: MetadataTreeScope
): Promise<ProjectMetadataTreeDto> {
	const abs = path.normalize(path.resolve(projectRoot));
	const checkCancellation = (): void => {
		if (token?.isCancellationRequested) { throw new vscode.CancellationError(); }
	};
	checkCancellation();
	const params = await projectMetadataTreeParams(abs, scope && {
		scope, storage: (context.storageUri ?? context.globalStorageUri).fsPath,
	});
	checkCancellation();
	const runtime = await ensureMdSparrowRuntime(context, abs);
	checkCancellation();
	const cacheFile = cacheFilePath(context, scope ? 'code-style-project-metadata-tree' : 'project-metadata-tree', abs, params.cfDir);
	const salt = [
		await runtimeSalt(runtime),
		`поддержка:${supportEnabled()}`,
		JSON.stringify(params),
		...(scope ? [JSON.stringify(scope.sourceKeys)] : []),
	];
	const fingerprintOf = (captured?: Map<string, string>): Promise<string> =>
		sourceFingerprint(abs, salt, captured, token, scope);
	const entry = await readCachedEntry(cacheFile, isProjectMetadataTreeDto);
	const initial = entry || versions ? await fingerprintOf(versions) : undefined;
	checkCancellation();
	if (entry && entry.fingerprint === initial) {
		log.debug('дерево метаданных из кэша');
		return entry.payload;
	}
	await scope?.validate();
	checkCancellation();
	const [res, fingerprint] = await Promise.all([
		runProjectMetadataTreeWithRepair(context, abs, runtime, params, token),
		initial ?? fingerprintOf(),
	]);
	checkCancellation();
	if (res.exitCode !== 0) {
		const errText = res.stderr.trim() || res.stdout.trim() || `код ${res.exitCode}`;
		if (isMdSparrowUnknownCommandError(res.stderr, res.stdout)) {
			throw new MdSparrowOutdatedError();
		}
		throw new Error(errText);
	}
	const line = res.stdout.trim();
	let parsed: unknown;
	try {
		parsed = JSON.parse(line) as unknown;
	} catch {
		throw new Error(`Ожидался JSON, получено: ${line.slice(0, 200)}`);
	}
	if (!isProjectMetadataTreeDto(parsed)) {
		log.error('дерево: неожиданная форма JSON ответа md-sparrow');
		throw new Error('Не удалось разобрать ответ md-sparrow.');
	}
	if (versions) {
		await scope?.validate();
		if (await fingerprintOf() !== fingerprint) { throw new MetadataTreeChangedError('Исходники изменились во время чтения дерева метаданных.'); }
	}
	checkCancellation();
	await writeCached(cacheFile, fingerprint, parsed);
	return parsed;
}

export interface MetadataTreeScope extends FingerprintScope {
	readonly sourceKeys: readonly string[];
	readonly projectRoot: string;
	readonly dirs: Pick<SourceDirs, 'cfeDirs' | 'epfDirs' | 'erfDirs'> & { cf?: string };
	validate(): Promise<void>;
}
/** Пустой список в md-sparrow включает поиск подкаталогов. Для отсутствующих групп каталог остаётся пустым. */
async function scopedDirs(scope: MetadataTreeScope, storage: string, projectRoot: string): Promise<SourceDirs> {
	await scope.validate();
	const { dirs } = scope;
	const empty = path.join(storage, 'md-sparrow-cache', 'empty-source-directory');
	if (!dirs.cf || !dirs.cfeDirs.length || !dirs.epfDirs.length || !dirs.erfDirs.length) {
		await fs.mkdir(empty, { recursive: true });
		if (!(await fs.lstat(empty)).isDirectory() || (await fs.readdir(empty)).length > 0) {
			throw new Error('Ожидался пустой каталог кэша для отсутствующих источников.');
		}
	}
	const base = path.relative(scope.projectRoot, projectRoot) || '.';
	return { ...dirs, cf: dirs.cf ?? empty, cfe: dirs.cfeDirs.length ? base : empty,
		epf: dirs.epfDirs.length ? base : empty, erf: dirs.erfDirs.length ? base : empty };
}
/** Параметры project-metadata-tree с каталогами исходного кода из раскладки. */
export async function projectMetadataTreeParams(projectRootAbs: string,
	owned?: { scope: MetadataTreeScope; storage: string }): Promise<MdSparrowParams> {
	const dirs = owned ? await scopedDirs(owned.scope, owned.storage, projectRootAbs) : await detectedSourceDirs(projectRootAbs);
	return {
		op: 'project-metadata-tree',
		projectRoot: owned?.scope.projectRoot ?? projectRootAbs,
		cfDir: dirs.cf,
		cfeDir: dirs.cfe,
		epfDir: dirs.epf,
		erfDir: dirs.erf,
		cfeDirs: dirs.cfeDirs,
		epfDirs: dirs.epfDirs,
		erfDirs: dirs.erfDirs,
	};
}

async function runProjectMetadataTreeWithRepair(context: vscode.ExtensionContext, abs: string,
	runtime: Awaited<ReturnType<typeof ensureMdSparrowRuntime>>, params: MdSparrowParams, token?: vscode.CancellationToken) {
	const initialRes = await runMdSparrowParamsRead(runtime, params, { cwd: abs, token });
	if (!token?.isCancellationRequested && initialRes.exitCode !== 0 && shouldRepairJarAndRetry(initialRes.stderr, initialRes.stdout)) {
		log.warn('ошибка загрузки классов md-sparrow: очищаем кэш JAR и повторяем запуск');
		await clearMdSparrowJarCache(context);
		const repairedRuntime = await ensureMdSparrowRuntime(context, abs);
		if (token?.isCancellationRequested) { throw new vscode.CancellationError(); }
		return runMdSparrowParamsRead(repairedRuntime, params, { cwd: abs, token });
	}
	return initialRes;
}

function shouldRepairJarAndRetry(stderr: string, stdout: string): boolean {
	const text = `${stderr}\n${stdout}`;
	return /NoClassDefFoundError|ClassNotFoundException/i.test(text);
}

function isProjectMetadataTreeDto(v: unknown): v is ProjectMetadataTreeDto {
	if (v === null || typeof v !== 'object') {
		return false;
	}
	const o = v as Record<string, unknown>;
	return (
		typeof o.projectRoot === 'string' &&
		typeof o.mainSchemaVersion === 'string' &&
		typeof o.mainSchemaVersionFlag === 'string' &&
		Array.isArray(o.sources)
	);
}
