import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type * as vscode from 'vscode';
import { XMLParser } from 'fast-xml-parser';
import { fileStatVersion } from '../../../shared/fileVersion';
import { moduleFile, objectFile, typeDirectory } from '../../../shared/objectPaths';
import { externalEntry } from '../../../shared/projectLayout';
import { edtBaseProjectOf } from '../../edt/edtSourceBridge';
import { edtProjectName } from '../../edt/edtRunner';
import { hasAdoptedProperties } from '../../metadata/isAdopted';
import { targetKeyOf } from '../core/identity';
import { readPersisted, SourceDataError, sourceError } from '../core/sourceVersion';
import type { BslMetadataAttribute, BslMetadataName, BslMetadataObject, ProjectRef, SourceRef, TargetDescriptor } from '../core/types';
import { bslStandardAttributes } from './bslStandardAttributes';
import type { MetadataSourceProvider } from './metadataSource';
import { filePath, fileUri, prepareProjectSources, sameFile, type PreparedProjectSources, type TrustedRoots } from './projectSource';

const kinds = new Map([
	['Catalog', 'Справочник'], ['Document', 'Документ'], ['ExchangePlan', 'ПланОбмена'],
	['ChartOfAccounts', 'ПланСчетов'], ['ChartOfCharacteristicTypes', 'ПланВидовХарактеристик'],
	['ChartOfCalculationTypes', 'ПланВидовРасчета'], ['BusinessProcess', 'БизнесПроцесс'], ['Task', 'Задача'],
	['DataProcessor', 'Обработка'], ['Report', 'Отчет'], ['CommonAttribute', 'ОбщийРеквизит'],
]);
const identifier = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;
const xml = new XMLParser({ ignoreAttributes: true, parseTagValue: false, processEntities: false, removeNSPrefix: true });
type FileVersion = (uri: string) => Promise<string>;
type RecordDto = Readonly<Record<string, unknown>>;
type ObjectRead = {
	readonly targetVersion: string;
	readonly configurationVersion: string;
	readonly dto: Promise<RecordDto | undefined>;
};
const objectCacheLimit = 128;

function record(value: unknown): RecordDto {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordDto : {};
}
function list(value: unknown): readonly unknown[] { return Array.isArray(value) ? value : []; }
function names(value: unknown): string[] {
	return (Array.isArray(value) ? value : [value]).filter((entry): entry is string =>
		typeof entry === 'string' && identifier.test(entry));
}
function metadataTypes(value: unknown): string[] {
	const dto = record(value);
	if (list(dto.typeIds).length) { return []; }
	return [...list(dto.types), ...list(dto.typeSets)].filter((type): type is string => typeof type === 'string' && type.length > 0);
}
function attributes(value: unknown): BslMetadataAttribute[] {
	return list(value).map(record).flatMap(field =>
		typeof field.name === 'string' && !hasAdoptedProperties(field, field.scalars)
			? [{ name: field.name, types: metadataTypes(field.type) }] : []);
}
function namedValues<T extends { readonly name: string }>(items: readonly T[]): T[] {
	return [...new Map(items.map(item => [item.name.toLowerCase(), item])).values()];
}
function objectModule(root: SourceRef, file: string): BslMetadataName | undefined {
	const [, name] = path.relative(root.root, file).split(path.sep);
	if (!name || !identifier.test(name)) { return undefined; }
	for (const [kind, type] of kinds) {
		const relative = moduleFile(root.format, type, name, 'object');
		if (relative && sameFile(path.join(root.root, relative), file)) {
			return { kind, name };
		}
	}
	return undefined;
}
function absent(error: unknown): boolean {
	return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');
}
export function baseConfiguration(project: ProjectRef, source: SourceRef, paths: PreparedProjectSources): SourceRef | undefined {
	const candidates = paths.roots.filter(root => root.kind === 'configuration' && root.format === source.format);
	if (source.format !== 'edt') { return candidates.length === 1 ? candidates[0] : undefined; }
	if (!candidates.length) { return undefined; }
	const external = [...project.layout.processors, ...project.layout.reports, ...project.layout.testProcessors]
		.find(entry => sameFile(externalEntry(entry), source.entry));
	const directory = source.kind === 'extension' ? path.dirname(source.root) : external?.dir;
	if (!directory) { return undefined; }
	const base = edtBaseProjectOf(directory, {
		configurations: candidates.map(root => path.dirname(root.root)), projectName: edtProjectName, strict: true,
	});
	return base ? candidates.find(root => sameFile(path.dirname(root.root), base)) : undefined;
}

