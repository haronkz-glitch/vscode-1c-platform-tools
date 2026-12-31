import { needsFormCompatibility } from '../analysis/forms/platformFormContext';
import { readSelectedFormParts } from '../analysis/forms/formSelection';
import { FormModelInput, type FormReadAhead } from './formModelInput';
import { checkCancellation } from '../core/sourceError';
import { KnownReads } from './knownReads';
import type { RetryInput } from '../core/store/contracts';
import type { QueryTableSchema } from '../analysis/sdbl/queryTableSchema';
import { sourcePlatform } from '../core/sourcePlatform';
import type * as vscode from 'vscode';
import { roleRightsFileOf } from '../sources/metadata/rights/roleRightsPath';
import { createModuleInfo } from '../analysis/bsl/moduleInfo';
import { fileUri } from '../sources/project/sourcePaths';
import { createCache, createSourceCache, createWeakCache } from '../cache/cache';
import { createHostCache } from '../cache/hostCache';
import { omittedKnownMembers } from '../core/requests/metadataMemberTransport';
import { compactRoleRights } from '../core/requests/roleRightsTransport';
import { freezeSnapshot, readSnapshotText } from '../core/sourceVersion';
import { SourceDataError, sourceError } from '../core/sourceError';
import { compareText } from '../core/stableIdentity';
import { selectRoleRights } from '../core/metadata/roleRights';
import { isDeepStrictEqual } from 'node:util';
import { queryNamesSchema, queryReadKey, querySchemaTypes, type QuerySourceRequest } from '../core/requests/querySourceProjection';
import { metadataRequestKey, roleRequestKey, type MetadataRequest } from '../core/requests/metadataRequest';
import type {
	CommonModuleFlagsRead, ExecuteTarget, KnownReadValue, Resource, RoleRightsRead, SourceRequest,
	SourceValue, TargetData, WorkerBslReadReceipt, WorkerPair,
} from '../core/requests/targetData';
import type {
	ConfigurationProperties, DependencySnapshot, MetadataObjectRef, ProjectRef, TargetDescriptor, TargetSnapshot,
} from '../contracts/targets';
import type { RuleInput } from '../contracts/rule';
import type { QueryGroup, QueryGroups, SourceProvider, WorkerBslReadPlan } from '../contracts/sourceProvider';

import type { Dependency, FileVersion, ListProjection } from '../contracts/inputs';
import { InputGroup } from '../sources/freshness/inputGroups';
import { TargetInputs } from '../sources/freshness/inputs';

export type ConfigurationCache = ReturnType<typeof createConfigurationCache>;
type MetadataReader = { group: InputGroup; fileVersion: FileVersion };

