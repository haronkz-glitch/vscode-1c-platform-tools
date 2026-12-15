import type { FileVersion } from '../../contracts/inputs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { COMMON_MODULES_DIRECTORY, objectFileInDirectory } from '../../../../shared/objectPaths';
import { externalEntry, sameOrUnder, sourceEntry } from '../../../../shared/projectLayout';
import { matchesOriginal, ownership } from './composition/metadataLayers';
import { loadProjectMetadataTree, MetadataTreeChangedError, type MetadataItemDto, type MetadataSourceDto } from '../../../metadata/metadataTreeService';
import { ensureMdSparrowRuntime } from '../../../metadata/mdSparrowBootstrap';
import { runMdSparrowParamsRead, type MdSparrowParams } from '../../../metadata/mdSparrowParams';
import { persistedVersion, verifyDescriptorVersion, freezeSnapshot, SourceDataError } from '../../core/sourceVersion';
import { mdSparrowSchemaFlagFromConfigurationXml, designerXmlVersionToMdSparrowFlag } from '../../../metadata/mdSparrowSchemaVersion';
import { keyOfPath, stableHash, stableHashParts, targetCompare, targetKeyOf, targetKeyOfPathKey } from '../../core/identity';
import type {
	CodeStyleError, ConfigurationProperties, MetadataProperties, ProjectRef, TargetDescriptor, TargetSnapshot,
	SourceRef,
} from '../../contracts/targets';
import type { SourceInventory, SourceProvider, SourceSelection } from '../../contracts/sourceProvider';
import {
	filePath, fileUri, prepareProjectSources, sameFile, sameOrUnderPathKey, sourceForFile,
	type PreparedProjectSources, type TrustedRoots,
} from '../project/projectSource';
import { RoleRightsSource } from './rights/roleRightsSource';
import { baseConfiguration, bslSource } from '../project/sourceOwnership';
import { MetadataInventory, observeLookup, resolve, stale } from './metadataInventory';
import { MetadataComposition } from './composition/metadataComposition';
import { MetadataConsumers } from './composition/metadataConsumers';
import { MetadataObjectSource } from './metadataObjectSource';
import { QueryMetadataSource } from './queries/queryMetadataSource';
import { metadataIdentifier } from '../../core/metadata/metadataPropertySelection';
import { treeRoutes, treeScope } from './metadataTreeScope';

type Candidate = ReturnType<PreparedProjectSources['resolve']>;

