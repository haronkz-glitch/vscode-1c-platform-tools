import * as vscode from 'vscode';
import { roleRightsFileOf } from '../../../shared/objectPaths';
import { createModuleInfo } from '../analysis/bsl/moduleInfo';
import { ensureOwnedUri, fileUri, sourceForFile } from '../sources/projectSource';
import { canonicalFileUri } from './identity';
import { assertSavedCanonical, freezeSnapshot, readPersisted } from './sourceVersion';
import { SourceDataError, sourceError } from './sourceError';
import { compareText } from './stableIdentity';
import type { ExecuteTarget, Resource, SourceRequest, SourceValue, TargetData, WorkerBslReadReceipt, WorkerPair } from './targetData';
import type { ConfigurationProperties, DependencySnapshot, ProjectRef, RuleInput, SourceProvider, TargetDescriptor,
	TargetSnapshot, WorkerBslReadPlan } from './types';

/** null records a checked absence, not a file revision. */
export type Dependency = { uri: string; version: string | null; generation: number };
type ConfigurationRead = { generation: number; version: string; data: Promise<ConfigurationProperties> };
export type ConfigurationCache = Map<string, ConfigurationRead>;
type RelatedFile = { generation: number; version: Promise<string>; missing?: true; snapshot?: Promise<DependencySnapshot> };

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
	private missingRights?: string;
	private readonly related = new Map<string, RelatedFile>();
	private readonly metadataDependencies = new Map<string, { uris: Set<string>; fileVersion: (uri: string) => Promise<string> }>();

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

	async request(req: SourceRequest, token: vscode.CancellationToken, runToken: vscode.CancellationToken,
		version: string, ruleId?: string): Promise<SourceValue> {
		try {
			if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
			switch (req.kind) {
				case 'readTarget': return await this.read(token, version);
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
				case 'readMetadataProperties':
				case 'readMetadataRelations': {
					if (!ruleId) { throw new SourceDataError('workerFailed', 'Не указан потребитель метаданных.'); }
					// Keep the shared document list in Host instead of sending it for every register.
					let dependencies = this.metadataDependencies.get(ruleId);
					if (!dependencies) {
						const uris = new Set<string>();
						dependencies = { uris, fileVersion: raw => {
							const uri = canonicalFileUri(raw);
							uris.add(uri);
							return this.file(uri).version;
						} };
						this.metadataDependencies.set(ruleId, dependencies);
					}
					const { fileVersion } = dependencies;
					const result = req.kind === 'readMetadataProperties'
						? this.provider.readMetadataProperties?.(this.project, this.target, req.object, fileVersion, token, dependencies)
						: this.provider.readMetadataRelations?.(this.project, this.target, req.object, req.relationKind, req.direction,
							fileVersion, token, dependencies);
					return result ? await result : { status: 'skipped', reason: 'Источник метаданных недоступен.' };
				}
				case 'readRoleRights':
				case 'readBslMetadata':
				case 'readQueryTable': {
					const uris = new Set<string>();
					const fileVersion = async (raw: string) => {
						const uri = canonicalFileUri(raw);
						const version = await this.file(uri).version;
						uris.add(uri);
						return version;
					};
					if (req.kind === 'readRoleRights') {
						const { metadata, sourceKey, objectType, isSourceRoot } = this.target;
						if (!metadata || objectType !== 'Role' || isSourceRoot || !this.provider.readRoleRights) {
							throw new SourceDataError('unsupportedSource', 'Чтение прав роли недоступно.');
						}
						const expected = canonicalFileUri(fileUri(roleRightsFileOf(metadata.objectFile)));
						if (sourceForFile(this.project, vscode.Uri.parse(expected).fsPath)?.key !== sourceKey) {
							throw new SourceDataError('unsupportedSource', 'Файл прав вне источника роли.');
						}
						try { await fileVersion(expected); }
						catch (error) {
							if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
							this.missingRights = expected;
							return { snapshot: { status: 'skipped', reason: 'Файл прав роли отсутствует.' }, uris: [expected] };
						}
						const snapshot = await this.provider.readRoleRights(this.project, this.target, fileVersion, token);
						return { snapshot, uris: [...uris] };
					}
					if (req.kind === 'readQueryTable') {
						const schema = await this.provider.readQueryTable?.(this.project, this.target, req.name, fileVersion, token);
						return { schema, uris: [...uris] };
					}
					const object = await this.provider.readBslMetadata?.(this.project, this.target, req.object, fileVersion, token);
					return { object, uris: [...uris] };
				}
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
		for (const uri of this.metadataDependencies.get(pair.ruleId)?.uris ?? []) { used.add(uri); }
		if (!this.configuration && !pair.missingCommonModule && !used.size) { return []; }
		let missing: string | undefined;
		if (pair.missingCommonModule) {
			const expected = createModuleInfo(this.project, this.target).commonModuleUri();
			missing = expected && canonicalFileUri(expected);
			if (!missing || !this.related.get(missing)?.missing ||
				sourceForFile(this.project, vscode.Uri.parse(missing).fsPath)?.key !== this.target.sourceKey) {
				throw new SourceDataError('workerFailed', 'Worker вернул неподтверждённое отсутствие описания общего модуля.');
			}
			used.add(missing);
		}
		const root = this.configuration;
		const cached = pair.usedInputs.includes('configuration') ? this.configurationRead : undefined;
		if (root && (root !== this.targetUri || cached && cached.generation !== this.configurationGeneration)) {
			used.add(root);
		}
		return Promise.all([...used].sort(compareText).map(async uri => {
			if (uri === root && this.target.metadata?.configurationVersion) {
				return { uri, version: cached?.version ?? this.target.metadata.configurationVersion,
					generation: cached?.generation ?? this.configurationGeneration };
			}
			const file = this.related.get(uri);
			if (!file) { throw new SourceDataError('workerFailed', 'Worker вернул неизвестную зависимость.'); }
			return { uri, generation: file.generation, version: uri === missing || uri === this.missingRights ? null : await file.version };
		}));
	}
}
