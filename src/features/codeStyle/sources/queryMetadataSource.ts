import * as path from 'node:path';
import type * as vscode from 'vscode';
import { logger } from '../../../shared/logger';
import { objectFile, typeDirectory } from '../../../shared/objectPaths';
import { ensureMdSparrowRuntime, type MdSparrowRuntime } from '../../metadata/mdSparrowBootstrap';
import { cachedByFiles, fileFingerprint, runtimeSalt } from '../../metadata/mdSparrowCache';
import { hasAdoptedProperties, isAdopted } from '../../metadata/isAdopted';
import { runMdSparrowParamsRead } from '../../metadata/mdSparrowParams';
import { mdSparrowSchemaFlagFromConfigurationXml } from '../../metadata/mdSparrowSchemaVersion';
import type { QueryTableSchema } from '../analysis/sdbl/queryTableSchema';
import { SourceDataError } from '../core/sourceError';
import { persistedVersion } from '../core/sourceVersion';
import type { ProjectRef, SourceInventory, SourceRef, TargetDescriptor } from '../core/types';
import { baseConfiguration } from './bslMetadataSource';
import type { MetadataSourceProvider } from './metadataSource';
import { filePath, fileUri, prepareProjectSources, sameFile } from './projectSource';
import { queryTableMatches, queryTables, readQueryMetadataNames, type QueryMetadataNames } from './queryMetadataDto';

type FileVersion = (uri: string) => Promise<string>;
type Token = vscode.CancellationToken;
type StampedInventory = { readonly stamp: string; readonly inventory: Promise<SourceInventory> };

const identifier = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;
const log = logger.scope('code-style');
const inventoryLimit = 16;

function checkCancellation(token: Token): void {
	if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
}

/** Query-table metadata is read in Host, using the Code Style inventory and md-sparrow runtime. */
export class QueryMetadataSource {
	private readonly inventories = new Map<string, StampedInventory>();
	private readonly pending = new Map<string, Promise<readonly QueryTableSchema[] | undefined>>();
	private dictionary?: { readonly stamp: string; readonly names: Promise<QueryMetadataNames | undefined> };

	constructor(private readonly context: vscode.ExtensionContext, private readonly metadata: MetadataSourceProvider,
		private readonly inventoryRevision: (projectKey: string) => number = () => 0) {}

	async read(project: ProjectRef, target: TargetDescriptor, name: readonly string[], fileVersion: FileVersion,
		token: Token): Promise<QueryTableSchema | undefined> {
		try { return await this.readOwned(project, target, name, fileVersion, token); }
		catch (error) {
			checkCancellation(token);
			if (error instanceof SourceDataError && ['dirtySource', 'staleSource', 'cancelled'].includes(error.code)) { throw error; }
			log.debug(`Не удалось получить схему ${name.join('.')}: ${String(error)}`);
			return undefined;
		}
	}

