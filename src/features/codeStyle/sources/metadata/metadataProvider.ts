import type { FileVersion } from '../../contracts/inputs';
import * as path from 'node:path';
import type * as vscode from 'vscode';
import { objectFile } from '../../../../shared/objectPaths';
import { externalEntry, sameOrUnder, sourceEntry } from '../../../../shared/projectLayout';
import { matchesOriginal, ownership } from './composition/metadataLayers';
import type { MetadataItemDto, MetadataSourceDto } from '../../../metadata/metadataTreeService';
import type { MdSparrowParams } from '../../../metadata/mdSparrowParams';
import type { MetadataReadCache } from './metadataReadCache';
import { sourceInputs, type Survey } from '../freshness/inputs';
import { freezeSnapshot, SourceDataError } from '../../core/sourceVersion';
import { mdSparrowSchemaFlagFromConfigurationXml, designerXmlVersionToMdSparrowFlag } from '../../../metadata/mdSparrowSchemaVersion';
import { keyOfPath, stableHash, stableHashParts, targetCompare, targetKeyOf, targetKeyOfPathKey } from '../../core/identity';
import type {
	CodeStyleError, ConfigurationProperties, MetadataProperties, ProjectRef, TargetDescriptor, TargetSnapshot,
	SourceRef,
} from '../../contracts/targets';
import type { SourceInventory, SourceProvider, SourceSelection } from '../../contracts/sourceProvider';
import {
	filePath, fileUri, sameFile, sameOrUnderPathKey,
	type PreparedProjectSources,
} from '../project/sourcePaths';
import { RoleRightsSource } from './rights/roleRightsSource';
import { baseConfiguration, bslSource } from '../project/sourceOwnership';
import { MetadataInventory, observeLookup, resolve, stale } from './metadataInventory';
import { MetadataComposition } from './composition/metadataComposition';
import { MetadataConsumers } from './composition/metadataConsumers';
import { MetadataObjectSource } from './metadataObjectSource';
import { QueryMetadataSource } from './queries/queryMetadataSource';
import { metadataIdentifier } from '../../core/metadata/metadataPropertySelection';
import { metadataTargets } from './metadataTargets';
import { treeRoutes, treeScope, TreeValidationError } from './metadataTreeScope';
import { MetadataTreeChangedError, type TreeReader } from './treeDisk';

type SurveyedInventory = SourceInventory & { readonly surveys?: ReadonlyMap<string, Survey> };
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
function configurationType(source: SourceRef) {
	return source.kind === 'extension' ? 'ConfigurationExtension' : 'Configuration';
}
function schemaFlag(raw: string | undefined): string | undefined {
	if (!raw) { return undefined; }
	if (/^V\d+(?:_\d+)+$/.test(raw)) { return raw; }
	return /^\d+(?:\.\d+)+$/.test(raw) ? designerXmlVersionToMdSparrowFlag(raw) : undefined;
}
function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}
class MissingModuleFlags extends Error {}

function validProperties(value: unknown, target: TargetDescriptor): value is MetadataProperties {
	if (!isRecord(value)) { return false; }
	if (target.isSourceRoot) {
		return typeof value.name === 'string' && value.name.length > 0 && typeof value.version === 'string';
	}
	return typeof value.kind === 'string' && value.kind.length > 0 &&
		typeof value.internalName === 'string' && value.internalName.length > 0 &&
		(value.scalars === undefined || isRecord(value.scalars));
}
export class MetadataSourceProvider implements SourceProvider {

