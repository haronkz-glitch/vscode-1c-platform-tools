import type { QueryTableSchema } from '../analysis/sdbl/queryTableSchema';
import * as vscode from 'vscode';
import { roleRightsFileOf } from '../../../shared/objectPaths';
import { createModuleInfo } from '../analysis/bsl/moduleInfo';
import { fileUri, prepareProjectSources, type PreparedProjectSources } from '../sources/project/projectSource';
import { createCache, createSourceCache, createWeakCache } from '../cache/cache';
import { canonicalFileUri } from '../core/identity';
import { omittedKnownMembers } from '../core/requests/metadataMemberTransport';
import { assertSavedCanonical, batchFileVersion, freezeSnapshot, persistedVersion, readPersisted, verifyFileVersion } from '../core/sourceVersion';
import { SourceDataError, sourceError } from '../core/sourceError';
import { compareText } from '../core/stableIdentity';
import { selectRoleRights, validRoleRightsSelection } from '../core/metadata/roleRights';
import { queryNamesSchema, queryReadKey, querySchemaTypes, type QuerySourceRequest } from '../core/requests/querySourceProjection';
import { metadataRequestKey, roleRequestKey, type MetadataRequest } from '../core/requests/metadataRequest';
import type {
	CommonModuleFlagsRead, ExecuteTarget, Resource, RoleRightsRead, SourceRequest,
	SourceValue, TargetData, WorkerBslReadReceipt, WorkerPair,
} from '../core/requests/targetData';
import type {
	ConfigurationProperties, DependencySnapshot, MetadataObjectRef, ProjectRef, TargetDescriptor, TargetSnapshot,
} from '../contracts/targets';
import type { RuleInput } from '../contracts/rule';
import type { QueryGroup, QueryGroups, SourceProvider, WorkerBslReadPlan } from '../contracts/sourceProvider';

import type { Dependency, FileVersion, ListProjection, VersionCheck } from '../contracts/inputs';
import { InputGroup } from './inputGroups';

type ConfigurationRead = { generation: number; version: string; data: Promise<ConfigurationProperties> };
export type ConfigurationCache = ReturnType<typeof createConfigurationCache>;
type RelatedFile = { generation: number; version: Promise<string>; missing?: true; snapshot?: Promise<DependencySnapshot> };
type MetadataReader = { group: InputGroup; fileVersion: FileVersion };

export function createConfigurationCache() {
	return createCache<string, ConfigurationRead>();
}

async function resource<T>(read: () => Promise<T>): Promise<Resource<T>> {
	try { return { ok: true, value: await read() }; }
	catch (error) {
		const { code, message } = sourceError(error);
		return { ok: false, code, message };
	}
}

/** Owns the original versions/generations and all I/O belonging to this target. */
export class TargetSources {
	readonly targetUri: string;
	readonly configuration?: string;
	private readonly configurationGeneration: number;
	private configurationRead?: ConfigurationRead;
	private detail?: Promise<TargetSnapshot>;
	private workerBsl?: { decodeRequested?: boolean; receipt?: WorkerBslReadReceipt };
	private inventoryRoots?: Set<string>;
	private readonly rights = createCache<string, { group: InputGroup; result: Promise<RoleRightsRead> }>();
	private readonly missingRelated = createCache<string, Set<string>>(() => new Set());
	private readonly flagInputs = new InputGroup();
	private commonModuleFlags?: Promise<CommonModuleFlagsRead>;
	private prepared?: PreparedProjectSources;
	private get paths() { return this.prepared ??= prepareProjectSources(this.project); }
	private readonly related = createCache<string, RelatedFile>();
	private readonly documentReaders = createWeakCache<object, MetadataReader>(() => this.metadataConsumer());
	private readonly metadataDependencies = new Map<string, Set<InputGroup>>();
	private readonly queryReads = createSourceCache<string,
		{ group: InputGroup; result: Promise<SourceValue>; internal?: false } |
		{ group: InputGroup; result: Promise<QueryGroup>; internal: true }>();
	private readonly queryTables = new Map<string, QueryTableSchema>();
	private readonly metadataReads = createSourceCache<string, { groups: InputGroup[]; result: Promise<SourceValue> }>();

