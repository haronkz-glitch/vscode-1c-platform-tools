import type { QueryTableSchema } from '../analysis/sdbl/queryTableSchema';
import * as vscode from 'vscode';
import { roleRightsFileOf } from '../../../shared/objectPaths';
import { createModuleInfo } from '../analysis/bsl/moduleInfo';
import { ensureOwnedUri, fileUri, prepareProjectSources, sourceForFile } from '../sources/project/projectSource';
import { canonicalFileUri } from '../core/identity';
import { omittedKnownMembers } from '../core/requests/metadataMemberTransport';
import { assertSavedCanonical, freezeSnapshot, readPersisted } from '../core/sourceVersion';
import { isStaleSource, SourceDataError, sourceError } from '../core/sourceError';
import { compareText } from '../core/stableIdentity';
import { selectRoleRights, validRoleRightsSelection } from '../core/metadata/roleRights';
import { queryNamesSchema, queryReadKey, querySchemaTypes, type QuerySourceRequest } from '../core/requests/querySourceProjection';
import { metadataRequestKey, type MetadataRequest } from '../core/requests/metadataRequest';
import type {
	CommonModuleFlagsRead, ExecuteTarget, Resource, RoleRightsRead, SourceRequest,
	SourceValue, TargetData, WorkerBslReadReceipt, WorkerPair,
} from '../core/requests/targetData';
import type {
	ConfigurationProperties, DependencySnapshot, MetadataObjectRef, ProjectRef, TargetDescriptor, TargetSnapshot,
} from '../contracts/targets';
import type { RuleInput } from '../contracts/rule';
import type { SourceProvider, WorkerBslReadPlan } from '../contracts/sourceProvider';