	readonly kind = 'metadata' as const;
	private readonly fullInventories = new WeakMap<ProjectRef, {
		readonly sourceKeys?: ReadonlySet<string>;
		readonly revision: number;
		readonly inventory: Promise<SurveyedInventory>;
	}>();
	readonly inventory: MetadataInventory;
	readonly listMetadata: MetadataComposition['list'];
	readonly resolveRole: MetadataInventory['resolveRole'];
	readonly readRoleRights: NonNullable<SourceProvider['readRoleRights']>;
	readonly readMetadataProperties: MetadataObjectSource['properties'];
	readonly readMetadataRelations: NonNullable<SourceProvider['readMetadataRelations']>;
	readonly readMetadataOwner: NonNullable<SourceProvider['readMetadataOwner']>;
	readonly readMetadataMembers: NonNullable<SourceProvider['readMetadataMembers']>;
	readonly resolveMetadataType: NonNullable<SourceProvider['resolveMetadataType']>;
	readonly composition: MetadataComposition;
	readonly consumers: MetadataConsumers;
	readonly objects: MetadataObjectSource;
	readonly queryMetadata: QueryMetadataSource;
	constructor(readonly reads: MetadataReadCache, private readonly readTree: TreeReader,
		private readonly inventoryRevision: (projectKey: string) => number = () => 0) {
		this.inventory = new MetadataInventory(this, inventoryRevision);
		this.queryMetadata = new QueryMetadataSource(this.reads, this, inventoryRevision);
		this.resolveRole = this.inventory.resolveRole.bind(this.inventory);
		const rights = new RoleRightsSource(this.reads, this, inventoryRevision);
		this.readRoleRights = rights.read.bind(rights);
		const composition = this.composition = new MetadataComposition(this, inventoryRevision);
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
		if (token.isCancellationRequested || selection.sourceKeys?.length === 0) {
			return this.readInventory(project, selection, token);
		}
		sourceInputs(project).run++;
		this.fullInventories.delete(project);
		return this.enumerateSources(project, selection, token);
	}

	invalidateSources(project: ProjectRef, sources?: readonly string[]) {
		const inputs = sourceInputs(project);
		const keys = sources ?? inputs.paths.roots.map(root => root.key);
		inputs.invalidateSources(keys);
		const full = this.fullInventories.get(project);
		if (!full) { return; }
		const remaining = new Set(full.sourceKeys ?? inputs.paths.roots.map(root => root.key));
		for (const key of keys) { remaining.delete(key); }
		if (remaining.size && sources) { this.fullInventories.set(project, { ...full, sourceKeys: remaining }); }
		else { this.fullInventories.delete(project); }
	}