	constructor(private readonly project: ProjectRef, private readonly target: TargetDescriptor,
		private readonly provider: SourceProvider, private readonly generationOf: (uri: string) => number,
		private readonly configurations: ConfigurationCache) {
		this.targetUri = canonicalFileUri(target.uri);
		this.configuration = target.metadata && canonicalFileUri(fileUri(target.metadata.configurationFile));
		this.configurationGeneration = this.configuration ? generationOf(this.configuration) : 0;
	}

	assertSaved(): void {
		assertSavedCanonical(this.targetUri);
		if (this.configuration && this.configuration !== this.targetUri) { assertSavedCanonical(this.configuration); }
	}

	issueWorkerBslInput(plan: WorkerBslReadPlan, prefetchTarget: boolean): NonNullable<ExecuteTarget['bslInput']> {
		this.workerBsl = {};
		return { ...plan, prefetchTarget };
	}

	acceptWorkerBslRead(receipt: WorkerBslReadReceipt | undefined): void {
		if (this.workerBsl) { this.workerBsl.receipt = receipt; }
	}

	private file(uri: string, saved?: (uri: string) => Promise<string>): RelatedFile {
		return this.related.getOrCompute(uri, () => {
			assertSavedCanonical(uri);
			const generation = uri === this.configuration ? this.configurationGeneration : this.generationOf(uri);
			const schemaVersion = uri === this.configuration ? this.target.metadata?.configurationVersion : undefined;
			return { generation, version: schemaVersion ? Promise.resolve(schemaVersion) : (saved ?? this.paths.ownedUris().saved)(uri) };
		});
	}

	private read(token: vscode.CancellationToken, version: string): Promise<TargetSnapshot> {
		if (this.workerBsl) { throw new SourceDataError('workerFailed', 'Назначенный BSL-модуль читает Worker.'); }
		return this.detail ??= this.provider.read(this.project, this.target, token).then(snapshot => {
			if (snapshot.version !== version || snapshot.uri !== this.target.uri || snapshot.kind !== this.target.sourceKind) {
				throw new SourceDataError('staleSource', 'Подробные данные не соответствуют снимку цели.');
			}
			return freezeSnapshot(snapshot);
		});
	}

	private readConfiguration(runToken: vscode.CancellationToken): Promise<ConfigurationProperties> {
		const { readConfiguration } = this.provider;
		if (!this.configuration || !readConfiguration || !this.target.metadata?.configurationVersion) {
			throw new SourceDataError('unsupportedSource', 'Свойства конфигурационного корня недоступны.');
		}
		const version = this.target.metadata.configurationVersion;
		const key = JSON.stringify([this.target.sourceKey, this.configuration, version]);
		this.configurationRead = this.configurations.getOrCompute(key, () => ({
			generation: this.configurationGeneration, version,
			data: readConfiguration.call(this.provider, this.project, this.target, runToken).then(freezeSnapshot),
		}));
		return this.configurationRead.data;
	}