function fallbackExternals(project: ProjectRef, paths: PreparedProjectSources, selected: ReadonlySet<string>): MetadataSourceDto[] {
	const sources: MetadataSourceDto[] = [];
	for (const entry of [...project.layout.processors, ...project.layout.reports, ...project.layout.testProcessors]) {
		const file = externalEntry(entry);
		const source = paths.sourceByEntry(file);
		if (!source || !selected.has(source.key)) { continue; }
		sources.push({
			kind: entry.kind, id: file, label: entry.name,
			configurationXmlRelativePath: '', metadataRootRelativePath: '', schemaSupported: true,
			groups: [{ id: 'external', label: '', iconHint: '',
				items: [{ objectType: entry.kind === 'report' ? 'ExternalReport' : 'ExternalDataProcessor',
					name: entry.name, relativePath: path.relative(project.root, file) }] }],
		});
	}
	return sources;
}
function itemsOf(source: MetadataSourceDto): MetadataItemDto[] {
	return source.groups.flatMap((group) => [...group.items, ...(group.subgroups ?? []).flatMap((sub) => sub.items)]);
}
function requirePathSource(candidate: Candidate): SourceRef {
	const source = candidate.source;
	if (!source) { throw new Error('Путь metadata вне поддерживаемого источника.'); }
	return source;
}
function schemaFlag(raw: string | undefined): string | undefined {
	if (!raw) { return undefined; }
	if (/^V\d+(?:_\d+)+$/.test(raw)) { return raw; }
	return /^\d+(?:\.\d+)+$/.test(raw) ? designerXmlVersionToMdSparrowFlag(raw) : undefined;
}
function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function validProperties(value: unknown, target: TargetDescriptor): value is MetadataProperties {
	if (!isRecord(value)) { return false; }
	if (target.isSourceRoot) {
		return typeof value.name === 'string' && value.name.length > 0 && typeof value.version === 'string';
	}
	return typeof value.kind === 'string' && value.kind.length > 0 &&
		typeof value.internalName === 'string' && value.internalName.length > 0 &&
		(value.scalars === undefined || isRecord(value.scalars)) &&
		(target.objectType !== 'CommonModule' || isRecord(value.commonModule));
}
export class MetadataSourceProvider implements SourceProvider {
	readonly kind = 'metadata' as const;
	private readonly fullInventories = new WeakMap<ProjectRef, {
		readonly sourceKeys?: ReadonlySet<string>;
		readonly revision: number;
		readonly inventory: Promise<SourceInventory>;
	}>();
	readonly inventory: MetadataInventory;
	readonly listMetadata: MetadataComposition['list'];
	readonly resolveRole: MetadataInventory['resolveRole'];
	readonly readRoleRights: NonNullable<SourceProvider['readRoleRights']>;
	readonly readMetadataProperties: NonNullable<SourceProvider['readMetadataProperties']>;
	readonly readMetadataRelations: NonNullable<SourceProvider['readMetadataRelations']>;
	readonly readMetadataOwner: NonNullable<SourceProvider['readMetadataOwner']>;
	readonly readMetadataMembers: NonNullable<SourceProvider['readMetadataMembers']>;
	readonly resolveMetadataType: NonNullable<SourceProvider['resolveMetadataType']>;
	readonly composition: MetadataComposition;
	readonly consumers: MetadataConsumers;
	readonly objects: MetadataObjectSource;
	readonly queryMetadata: QueryMetadataSource;
	constructor(private readonly extensionContext: vscode.ExtensionContext,
		private readonly inventoryRevision: (projectKey: string) => number = () => 0) {
		this.inventory = new MetadataInventory(this, inventoryRevision);
		this.queryMetadata = new QueryMetadataSource(extensionContext, this, inventoryRevision);
		this.resolveRole = this.inventory.resolveRole.bind(this.inventory);
		const rights = new RoleRightsSource(extensionContext, this, inventoryRevision);
		this.readRoleRights = rights.read.bind(rights);
		const composition = this.composition = new MetadataComposition(extensionContext, this, inventoryRevision);
		const consumers = this.consumers = new MetadataConsumers(this, inventoryRevision);
		const objects = this.objects = new MetadataObjectSource(this, inventoryRevision);
		this.listMetadata = composition.list.bind(composition);
		this.readMetadataProperties = objects.properties.bind(objects);
		this.readMetadataRelations = consumers.relations.bind(consumers);
		this.readMetadataOwner = composition.owner.bind(composition);
		this.readMetadataMembers = objects.members.bind(objects);
		this.resolveMetadataType = objects.type.bind(objects);
	}

	enumerate(project: ProjectRef, selection: SourceSelection, token: vscode.CancellationToken): Promise<SourceInventory> {
		const revision = this.inventoryRevision(project.key);
		const inventory = this.readInventory(project, selection, token);
		if (token.isCancellationRequested || selection.files || selection.targetKeys || selection.allowsTarget) { return inventory; }
		const snapshot = { sourceKeys: selection.sourceKeys && new Set(selection.sourceKeys), revision, inventory };
		this.fullInventories.set(project, snapshot);
		const subscription = token.onCancellationRequested(() => {
			if (this.fullInventories.get(project) === snapshot) { this.fullInventories.delete(project); }
		});
		return inventory.finally(() => subscription.dispose());
	}

