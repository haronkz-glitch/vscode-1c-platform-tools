import type { QueryGroups } from '../../../contracts/sourceProvider';
import type { FileVersion } from '../../../contracts/inputs';
import * as path from 'node:path';
import type * as vscode from 'vscode';
import { objectFile, typeDirectory } from '../../../../../shared/objectPaths';
import { ensureMdSparrowRuntime, type MdSparrowRuntime } from '../../../../metadata/mdSparrowBootstrap';
import { cachedByFiles, fileFingerprint, runtimeSalt } from '../../../../metadata/mdSparrowCache';
import { hasAdoptedProperties } from '../../../../metadata/isAdopted';
import { runMdSparrowParamsRead } from '../../../../metadata/mdSparrowParams';
import { mdSparrowSchemaFlagFromConfigurationXml } from '../../../../metadata/mdSparrowSchemaVersion';
import type { QueryTableField, QueryTableSchema } from '../../../analysis/sdbl/queryTableSchema';
import { checkCancellation, SourceDataError, sourceError } from '../../../core/sourceError';
import { batchFileVersion, persistedVersion } from '../../../core/sourceVersion';
import type { MetadataObjectIdentity, MetadataProperties, ProjectRef, TargetDescriptor } from '../../../contracts/targets';
import type { MetadataResolvedTypeResult } from '../../../contracts/metadata';
import { bslSource } from '../../project/sourceOwnership';
import { createPendingHostCache } from '../../../cache/hostCache';
import { metadataSource, type Item } from '../metadataInventory';
import type { MetadataSourceProvider } from '../metadataSource';
import { fileUri, prepareProjectSources, sameFile, type PreparedProjectSources } from '../../project/projectSource';
import { composeQueryTables, queryFieldConflicts } from './queryMetadataComposition';
import { currentInputs, definitionInputs, registerInputs, sameInputs, type DefinitionInputs } from './queryDefinitionInputs';
import { withTypeConflict } from '../composition/metadataEffectiveProperties';
import { completeTables, queryIdentifier as identifier, queryTableMatches, queryLayer, type QueryLayer, readQueryMetadataNames, type QueryMetadataNames } from './queryMetadataDto';

type Token = vscode.CancellationToken;
type LayerRead = { readonly inputs: DefinitionInputs; readonly layer: QueryLayer };
type LayerEntry = { current: { readonly inputs: DefinitionInputs; readonly layer?: QueryLayer } };

function retainedLayer({ inputs, layer }: LayerRead): LayerEntry['current'] {
	return layer.retain ? { inputs, layer } : { inputs };
}

/** Query-table metadata is read in Host, using the Code Style inventory and md-sparrow runtime. */
export class QueryMetadataSource {
	private readonly pending = createPendingHostCache<string, LayerRead>();
	private dictionary?: { readonly stamp: string; readonly names: Promise<QueryMetadataNames | undefined> };

	constructor(private readonly context: vscode.ExtensionContext, private readonly metadata: MetadataSourceProvider,
		private readonly inventoryRevision: (projectKey: string) => number = () => 0) {}

	async read(project: ProjectRef, target: TargetDescriptor, name: readonly string[], fileVersion: FileVersion,
		token: Token, consumer?: object, forMember = false, local?: MetadataObjectIdentity): Promise<QueryTableSchema | undefined> {
		try { return await this.readOwned(project, target, name, fileVersion, token, consumer, forMember, local); }
		catch (error) {
			checkCancellation(token);
			throw sourceError(error);
		}
	}