	private metadataConsumer(group = new InputGroup()): MetadataReader {
		const isRoot = (uri: string) => {
			this.inventoryRoots ??= new Set(this.paths.roots.map(source => canonicalFileUri(fileUri(source.entry))));
			return this.inventoryRoots.has(uri);
		};
		const reader = (batch: boolean, verify?: VersionCheck) => {
			let files: ReturnType<PreparedProjectSources['ownedUris']> | undefined;
			// Не открываем физический набор до окончания присоединённых чтений.
			const pending = verify && verify !== 'required' && Promise.allSettled(
				[...verify.expected.keys()].map(uri => this.related.peek(canonicalFileUri(uri))?.version));
			const saved = async (uri: string) => {
				if (pending) { await pending; }
				return (files ??= this.paths.ownedUris()).saved(uri);
			};
			return group.reader(async (uri, raw) => {
				const previous = verify && (this.related.peek(uri) || uri === this.configuration);
				const file = this.file(uri, batch ? saved : undefined);
				const initial = file.version.catch(error => {
					if ((error as NodeJS.ErrnoException).code === 'ENOENT') { file.missing = true; }
					throw error;
				});
				if (!verify) { return initial; }
				return verifyFileVersion(initial, raw, verify, previous ?
					() => verify === 'required' ? persistedVersion(uri) : saved(uri) : undefined);
			}, isRoot);
		};
		const fileVersion = reader(false);
		fileVersion.batch = verify => reader(true, verify);
		return { group, fileVersion };
	}

	private documentVersions(snapshot: object, groups: InputGroup[]) {
		const reader = this.documentReaders.getOrCompute(snapshot);
		// Разворачиваем общий набор документов один раз на правило при сборе зависимостей.
		groups.push(reader.group);
		return reader.fileVersion;
	}

	private async roleRights(ref: MetadataObjectRef | undefined, token: vscode.CancellationToken): Promise<RoleRightsRead> {
		const pending = this.metadataReads.getOrCompute(roleRequestKey(ref), () => {
			const groups: InputGroup[] = [];
			return { groups, result: this.resolveRights(ref, token, groups) };
		});
		return await pending.result as RoleRightsRead;
	}

	private async resolveRights(ref: MetadataObjectRef | undefined, token: vscode.CancellationToken, groups: InputGroup[]): Promise<RoleRightsRead> {
		const reader = this.metadataConsumer();
		groups.push(reader.group);
		const role = ref === undefined ? this.target :
			await this.provider.resolveRole?.(this.project, this.target, ref, reader.fileVersion, token);
		if (!role?.metadata || role.objectType !== 'Role' || role.isSourceRoot || !this.provider.readRoleRights ||
			role.projectKey !== this.project.key || role.sourceKey !== this.target.sourceKey) {
			return { snapshot: { status: 'skipped', reason: 'Роль недоступна или неоднозначна.' }, uris: [...reader.group.uris] };
		}
		const { objectFile } = role.metadata;
		const pending = this.rights.getOrCompute(role.targetKey, () => {
			const expected = canonicalFileUri(fileUri(roleRightsFileOf(objectFile)));
			if (this.paths.sourceForFile(vscode.Uri.parse(expected).fsPath)?.key !== role.sourceKey) {
				throw new SourceDataError('unsupportedSource', 'Файл прав вне источника роли.');
			}
			const group = new InputGroup();
			return { group, result: this.readRights(role, expected, token, group) };
		});
		groups.push(pending.group);
		const result = await pending.result;
		if (!reader.group.uris.size) { return result; }
		const resolved = new Set(reader.group.uris);
		for (const uri of result.uris) { resolved.add(uri); }
		return { snapshot: result.snapshot, uris: [...resolved] };
	}

	private async readRights(role: TargetDescriptor, expected: string, token: vscode.CancellationToken, group: InputGroup): Promise<RoleRightsRead> {
		const { uris } = group;
		const { fileVersion } = this.metadataConsumer(group);
		const read = batchFileVersion(fileVersion);
		if (await read(role.uri) !== role.metadata?.targetVersion) {
			throw new SourceDataError('staleSource', 'Описание роли изменилось во время чтения.');
		}
		try { await read(expected); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
			return { snapshot: { status: 'skipped', reason: 'Файл прав роли отсутствует.' }, uris: [...uris] };
		}
		const snapshot = await this.provider.readRoleRights!(this.project, role, fileVersion, token);
		return { snapshot, uris: [...uris] };
	}

