import * as path from 'node:path';
import type * as vscode from 'vscode';
import { objectFile, roleRightsFileOf } from '../../../shared/objectPaths';
import { isAdopted } from '../../metadata/isAdopted';
import { ensureMdSparrowRuntime, type MdSparrowRuntime } from '../../metadata/mdSparrowBootstrap';
import { cachedByFiles, runtimeSalt } from '../../metadata/mdSparrowCache';
import { runMdSparrowParamsRead, type MdSparrowParams } from '../../metadata/mdSparrowParams';
import { mdSparrowSchemaFlagFromConfigurationXml } from '../../metadata/mdSparrowSchemaVersion';
import type { RoleRightsObject, RoleRightsSnapshot } from '../core/roleRights';
import { persistedVersion, readPersisted, SourceDataError, verifyDescriptorVersion } from '../core/sourceVersion';
import { compareText } from '../core/stableIdentity';
import type { ProjectRef, SourceRef, TargetDescriptor } from '../core/types';
import { baseConfiguration } from './bslMetadataSource';
import type { MetadataSourceProvider } from './metadataSource';
import { fileUri, prepareProjectSources, sameFile } from './projectSource';
import { roleRightsCatalog, roleRightsData } from './roleRightsDto';

type Token = vscode.CancellationToken;
type Catalog = ReturnType<typeof roleRightsCatalog>;
type Composition = {
	objects: RoleRightsObject[];
	complete: boolean;
	defaultRoles: Set<string>;
	adopted: string[];
	baseRoles: Set<string>;
	dependencies: Map<string, string>;
};
type Entry<T> = { stamp: string; value: Promise<T> };

function checkCancellation(token: Token): void {
	if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
}

function stale(): never {
	throw new SourceDataError('staleSource', 'Состав метаданных или права роли изменились во время чтения.');
}

async function readJson(runtime: MdSparrowRuntime, params: MdSparrowParams, cwd: string, token: Token): Promise<unknown> {
	checkCancellation(token);
	const result = await runMdSparrowParamsRead(runtime, params, { cwd, token });
	checkCancellation(token);
	if (result.exitCode !== 0) { throw new Error(result.stderr.trim() || result.stdout.trim() || 'Ошибка чтения ' + params.op); }
	return JSON.parse(result.stdout) as unknown;
}

/** Share in-flight reads without propagating the first caller's cancellation to other targets. */
async function shared<T>(cache: Map<string, Entry<T>>, key: string, stamp: string, token: Token,
	read: () => Promise<T>, reusable: (value: T) => boolean): Promise<T> {
	checkCancellation(token);
	const previous = cache.get(key);
	const entry = previous?.stamp === stamp ? previous : {
		stamp, value: read().catch(error => { checkCancellation(token); throw error; }),
	};
	cache.set(key, entry);
	try {
		const value = await entry.value;
		if (!reusable(value) && cache.get(key) === entry) { cache.delete(key); }
		checkCancellation(token);
		return value;
	} catch (error) {
		if (cache.get(key) === entry) { cache.delete(key); }
		checkCancellation(token);
		if (entry === previous && error instanceof SourceDataError && error.code === 'cancelled') {
			return shared(cache, key, stamp, token, read, reusable);
		}
		throw error;
	}
}

export class RoleRightsSource {
	private readonly compositions = new WeakMap<ProjectRef, Map<string, Entry<Composition>>>();
	private readonly catalog = new Map<string, Entry<Catalog>>();
	private readonly pending = new Map<string, Entry<ReturnType<typeof roleRightsData>>>();

	constructor(private readonly context: vscode.ExtensionContext, private readonly metadata: MetadataSourceProvider,
		private readonly inventoryRevision: (key: string) => number = () => 0) {}