	private async readOwned(project: ProjectRef, target: TargetDescriptor, name: readonly string[], fileVersion: FileVersion,
		token: Token, consumer: object | undefined, forMember: boolean, local?: MetadataObjectIdentity): Promise<QueryTableSchema | undefined> {
		checkCancellation(token);
		if (target.projectKey !== project.key || name.length < 2 || name.length > 3 ||
			!name.every(part => identifier.test(part))) { return undefined; }
		const paths = prepareProjectSources(project);
		const source = target.sourceKind === 'bsl' ? bslSource(project, target, paths) : metadataSource(project, target, paths);
		if (!source) { return undefined; }
		const runtime = await ensureMdSparrowRuntime(this.context, project.root);
		const runtimeVersion = await runtimeSalt(runtime);
		this.metadata.inventory.observeRuntime(runtime.jarPath, runtimeVersion);
		const names = await this.names(runtime, runtimeVersion);
		const kind = names?.objects.get(name[0].toLowerCase());
		if (!names || !kind) { return undefined; }
		const revision = this.inventoryRevision(project.key);
		const groups = !local && !forMember ? (consumer as { queryGroups?: QueryGroups } | undefined)?.queryGroups : undefined;
		const key = kind.en + '.' + name[1].toLowerCase();
		checkCancellation(token);
		const ready = await groups?.peek(key);
		if (ready) {
			if (ready.revision !== revision || ready.jarPath !== runtime.jarPath || ready.runtimeVersion !== runtimeVersion ||
				!(await Promise.all(ready.verify.map(verify => verify()))).every(Boolean) ||
				revision !== this.inventoryRevision(project.key)) { throw staleMetadata(); }
			checkCancellation(token);
			const matches = ready.tables.filter(table => queryTableMatches(table, name));
			return matches.length === 1 ? matches[0] : undefined;
		}
		const snapshot = await this.metadata.consumers.queryObjects(project, target, `${kind.en}.${name[1]}`, fileVersion, token, consumer, local);
		if (!snapshot) { return undefined; }
		const { item, group, common } = snapshot;
		const rootVersions = await captureVersions(snapshot.roots.map(root => root.entry), fileVersion, true);
		const checks: (() => Promise<boolean>)[] = [];
		let eligible = snapshot.complete && !!groups;
		const readLayer = async (item: Item, properties?: MetadataProperties) => {
			const tables = await this.readLayer(item, properties, {
				project, paths, snapshot, rootVersions, runtime, runtimeVersion, names, kind, revision, fileVersion, token, forMember,
				retain: check => { if (check) { checks.push(check); } else { eligible = false; } },
			});
			if (!tables) { eligible = false; }
			return tables;
		};
		const schemas = group || common ? await composeQueryTables(item, readLayer, group, common) : await readLayer(item);
		checkCancellation(token);
		if (revision !== this.inventoryRevision(project.key)) { throw staleMetadata(); }
		if (eligible && schemas && checks.length && completeTables(schemas)) {
			groups!.seedIfAbsent(key, { jarPath: runtime.jarPath, runtimeVersion, revision, tables: schemas, verify: checks });
		}
		const matching = schemas?.filter(schema => queryTableMatches(schema, name));
		if (matching?.length !== 1) { return undefined; }
		if (local) { return { ...matching[0], owner: local }; }
		return snapshot.complete ? matching[0] : { ...matching[0], complete: false, nestedTablesComplete: false };
	}