	private async readOwned(project: ProjectRef, target: TargetDescriptor, name: readonly string[], fileVersion: FileVersion,
		token: Token): Promise<QueryTableSchema | undefined> {
		checkCancellation(token);
		if (target.sourceKind !== 'bsl' || target.projectKey !== project.key || name.length < 2 || name.length > 3 ||
			!name.every(part => identifier.test(part))) { return undefined; }
		const paths = prepareProjectSources(project);
		const file = filePath(target.uri);
		const source = file && paths.sourceForFile(file);
		if (!source || source.key !== target.sourceKey) { return undefined; }
		const base = source.kind === 'configuration' ? source : baseConfiguration(project, source, paths);
		const roots = [source.kind === 'extension' ? source : undefined, base].filter((root): root is SourceRef => !!root);
		if (!roots.length) { return undefined; }
		const runtime = await ensureMdSparrowRuntime(this.context, project.root);
		const runtimeVersion = await runtimeSalt(runtime);
		const names = await this.names(runtime, runtimeVersion);
		const kind = names?.objects.get(name[0].toLowerCase());
		if (!names || !kind) { return undefined; }
		const files = new Set(roots.map(root => root.entry));
		const rootVersions = await captureVersions([...files], fileVersion);
		const revision = this.inventoryRevision(project.key);
		const inventory = await this.inventory(project, roots, revision, JSON.stringify([revision, project.excludedRoots,
			paths.roots.map(root => root.key), runtime.jarPath, runtimeVersion, [...rootVersions]]), rootVersions, token);
		if (!inventory.complete && roots.length > 1) { return undefined; }
		const owners = inventory.targets.filter(item => item.objectType?.toLowerCase() === kind.en.toLowerCase() &&
			item.name?.toLowerCase() === name[1].toLowerCase());
		if (owners.length !== 1) { return undefined; }
		const owner = owners[0];
		const root = roots.find(root => root.key === owner.sourceKey);
		const object = owner.metadata;
		if (!root || !object || object.schemaSupported === false || !owner.name || isAdopted(owner.objectBelonging)) {
			return undefined;
		}
		const relative = objectFile(root.format, kind.ru, owner.name);
		if (!relative || !sameFile(path.join(root.root, relative), object.objectFile)) { return undefined; }
		files.add(object.objectFile);
		const objectVersion = await fileVersion(fileUri(object.objectFile));
		let accountChart: string | undefined;
		if (kind.en === 'AccountingRegister' || root.kind === 'extension' && object.targetVersion !== objectVersion) {
			const { dto } = await this.metadata.read(project, { ...owner,
				metadata: { ...object, targetVersion: objectVersion, configurationVersion: rootVersions.get(root.entry) } }, token);
			if (!dto || hasAdoptedProperties(dto, dto.scalars, dto[`${kind.en[0].toLowerCase()}${kind.en.slice(1)}`])) { return undefined; }
			const scalars = dto.scalars as Readonly<Record<string, unknown>> | undefined;
			const chart = scalars?.ChartOfAccounts ?? scalars?.chartOfAccounts;
			if (typeof chart === 'string' && /^ChartOfAccounts\./iu.test(chart)) { accountChart = chart.slice(chart.indexOf('.') + 1); }
		}
		const dependencyRoots = new Set([root.key]);
		for (const item of inventory.targets) {
			const common = item.objectType === 'CommonAttribute';
			const chart = kind.en === 'AccountingRegister' && item.sourceKey === root.key && item.objectType === 'ChartOfAccounts' &&
				(!accountChart || accountChart.toLowerCase() === item.name?.toLowerCase());
			if ((common || chart) && item.metadata) {
				files.add(item.metadata.objectFile);
				if (common) { dependencyRoots.add(item.sourceKey); }
			}
		}
		const dependencies = await captureVersions([...files].filter(file => !rootVersions.has(file) && file !== object.objectFile), fileVersion);
		for (const item of rootVersions) { dependencies.set(...item); }
		dependencies.set(object.objectFile, objectVersion);
		const schemaVersion = root.format === 'designer' ? object.schemaVersion ??
			await mdSparrowSchemaFlagFromConfigurationXml(root.entry) : undefined;
		const directories = roots.map(item => path.join(item.root, typeDirectory('ОбщийРеквизит')!));
		if (kind.en === 'AccountingRegister') {
			if (accountChart && identifier.test(accountChart)) {
				const accountFile = objectFile(root.format, 'ПланСчетов', accountChart);
				if (accountFile) {
					const file = path.join(root.root, accountFile);
					if (![...files].some(known => sameFile(known, file))) {
						try { dependencies.set(file, await fileVersion(fileUri(file))); }
						catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; } }
						files.add(file);
					}
				}
			} else {
				directories.push(path.join(root.root, typeDirectory('ПланСчетов')!));
			}
		}
		const complete = inventory.complete && dependencyRoots.size === 1 && (source.kind !== 'extension' || base !== undefined);
		const cacheKey = JSON.stringify(['code-style-query-tables', project.key, owner.sourceKey, object.objectFile,
			roots.map(root => root.key)]);
		const salt = [runtime.jarPath, runtimeVersion, schemaVersion ?? root.format, 'ru', String(complete), JSON.stringify([...dependencies])];
		const fingerprint = await fileFingerprint([...files], salt, directories);
		const assertSnapshot = async () => {
			await assertCurrent(dependencies, token);
			if (revision !== this.inventoryRevision(project.key)) { throw staleMetadata(); }
		};
		await assertSnapshot();
		const tables = await this.readTables(cacheKey, [...files], directories, salt, `${revision}:${fingerprint}`, async () => {
			const result = await runMdSparrowParamsRead(runtime, {
				op: 'cf-md-query-tables', objectXml: object.objectFile, schemaVersion, lang: 'ru',
			}, { cwd: project.root, token }).catch(error => { checkCancellation(token); throw error; });
			await assertSnapshot();
			if (await fileFingerprint([...files], salt, directories) !== fingerprint) { throw staleMetadata(); }
			if (result.exitCode !== 0) {
				log.debug(`cf-md-query-tables: ${result.stderr.trim() || result.stdout.trim()}`);
				return undefined;
			}
			return queryTables(JSON.parse(result.stdout) as unknown, names, `${kind.ru}.${owner.name}`, complete);
		}, token);
		if (await fileFingerprint([...files], salt, directories) !== fingerprint) { throw staleMetadata(); }
		await assertSnapshot();
		return tables?.find(schema => queryTableMatches(schema, name));
	}

	private names(runtime: MdSparrowRuntime, version: string): Promise<QueryMetadataNames | undefined> {
		const stamp = JSON.stringify([runtime.jarPath, version]);
		if (this.dictionary?.stamp === stamp) { return this.dictionary.names; }
		const names = readQueryMetadataNames(runtime.jarPath).catch(error => {
			if (this.dictionary?.stamp === stamp) { this.dictionary = undefined; }
			throw error;
		});
		this.dictionary = { stamp, names };
		return names;
	}

	private async inventory(project: ProjectRef, roots: readonly SourceRef[], revision: number, stamp: string,
		rootVersions: ReadonlyMap<string, string>, token: Token): Promise<SourceInventory> {
		const sourceKeys = roots.map(root => root.key);
		const key = JSON.stringify([project.key, sourceKeys]);
		const cache = this.inventories;
		const previous = cache.get(key);
		const shared = previous?.stamp === stamp;
		const read = async () => {
			const existing = await this.metadata.fullInventoryCovering(project, sourceKeys, revision);
			checkCancellation(token);
			if (existing && roots.every(root => existing.targets.some(target => target.isSourceRoot &&
				target.sourceKey === root.key && target.metadata?.configurationVersion === rootVersions.get(root.entry)))) { return existing; }
			try {
				const inventory = await this.metadata.enumerate(project, { sourceKeys }, token);
				checkCancellation(token);
				return inventory;
			} catch (error) { checkCancellation(token); throw error; }
		};
		const entry = shared ? previous : { stamp, inventory: read() };
		cache.delete(key);
		cache.set(key, entry);
		if (cache.size > inventoryLimit) { cache.delete(cache.keys().next().value!); }
		let inventory: SourceInventory;
		try { inventory = await entry.inventory; }
		catch (error) {
			if (cache.get(key) === entry) { cache.delete(key); }
			checkCancellation(token);
			if (shared && error instanceof SourceDataError && error.code === 'cancelled') {
				return this.inventory(project, roots, revision, stamp, rootVersions, token);
			}
			throw error;
		}
		if (!inventory.complete && cache.get(key) === entry) { cache.delete(key); }
		checkCancellation(token);
		if (inventory.errors.some(error => error.code === 'sourceInventoryChanged')) { throw staleMetadata(); }
		return inventory;
	}

	private async readTables(cacheKey: string, files: readonly string[], directories: readonly string[], salt: readonly string[],
		pendingStamp: string, read: () => Promise<readonly QueryTableSchema[] | undefined>, token: Token): Promise<readonly QueryTableSchema[] | undefined> {
		const key = `${cacheKey}:${pendingStamp}`;
		const shared = this.pending.get(key);
		const result = shared ?? cachedByFiles(cacheKey, files, salt, read,
			value => value?.every(table => table.complete && table.nestedTablesComplete !== false) === true, directories);
		this.pending.set(key, result);
		try { return await result; }
		catch (error) {
			checkCancellation(token);
			if (shared && error instanceof SourceDataError && error.code === 'cancelled') {
				if (this.pending.get(key) === result) { this.pending.delete(key); }
				return this.readTables(cacheKey, files, directories, salt, pendingStamp, read, token);
			}
			throw error;
		} finally {
			if (this.pending.get(key) === result) { this.pending.delete(key); }
		}
	}
}

async function captureVersions(files: readonly string[], fileVersion: FileVersion): Promise<Map<string, string>> {
	return new Map(await Promise.all(files.map(async file => [file, await fileVersion(fileUri(file))] as const)));
}

async function assertCurrent(versions: ReadonlyMap<string, string>, token: Token): Promise<void> {
	checkCancellation(token);
	const current = await Promise.all([...versions].map(async ([file, version]) => {
		try { return version === await persistedVersion(fileUri(file)); }
		catch (error) {
			if (error instanceof SourceDataError && error.code === 'dirtySource') { throw error; }
			return false;
		}
	}));
	checkCancellation(token);
	if (current.includes(false)) { throw staleMetadata(); }
}

function staleMetadata(): SourceDataError {
	return new SourceDataError('staleSource', 'Метаданные изменились во время анализа запроса.');
}