	async fullInventoryCovering(project: ProjectRef, sourceKeys: readonly string[], revision: number): Promise<SourceInventory | undefined> {
		const snapshot = this.fullInventories.get(project);
		const covered = snapshot?.sourceKeys;
		if (!snapshot || snapshot.revision !== revision || covered && !sourceKeys.every(key => covered.has(key))) { return undefined; }
		const inventory = await snapshot.inventory.catch(() => undefined);
		if (!inventory?.complete || revision !== this.inventoryRevision(project.key)) { return undefined; }
		const selected = new Set(sourceKeys);
		return { ...inventory, targets: inventory.targets.filter(target => selected.has(target.sourceKey)) };
	}

	async sourceInventory(project: ProjectRef, key: string, version: string, revision: number,
		token: vscode.CancellationToken): Promise<SourceInventory> {
		const verify = () => {
			if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
			if (revision !== this.inventoryRevision(project.key)) { stale(); }
		};
		const sourceKeys = [key];
		verify();
		for (let attempt = 0; attempt < 2; attempt++) {
			const snapshot = this.fullInventories.get(project);
			const inventory = await this.fullInventoryCovering(project, sourceKeys, revision);
			verify();
			if (snapshot !== this.fullInventories.get(project)) { continue; }
			if (inventory?.targets.some(item => item.isSourceRoot && item.sourceKey === key &&
				item.metadata?.configurationVersion === version)) { return inventory; }
			if (!attempt && (!snapshot || snapshot.revision !== revision ||
				snapshot.sourceKeys?.size === 1 && snapshot.sourceKeys.has(key))) {
				const result = await this.enumerate(project, { sourceKeys }, token);
				verify();
				return result;
			}
			break;
		}
		const result = await this.readInventory(project, { sourceKeys }, token);
		verify();
		return result;
	}