/** null records a checked absence, not a file revision. */
export type Dependency = { uri: string; version: string | null; generation: number; inventory?: true };
type ConfigurationRead = { generation: number; version: string; data: Promise<ConfigurationProperties> };
export type ConfigurationCache = Map<string, ConfigurationRead>;
type RelatedFile = { generation: number; version: Promise<string>; missing?: true; snapshot?: Promise<DependencySnapshot> };
type MetadataReader = { uris: Set<string>; fileVersion: (uri: string) => Promise<string> };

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
	private readonly rights = new Map<string, Promise<RoleRightsRead>>();
	private commonModuleFlags?: Promise<CommonModuleFlagsRead>;
	private readonly related = new Map<string, RelatedFile>();
	private readonly documentReaders = new WeakMap<object, MetadataReader>();
	private readonly metadataDependencies = new Map<string, Set<ReadonlySet<string>>>();
	private readonly queryReads = new Map<string, { uris: ReadonlySet<string>; result: Promise<SourceValue> }>();
	private readonly queryTables = new Map<string, QueryTableSchema>();
	private readonly metadataReads = new Map<string, { groups: ReadonlySet<string>[]; result: Promise<SourceValue> }>();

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

	private file(uri: string): RelatedFile {
		let file = this.related.get(uri);
		if (!file) {
			assertSavedCanonical(uri);
			const generation = uri === this.configuration ? this.configurationGeneration : this.generationOf(uri);
			const schemaVersion = uri === this.configuration ? this.target.metadata?.configurationVersion : undefined;
			file = { generation, version: schemaVersion ? Promise.resolve(schemaVersion) : ensureOwnedUri(this.project, uri) };
			this.related.set(uri, file);
		}
		return file;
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
		if (!this.configuration || !this.provider.readConfiguration || !this.target.metadata?.configurationVersion) {
			throw new SourceDataError('unsupportedSource', 'Свойства конфигурационного корня недоступны.');
		}
		const version = this.target.metadata.configurationVersion;
		const key = JSON.stringify([this.target.sourceKey, this.configuration, version]);
		let entry = this.configurations.get(key);
		if (!entry) {
			entry = { generation: this.configurationGeneration, version,
				data: this.provider.readConfiguration(this.project, this.target, runToken).then(freezeSnapshot) };
			this.configurations.set(key, entry);
		}
		this.configurationRead = entry;
		return entry.data;
	}

	private dependencyReader(uris: Set<string>): (raw: string) => Promise<string> {
		return raw => {
			const uri = canonicalFileUri(raw);
			uris.add(uri);
			return this.file(uri).version;
		};
	}

	private metadataConsumer(): MetadataReader {
		const uris = new Set<string>();
		return { uris, fileVersion: async raw => {
			const uri = canonicalFileUri(raw);
			uris.add(uri);
			const file = this.file(uri);
			try { return await file.version; }
			catch (error) {
				if ((error as NodeJS.ErrnoException).code === 'ENOENT') { file.missing = true; }
				throw error;
			}
		} };
	}

	private documentVersions(snapshot: object, groups: ReadonlySet<string>[]) {
		let reader = this.documentReaders.get(snapshot);
		if (!reader) { this.documentReaders.set(snapshot, reader = this.metadataConsumer()); }
		// Разворачиваем общий набор документов один раз на правило при сборе зависимостей.
		groups.push(reader.uris);
		return reader.fileVersion;
	}

	private async roleRights(ref: MetadataObjectRef | undefined, token: vscode.CancellationToken): Promise<RoleRightsRead> {
		const resolved = new Set<string>();
		const role = ref === undefined ? this.target :
			await this.provider.resolveRole?.(this.project, this.target, ref, this.dependencyReader(resolved), token);
		if (!role?.metadata || role.objectType !== 'Role' || role.isSourceRoot || !this.provider.readRoleRights ||
			role.projectKey !== this.project.key || role.sourceKey !== this.target.sourceKey) {
			return { snapshot: { status: 'skipped', reason: 'Роль недоступна или неоднозначна.' }, uris: [...resolved] };
		}
		let pending = this.rights.get(role.targetKey);
		if (!pending) {
			const expected = canonicalFileUri(fileUri(roleRightsFileOf(role.metadata.objectFile)));
			if (sourceForFile(this.project, vscode.Uri.parse(expected).fsPath)?.key !== role.sourceKey) {
				throw new SourceDataError('unsupportedSource', 'Файл прав вне источника роли.');
			}
			pending = this.readRights(role, expected, token);
			this.rights.set(role.targetKey, pending);
		}
		const result = await pending;
		if (!resolved.size) { return result; }
		for (const uri of result.uris) { resolved.add(uri); }
		return { snapshot: result.snapshot, uris: [...resolved] };
	}

	private async readRights(role: TargetDescriptor, expected: string, token: vscode.CancellationToken): Promise<RoleRightsRead> {
		const uris = new Set<string>();
		const fileVersion = this.dependencyReader(uris);
		if (await fileVersion(role.uri) !== role.metadata?.targetVersion) {
			throw new SourceDataError('staleSource', 'Описание роли изменилось во время чтения.');
		}
		try { await fileVersion(expected); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
			this.file(expected).missing = true;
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
		const consumer = this.metadataConsumer();
		try { await consumer.fileVersion(uri); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
			return { uris: [...consumer.uris] };
		}
		const flags = await provider.readCommonModuleFlags?.(project, target, info.name, uri, consumer.fileVersion, token);
		return { flags, uris: [...consumer.uris] };
	}

	private async readQuery(req: QuerySourceRequest, token: vscode.CancellationToken): Promise<SourceValue> {
		const key = queryReadKey(req);
		let pending = this.queryReads.get(key);
		if (!pending) {
			const consumer = this.metadataConsumer();
			const { project, target, provider } = this;
			const result = (async (): Promise<SourceValue> => {
				if (req.kind === 'readQueryTable') {
					const schema = await provider.readQueryTable?.(project, target, req.name, consumer.fileVersion, token, consumer);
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
			pending = { uris: consumer.uris, result };
			this.queryReads.set(key, pending);
			result.catch(error => { if (!isStaleSource(error)) { this.queryReads.delete(key); } });
		}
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
		let pending = this.metadataReads.get(key);
		if (!pending) {
			const dependencies = this.metadataConsumer();
			const groups: ReadonlySet<string>[] = [dependencies.uris];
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
			})().catch(error => {
				if (!isStaleSource(error)) { this.metadataReads.delete(key); }
				throw error;
			});
			pending = { groups, result };
			this.metadataReads.set(key, pending);
		}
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
					const locations = await Promise.allSettled(req.uris.map(async (raw): Promise<[string, string] | undefined> => {
						const uri = canonicalFileUri(raw);
						if (uri !== this.targetUri) {
							const file = this.file(uri);
							try { await file.version; }
							catch (error) {
								if (req.optional && (error as NodeJS.ErrnoException).code === 'ENOENT') {
									file.missing = true;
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

	async dependencies(pair: WorkerPair): Promise<Dependency[]> {
		const targetRead = this.workerBsl ? this.workerBsl.receipt?.state === 'read' : this.detail !== undefined;
		if (pair.usedInputs.includes('target') && !targetRead || pair.usedInputs.includes('configuration') && !this.configurationRead) {
			throw new SourceDataError('workerFailed', 'Worker вернул неподтверждённый вход правила.');
		}
		const used = new Set(pair.usedRelatedUris);
		const groups = new Set(this.metadataDependencies.get(pair.ruleId));
		const metadataUris = new Set<string>();
		if (pair.usedCommonModuleFlags) {
			if (!this.commonModuleFlags) { throw new SourceDataError('workerFailed', 'Worker вернул неподтверждённый запрос флагов модуля.'); }
			for (const uri of (await this.commonModuleFlags).uris) { metadataUris.add(uri); }
		}
		for (const key of pair.usedQueryReads ?? []) {
			const read = this.queryReads.get(key);
			if (!read) { throw new SourceDataError('workerFailed', 'Worker вернул неподтверждённый запрос семантики.'); }
			for (const uri of read.uris) { metadataUris.add(uri); }
		}
		for (const key of pair.usedMetadataReads ?? []) {
			const read = this.metadataReads.get(key);
			if (!read) { throw new SourceDataError('workerFailed', 'Worker вернул неподтверждённый запрос метаданных.'); }
			for (const group of read.groups) { groups.add(group); }
		}
		for (const group of groups) {
			for (const uri of group) { metadataUris.add(uri); }
		}
		for (const uri of metadataUris ?? []) { used.add(uri); }
		for (const uri of pair.usedRoleUris ?? []) { used.add(uri); }
		if (!this.configuration && !used.size) { return []; }
		const root = this.configuration;
		if (metadataUris.size || pair.usedRoleUris) {
			this.inventoryRoots ??= new Set(prepareProjectSources(this.project).roots.map(source => canonicalFileUri(fileUri(source.entry))));
		}
		const cached = pair.usedInputs.includes('configuration') ? this.configurationRead : undefined;
		if (root && (root !== this.targetUri || cached && cached.generation !== this.configurationGeneration)) {
			used.add(root);
		}
		return Promise.all([...used].sort(compareText).map(async uri => {
			const inventory = this.inventoryRoots?.has(uri) && (metadataUris?.has(uri) || pair.usedRoleUris?.includes(uri)) && { inventory: true as const };
			if (uri === root && this.target.metadata?.configurationVersion) {
				return { uri, ...inventory, version: cached?.version ?? this.target.metadata.configurationVersion,
					generation: cached?.generation ?? this.configurationGeneration };
			}
			const file = this.related.get(uri);
			if (!file) { throw new SourceDataError('workerFailed', 'Worker вернул неизвестную зависимость.'); }
			return { uri, ...inventory, generation: file.generation, version: file.missing ? null : await file.version };
		}));
	}
}