	private async readLayer(item: Item, properties: MetadataProperties | undefined, context: {
		project: ProjectRef; paths: PreparedProjectSources; snapshot: NonNullable<Awaited<ReturnType<MetadataSourceProvider['consumers']['queryObjects']>>>;
		rootVersions: ReadonlyMap<string, string>;
		runtime: MdSparrowRuntime; runtimeVersion: string; names: QueryMetadataNames; kind: { en: string; ru: string };
		revision: number; fileVersion: FileVersion; token: Token; forMember: boolean;
		retain(check?: () => Promise<boolean>): void;
	}) {
		const { project, snapshot, rootVersions, runtime, runtimeVersion, names, kind, revision, fileVersion, token, forMember } = context;
		const { roots } = snapshot;
		const owner = item.target;
		const root = roots.find(root => root.key === owner.sourceKey);
		const object = owner.metadata;
		if (!root || !object || object.schemaSupported === false || !owner.name) { return undefined; }
		const files = new Set(rootVersions.keys());
		const relative = objectFile(root.format, kind.ru, owner.name);
		if (!relative || !sameFile(path.join(root.root, relative), object.objectFile)) { return undefined; }
		files.add(object.objectFile);
		const objectVersion = snapshot.group?.layers.find(layer => layer.item === item)?.version ?? await fileVersion(fileUri(object.objectFile));
		let accountChart: string | undefined;
		if (kind.en === 'AccountingRegister' || root.kind === 'extension' && !properties && object.targetVersion !== objectVersion) {
			const dto = properties ?? (await this.metadata.read(project, { ...owner,
				metadata: { ...object, targetVersion: objectVersion, configurationVersion: rootVersions.get(root.entry) } }, token)).dto;
			if (!dto || !properties && hasAdoptedProperties(dto, dto.scalars, dto[`${kind.en[0].toLowerCase()}${kind.en.slice(1)}`])) { return undefined; }
			const scalars = dto.scalars as Readonly<Record<string, unknown>> | undefined;
			const chart = scalars?.ChartOfAccounts ?? scalars?.chartOfAccounts;
			if (typeof chart === 'string' && /^ChartOfAccounts\./iu.test(chart)) { accountChart = chart.slice(chart.indexOf('.') + 1); }
		}
		for (const { target: item } of snapshot.dependencies) {
			if (item.sourceKey !== root.key) { continue; }
			const common = item.objectType === 'CommonAttribute';
			const chart = kind.en === 'AccountingRegister' && item.objectType === 'ChartOfAccounts' &&
				(!accountChart || accountChart.toLowerCase() === item.name?.toLowerCase());
			if ((common || chart) && item.metadata) {
				files.add(item.metadata.objectFile);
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
				fileVersion.observe?.(fileUri(root.entry), { reason: 'content', kind: 'ChartOfAccounts' });
				directories.push(path.join(root.root, typeDirectory('ПланСчетов')!));
			}
		}
		const cacheKey = JSON.stringify(['code-style-query-tables-v68', project.key, owner.sourceKey, object.objectFile,
			roots.map(root => root.key)]);
		const salt = [runtime.jarPath, runtimeVersion, schemaVersion ?? root.format, 'ru', JSON.stringify([...dependencies])];
		const inputFiles = [...files];
		const currentFingerprint = () => fileFingerprint(inputFiles, salt, directories);
		const fingerprint = await currentFingerprint();
		const assertSnapshot = async (active: Token) => {
			await assertCurrent(dependencies, active);
			if (revision !== this.inventoryRevision(project.key)) { throw staleMetadata(); }
		};
		await assertSnapshot(token);
		const read = async (active: Token) => {
			const result = await runMdSparrowParamsRead(runtime, {
				op: 'cf-md-query-tables', objectXml: object.objectFile, schemaVersion, lang: 'ru',
			}, { cwd: project.root, token: active }).catch(error => { checkCancellation(active); throw error; });
			await assertSnapshot(active);
			if (await currentFingerprint() !== fingerprint) { throw staleMetadata(); }
			if (result.exitCode !== 0) {
				throw new SourceDataError('sourceReadFailed', `cf-md-query-tables: ${result.stderr.trim() || result.stdout.trim()}`);
			}
			return queryLayer(JSON.parse(result.stdout) as unknown, names, `${kind.ru}.${owner.name}`, item.object);
		};
		const readCached = async (active: Token): Promise<LayerRead> => {
			// Прямые входы известны только после чтения, поэтому их снимок живёт внутри записи S9.
			const load = async (known?: DefinitionInputs) => {
				checkCancellation(active);
				const result = await definitionInputs(context.paths, snapshot, await read(active), known);
				checkCancellation(active);
				return result;
			};
			let cold: Awaited<ReturnType<typeof load>> | undefined;
			const entry = await cachedByFiles<LayerEntry>(cacheKey, inputFiles, [...salt, fingerprint], async () => {
				cold = await load();
				return { current: retainedLayer(cold) };
			}, value => !!value.current.layer || !!cold?.missing, directories);
			if (cold) { return cold; }
			const previous = entry.current;
			const { layer, inputs } = previous;
			if (layer && !inputs.size) { return { layer, inputs }; }
			const before = await currentInputs(inputs);
			if (layer && sameInputs(inputs, before)) { return { layer, inputs }; }
			const result = await load(before);
			if (entry.current !== previous) { throw staleMetadata(); }
			entry.current = retainedLayer(result);
			return result;
		};
		const key = `${cacheKey}:${revision}:${fingerprint}`;
		let layer: QueryLayer;
		try {
			if (forMember) { layer = await read(token); }
			else {
				const result = await this.pending.getOrCompute(key, fingerprint, token, readCached);
				layer = result.layer;
				if (result.inputs.size) { await registerInputs(result.inputs, fileVersion); }
			}
		} finally {
			checkCancellation(token);
			if (await currentFingerprint() !== fingerprint) { throw staleMetadata(); }
			await assertSnapshot(token);
		}
		if (layer.hidden || forMember && layer.definitions.length) {
			for (const root of roots) {
				for (const kind of ['DefinedType', 'ChartOfCharacteristicTypes']) {
					fileVersion.observe?.(fileUri(root.entry), { reason: 'content', kind });
				}
			}
		}
		context.retain(layer.retain ? async () => await currentFingerprint() === fingerprint : undefined);
		return layer.tables;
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
		const number = table.kind === 'main' && table.owner?.kind === 'Document' && field.kind === 'standard' &&
			field.nameEn?.toLowerCase() === 'number' ? await this.metadata.objects.documentNumberType(project, target, table.owner,
				fileVersion, token, consumer) : undefined;
		const direct = await this.metadata.objects.type(project, target, number ?? field.type ?? {}, fileVersion, token, consumer,
			table.typeCompositions, table.owner);
		if (direct.status !== 'ready') { return direct; }
		const issue = queryFieldConflicts.get(field);
		let type = direct.type;
		if (issue) { type = withTypeConflict(type, issue); }
		else if (field.kind === 'standard' && field.nameEn?.toLowerCase() === 'recorder' && table.owner) {
			type = await this.metadata.consumers.recorderType(project, target, table.owner, type, fileVersion, token, consumer);
		}
		else { return direct; }
		return { status: 'ready', type, complete: type.complete, incomplete: type.incomplete[0] };
	}
}

async function captureVersions(files: readonly string[], fileVersion: FileVersion, roots = false): Promise<Map<string, string>> {
	const read = batchFileVersion(fileVersion);
	return new Map(await Promise.all(files.map(async file => [file, await read(fileUri(file), roots ? { reason: 'version' } : undefined)] as const)));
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
