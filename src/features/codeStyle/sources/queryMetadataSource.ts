import * as path from 'node:path';
import type * as vscode from 'vscode';
import { objectFile, typeDirectory } from '../../../shared/objectPaths';
import { ensureMdSparrowRuntime, type MdSparrowRuntime } from '../../metadata/mdSparrowBootstrap';
import { cachedByFiles, fileFingerprint, runtimeSalt } from '../../metadata/mdSparrowCache';
import { hasAdoptedProperties } from '../../metadata/isAdopted';
import { runMdSparrowParamsRead } from '../../metadata/mdSparrowParams';
import { mdSparrowSchemaFlagFromConfigurationXml } from '../../metadata/mdSparrowSchemaVersion';
import { objectType, unknownType, valueType } from '../analysis/metadata/resolveTypes';
import type { QueryTableField, QueryTableSchema } from '../analysis/sdbl/queryTableSchema';
import { SourceDataError, sourceError } from '../core/sourceError';
import { persistedVersion } from '../core/sourceVersion';
import type { MetadataResolvedTypeResult, ProjectRef, TargetDescriptor } from '../core/types';
import { bslSource } from './metadataOwnership';
import { metadataSource } from './metadataInventory';
import type { MetadataSourceProvider } from './metadataSource';
import { fileUri, sameFile } from './projectSource';
import { queryTableMatches, queryTables, readQueryMetadataNames, type QueryMetadataNames } from './queryMetadataDto';

type FileVersion = (uri: string) => Promise<string>;
type Token = vscode.CancellationToken;

const identifier = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;

function checkCancellation(token: Token): void {
	if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
}

/** Query-table metadata is read in Host, using the Code Style inventory and md-sparrow runtime. */
export class QueryMetadataSource {
	private readonly pending = new Map<string, Promise<readonly QueryTableSchema[] | undefined>>();
	private dictionary?: { readonly stamp: string; readonly names: Promise<QueryMetadataNames | undefined> };

	constructor(private readonly context: vscode.ExtensionContext, private readonly metadata: MetadataSourceProvider,
		private readonly inventoryRevision: (projectKey: string) => number = () => 0) {}

	async read(project: ProjectRef, target: TargetDescriptor, name: readonly string[], fileVersion: FileVersion,
		token: Token, consumer?: object, forMember = false): Promise<QueryTableSchema | undefined> {
		try { return await this.readOwned(project, target, name, fileVersion, token, consumer, forMember); }
		catch (error) {
			checkCancellation(token);
			throw sourceError(error);
		}
	}