/** Metadata facts for a single known object, with the source revisions used by the rule. */
export class BslMetadataSource {
	private readonly configurations = new WeakMap<ProjectRef, Map<string, {
		readonly version: string; readonly children: Promise<RecordDto>;
	}>>();
	private readonly edtDirectories = new WeakMap<ProjectRef, Map<string, {
		readonly version: string; readonly names: Promise<string[]>;
	}>>();
	private readonly baseConfigurations = new WeakMap<ProjectRef, Map<string, SourceRef | undefined>>();
	private readonly objects = new WeakMap<ProjectRef, Map<string, ObjectRead>>();

	constructor(private readonly metadata: MetadataSourceProvider) {}

	async read(project: ProjectRef, target: TargetDescriptor, requested: BslMetadataName | undefined,
		fileVersion: FileVersion, token: vscode.CancellationToken): Promise<BslMetadataObject | undefined> {
		const file = filePath(target.uri);
		const paths = prepareProjectSources(project);
		const source = file && paths.sourceForFile(file);
		if (!file || !source || source.key !== target.sourceKey) { return undefined; }
		const object = requested ?? objectModule(source, file);
		const type = object && [...kinds.keys()].find(kind => kind.toLowerCase() === object.kind.toLowerCase());
		if (!object || !type || type === 'CommonAttribute' || !identifier.test(object.name)) { return undefined; }
		const bases = this.baseConfigurations.get(project) ?? new Map<string, SourceRef | undefined>();
		this.baseConfigurations.set(project, bases);
		if (source.kind !== 'configuration' && !bases.has(source.key)) {
			bases.set(source.key, baseConfiguration(project, source, paths));
		}
		const base = bases.get(source.key);
		const roots = source.kind === 'configuration' ? [source] :
			[source.kind === 'extension' ? source : undefined, base].filter((root): root is SourceRef => !!root);
		let trusted: Promise<TrustedRoots> | undefined;
		const cache = this.objects.get(project) ?? new Map<string, ObjectRead>();
		this.objects.set(project, cache);
		const readProperties = async (root: SourceRef, kind: string, name: string, configurationVersion: string)
			: Promise<RecordDto | undefined> => {
			const relative = objectFile(root.format, kinds.get(kind)!, name);
			if (relative === undefined) { return undefined; }
			const file = path.join(root.root, relative);
			const uri = fileUri(file);
			let targetVersion: string;
			try { targetVersion = await fileVersion(uri); }
			catch (error) { if (absent(error)) { return undefined; } throw error; }
			const key = targetKeyOf(root, 'metadata', file);
			const read = async (): Promise<RecordDto | undefined> => {
				const { dto } = await this.metadata.read(project, {
					projectKey: project.key, sourceKey: root.key, sourceRoot: root.root, format: root.format, sourceKind: 'metadata',
					uri, targetKey: key, objectType: kind, name,
					metadata: { objectFile: file, configurationFile: root.entry, configurationVersion, targetVersion },
				}, token);
				if (!dto || typeof dto.internalName !== 'string' || dto.internalName.toLowerCase() !== name.toLowerCase() ||
					typeof dto.kind !== 'string' || dto.kind.toLowerCase() !== kind.toLowerCase()) { return undefined; }
				const group = dto.kind.charAt(0).toLowerCase() + dto.kind.slice(1);
				return {
					internalName: dto.internalName, adopted: hasAdoptedProperties(dto, dto[group], dto.scalars),
					properties: dto[group], attributes: dto.attributes, tabularSections: dto.tabularSections,
					accountingFlags: dto.accountingFlags, addressingAttributes: dto.addressingAttributes,
					contentMembers: dto.contentMembers,
				};
			};
			const previous = cache.get(key);
			const shared = previous?.targetVersion === targetVersion && previous.configurationVersion === configurationVersion;
			const entry = shared ? previous : { targetVersion, configurationVersion, dto: read() };
			cache.delete(key);
			cache.set(key, entry);
			if (cache.size > objectCacheLimit) { cache.delete(cache.keys().next().value!); }
			let dto: RecordDto | undefined;
			try { dto = await entry.dto; }
			catch (error) {
				if (cache.get(key) === entry) { cache.delete(key); }
				// A cancelled target must not poison the same metadata read in another target.
				if (shared && !token.isCancellationRequested && sourceError(error).code === 'cancelled') {
					return readProperties(root, kind, name, configurationVersion);
				}
				throw error;
			}
			if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
			return dto;
		};
		const owners: RecordDto[] = [];
		const commonGroups: { root: SourceRef; version: string; names: string[] }[] = [];
		for (const root of roots) {
			if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
			const version = await fileVersion(fileUri(root.entry));
			const getNames = (kind: string) => this.names(project, paths, root, version, kind,
				root.format === 'edt' ? trusted ??= paths.trustedRoots() : undefined);
			const candidates = owners.length && !owners[0].adopted
				? [] : await getNames(type);
			const name = candidates.find(name => name.toLowerCase() === object.name.toLowerCase());
			if (name) {
				const dto = await readProperties(root, type, name, version);
				if (!dto) { return undefined; }
				owners.push(dto);
			}
			commonGroups.push({ root, version, names: await getNames('CommonAttribute') });
		}
		const owner = owners.at(-1);
		if (!owner || typeof owner.internalName !== 'string' || owner.adopted) { return undefined; }
		const name = owner.internalName;
		const standard = bslStandardAttributes(type, name, record(owner.properties));
		owners.reverse();
		const fields = owners.flatMap(dto =>
			[...attributes(dto.attributes), ...attributes(dto.addressingAttributes), ...attributes(dto.accountingFlags)]);
		const sections = new Map<string, BslMetadataObject['tabularSections'][number]>();
		for (const dto of owners) {
			for (const section of list(dto.tabularSections).map(record)) {
				if (typeof section.name !== 'string') { continue; }
				const key = section.name.toLowerCase();
				const inherited = sections.get(key)?.attributes ?? [];
				sections.set(key, { name: section.name, attributes: namedValues([...inherited, ...attributes(section.attributes)]) });
			}
		}
		const common: BslMetadataAttribute[] = [];
		const ownerName = `${type}.${name}`.toLowerCase();
		const seen = new Set<string>();
		for (const group of commonGroups) {
			for (const commonName of group.names) {
				const key = commonName.toLowerCase();
				if (seen.has(key)) { continue; }
				seen.add(key);
				if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
				const dto = await readProperties(group.root, 'CommonAttribute', commonName, group.version);
				if (!dto) { continue; }
				const props = record(dto.properties);
				const mode = list(dto.contentMembers).map(record).find(member =>
					typeof member.ref === 'string' && member.ref.toLowerCase() === ownerName)?.mode;
				if (mode === 'USE' || (mode === undefined || mode === 'AUTO') && props.autoUse === 'USE') {
					common.push({ name: commonName, types: metadataTypes(props.type) });
				}
			}
		}
		return { kind: type, name, attributes: namedValues([...standard, ...common, ...fields]), tabularSections: [...sections.values()] };
	}