export function createConfigurationCache() {
	return createHostCache<string, Resource<ConfigurationProperties>>();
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
	private readonly inputs: TargetInputs;
	private configurationRead?: Promise<ConfigurationProperties>;
	private detail?: Promise<TargetSnapshot>;
	private formModel?: FormModelInput;
	private bslFormContext?: { group: InputGroup; load: ReturnType<NonNullable<SourceProvider['readBslFormContext']>> };
	private workerBsl?: { decodeRequested?: boolean; receipt?: WorkerBslReadReceipt };
	private readonly rights = createCache<string, { group: InputGroup; result: Promise<RoleRightsRead> }>();
	private readonly requested = createCache<string, Set<string>>(() => new Set());
	private readonly missingRelated = createCache<string, Set<string>>(() => new Set());
	private readonly flagInputs: InputGroup;
	private commonModuleFlags?: Promise<CommonModuleFlagsRead>;
	private readonly related = createCache<string, Promise<DependencySnapshot>>();
	private readonly documentReaders = createWeakCache<object, MetadataReader>(() => this.metadataConsumer());
	private readonly metadataDependencies = new Map<string, Set<InputGroup>>();
	private knownReads?: KnownReads;
	private readonly queryReads = createSourceCache<string,
		{ group: InputGroup; types?: InputGroup; result: Promise<SourceValue>; internal?: false } |
		{ group: InputGroup; types?: InputGroup; result: Promise<QueryGroup>; internal: true }>();
	private readonly queryTables = new Map<string, { schema: QueryTableSchema; withTypes?: QueryGroup['withTypes'] }>();
	// Failed dirty reads may already have left the source cache by the time the Worker responds.
	private readonly attempts = new Map<string, readonly InputGroup[]>();
	private readonly metadataReads = createSourceCache<string, { groups: InputGroup[]; result: Promise<SourceValue> }>();

	constructor(private readonly project: ProjectRef, private readonly target: TargetDescriptor,
		private readonly provider: Partial<SourceProvider>, context: TargetInputs | ((uri: string) => number),
		private readonly configurations: ConfigurationCache) {
		this.inputs = typeof context === 'function' ? new TargetInputs(project, target, context) : context;
		this.inputs.initialFacts();
		this.targetUri = this.inputs.targetUri;
		this.configuration = this.inputs.configuration;
		this.flagInputs = new InputGroup(this.inputs);
	}

	initialVersion(): Promise<string> { return this.inputs.initialVersion(); }

	private formInput(): FormModelInput | undefined {
		const { readFormModel } = this.provider;
		const { form, sourceKind } = this.target;
		if (sourceKind !== 'form' || !form || !readFormModel) { return; }
		return this.formModel ??= new FormModelInput(this.inputs, form.descriptorUri, this.target.sourceKey,
			(token, early) => readFormModel.call(this.provider, this.project, this.target, token, early));
	}

	prepareForm(ahead: FormReadAhead): boolean {
		if (this.provider.hasCachedFormModel?.(this.project, this.target)) { return false; }
		return this.formInput()?.prepare(ahead) ?? false;
	}

	abandonFormPreparation(): void { this.formModel?.abandon(); }

	markWorkerBslInput(): void { this.workerBsl = {}; }

	issueWorkerBslInput(plan: WorkerBslReadPlan, prefetchTarget: boolean): NonNullable<ExecuteTarget['bslInput']> {
		this.markWorkerBslInput();
		return { ...plan, prefetchTarget };
	}

	acceptWorkerBslRead(receipt: WorkerBslReadReceipt | undefined): void {
		if (this.workerBsl) { this.workerBsl.receipt = receipt; }
	}

	private read(token: vscode.CancellationToken): Promise<TargetSnapshot> {
		if (this.workerBsl || !this.provider.read) { throw new SourceDataError('workerFailed', 'Назначенный BSL-модуль читает Worker.'); }
		return this.detail ??= this.provider.read(this.project, this.target, token).then(freezeSnapshot);
	}

	private readConfiguration(runToken: vscode.CancellationToken): Promise<ConfigurationProperties> {
		const { readConfiguration } = this.provider;
		if (!this.configuration || !readConfiguration || !this.target.metadata?.configurationVersion) {
			throw new SourceDataError('unsupportedSource', 'Свойства конфигурационного корня недоступны.');
		}
		const version = this.target.metadata.configurationVersion;
		const key = JSON.stringify([this.target.sourceKey, this.configuration, version]);
		return this.configurationRead ??= this.configurations.getOrCompute(key, version, runToken,
			active => resource(() => readConfiguration.call(this.provider, this.project, this.target, active).then(freezeSnapshot)),
			result => result.ok || result.code !== 'cancelled').then(result => {
			if (!result.ok) { throw new SourceDataError(result.code, result.message); }
			return result.value;
		});
	}

	private metadataConsumer(group = new InputGroup(this.inputs)): MetadataReader {
		return { group, fileVersion: group.reader() };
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
		this.attempts.set(roleRequestKey(ref), pending.groups);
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
			const expected = fileUri(roleRightsFileOf(objectFile));
			this.inputs.resolve(expected, role.sourceKey);
			const group = new InputGroup(this.inputs);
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
		let version: string;
		try { version = await fileVersion(expected); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
			return { snapshot: { status: 'skipped', reason: 'Файл прав роли отсутствует.' }, uris: [...uris] };
		}
		const snapshot = await this.provider.readRoleRights!(this.project, role, fileVersion, token, { uri: expected, version });
		return { snapshot, uris: [...uris] };
	}

	private async readCommonModuleFlags(token: vscode.CancellationToken): Promise<CommonModuleFlagsRead> {
		const { project, target, provider } = this;
		const { moduleInfo, commonModuleUri } = createModuleInfo(project, target);
		const info = moduleInfo(), uri = commonModuleUri();
		if (info.kind !== 'common' || !uri) { return { uris: [] }; }
		const consumer = this.metadataConsumer(this.flagInputs);
		const flags = await provider.readCommonModuleFlags?.(project, target, info.name, uri, consumer.fileVersion, token);
		return { flags, uris: [...consumer.group.uris] };
	}

	private queryGroups(group: InputGroup, types?: MetadataReader): QueryGroups {
		const prefix = types ? 'group:full:' : 'group:';
		return {
			types: types?.fileVersion,
			peek: async key => {
				const entry = this.queryReads.peek(prefix + key) ?? (types && this.queryReads.peek('group:' + key));
				if (!entry?.internal) { return; }
				group.include(entry.group);
				if (entry.types) { types?.group.include(entry.types); }
				return entry.result;
			},
			seedIfAbsent: (key, value) => {
				const result = Promise.resolve(value);
				this.queryReads.seedIfAbsent('group:' + key, () => ({ internal: true, group, result }));
				if (types) {
					this.queryReads.seedIfAbsent(prefix + key, () => ({ internal: true, group, types: types.group, result }));
				}
			},
		};
	}

	private async readQuery(req: QuerySourceRequest, token: vscode.CancellationToken): Promise<SourceValue> {
		const key = queryReadKey(req);
		const pending = this.queryReads.getOrCompute(key, () => {
			const consumer = this.metadataConsumer();
			const types = req.kind === 'readQueryTable' && req.full ? this.metadataConsumer() : undefined;
			const { project, target, provider } = this;
			const result = (async (): Promise<SourceValue> => {
				if (req.kind === 'readQueryTable') {
					const queryGroups = this.queryGroups(consumer.group, types);
					const schema = await provider.readQueryTable?.(project, target, req.name, consumer.fileVersion, token, { queryGroups });
					if (req.full) {
						const names = queryReadKey({ kind: req.kind, name: req.name });
						if (req.typesOnly) {
							const previous = await this.queryReads.peek(names)?.result;
							if (!previous || !('schema' in previous) || !previous.schema || !schema ||
								!isDeepStrictEqual(queryNamesSchema(previous.schema), queryNamesSchema(schema))) {
								throw new SourceDataError('staleSource', 'Изменился состав таблицы запроса.');
							}
						}
						this.queryReads.seedIfAbsent(names, () => ({ group: consumer.group, result: Promise.resolve({ schema }) }));
					}
					if (schema) {
						for (const table of [schema, ...schema.nestedTables ?? []]) {
							this.queryTables.set(table.name.toLowerCase(), { schema: table, withTypes: queryGroups.withTypes });
						}
					}
					return { schema };
				}
				const table = this.queryTables.get(req.table.toLowerCase());
				const schema = table?.schema;
				const field = schema?.fields.find(field => field.name.toLowerCase() === req.field.toLowerCase());
				if (!schema || !field) { throw new SourceDataError('workerFailed', 'Поле запроса не принадлежит прочитанной схеме.'); }
				return await provider.readQueryFieldType?.(project, target, schema, field, consumer.fileVersion, token, consumer, table?.withTypes) ??
					{ status: 'skipped', reason: 'Источник типов полей недоступен.' };
			})();
			return { group: consumer.group, types: types?.group, result };
		});
		if (pending.internal) { throw new SourceDataError('workerFailed', 'Служебный ключ схемы запроса.'); }
		this.attempts.set(key, pending.types ? [pending.group, pending.types] : [pending.group]);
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
		this.attempts.set(key, pending.groups);
		let dependencies = this.metadataDependencies.get(ruleId);
		if (!dependencies) { this.metadataDependencies.set(ruleId, dependencies = new Set()); }
		for (const group of pending.groups) { dependencies.add(group); }
		const result = await pending.result;
		if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
		return req.kind === 'readMetadataMembers' ? omittedKnownMembers(req, result) : result;
	}

	async request(req: SourceRequest, token: vscode.CancellationToken, runToken: vscode.CancellationToken, ruleId?: string): Promise<SourceValue> {
		try {
			if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
			switch (req.kind) {
				case 'readKnownBatch':
					return await (this.knownReads ??= new KnownReads()).run(req.items, token,
						item => resource(() => this.request(item, token, runToken, ruleId) as Promise<KnownReadValue>));
				case 'readFormParts': {
					if (this.target.sourceKind === 'bsl' && ruleId) {
						const read = this.provider.readBslFormContext;
						if (!read) { return {parts:[]}; }
						if (!this.bslFormContext) {
							const group = new InputGroup(this.inputs);
							this.bslFormContext = {group,load:read.call(this.provider,this.project,this.target,group.reader(),runToken)};
						}
						let used = this.metadataDependencies.get(ruleId);
						if (!used) { this.metadataDependencies.set(ruleId, used = new Set()); }
						used.add(this.bslFormContext.group);
						const projectSelection = await this.bslFormContext.load;
						checkCancellation(token);
						const reply = await projectSelection?.(req.selection,req.dynamicContext === true);
						checkCancellation(token);
						return reply ?? {parts:[]};
					}
					const form = this.formInput();
					if (!form || !ruleId) {
						throw new SourceDataError('unsupportedSource', 'Нет источника содержимого формы.');
					}
					const model = await form.read(ruleId, token, runToken, () => this.read(runToken));
					const reply = await readSelectedFormParts(model, req.selection, token, async names=>{
						const dep=this.metadataConsumer();let entries=this.metadataDependencies.get(ruleId);
						if(!entries){this.metadataDependencies.set(ruleId,entries=new Set());}entries.add(dep.group);
						return await this.provider.readFormIdentities?.(this.project,this.target,names,dep.fileVersion,runToken,this)??new Map();
					});
					const needsMode = req.selection.select.some((p) => p.section==='callArguments' &&
						(req.dynamicContext === true || (p.filter as { callContext?: string[] } | undefined)?.callContext?.includes('mode')) || p.section === 'contextAssignments' &&
						!!p.filter?.names?.length && (req.dynamicContext === true || needsFormCompatibility(p.filter.names)));
					if (!needsMode || !this.provider.readConfiguration) { return reply; }
					const { compatibilityMode } = await this.readConfiguration(runToken);
					checkCancellation(token);
					return {parts:reply.parts.map(p=>{
						if(p.section==='callArguments' && p.projection){return {...p,projection:{...p.projection,compatibilityMode}};}
						if(p.section==='contextAssignments' && p.projection){return {...p,projection:{...p.projection,compatibilityMode}};}
						return p;
					})};
				}
				case 'readTarget': return await this.read(token);
				case 'readCommonModuleFlags': {
					const result = await (this.commonModuleFlags ??= this.readCommonModuleFlags(runToken));
					checkCancellation(token);
					return result;
				}
				case 'decodeBslTarget': {
					if (!this.workerBsl || this.workerBsl.receipt || this.workerBsl.decodeRequested || !(req.bytes instanceof Uint8Array)) {
						throw new SourceDataError('workerFailed', 'Worker отправил неожиданный запрос декодирования BSL.');
					}
					this.workerBsl.decodeRequested = true;
					const text = await sourcePlatform.decode(req.bytes, this.target.uri);
					if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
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
					const result = await this.roleRights(req.object, token);
					if (req.selection) {
						return { ...result, snapshot: selectRoleRights(result.snapshot, req.selection.names, req.selection.objectKinds) };
					}
					if (!req.reuseCurrentRoleComposition) { return result; }
					const current = this.metadataReads.peek(roleRequestKey(undefined));
					return compactRoleRights(result, await current?.result as RoleRightsRead | undefined);
				}
				case 'readQueryTable':
				case 'readQueryType': return await this.readQuery(req, token);
				case 'resolveLocations': {
					const locations = await Promise.allSettled(req.uris.map(async (raw): Promise<[string, string] | undefined> => {
						const path = this.inputs.resolve(raw);
						const { uri } = path;
						if (uri !== this.targetUri) {
							if (ruleId) { this.requested.getOrCompute(ruleId).add(uri); }
							const file = this.inputs.file(path);
							try { await file.version; }
							catch (error) {
								if (req.optional && (error as NodeJS.ErrnoException).code === 'ENOENT') {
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
					const path = this.inputs.resolve(req.uri);
					const { uri } = path;
					if (uri === this.targetUri && this.target.sourceKind === 'bsl') { return await this.read(token); }
					if (ruleId) { this.requested.getOrCompute(ruleId).add(uri); }
					return await this.related.getOrCompute(uri, async () => {
						const version = await this.inputs.file(path).version;
						return Object.freeze({ uri, version, text: await readSnapshotText(uri) });
					});
				}
			}
		} catch (error) { throw sourceError(error); }
	}

	async prefetch(inputs: ReadonlySet<RuleInput>, token: vscode.CancellationToken,
		runToken: vscode.CancellationToken): Promise<TargetData['prefetched']> {
		const [target, configuration] = await Promise.all([
			inputs.has('target') ? resource(() => this.read(token)) : undefined,
			inputs.has('configuration') && this.target.sourceKind === 'metadata'
				? resource(() => this.readConfiguration(runToken)) : undefined,
		]);
		return { target, configuration };
	}

	async dependencies(pair: WorkerPair, projections: ListProjection[] = [], includeSimple = false): Promise<Dependency[]> {
		const targetRead = this.workerBsl ? this.workerBsl.receipt?.state === 'read' : this.detail !== undefined;
		if (pair.usedInputs.includes('target') && !targetRead || pair.usedInputs.includes('configuration') && !this.configurationRead) {
			throw new SourceDataError('workerFailed', 'Worker вернул неподтверждённый вход правила.');
		}
		const used = this.usedInputs(pair, false);
		projections.push(...used.projections);
		await this.inputs.checked(used.uris);
		return [...used.uris].sort(compareText).map(uri => {
			const file = this.inputs.files.get(uri);
			if (file?.value === undefined) { throw new SourceDataError('workerFailed', 'Worker вернул неизвестную зависимость.'); }
			return { uri, ...used.facts(uri, includeSimple), generation: file.generation, version: file.value };
		});
	}

	hostReads(ruleId: string) {
		return {
			missing: [...this.missingRelated.peek(ruleId) ?? []],
			requested: [...this.requested.peek(ruleId) ?? []].map(uri => ({ uri, generation: this.inputs.generation(uri) })),
		};
	}

	retryInputs(pair: WorkerPair): RetryInput[] {
		const used = this.usedInputs(pair, true);
		for (const uri of this.requested.peek(pair.ruleId) ?? []) { used.add(uri); }
		const retry: RetryInput[] = [];
		for (const uri of used.uris) {
			const generation = this.inputs.generation(uri);
			if (generation !== undefined && uri !== this.targetUri) { retry.push({ uri, generation, ...used.facts(uri) }); }
		}
		return retry;
	}

	private usedInputs(pair: WorkerPair, retry: boolean) {
		const used = new InputGroup();
		for (const uri of pair.usedRelatedUris) { used.add(uri, { reason: 'direct' }); }
		for (const uri of this.missingRelated.peek(pair.ruleId) ?? []) { used.add(uri); }
		const groups = new Set(this.metadataDependencies.get(pair.ruleId));
		const formInputs = this.formModel?.inputsFor(pair.ruleId);
		if (formInputs) { groups.add(formInputs); }
		if (pair.usedCommonModuleFlags) {
			if (!retry && !this.commonModuleFlags) { throw new SourceDataError('workerFailed', 'Worker вернул неподтверждённый запрос флагов модуля.'); }
			groups.add(this.flagInputs);
			for (const uri of this.flagInputs.uris) { used.add(uri, { reason: 'direct' }); }
		}
		for (const key of pair.usedQueryReads ?? []) {
			const read = this.queryReads.peek(key);
			if (!read || read.internal) {
				if (retry) {
					for (const group of this.attempts.get(key) ?? []) { groups.add(group); }
					continue;
				}
				throw new SourceDataError('workerFailed', 'Worker вернул неподтверждённый запрос семантики.');
			}
			groups.add(read.group);
			if (read.types) { groups.add(read.types); }
		}
		for (const key of pair.usedMetadataReads ?? []) {
			const read = this.metadataReads.peek(key);
			if (!read) {
				if (retry) {
					for (const group of this.attempts.get(key) ?? []) { groups.add(group); }
					continue;
				}
				throw new SourceDataError('workerFailed', 'Worker вернул неподтверждённый запрос метаданных.');
			}
			for (const group of read.groups) { groups.add(group); }
		}
		for (const group of groups) { used.include(group); }
		for (const uri of pair.usedRoleUris ?? []) { used.add(uri); }
		if (this.configuration && this.configuration !== this.targetUri) { used.add(this.configuration, { reason: 'direct' }); }
		return used;
	}
}