	private async readInventory(project: ProjectRef, selection: SourceSelection, token: vscode.CancellationToken): Promise<SourceInventory> {
		if (token.isCancellationRequested) {
			return { targets: [], revision: '', complete: false, errors: [{ code: 'cancelled', message: 'Отменено.', projectKey: project.key }] };
		}
		const targets: TargetDescriptor[] = [];
		const errors: CodeStyleError[] = [];
		if (selection.sourceKeys?.length === 0) {
			return { targets, errors, complete: true, revision: stableHash() };
		}
		const paths = prepareProjectSources(project);
		const selectedKeys = selection.sourceKeys && new Set(selection.sourceKeys);
		const selected = paths.roots.filter(s => !selectedKeys || selectedKeys.has(s.key));
		const primary = project.layout.configuration && paths.sourceByEntry(sourceEntry(project.layout.configuration));
		const routes = treeRoutes(selected, primary);
		const sources: { dto: MetadataSourceDto; base: string }[] = [];
		const accountedSourceKeys = new Set<string>();
		const versions = routes.length ? new Map<string, string>() : undefined;
		let trusted: TrustedRoots;
		try {
			trusted = await paths.trustedRoots();
			if (!routes.length) {
				const keys = new Set(selected.map(s => s.key));
				for (const dto of fallbackExternals(project, paths, keys)) { sources.push({ dto, base: project.root }); }
			}
			for (const route of routes) {
				if (token.isCancellationRequested) { break; }
				try {
					const scope = await treeScope(project, route, paths, trusted);
					if (token.isCancellationRequested) { break; }
					const tree = await loadProjectMetadataTree(this.extensionContext, project.root, token, versions, scope);
					for (const dto of tree.sources) { sources.push({ dto, base: scope.projectRoot }); }
				} catch (error) {
					const code = error instanceof MetadataTreeChangedError ? 'sourceInventoryChanged' : 'metadataTreeFailed';
					for (const root of route.roots) {
						accountedSourceKeys.add(root.key);
						errors.push({ code, message: String(error), projectKey: project.key, sourceKey: root.key });
					}
				}
			}
		} catch (error) {
			return { targets, revision: '', complete: false,
				errors: [{ code: 'metadataTreeFailed', message: String(error), projectKey: project.key }] };
		}
		if (token.isCancellationRequested) {
			return { targets: [], revision: '', complete: false, errors: [{ code: 'cancelled', message: 'Отменено.', projectKey: project.key }] };
		}
		let interrupted = false;
		const unsupportedSourceKeys: string[] = [];
		const targetKeys = selection.targetKeys && new Set(selection.targetKeys);
		const fileKeys = selection.files && new Set(selection.files.map(filePath).filter(file => file !== undefined).map(keyOfPath));
		const push = async (descriptor: TargetDescriptor, candidate: Candidate, configuration = candidate): Promise<void> => {
			if ((selectedKeys && !selectedKeys.has(descriptor.sourceKey)) || selection.allowsTarget?.(descriptor) === false) { return; }
			const file = filePath(descriptor.uri);
			if ((fileKeys || targetKeys) && !fileKeys?.has(keyOfPath(file ?? '')) && !targetKeys?.has(descriptor.targetKey)) { return; }
			try {
				const target = file === candidate.file ? candidate : file ? paths.resolve(file) : undefined;
				const source = target?.source;
				if (!target || !source || descriptor.sourceKey !== source.key) {
					throw new Error('metadata-цель больше не принадлежит своему источнику.');
				}
				await target.ensureSafeFile(source, trusted);
				if (configuration.file !== source.entry && configuration.key !== keyOfPath(source.entry)) {
					throw new Error('Конфигурация не принадлежит выбранному источнику.');
				}
				const isConfiguration = configuration.key === target.key;
				if (!isConfiguration) { await configuration.ensureSafeFile(source, trusted); }
				const targetVersion = versions ? versions.get(target.key) : await persistedVersion(descriptor.uri);
				const configurationVersion = isConfiguration ? targetVersion :
					versions ? versions.get(configuration.key) : await persistedVersion(fileUri(configuration.file));
				if (!targetVersion || !configurationVersion) { throw new Error('Файл отсутствовал при построении дерева метаданных.'); }
				targets.push({ ...descriptor, metadata: { ...descriptor.metadata!, targetVersion, configurationVersion } });
			} catch (error) {
				errors.push({ code: 'metadataTargetFailed', message: String(error), targetKey: descriptor.targetKey,
					sourceKey: descriptor.sourceKey, projectKey: project.key });
			}
		};
		for (const { dto: treeSource, base } of sources) {
			if (token.isCancellationRequested) { interrupted = true; break; }
			const sourceFile = treeSource.configurationXmlRelativePath
				? path.resolve(base, treeSource.configurationXmlRelativePath) : undefined;
			const declaredSource = sourceFile ? paths.sourceByEntry(sourceFile) : undefined;
			if (selectedKeys) {
				const relevant = declaredSource
					? selectedKeys.has(declaredSource.key)
					: itemsOf(treeSource).some((item) => {
						const source = paths.sourceForFile(path.resolve(base, item.relativePath));
						return source !== undefined && selectedKeys.has(source.key);
					});
				if (!relevant) { continue; }
			}
			if (treeSource.schemaSupported === false) {
				errors.push({ code: 'metadataSchemaUnsupported', message: `Не поддерживается схема: ${treeSource.label}`,
					projectKey: project.key, sourceKey: declaredSource?.key });
				// Unsupported is distinct from an absent source; do not synthesize a readable root.
				if (declaredSource) {
					accountedSourceKeys.add(declaredSource.key);
					unsupportedSourceKeys.push(declaredSource.key);
				}
				continue;
			}
			let configuration: Candidate | undefined;
			let rootSource: SourceRef | undefined;
			const metadataRoot = treeSource.metadataRootRelativePath
				? path.resolve(base, treeSource.metadataRootRelativePath) : undefined;
			if (metadataRoot && !sameOrUnder(metadataRoot, project.root)) {
				errors.push({ code: 'metadataRootOutsideProject', projectKey: project.key, sourceKey: declaredSource?.key,
					message: 'metadataRootRelativePath выходит за проект: ' + treeSource.label });
				continue;
			}
			try {
				if (sourceFile) {
					configuration = paths.resolve(sourceFile);
					requirePathSource(configuration);
					rootSource = declaredSource;
					if (!rootSource) { throw new Error('Корень дерева отсутствует в раскладке проекта.'); }
					if (metadataRoot && rootSource && !sameOrUnder(metadataRoot, rootSource.root)) {
						throw new Error('metadataRootRelativePath вне корня объявленного источника.');
					}
				}
				if (configuration && rootSource && (rootSource.kind === 'configuration' || rootSource.kind === 'extension')) {
					accountedSourceKeys.add(rootSource.key);
					const configFile = configuration.file;
					await push({
						projectKey: project.key, sourceKey: rootSource.key,
						targetKey: targetKeyOfPathKey(rootSource, this.kind, configuration.key),
						sourceKind: this.kind, uri: fileUri(configFile), sourceRoot: rootSource.root,
						format: rootSource.format, objectType: rootSource.kind === 'extension' ? 'ConfigurationExtension' : 'Configuration',
						name: treeSource.label, isSourceRoot: true,
						metadata: { configurationFile: configFile, objectFile: configFile,
							schemaVersion: schemaFlag(treeSource.schemaVersion),
							schemaSupported: treeSource.schemaSupported },
					}, configuration);
				}
			} catch (error) {
				errors.push({ code: 'metadataSourceFailed', message: String(error), projectKey: project.key,
					sourceKey: declaredSource?.key ?? configuration?.source?.key });
				continue;
			}
			const metadataRootKey = metadataRoot && keyOfPath(metadataRoot);
			for (const item of itemsOf(treeSource)) {
				if (token.isCancellationRequested) { interrupted = true; break; }
				if (rootSource && item.objectType === 'DefinedType' && item.relativePath === '' && metadataIdentifier.test(item.name)) {
					errors.push({ code: 'metadataTypeDefinitionMissing', message: `Не найдено описание определяемого типа ${item.name}.`,
						projectKey: project.key, sourceKey: rootSource.key });
					continue;
				}
				let source = rootSource;
				try {
					const file = path.resolve(base, item.relativePath);
					const candidate = paths.resolve(file);
					source = requirePathSource(candidate);
					if ((rootSource && source.key !== rootSource.key) ||
						(metadataRootKey && !sameOrUnderPathKey(candidate.key, metadataRootKey))) {
						throw new Error('Metadata-объект находится вне metadataRootRelativePath или принадлежит другому источнику.');
					}
					accountedSourceKeys.add(source.key);
					const entry = configuration ?? (file === source.entry ? candidate : paths.resolve(source.entry));
					await push({
						projectKey: project.key, sourceKey: source.key,
						targetKey: targetKeyOfPathKey(source, this.kind, candidate.key), sourceKind: this.kind,
						uri: fileUri(file), sourceRoot: source.root, format: source.format,
						objectType: item.objectType, name: item.name, objectBelonging: item.objectBelonging,
						metadata: { configurationFile: entry.file, objectFile: file,
							schemaVersion: schemaFlag(treeSource.schemaVersion),
							schemaSupported: treeSource.schemaSupported },
					}, candidate, entry);
				} catch (error) {
					errors.push({ code: 'metadataTargetFailed', message: String(error), projectKey: project.key,
						sourceKey: rootSource?.key ?? source?.key });
				}
			}
		}
		// Every recognized selected source must be accounted for, even in a partial request.
		for (const root of selected) {
			if (token.isCancellationRequested) { interrupted = true; break; }
			if (accountedSourceKeys.has(root.key)) { continue; }
			errors.push({ code: 'metadataRootNotEnumerated', projectKey: project.key,
				message: 'Дерево не содержит источник: ' + root.entry, sourceKey: root.key });
			if (root.kind === 'processor' || root.kind === 'report') { continue; }
			const candidate = paths.resolve(root.entry);
			await push({
				projectKey: project.key, sourceKey: root.key, targetKey: targetKeyOfPathKey(root, this.kind, candidate.key), sourceKind: this.kind,
				uri: fileUri(root.entry), sourceRoot: root.root, format: root.format,
				objectType: root.kind === 'extension' ? 'ConfigurationExtension' : 'Configuration',
				isSourceRoot: true, name: path.basename(root.root),
				metadata: { configurationFile: root.entry, objectFile: root.entry },
			}, candidate);
		}
		const byKey = new Map(targets.map((target) => [target.targetKey, target]));
		const sorted = [...byKey.values()].sort(targetCompare);
		const complete = errors.length === 0 && !interrupted;
		return { targets: sorted, complete, errors, unsupportedSourceKeys, revision: stableHashParts(sorted.map((target) => target.targetKey)) };
	}