	private async names(project: ProjectRef, paths: PreparedProjectSources, root: SourceRef,
		version: string, kind: string, trusted: Promise<TrustedRoots> | undefined): Promise<string[]> {
		if (trusted) {
			const dir = path.join(root.root, typeDirectory(kinds.get(kind)!)!);
			try {
				const safe = await paths.ownedPath(dir, root, await trusted);
				const version = fileStatVersion(await fs.stat(safe, { bigint: true }));
				const directories = this.edtDirectories.get(project) ?? new Map();
				this.edtDirectories.set(project, directories);
				let entry = directories.get(safe);
				if (!entry || entry.version !== version) {
					entry = { version, names: fs.readdir(safe, { withFileTypes: true }).then(entries => entries
						.filter(item => item.isDirectory() && identifier.test(item.name)).map(item => item.name)) };
					directories.set(safe, entry);
				}
				try { return await entry.names; }
				catch (error) {
					if (directories.get(safe) === entry) { directories.delete(safe); }
					throw error;
				}
			} catch (error) { if (absent(error)) { return []; } throw error; }
		}
		let roots = this.configurations.get(project);
		if (!roots) { this.configurations.set(project, roots = new Map()); }
		let entry = roots.get(root.key);
		if (!entry || entry.version !== version) {
			const children = readPersisted(fileUri(root.entry), version).then(({ text }) =>
				record(xml.parse(text).MetaDataObject?.Configuration?.ChildObjects));
			entry = { version, children };
			roots.set(root.key, entry);
		}
		return names((await entry.children)[kind]);
	}
}