	private async readCommonModuleFlags(token: vscode.CancellationToken): Promise<CommonModuleFlagsRead> {
		const { project, target, provider } = this;
		const { moduleInfo, commonModuleUri } = createModuleInfo(project, target);
		const info = moduleInfo(), uri = commonModuleUri();
		if (info.kind !== 'common' || !uri) { return { uris: [] }; }
		const consumer = this.metadataConsumer(this.flagInputs);
		const initial = batchFileVersion(consumer.fileVersion);
		try { await initial(uri); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
			return { uris: [...consumer.group.uris] };
		}
		const flags = await provider.readCommonModuleFlags?.(project, target, info.name, uri, consumer.fileVersion, token, initial);
		return { flags, uris: [...consumer.group.uris] };
	}

	private queryGroups(group: InputGroup): QueryGroups {
		return {
			peek: async key => {
				const entry = this.queryReads.peek('group:' + key);
				if (!entry?.internal) { return; }
				const files = this.paths.ownedUris();
				await Promise.all([...entry.group.uris].map(async uri => {
					const file = this.related.peek(uri)!;
					const expected = file.missing ? null : await file.version;
					try {
						if (await files.saved(uri) === expected) { return; }
					} catch (error) {
						if (expected === null && (error as NodeJS.ErrnoException).code === 'ENOENT') { return; }
						if (error instanceof SourceDataError && error.code === 'dirtySource') { throw error; }
					}
					throw new SourceDataError('staleSource', 'Изменился вход схемы запроса.');
				}));
				group.include(entry.group);
				return entry.result;
			},
			seedIfAbsent: (key, value) => this.queryReads.seedIfAbsent('group:' + key,
				() => ({ internal: true, group, result: Promise.resolve(value) })),
		};
	}

	private async readQuery(req: QuerySourceRequest, token: vscode.CancellationToken): Promise<SourceValue> {
		const key = queryReadKey(req);
		const pending = this.queryReads.getOrCompute(key, () => {
			const consumer = this.metadataConsumer();
			const { project, target, provider } = this;
			const result = (async (): Promise<SourceValue> => {
				if (req.kind === 'readQueryTable') {
					const schema = await provider.readQueryTable?.(project, target, req.name, consumer.fileVersion, token,
						{ queryGroups: this.queryGroups(consumer.group) });
					if (schema) {
						this.queryTables.set(schema.name.toLowerCase(), schema);
						for (const nested of schema.nestedTables ?? []) { this.queryTables.set(nested.name.toLowerCase(), nested); }
					}
					return { schema };
				}
				const schema = this.queryTables.get(req.table.toLowerCase());
				const field = schema?.fields.find(field => field.name.toLowerCase() === req.field.toLowerCase());
				if (!schema || !field) { throw new SourceDataError('workerFailed', 'Поле запроса не принадлежит прочитанной схеме.'); }
				return await provider.readQueryFieldType?.(project, target, schema, field, consumer.fileVersion, token, consumer) ??
					{ status: 'skipped', reason: 'Источник типов полей недоступен.' };
			})();
			return { group: consumer.group, result };
		});
		if (pending.internal) { throw new SourceDataError('workerFailed', 'Служебный ключ схемы запроса.'); }
		const value = await pending.result;
		if (req.kind !== 'readQueryTable' || !('schema' in value) || !value.schema) { return value; }
		if (req.typesOnly) { return { types: querySchemaTypes(value.schema) }; }
		if (req.full) { return value; }
		return { schema: queryNamesSchema(value.schema) };
	}