	async readCommonModuleFlags(project: ProjectRef, module: TargetDescriptor, name: string, uri: string,
		fileVersion: FileVersion, token: vscode.CancellationToken) {
		const paths = prepareProjectSources(project);
		const source = bslSource(project, module, paths);
		const file = filePath(uri);
		if (!source || !file || source.kind !== 'configuration' && source.kind !== 'extension') { return undefined; }
		const local = await this.readCommonModule(project, source, name, file, fileVersion, token);
		if (!local) { return undefined; }
		let flags = local.flags;
		if (local.adopted) {
			const base = baseConfiguration(project, source, paths);
			if (!base) { return undefined; }
			const baseFile = path.join(base.root, objectFileInDirectory(base.format, COMMON_MODULES_DIRECTORY, name));
			if (paths.sourceForFile(baseFile)?.key !== base.key) { return undefined; }
			const original = await this.readCommonModule(project, base, name, baseFile, fileVersion, token);
			if (!original) { return undefined; }
			if (!matchesOriginal(original.uuids, local.references)) { return undefined; }
			flags = original.flags;
		}
		const boolean = (key: string) => typeof flags[key] === 'boolean' ? flags[key] : undefined;
		return { clientManagedApplication: boolean('clientManagedApplication'),
			clientOrdinaryApplication: boolean('clientOrdinaryApplication'), server: boolean('server'), externalConnection: boolean('externalConnection') };
	}

