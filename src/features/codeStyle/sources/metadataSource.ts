import * as path from 'node:path';
import * as vscode from 'vscode';
import { externalEntry, sameOrUnder, sourceEntry } from '../../../shared/projectLayout';
import { loadProjectMetadataTree, MetadataTreeChangedError, type MetadataItemDto, type MetadataSourceDto, type MetadataTreeScope, type ProjectMetadataTreeDto } from '../../metadata/metadataTreeService';
import { ensureMdSparrowRuntime } from '../../metadata/mdSparrowBootstrap';
import { runMdSparrowParamsRead, type MdSparrowParams } from '../../metadata/mdSparrowParams';
import { persistedVersion, verifyDescriptorVersion, freezeSnapshot, SourceDataError } from '../core/sourceVersion';
import { mdSparrowSchemaFlagFromConfigurationXml, designerXmlVersionToMdSparrowFlag } from '../../metadata/mdSparrowSchemaVersion';
import { keyOfPath, stableHash, targetCompare, targetKeyOf } from '../core/identity';
import type { CodeStyleError, ConfigurationProperties, MetadataProperties, ProjectRef, SourceInventory, SourceProvider, SourceSelection, TargetDescriptor, TargetSnapshot, SourceRef } from '../core/types';
import { ensureSafeFile, excludedDirectory, filePath, fileUri, ownedPath, sourceForFile, sourceRoots, sameFile, trustedRoots, type TrustedRoots } from './projectSource';