	private async requestMetadata(req: MetadataRequest, token: vscode.CancellationToken, runToken: vscode.CancellationToken,
		ruleId?: string): Promise<SourceValue> {
		if (!ruleId) { throw new SourceDataError('workerFailed', 'Не указан потребитель метаданных.'); }
		const key = metadataRequestKey(req)!;
		const pending = this.metadataReads.getOrCompute(key, () => {
			const dependencies = this.metadataConsumer();
			const groups: InputGroup[] = [dependencies.group];
			const { fileVersion } = dependencies;
			const { project, target, provider } = this;
			const unavailable = { status: 'skipped' as const, reason: 'Источник метаданных недоступен.' };
			const result = (async (): Promise<SourceValue> => {
				switch (req.kind) {
					case 'listMetadata': return await provider.listMetadata?.(project, target, req.objectType, fileVersion, runToken, req.view) ?? unavailable;
					case 'readMetadataProperties':
						return await provider.readMetadataProperties?.(project, target, req.object, fileVersion, runToken, dependencies, req.selection) ?? unavailable;
					case 'readMetadataRelations':
						return await provider.readMetadataRelations?.(project, target, req.object, req.relationKind, req.direction,
							fileVersion, runToken, { documentVersions: snapshot => this.documentVersions(snapshot, groups) }) ?? unavailable;
					case 'readMetadataOwner': return await provider.readMetadataOwner?.(project, target, fileVersion, runToken, dependencies) ?? unavailable;
					case 'readMetadataMembers':
						return await provider.readMetadataMembers?.(project, target, req.object, req.section, fileVersion, runToken,
							{ metadataTarget: this }, req.selection) ?? unavailable;
					case 'resolveMetadataType':
						return await provider.resolveMetadataType?.(project, target, req.description, fileVersion, runToken, dependencies) ?? unavailable;
				}
			})();
			return { groups, result };
		});
		const result = await pending.result;
		if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
		let dependencies = this.metadataDependencies.get(ruleId);
		if (!dependencies) { this.metadataDependencies.set(ruleId, dependencies = new Set()); }
		for (const group of pending.groups) { dependencies.add(group); }
		return req.kind === 'readMetadataMembers' ? omittedKnownMembers(req, result) : result;
	}

	async request(req: SourceRequest, token: vscode.CancellationToken, runToken: vscode.CancellationToken,
		version: string, ruleId?: string): Promise<SourceValue> {
		try {
			if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
			switch (req.kind) {
				case 'readTarget': return await this.read(token, version);
				case 'readCommonModuleFlags': return await (this.commonModuleFlags ??= this.readCommonModuleFlags(token));
				case 'decodeBslTarget': {
					if (!this.workerBsl || this.workerBsl.receipt || this.workerBsl.decodeRequested || !(req.bytes instanceof Uint8Array)) {
						throw new SourceDataError('workerFailed', 'Worker отправил неожиданный запрос декодирования BSL.');
					}
					this.workerBsl.decodeRequested = true;
					this.assertSaved();
					const text = await vscode.workspace.decode(req.bytes, { uri: vscode.Uri.parse(this.target.uri) });
					if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
					this.assertSaved();
					return { kind: 'decodedBslTarget', text };
				}
				case 'readConfiguration': return await this.readConfiguration(runToken);
				case 'listMetadata':
				case 'readMetadataProperties':
				case 'readMetadataRelations':
				case 'readMetadataOwner':
				case 'readMetadataMembers':
				case 'resolveMetadataType':
					return await this.requestMetadata(req, token, runToken, ruleId);
				case 'readRoleRights': {
					if (req.selection !== undefined && !validRoleRightsSelection(req.selection)) {
						throw new SourceDataError('workerFailed', 'Некорректный отбор прав роли.');
					}
					const result = await this.roleRights(req.object, token);
					return req.selection ? { ...result, snapshot: selectRoleRights(result.snapshot, req.selection.names) } : result;
				}
				case 'readQueryTable':
				case 'readQueryType': return await this.readQuery(req, token);
				case 'resolveLocations': {
					const files = this.paths.ownedUris();
					const locations = await Promise.allSettled(req.uris.map(async (raw): Promise<[string, string] | undefined> => {
						const uri = canonicalFileUri(raw);
						if (uri !== this.targetUri) {
							const file = this.file(uri, files.saved);
							try { await file.version; }
							catch (error) {
								if (req.optional && (error as NodeJS.ErrnoException).code === 'ENOENT') {
									file.missing = true;
									if (ruleId) { this.missingRelated.getOrCompute(ruleId).add(uri); }
									return undefined;
								}
								throw error;
							}
						}
						return [raw, uri];
					}));
					return locations.flatMap(item => {
						if (item.status === 'rejected') { throw item.reason; }
						return item.value ? [item.value] : [];
					});
				}
				case 'readRelated': {
					const uri = canonicalFileUri(req.uri);
					if (uri === this.targetUri && this.target.sourceKind === 'bsl') { return await this.read(token, version); }
					const file = this.file(uri);
					file.snapshot ??= file.version.then(async initial => Object.freeze({ uri, ...await readPersisted(uri, initial) }));
					return await file.snapshot;
				}
			}
		} catch (error) { throw sourceError(error); }
	}