	private enumerateSources(project: ProjectRef, selection: SourceSelection, token: vscode.CancellationToken): Promise<SurveyedInventory> {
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

	async fullInventoryCovering(project: ProjectRef, sourceKeys: readonly string[], revision: number): Promise<SurveyedInventory | undefined> {
		const snapshot = this.fullInventories.get(project);
		const covered = snapshot?.sourceKeys;
		if (!snapshot || snapshot.revision !== revision || covered && !sourceKeys.every(key => covered.has(key))) { return undefined; }
		const inventory = await snapshot.inventory.catch(() => undefined);
		if (snapshot !== this.fullInventories.get(project) || !inventory?.complete || revision !== this.inventoryRevision(project.key)) { return undefined; }
		const selected = new Set(sourceKeys);
		return { ...inventory, targets: inventory.targets.filter(target => selected.has(target.sourceKey)) };
	}

	async sourceInventory(project: ProjectRef, key: string, version: string | undefined, revision: number,
		token: vscode.CancellationToken): Promise<SurveyedInventory> {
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
				(!version || item.metadata?.configurationVersion === version))) { return inventory; }
			if (!attempt && (!snapshot || snapshot.revision !== revision ||
				snapshot.sourceKeys?.size === 1 && snapshot.sourceKeys.has(key))) {
				const result = await this.enumerateSources(project, { sourceKeys }, token);
				verify();
				return result;
			}
			break;
		}
		const result = await this.readInventory(project, { sourceKeys }, token);
		verify();
		return result;
	}

	private async readInventory(project: ProjectRef, selection: SourceSelection, token: vscode.CancellationToken): Promise<SurveyedInventory> {
		if (token.isCancellationRequested) {
			return { targets: [], revision: '', complete: false, errors: [{ code: 'cancelled', message: 'Отменено.', projectKey: project.key }] };
		}
		const targets: TargetDescriptor[] = [];
		const errors: CodeStyleError[] = [];
		if (selection.sourceKeys?.length === 0) {
			return { targets, errors, complete: true, revision: stableHash() };
		}
		const inputs = sourceInputs(project);
		const { paths } = inputs;
		const revision = this.inventoryRevision(project.key);
		inputs.revision = () => this.inventoryRevision(project.key);
		const id = inputs.nextSurvey();
		let selectedKeys = selection.sourceKeys && new Set(selection.sourceKeys);
		const selected = paths.roots.filter(s => !selectedKeys || selectedKeys.has(s.key));
		const outdated = () => revision !== this.inventoryRevision(project.key) || selected.some(source => inputs.removedAt(source.key) > id);
		const current = (): void => { if (outdated()) { throw new MetadataTreeChangedError(); } };
		const primary = project.layout.configuration && paths.sourceByEntry(sourceEntry(project.layout.configuration));
		const routes = treeRoutes(selected, primary);
		const sources: { dto: MetadataSourceDto; base: string; survey?: Survey }[] = [];
		const accountedSourceKeys = new Set<string>();
		const surveys = new Map<string, Survey>();
		try {
			if (!routes.length) {
				const keys = new Set(selected.map(s => s.key));
				for (const dto of fallbackExternals(project, paths, keys)) { sources.push({ dto, base: project.root }); }
			}
			for (const route of routes) {
				if (token.isCancellationRequested) { break; }
				try {
					const scope = await treeScope(project, route, paths);
					if (token.isCancellationRequested) { break; }
					const { tree, versions } = await this.readTree(project, scope, token, current);
					const survey = { revision, id, versions, includes: scope.includes, excluded: scope.excluded };
					for (const root of route.roots) { surveys.set(root.key, survey); }
					for (const dto of tree.sources) { sources.push({ dto, base: scope.projectRoot, survey }); }
				} catch (error) {
					if (error instanceof TreeValidationError) {
						selectedKeys ??= new Set(selected.map(root => root.key));
						for (const [root, reason] of error.failures) {
							selectedKeys.delete(root.key);
							accountedSourceKeys.add(root.key);
							errors.push({ code: 'metadataTreeFailed', message: String(reason), projectKey: project.key, sourceKey: root.key });
						}
						const remaining = route.roots.filter(root => !error.failures.has(root));
						if (remaining.length) {
							const retry = treeRoutes(remaining, primary);
							routes.push(...retry.length ? retry : [{ roots: remaining }]);
						}
						continue;
					}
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
		const { push, flush } = metadataTargets(selection, selectedKeys, inputs, surveys, targets, errors);
		for (const { dto: treeSource, base, survey } of sources) {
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
			const schemaVersion = schemaFlag(treeSource.schemaVersion);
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
					configuration.admit(declaredSource?.key);
					rootSource = declaredSource;
					if (!rootSource || surveys.get(rootSource.key) !== survey) { throw new Error('Корень дерева отсутствует в раскладке проекта.'); }
					if (metadataRoot && rootSource && !sameOrUnder(metadataRoot, rootSource.root)) {
						throw new Error('metadataRootRelativePath вне корня объявленного источника.');
					}
				}
				if (configuration && rootSource && (rootSource.kind === 'configuration' || rootSource.kind === 'extension')) {
					accountedSourceKeys.add(rootSource.key);
					const configFile = configuration.file;
					const version = survey?.versions.get(configuration.key);
					if (version && schemaVersion && rootSource.format === 'designer') {
						inputs.schemas.seedIfAbsent(JSON.stringify([rootSource.key, version]), () => Promise.resolve(schemaVersion));
					}
					await push({
						projectKey: project.key, sourceKey: rootSource.key,
						targetKey: targetKeyOfPathKey(rootSource, this.kind, configuration.key),
						sourceKind: this.kind, uri: fileUri(configFile), sourceRoot: rootSource.root,
						format: rootSource.format, objectType: configurationType(rootSource),
						name: treeSource.label, isSourceRoot: true,
						metadata: { configurationFile: configFile, objectFile: configFile,
							schemaVersion,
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
					if (surveys.get(source.key) !== survey || (rootSource && source.key !== rootSource.key) ||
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
							schemaVersion,
							schemaSupported: treeSource.schemaSupported },
					}, candidate, entry);
				} catch (error) {
					errors.push({ code: 'metadataTargetFailed', message: String(error), projectKey: project.key,
						sourceKey: rootSource?.key ?? source?.key });
				}
			}
			await flush();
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
				objectType: configurationType(root),
				isSourceRoot: true, name: path.basename(root.root),
				metadata: { configurationFile: root.entry, objectFile: root.entry },
			}, candidate);
		}
		await flush();
		interrupted ||= token.isCancellationRequested;
		if (outdated()) {
			return { targets: [], revision: '', complete: false, errors: [{ code: 'sourceInventoryChanged',
				message: new MetadataTreeChangedError().message, projectKey: project.key }] };
		}
		if (!interrupted) {
			for (const root of selected) {
				if ((inputs.surveys.get(root.key)?.id ?? 0) > id) { continue; }
				const survey = surveys.get(root.key);
				if (survey) { inputs.surveys.set(root.key, survey); }
				else { inputs.surveys.delete(root.key); }
			}
		}
		const byKey = new Map(targets.map((target) => [target.targetKey, target]));
		const sorted = [...byKey.values()].sort(targetCompare);
		const complete = errors.length === 0 && !interrupted;
		return { targets: sorted, complete, errors, unsupportedSourceKeys, surveys, revision: stableHashParts(sorted.map((target) => target.targetKey)) };
	}

	async readCommonModuleFlags(project: ProjectRef, module: TargetDescriptor, name: string, uri: string,
		fileVersion: FileVersion, token: vscode.CancellationToken) {
		const { paths } = sourceInputs(project);
		const source = bslSource(project, module, paths);
		const file = filePath(uri);
		if (!source || !file || source.kind !== 'configuration' && source.kind !== 'extension') { return undefined; }
		const local = await this.readCommonModule(project, source, name, file, fileVersion, token, paths);
		if (!local) { return undefined; }
		let flags = local.flags;
		if (local.adopted) {
			const base = baseConfiguration(project, source, paths);
			if (!base) { return undefined; }
			const baseFile = path.join(base.root, objectFile(base.format, 'ОбщийМодуль', name)!);
			if (paths.sourceForFile(baseFile)?.key !== base.key) { return undefined; }
			const original = await this.readCommonModule(project, base, name, baseFile, fileVersion, token, paths);
			if (!original) { return undefined; }
			if (!matchesOriginal(original.uuids, local.references)) { return undefined; }
			flags = original.flags;
		}
		const boolean = (key: string) => typeof flags[key] === 'boolean' ? flags[key] : undefined;
		return { clientManagedApplication: boolean('clientManagedApplication'),
			clientOrdinaryApplication: boolean('clientOrdinaryApplication'), server: boolean('server'), externalConnection: boolean('externalConnection') };
	}

	private async readCommonModule(project: ProjectRef, source: SourceRef, name: string, file: string,
		fileVersion: FileVersion, token: vscode.CancellationToken, paths: PreparedProjectSources) {
		const uri = fileUri(file);
		let targetVersion: string;
		const configurationVersion = await fileVersion(fileUri(source.entry), { reason: 'version' });
		try {
			targetVersion = await fileVersion(uri);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return undefined; }
			throw error;
		}
		const target: TargetDescriptor = { projectKey: project.key, sourceKey: source.key, sourceRoot: source.root,
			targetKey: targetKeyOf(source, 'metadata', file), uri, format: source.format, sourceKind: 'metadata', objectType: 'CommonModule', name,
			metadata: { configurationFile: source.entry, objectFile: file, configurationVersion, targetVersion } };
		let dto: MetadataProperties | undefined;
		try { ({ dto } = await this.read(project, target, token, paths)); }
		catch (error) {
			if (error instanceof MissingModuleFlags) { return undefined; }
			throw error;
		}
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
			evidence = ownership(dto, 'CommonModule', item.target.objectBelonging);
		}
		const { explicit, adopted, own, references, uuids } = evidence;
		if (source.kind === 'extension' ? !explicit || !adopted && !own : !own) { return undefined; }
		return matchesOriginal(uuids, []) ? { flags, adopted, references, uuids } : undefined;
	}

	schemaVersion(project: ProjectRef, source: SourceRef, target: TargetDescriptor): string | Promise<string> | undefined {
		if (source.format !== 'designer') { return; }
		const metadata = target.metadata!;
		if (metadata.schemaVersion) { return metadata.schemaVersion; }
		const external = source.kind === 'processor' || source.kind === 'report';
		const file = external ? metadata.objectFile : metadata.configurationFile;
		const version = external ? metadata.targetVersion : metadata.configurationVersion;
		if (!version) { return mdSparrowSchemaFlagFromConfigurationXml(file); }
		const key = JSON.stringify([source.key, version]);
		return sourceInputs(project).schemas.getOrCompute(key, () => mdSparrowSchemaFlagFromConfigurationXml(file));
	}

	async read(project: ProjectRef, target: TargetDescriptor, token: vscode.CancellationToken, paths = sourceInputs(project).paths): Promise<TargetSnapshot> {
		if (!target.metadata || target.metadata.schemaSupported === false) {
			throw new SourceDataError('unsupportedSource', 'metadata-цель не поддерживается.');
		}
		const accepted = sourceInputs(project).descriptors.get(target);
		const file = accepted?.file ?? filePath(target.uri, true);
		const source = accepted?.source ?? (file && paths.resolve(file).admit(target.sourceKey));
		if (!source || !file || !accepted && (target.projectKey !== project.key ||
			!sameFile(target.metadata.objectFile, file) || !sameFile(target.metadata.configurationFile, source.entry))) {
			throw new Error('metadata-цель больше не принадлежит источнику.');
		}
		const version = target.metadata.targetVersion;
		if (!version) { throw new SourceDataError('sourceReadFailed', 'Отсутствует версия объекта.'); }
		if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
		const revision = this.inventoryRevision(project.key);
		const files = this.reads.propertyFiles(project.key, file, target.metadata.configurationFile, source.root);
		const isRoot = target.isSourceRoot === true;
		const flag = await this.schemaVersion(project, source, target);
		const params: MdSparrowParams = isRoot
			? { op: 'cf-configuration-properties-get', configurationXml: file, schemaVersion: flag }
			: { op: 'cf-md-object-get', objectXml: file, schemaVersion: flag };
		const environment = await this.reads.environment(project, token);
		const current = () => {
			environment.current();
			files.current();
			if (revision !== this.inventoryRevision(project.key)) { stale(); }
		};
		const { dto } = await this.reads.cached([project.key, project.root, source.key, params.op, file],
			[environment.stamp, environment.support, version, target.metadata.configurationVersion, target.objectType, files.stamp, params],
			[revision], token, current, async active => {
				const result = await this.reads.read(environment, project.root, params, active);
				if (result.exitCode !== 0) { throw new Error(result.stderr.trim() || result.stdout.trim() || 'md-sparrow завершился с ошибкой.'); }
				let dto: unknown;
				try { dto = JSON.parse(result.stdout) as unknown; }
				catch { throw new Error('md-sparrow вернул некорректный JSON.'); }
				const invalid = 'Некорректная структура свойств метаданных в ответе md-sparrow.';
				if (!validProperties(dto, target)) { throw new Error(invalid); }
				if (!isRoot && target.objectType === 'CommonModule' && !isRecord(dto.commonModule)) {
					throw new MissingModuleFlags(invalid);
				}
				return { dto: freezeSnapshot(dto), length: result.stdout.length };
			}, value => files.reusable && value.length <= 4_000_000);
		return freezeSnapshot({ kind: this.kind, uri: target.uri, version, dto });
	}

	async readConfiguration(project: ProjectRef, target: TargetDescriptor, token: vscode.CancellationToken): Promise<ConfigurationProperties> {
		const metadata = target.metadata;
		const { paths, descriptors } = sourceInputs(project);
		const accepted = descriptors.get(target);
		const source = accepted?.source ?? (metadata && paths.sourceForFile(metadata.objectFile));
		if (!metadata || !source || source.key !== target.sourceKey ||
			(source.kind !== 'configuration' && source.kind !== 'extension') || !accepted && !sameFile(metadata.configurationFile, source.entry)) {
			throw new SourceDataError('unsupportedSource', 'У цели нет конфигурационного корня.');
		}
		const root: TargetDescriptor = {
			...target, uri: fileUri(source.entry), targetKey: targetKeyOf(source, this.kind, source.entry),
			isSourceRoot: true, objectType: configurationType(source),
			metadata: { ...metadata, objectFile: source.entry, targetVersion: metadata.configurationVersion },
		};
		const { dto } = await this.read(project, root, token, paths);
		const purposes = dto?.usePurposes, variant = dto?.scriptVariant;
		if (!Array.isArray(purposes) || !purposes.every((purpose: unknown) => typeof purpose === 'string') ||
			(variant !== undefined && variant !== null && typeof variant !== 'string')) {
			throw new SourceDataError('sourceReadFailed', 'Некорректные свойства конфигурационного корня в ответе md-sparrow.');
		}
		return freezeSnapshot({ usePurposes: [...purposes] as string[], scriptVariant: variant ?? undefined,
			...(source.kind === 'configuration' && typeof dto?.compatibilityMode === 'string' && { compatibilityMode: dto.compatibilityMode }),
		});
	}
}