function fallbackExternals(project: ProjectRef, allowed: readonly SourceRef[]): ProjectMetadataTreeDto {
	const sources: MetadataSourceDto[] = [];
	for (const entry of [...project.layout.processors, ...project.layout.reports, ...project.layout.testProcessors]) {
		const file = externalEntry(entry);
		if (!allowed.some((source) => sameFile(source.entry, file))) { continue; }
		sources.push({
			kind: entry.kind, id: file, label: entry.name,
			configurationXmlRelativePath: '', metadataRootRelativePath: '',
			groups: [{ id: 'external', label: '', iconHint: '',
				items: [{ objectType: entry.kind === 'report' ? 'ExternalReport' : 'ExternalDataProcessor',
					name: entry.name, relativePath: path.relative(project.root, file) }] }],
		});
	}
	return { projectRoot: project.root, mainSchemaVersion: '', mainSchemaVersionFlag: '', sources };
}
function treeScope(project: ProjectRef, main: SourceRef, roots: readonly SourceRef[], trusted: TrustedRoots): MetadataTreeScope {
	const relative = (dir: string): string => path.relative(project.root, dir).split(path.sep).join('/') || '.';
	const edtConfiguration = (source: SourceRef): boolean =>
		source.format === 'edt' && (source.kind === 'configuration' || source.kind === 'extension');
	const dataRoot = (source: SourceRef): string => edtConfiguration(source) ? path.dirname(path.dirname(source.entry)) : source.root;
	const directory = (source: SourceRef): string => relative(edtConfiguration(source) ? path.dirname(dataRoot(source)) : source.root);
	const ownedDirs = roots.map(dataRoot).sort((a, b) => b.length - a.length);
	return { roots: ownedDirs,
		dirs: { cf: directory(main), cfeDirs: roots.filter((s) => s !== main && s.kind === 'extension').map(directory),
			epfDirs: roots.filter((s) => s.kind === 'processor').map(directory), erfDirs: roots.filter((s) => s.kind === 'report').map(directory) },
		includes: (root, file) => !project.excludedRoots.some((child) => sameOrUnder(file, child)) &&
			!excludedDirectory(project.root, file, trusted.directories) && ownedDirs.find((dir) => sameOrUnder(file, dir)) === root,
		validate: async () => {
			await Promise.all(roots.map(async (source) => {
				await ownedPath(project, dataRoot(source), source, trusted);
				await ensureSafeFile(project, source.entry, source, trusted);
			}));
		},
	};
}
function itemsOf(source: MetadataSourceDto): MetadataItemDto[] {
	return source.groups.flatMap((group) => [...group.items, ...(group.subgroups ?? []).flatMap((sub) => sub.items)]);
}
function safePath(project: ProjectRef, relative: string): string {
	const file = path.resolve(project.root, relative);
	if (!sourceForFile(project, file)) { throw new Error('Путь metadata вне поддерживаемого источника.'); }
	return file;
}
function sourceByEntry(project: ProjectRef, file: string): SourceRef | undefined {
	return sourceRoots(project).find((source) => sameFile(source.entry, file));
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
	constructor(private readonly extensionContext: vscode.ExtensionContext) {}

	async enumerate(project: ProjectRef, selection: SourceSelection, token: vscode.CancellationToken): Promise<SourceInventory> {
		if (token.isCancellationRequested) {
			return { targets: [], revision: '', complete: false, errors: [{ code: 'cancelled', message: 'Отменено.', projectKey: project.key }] };
		}
		const targets: TargetDescriptor[] = [];
		const errors: CodeStyleError[] = [];
		let complete = true;
		let tree: ProjectMetadataTreeDto;
		let versions: Map<string, string> | undefined;
		const roots = sourceRoots(project);
		const expectedRoots = roots.filter((root) =>
			(root.kind === 'configuration' || root.kind === 'extension') &&
			(!selection.sourceKeys || selection.sourceKeys.includes(root.key))
		);
		const primary = project.layout.configuration && sourceEntry(project.layout.configuration);
		const main = roots.find((root) => primary && sameFile(root.entry, primary)) ??
			roots.find((root) => root.kind === 'configuration') ?? roots.find((root) => root.kind === 'extension');
		let trusted: TrustedRoots;
		try {
			trusted = await trustedRoots(project);
			if (!main) { tree = fallbackExternals(project, roots); }
			else {
				versions = new Map();
				const scope = treeScope(project, main, roots, trusted);
				tree = await loadProjectMetadataTree(this.extensionContext, project.root, token, versions, scope);
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (token.isCancellationRequested) {
				return { targets: [], revision: '', complete: false, errors: [{ code: 'cancelled', message, projectKey: project.key }] };
			}
			if (!project.layout.configuration && message.startsWith('Нет ни выгрузки конфигуратора')) {
				versions = undefined;
				tree = fallbackExternals(project, roots);
				if (main) {
					// md-sparrow did not enumerate extension metadata: report partial inventory.
					complete = false;
					errors.push({ code: 'metadataTreeIncomplete', projectKey: project.key, message });
				}
			} else {
				const code = error instanceof MetadataTreeChangedError ? 'sourceInventoryChanged' : 'metadataTreeFailed';
				return { targets: [], revision: '', complete: false, errors: [{ code, message, projectKey: project.key }] };
			}
		}
		if (token.isCancellationRequested) {
			return { targets: [], revision: '', complete: false, errors: [{ code: 'cancelled', message: 'Отменено.', projectKey: project.key }] };
		}
		const treeRoots = new Set<string>();
		const unsupportedSourceKeys: string[] = [];
		const push = async (descriptor: TargetDescriptor): Promise<void> => {
			if (selection.sourceKeys && !selection.sourceKeys.includes(descriptor.sourceKey)) { return; }
			const byFile = selection.files?.some((uri) => filePath(uri) !== undefined &&
				sameFile(filePath(uri)!, filePath(descriptor.uri) ?? '')) ?? false;
			const byKey = selection.targetKeys?.includes(descriptor.targetKey) ?? false;
			if ((selection.files || selection.targetKeys) && !byFile && !byKey) { return; }
			try {
				const file = filePath(descriptor.uri);
				const source = file && sourceForFile(project, file);
				if (!file || !source || descriptor.sourceKey !== source.key) {
					throw new Error('metadata-цель больше не принадлежит своему источнику.');
				}
				await ensureSafeFile(project, file, source, trusted);
				const configurationFile = descriptor.metadata!.configurationFile;
				if (!sameFile(configurationFile, source.entry)) { throw new Error('Конфигурация не принадлежит выбранному источнику.'); }
				if (!sameFile(configurationFile, file)) { await ensureSafeFile(project, configurationFile, source, trusted); }
				const targetVersion = versions ? versions.get(keyOfPath(file)) : await persistedVersion(descriptor.uri);
				const configurationVersion = sameFile(configurationFile, file) ? targetVersion :
					versions ? versions.get(keyOfPath(configurationFile)) : await persistedVersion(fileUri(configurationFile));
				if (!targetVersion || !configurationVersion) { throw new Error('Файл отсутствовал при построении дерева метаданных.'); }
				targets.push({ ...descriptor, metadata: { ...descriptor.metadata!, targetVersion, configurationVersion } });
			} catch (error) {
				complete = false;
				errors.push({ code: 'metadataTargetFailed', message: String(error), targetKey: descriptor.targetKey, projectKey: project.key });
			}
		};
		for (const treeSource of tree.sources) {
			if (token.isCancellationRequested) { complete = false; break; }
			const sourceFile = treeSource.configurationXmlRelativePath
				? path.resolve(project.root, treeSource.configurationXmlRelativePath) : undefined;
			const declaredSource = sourceFile ? sourceByEntry(project, sourceFile) : undefined;
			if (selection.sourceKeys) {
				const relevant = declaredSource
					? selection.sourceKeys.includes(declaredSource.key)
					: itemsOf(treeSource).some((item) => {
						const source = sourceForFile(project, path.resolve(project.root, item.relativePath));
						return source !== undefined && selection.sourceKeys!.includes(source.key);
					});
				if (!relevant) { continue; }
			}
			if (treeSource.schemaSupported === false) {
				complete = false;
				errors.push({ code: 'metadataSchemaUnsupported', message: `Не поддерживается схема: ${treeSource.label}`,
					projectKey: project.key, sourceKey: declaredSource?.key });
				// Unsupported is distinct from an absent source; do not synthesize a readable root.
				if (declaredSource) {
					treeRoots.add(declaredSource.key);
					unsupportedSourceKeys.push(declaredSource.key);
				}
				continue;
			}
			let configFile: string | undefined;
			let rootSource: SourceRef | undefined;
			const metadataRoot = treeSource.metadataRootRelativePath
				? path.resolve(project.root, treeSource.metadataRootRelativePath) : undefined;
			if (metadataRoot && !sameOrUnder(metadataRoot, project.root)) {
				complete = false;
				errors.push({ code: 'metadataRootOutsideProject', projectKey: project.key,
					message: 'metadataRootRelativePath выходит за проект: ' + treeSource.label });
				continue;
			}
			try {
				if (treeSource.configurationXmlRelativePath) {
					configFile = safePath(project, treeSource.configurationXmlRelativePath);
					rootSource = sourceByEntry(project, configFile);
					if (!rootSource) { throw new Error('Корень дерева отсутствует в раскладке проекта.'); }
					if (metadataRoot && rootSource && !sameOrUnder(metadataRoot, rootSource.root)) {
						throw new Error('metadataRootRelativePath вне корня объявленного источника.');
					}
				}
				if (configFile && rootSource && (rootSource.kind === 'configuration' || rootSource.kind === 'extension')) {
					treeRoots.add(rootSource.key);
					await push({
						projectKey: project.key, sourceKey: rootSource.key,
						targetKey: targetKeyOf(rootSource, this.kind, configFile),
						sourceKind: this.kind, uri: fileUri(configFile), sourceRoot: rootSource.root,
						format: rootSource.format, objectType: rootSource.kind === 'extension' ? 'ConfigurationExtension' : 'Configuration',
						name: treeSource.label, isSourceRoot: true,
						metadata: { configurationFile: configFile, objectFile: configFile,
							schemaVersion: schemaFlag(treeSource.schemaVersion),
							schemaSupported: treeSource.schemaSupported },
					});
				}
			} catch (error) {
				complete = false;
				errors.push({ code: 'metadataSourceFailed', message: String(error), projectKey: project.key });
				continue;
			}
			for (const item of itemsOf(treeSource)) {
				try {
					const file = safePath(project, item.relativePath);
					const source = sourceForFile(project, file);
					if (!source || (rootSource && source.key !== rootSource.key) ||
						(metadataRoot && !sameOrUnder(file, metadataRoot))) {
						throw new Error('Metadata-объект находится вне metadataRootRelativePath или принадлежит другому источнику.');
					}
					await push({
						projectKey: project.key, sourceKey: source.key,
						targetKey: targetKeyOf(source, this.kind, file), sourceKind: this.kind,
						uri: fileUri(file), sourceRoot: source.root, format: source.format,
						objectType: item.objectType, name: item.name, objectBelonging: item.objectBelonging,
						metadata: { configurationFile: configFile ?? source.entry, objectFile: file,
							schemaVersion: schemaFlag(treeSource.schemaVersion),
							schemaSupported: treeSource.schemaSupported },
					});
				} catch (error) {
					complete = false;
					errors.push({ code: 'metadataTargetFailed', message: String(error), projectKey: project.key });
				}
			}
		}
		// Never silently omit a recognized configuration/extension from the inventory.
		for (const root of expectedRoots) {
			const targetKey = targetKeyOf(root, this.kind, root.entry);
			if (treeRoots.has(root.key)) { continue; }
			complete = false;
			errors.push({ code: 'metadataRootNotEnumerated', projectKey: project.key,
				message: 'Дерево не содержит источник: ' + root.entry });
			await push({
				projectKey: project.key, sourceKey: root.key, targetKey, sourceKind: this.kind,
				uri: fileUri(root.entry), sourceRoot: root.root, format: root.format,
				objectType: root.kind === 'extension' ? 'ConfigurationExtension' : 'Configuration',
				isSourceRoot: true, name: path.basename(root.root),
				metadata: { configurationFile: root.entry, objectFile: root.entry },
			});
		}
		const byKey = new Map(targets.map((target) => [target.targetKey, target]));
		const sorted = [...byKey.values()].sort(targetCompare);
		return { targets: sorted, complete, errors, unsupportedSourceKeys, revision: stableHash(...sorted.map((target) => target.targetKey)) };
	}

	async read(project: ProjectRef, target: TargetDescriptor, token: vscode.CancellationToken): Promise<TargetSnapshot> {
		if (!target.metadata || target.metadata.schemaSupported === false) {
			throw new SourceDataError('unsupportedSource', 'metadata-цель не поддерживается.');
		}
		const file = filePath(target.uri);
		const source = file && sourceForFile(project, file);
		if (!file || !source || source.key !== target.sourceKey || target.projectKey !== project.key ||
			!sameFile(target.metadata.objectFile, file) || !sameFile(target.metadata.configurationFile, source.entry)) {
			throw new Error('metadata-цель больше не принадлежит источнику.');
		}
		const trusted = await trustedRoots(project);
		await ensureSafeFile(project, file, source, trusted);
		if (!sameFile(file, source.entry)) { await ensureSafeFile(project, source.entry, source, trusted); }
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