	async prefetch(inputs: ReadonlySet<RuleInput>, token: vscode.CancellationToken,
		runToken: vscode.CancellationToken, version: string): Promise<TargetData['prefetched']> {
		const [target, configuration] = await Promise.all([
			inputs.has('target') ? resource(() => this.read(token, version)) : undefined,
			inputs.has('configuration') && this.target.sourceKind === 'metadata'
				? resource(() => this.readConfiguration(runToken)) : undefined,
		]);
		return { target, configuration };
	}

	async dependencies(pair: WorkerPair, projections: ListProjection[] = []): Promise<Dependency[]> {
		const targetRead = this.workerBsl ? this.workerBsl.receipt?.state === 'read' : this.detail !== undefined;
		if (pair.usedInputs.includes('target') && !targetRead || pair.usedInputs.includes('configuration') && !this.configurationRead) {
			throw new SourceDataError('workerFailed', 'Worker вернул неподтверждённый вход правила.');
		}
		const used = new InputGroup();
		for (const uri of pair.usedRelatedUris) { used.add(uri, { reason: 'direct' }); }
		for (const uri of this.missingRelated.peek(pair.ruleId) ?? []) { used.add(uri); }
		const groups = new Set(this.metadataDependencies.get(pair.ruleId));
		if (pair.usedCommonModuleFlags) {
			if (!this.commonModuleFlags) { throw new SourceDataError('workerFailed', 'Worker вернул неподтверждённый запрос флагов модуля.'); }
			await this.commonModuleFlags;
			groups.add(this.flagInputs);
			for (const uri of this.flagInputs.uris) { used.add(uri, { reason: 'direct' }); }
		}
		for (const key of pair.usedQueryReads ?? []) {
			const read = this.queryReads.peek(key);
			if (!read || read.internal) { throw new SourceDataError('workerFailed', 'Worker вернул неподтверждённый запрос семантики.'); }
			groups.add(read.group);
		}
		for (const key of pair.usedMetadataReads ?? []) {
			const read = this.metadataReads.peek(key);
			if (!read) { throw new SourceDataError('workerFailed', 'Worker вернул неподтверждённый запрос метаданных.'); }
			for (const group of read.groups) { groups.add(group); }
		}
		for (const group of groups) { used.include(group); }
		for (const uri of pair.usedRoleUris ?? []) { used.add(uri); }
		projections.push(...used.projections);
		const root = this.configuration;
		const cached = pair.usedInputs.includes('configuration') ? this.configurationRead : undefined;
		if (root && (root !== this.targetUri || cached && cached.generation !== this.configurationGeneration)) {
			used.add(root, { reason: 'direct' });
		}
		return Promise.all([...used.uris].sort(compareText).map(async uri => {
			const inventory = used.facts(uri);
			if (uri === root && this.target.metadata?.configurationVersion) {
				return { uri, ...inventory, version: cached?.version ?? this.target.metadata.configurationVersion,
					generation: cached?.generation ?? this.configurationGeneration };
			}
			const file = this.related.peek(uri);
			if (!file) { throw new SourceDataError('workerFailed', 'Worker вернул неизвестную зависимость.'); }
			return { uri, ...inventory, generation: file.generation, version: file.missing ? null : await file.version };
		}));
	}
}