	async read(project: ProjectRef, target: TargetDescriptor, fileVersion: (uri: string) => Promise<string>,
		token: Token): Promise<RoleRightsSnapshot> {
		const check = () => checkCancellation(token);
		check();
		const { metadata, name } = target;
		const paths = prepareProjectSources(project);
		const source = metadata && paths.sourceForFile(metadata.objectFile);
		if (!metadata || !name || !source || source.key !== target.sourceKey || target.objectType !== 'Role' ||
			!sameFile(source.entry, metadata.configurationFile) || !/^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(name) ||
			!sameFile(path.join(source.root, objectFile(source.format, 'Роль', name)!), metadata.objectFile)) {
			throw new SourceDataError('unsupportedSource', 'Описание роли не принадлежит выбранному источнику.');
		}
		const revision = this.inventoryRevision(project.key);
		const rightsFile = roleRightsFileOf(metadata.objectFile);
		const rightsUri = fileUri(rightsFile);
		const rightsVersion = await fileVersion(rightsUri);
		check();
		const base = source.kind === 'extension' ? baseConfiguration(project, source, paths) : undefined;
		const roots = base ? [source, base] : [source];
		const versions = await Promise.all(roots.map(root => fileVersion(fileUri(root.entry))));
		check();
		const targetVersion = await verifyDescriptorVersion(target);
		check();
		const runtime = await ensureMdSparrowRuntime(this.context, project.root);
		check();
		const stamp = JSON.stringify([runtime.jarPath, await runtimeSalt(runtime)]);
		const catalog = await shared(this.catalog, 'labels', stamp, token,
			async () => roleRightsCatalog(await readJson(runtime, { op: 'cf-enum-labels' }, project.root, token)), value => value.valid);
		let cache = this.compositions.get(project);
		if (!cache) { this.compositions.set(project, cache = new Map()); }
		const composition = await shared(cache, source.key, JSON.stringify([revision, versions, stamp]), token,
			() => this.compose(project, roots, revision, versions, catalog, token), value => value.complete && catalog.valid);
		const { objects, complete, dependencies, defaultRoles, adopted, baseRoles } = composition;
		const own = /^(own|native)$/i.test(target.objectBelonging ?? '') ||
			!target.objectBelonging && base && complete && !baseRoles.has(name.toLowerCase());
		const nativeDefaultRole = !!own && defaultRoles.has(name.toLowerCase());
		if (nativeDefaultRole) {
			for (const [uri, version] of dependencies) {
				check();
				if (await fileVersion(uri) !== version) { stale(); }
			}
		}
		check();
		const schemaVersion = metadata.schemaVersion ?? await mdSparrowSchemaFlagFromConfigurationXml(source.entry);
		const key = 'code-style-role-rights|' + target.targetKey;
		const salt = [stamp, schemaVersion, rightsVersion, targetVersion];
		const verify = async () => {
			check();
			await verifyDescriptorVersion(target);
			if (await persistedVersion(rightsUri, false, true) !== rightsVersion ||
				revision !== this.inventoryRevision(project.key)) { stale(); }
			check();
		};
		await verify();
		const data = await shared(this.pending, key, JSON.stringify(salt), token, () =>
			cachedByFiles(key, [metadata.objectFile, rightsFile], salt, async () => {
				const dto = await readJson(runtime, { op: 'cf-role-rights-get', objectXml: metadata.objectFile, schemaVersion },
					project.root, token);
				const { text } = await readPersisted(rightsUri, rightsVersion);
				check();
				const result = roleRightsData(dto, text, check);
				await verify();
				return result;
			}, () => true), () => false);
		await verify();
		return {
			status: 'ready', roleName: name, rightsUri, ...data, objects, rightsByKind: catalog.rightsByKind, complete,
			incomplete: complete ? undefined : { key: 'role-rights-inventory', reason: 'Неполный состав метаданных.' },
			extension: source.kind === 'extension' ? {
				adopted: nativeDefaultRole ? adopted : [], nativeDefaultRole,
			} : undefined,
		};
	}

	private async compose(project: ProjectRef, roots: SourceRef[], revision: number, versions: string[],
		catalog: Catalog, token: Token): Promise<Composition> {
		const [source, base] = roots;
		const sourceKeys = roots.map(root => root.key);
		let inventory = await this.metadata.fullInventoryCovering(project, sourceKeys, revision);
		checkCancellation(token);
		if (!inventory || !roots.every((root, i) => inventory?.targets.some(item => item.isSourceRoot &&
			item.sourceKey === root.key && item.metadata?.configurationVersion === versions[i]))) {
			inventory = await this.metadata.enumerate(project, { sourceKeys }, token);
		}
		checkCancellation(token);
		if (inventory.errors.some(error => error.code === 'sourceInventoryChanged')) { stale(); }
		const extension = source.kind === 'extension';
		const objects = new Map<string, RoleRightsObject>();
		const defaultRoles = new Set<string>(), baseRoles = new Set<string>();
		const dependencies = new Map<string, string>();
		const adopted: string[] = [];
		let complete = inventory.complete;
		for (const item of inventory.targets) {
			checkCancellation(token);
			const { name, objectType: kind, metadata } = item;
			if (item.sourceKey === base?.key) {
				if (metadata && metadata.configurationVersion !== versions[1]) { stale(); }
				if (kind === 'Role' && name) { baseRoles.add(name.toLowerCase()); }
				continue;
			}
			if (item.sourceKey !== source.key) { continue; }
			if (metadata && metadata.configurationVersion !== versions[0]) { stale(); }
			if (item.isSourceRoot && extension) {
				const { dto } = await this.metadata.read(project, item, token);
				checkCancellation(token);
				if (Array.isArray(dto?.defaultRoles)) {
					for (const role of dto.defaultRoles) {
						if (typeof role === 'string') { defaultRoles.add(role.replace(/^Role\./i, '').toLowerCase()); }
					}
				}
				continue;
			}
			if (!kind || !name) { complete = false; continue; }
			const fullName = kind + '.' + name;
			const displayName = (catalog.labels[kind] || kind) + '.' + name;
			objects.set(fullName.toLowerCase(), { name, kind, displayName, fullName, objectUri: item.uri });
			if (extension && metadata?.targetVersion && catalog.rightsByKind[kind]?.length) {
				dependencies.set(item.uri, metadata.targetVersion);
				if (isAdopted(item.objectBelonging)) { adopted.push(fullName); }
			}
		}
		if (revision !== this.inventoryRevision(project.key)) { stale(); }
		return { objects: [...objects.values()].sort((a, b) => compareText(a.fullName, b.fullName)),
			complete, dependencies, defaultRoles, adopted, baseRoles };
	}
}