	private async readCommonModule(project: ProjectRef, source: SourceRef, name: string, file: string,
		fileVersion: FileVersion, token: vscode.CancellationToken) {
		const uri = fileUri(file);
		let configurationVersion: string, targetVersion: string;
		try {
			configurationVersion = await fileVersion(fileUri(source.entry), { reason: 'version' });
			targetVersion = await fileVersion(uri);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return undefined; }
			throw error;
		}
		const target: TargetDescriptor = { projectKey: project.key, sourceKey: source.key, sourceRoot: source.root,
			targetKey: targetKeyOf(source, 'metadata', file), uri, format: source.format, sourceKind: 'metadata', name,
			metadata: { configurationFile: source.entry, objectFile: file, configurationVersion, targetVersion } };
		const { dto } = await this.read(project, target, token);
		if (!dto || typeof dto.kind !== 'string' || dto.kind.toLowerCase() !== 'commonmodule' || dto.internalName !== name) { return undefined; }
		const flags = dto.commonModule;
		if (!isRecord(flags)) { return undefined; }
		let evidence = ownership(dto, 'CommonModule');
		if (source.kind === 'extension' && !evidence.explicit) {
			const inventory = await this.inventory.get(project, source, configurationVersion, this.inventoryRevision(project.key), token);
			observeLookup(fileVersion, source, inventory, 'CommonModule.' + name);
			const item = resolve(inventory, 'CommonModule.' + name);
			if (!item || item.object.kind !== 'CommonModule' || item.object.name !== name ||
				item.object.sourceKey !== source.key || item.object.targetKey !== target.targetKey ||
				item.target.metadata?.targetVersion !== targetVersion || item.target.metadata.configurationVersion !== configurationVersion) {
				return undefined;
			}
			await verifyDescriptorVersion(item.target);
			evidence = ownership(dto, 'CommonModule', item.target.objectBelonging);
		}
		const { explicit, adopted, own, references, uuids } = evidence;
		if (source.kind === 'extension' ? !explicit || !adopted && !own : !own) { return undefined; }
		return matchesOriginal(uuids, []) ? { flags, adopted, references, uuids } : undefined;
	}

	async read(project: ProjectRef, target: TargetDescriptor, token: vscode.CancellationToken): Promise<TargetSnapshot> {
		if (!target.metadata || target.metadata.schemaSupported === false) {
			throw new SourceDataError('unsupportedSource', 'metadata-цель не поддерживается.');
		}
		const file = filePath(target.uri);
		if (!file) { throw new Error('metadata-цель больше не принадлежит источнику.'); }
		const paths = prepareProjectSources(project);
		const source = paths.sourceForFile(file);
		if (!source || source.key !== target.sourceKey || target.projectKey !== project.key ||
			!sameFile(target.metadata.objectFile, file) || !sameFile(target.metadata.configurationFile, source.entry)) {
			throw new Error('metadata-цель больше не принадлежит источнику.');
		}
		const trusted = await paths.trustedRoots();
		await paths.ensureSafeFile(file, source, trusted);
		if (!sameFile(file, source.entry)) { await paths.ensureSafeFile(source.entry, source, trusted); }
		if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
		const version = await verifyDescriptorVersion(target);
		const config = target.metadata.configurationFile;
		const isRoot = target.isSourceRoot === true;
		const flagFile = source.kind === 'processor' || source.kind === 'report' ? file : (isRoot ? file : config);
		const flag = target.metadata.schemaVersion ??
			await mdSparrowSchemaFlagFromConfigurationXml(flagFile);
		const params: MdSparrowParams = isRoot
			? { op: 'cf-configuration-properties-get', configurationXml: file, schemaVersion: flag }
			: { op: 'cf-md-object-get', objectXml: file, schemaVersion: flag };
		const runtime = await ensureMdSparrowRuntime(this.extensionContext, project.root);
		if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
		const result = await runMdSparrowParamsRead(runtime, params, { cwd: project.root, token });
		if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
		if (result.exitCode !== 0) { throw new Error(result.stderr.trim() || result.stdout.trim() || 'md-sparrow завершился с ошибкой.'); }
		await verifyDescriptorVersion(target);
		let dto: unknown;
		try { dto = JSON.parse(result.stdout) as unknown; }
		catch { throw new Error('md-sparrow вернул некорректный JSON.'); }
		if (!validProperties(dto, target)) { throw new Error('Некорректная структура свойств метаданных в ответе md-sparrow.'); }
		return freezeSnapshot({ kind: this.kind, uri: target.uri, version, dto });
	}

	async readConfiguration(project: ProjectRef, target: TargetDescriptor, token: vscode.CancellationToken): Promise<ConfigurationProperties> {
		const metadata = target.metadata;
		const file = filePath(target.uri);
		const source = file && sourceForFile(project, file);
		if (!metadata || !source || source.key !== target.sourceKey ||
			(source.kind !== 'configuration' && source.kind !== 'extension') || !sameFile(metadata.configurationFile, source.entry)) {
			throw new SourceDataError('unsupportedSource', 'У цели нет конфигурационного корня.');
		}
		const root: TargetDescriptor = {
			...target, uri: fileUri(source.entry), targetKey: targetKeyOf(source, this.kind, source.entry),
			isSourceRoot: true, metadata: { ...metadata, objectFile: source.entry, targetVersion: metadata.configurationVersion },
		};
		const { dto } = await this.read(project, root, token);
		const purposes = dto?.usePurposes, variant = dto?.scriptVariant;
		if (!Array.isArray(purposes) || !purposes.every((purpose: unknown) => typeof purpose === 'string') ||
			(variant !== undefined && variant !== null && typeof variant !== 'string')) {
			throw new SourceDataError('sourceReadFailed', 'Некорректные свойства конфигурационного корня в ответе md-sparrow.');
		}
		return freezeSnapshot({ usePurposes: [...purposes] as string[], scriptVariant: variant ?? undefined });
	}
}