	private async readOwned(project: ProjectRef, target: TargetDescriptor, name: readonly string[], fileVersion: FileVersion,
		token: Token, consumer: object | undefined, forMember: boolean): Promise<QueryTableSchema | undefined> {
		checkCancellation(token);
		if (target.projectKey !== project.key || name.length < 2 || name.length > 3 ||
			!name.every(part => identifier.test(part))) { return undefined; }
		const source = bslSource(project, target) ?? metadataSource(project, target);
		if (!source) { return undefined; }
		const runtime = await ensureMdSparrowRuntime(this.context, project.root);
		const runtimeVersion = await runtimeSalt(runtime);
		const names = await this.names(runtime, runtimeVersion);
		const kind = names?.objects.get(name[0].toLowerCase());
		if (!names || !kind) { return undefined; }
		const revision = this.inventoryRevision(project.key);
		const snapshot = await this.metadata.objects.queryObjects(project, target, `${kind.en}.${name[1]}`, fileVersion, token, consumer);
		if (!snapshot) { return undefined; }
		const { item, roots } = snapshot;
		const owner = item.target;
		const root = roots.find(root => root.key === owner.sourceKey);
		const object = owner.metadata;
		if (!root || !object || object.schemaSupported === false || !owner.name) { return undefined; }
		const files = new Set(roots.map(root => root.entry));
		const rootVersions = await captureVersions([...files], fileVersion);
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
		for (const { target: item } of snapshot.dependencies) {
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
		const complete = snapshot.complete && dependencyRoots.size === 1;
		const cacheKey = JSON.stringify(['code-style-query-tables', project.key, owner.sourceKey, object.objectFile,
			roots.map(root => root.key)]);
		const salt = [runtime.jarPath, runtimeVersion, schemaVersion ?? root.format, 'ru', String(complete), JSON.stringify([...dependencies])];
		const inputFiles = [...files];
		const currentFingerprint = () => fileFingerprint(inputFiles, salt, directories);
		const fingerprint = await currentFingerprint();
		const assertSnapshot = async () => {
			await assertCurrent(dependencies, token);
			if (revision !== this.inventoryRevision(project.key)) { throw staleMetadata(); }
		};
		await assertSnapshot();
		const read = async () => {
			const result = await runMdSparrowParamsRead(runtime, {
				op: 'cf-md-query-tables', objectXml: object.objectFile, schemaVersion, lang: 'ru',
			}, { cwd: project.root, token }).catch(error => { checkCancellation(token); throw error; });
			await assertSnapshot();
			if (await currentFingerprint() !== fingerprint) { throw staleMetadata(); }
			if (result.exitCode !== 0) {
				throw new SourceDataError('sourceReadFailed', `cf-md-query-tables: ${result.stderr.trim() || result.stdout.trim()}`);
			}
			return queryTables(JSON.parse(result.stdout) as unknown, names, `${kind.ru}.${owner.name}`, complete, item.object);
		};
		const readCached = () => cachedByFiles(cacheKey, inputFiles, salt, read,
			value => value?.every(table => table.complete && table.nestedTablesComplete !== false) === true, directories);
		// Внешние определения типов не входят в отпечаток схемы. Для членов схема живёт только в снимке цели.
		const tables = forMember ? await read() : await this.readTables(`${cacheKey}:${revision}:${fingerprint}`, readCached, token);
		if (await currentFingerprint() !== fingerprint) { throw staleMetadata(); }
		await assertSnapshot();
		const matching = tables?.filter(schema => queryTableMatches(schema, name));
		return matching?.length === 1 ? matching[0] : undefined;
	}

	private names(runtime: MdSparrowRuntime, version: string): Promise<QueryMetadataNames | undefined> {
		const stamp = JSON.stringify([runtime.jarPath, version]);
		if (this.dictionary?.stamp === stamp) { return this.dictionary.names; }
		const names = readQueryMetadataNames(runtime.jarPath).catch(error => {
			if (this.dictionary?.names === names) { this.dictionary = undefined; }
			throw error;
		});
		this.dictionary = { stamp, names };
		return names;
	}

	async fieldType(project: ProjectRef, target: TargetDescriptor, table: QueryTableSchema, field: QueryTableField,
		fileVersion: FileVersion, token: Token, consumer?: object): Promise<MetadataResolvedTypeResult> {
		const direct = await this.metadata.objects.type(project, target, field.type ?? {}, fileVersion, token, consumer,
			table.typeCompositions, table.owner);
		if (direct.status !== 'ready' || direct.complete || field.kind !== 'standard' ||
			field.nameEn?.toLowerCase() !== 'recorder' || !table.owner ||
			!['InformationRegister', 'AccumulationRegister', 'AccountingRegister', 'CalculationRegister'].includes(table.owner.kind)) {
			return direct;
		}
		const relations = await this.metadata.objects.relations(project, target, table.owner, 'documentPostingRegisters',
			'incoming', fileVersion, token, consumer);
		if (relations.status !== 'ready' || !relations.objects.length) { return direct; }
		const alternatives = relations.objects.map(object => objectType('reference', object));
		const matching = direct.type.alternatives.every(value => alternatives.some(alternative => alternative.key === value.key));
		const remaining = relations.complete && matching && direct.type.declaration.entries.length === 0
			? direct.type.incomplete.filter(reason => reason.key !== unknownType.key) : direct.type.incomplete;
		const complete = relations.complete && matching && remaining.length === 0;
		const type = { ...valueType(direct.type.declaration, [...direct.type.alternatives, ...alternatives],
			[...remaining, ...(!relations.complete || !matching ? [relations.incomplete ?? unknownType] : [])]),
			origins: [...direct.type.origins ?? [], { kind: 'relation' as const, name: 'documentPostingRegisters' }] };
		return { status: 'ready', type, complete, incomplete: type.incomplete[0] };
	}

	private async readTables(key: string, read: () => Promise<readonly QueryTableSchema[] | undefined>,
		token: Token): Promise<readonly QueryTableSchema[] | undefined> {
		const shared = this.pending.get(key);
		const result = shared ?? read();
		this.pending.set(key, result);
		try { return await result; }
		catch (error) {
			checkCancellation(token);
			if (shared && error instanceof SourceDataError && error.code === 'cancelled') {
				if (this.pending.get(key) === result) { this.pending.delete(key); }
				return this.readTables(key, read, token);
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
