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
import { metadataSource, stale, type Item } from './metadataInventory';
import { roleRightsCatalog, roleRightsData } from './roleRightsDto';
import { checkCancellation, shared, type Entry } from './sharedMetadataRead';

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
async function readJson(runtime: MdSparrowRuntime, params: MdSparrowParams, cwd: string, token: Token): Promise<unknown> {
	checkCancellation(token);
	const result = await runMdSparrowParamsRead(runtime, params, { cwd, token });
	checkCancellation(token);
	if (result.exitCode !== 0) { throw new Error(result.stderr.trim() || result.stdout.trim() || 'Ошибка чтения ' + params.op); }
	return JSON.parse(result.stdout) as unknown;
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
		const source = metadataSource(project, target, paths);
		if (!metadata || !name || !source || target.objectType !== 'Role' ||
			!/^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(name) ||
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
			async token => roleRightsCatalog(await readJson(runtime, { op: 'cf-enum-labels' }, project.root, token)), value => value.valid);
		let cache = this.compositions.get(project);
		if (!cache) { this.compositions.set(project, cache = new Map()); }
		const composition = await shared(cache, source.key, JSON.stringify([revision, versions, stamp]), token,
			token => this.compose(project, roots, revision, versions, catalog, token), value => value.complete && catalog.valid);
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
		const verify = async (token: Token) => {
			checkCancellation(token);
			await verifyDescriptorVersion(target);
			if (await persistedVersion(rightsUri, false, true) !== rightsVersion ||
				revision !== this.inventoryRevision(project.key)) { stale(); }
			checkCancellation(token);
		};
		await verify(token);
		const data = await shared(this.pending, key, JSON.stringify(salt), token, token =>
			cachedByFiles(key, [metadata.objectFile, rightsFile], salt, async () => {
				const dto = await readJson(runtime, { op: 'cf-role-rights-get', objectXml: metadata.objectFile, schemaVersion },
					project.root, token);
				const { text } = await readPersisted(rightsUri, rightsVersion);
				checkCancellation(token);
				const result = roleRightsData(dto, text, () => checkCancellation(token));
				await verify(token);
				return result;
			}, () => true), () => false);
		await verify(token);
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
		const local = await this.metadata.inventory.get(project, source, versions[0], revision, token);
		const inherited = base && await this.metadata.inventory.get(project, base, versions[1], revision, token);
		const extension = source.kind === 'extension';
		const objects = new Map<string, RoleRightsObject>();
		const defaultRoles = new Set<string>(), baseRoles = new Set<string>();
		const dependencies = new Map<string, string>();
		const adopted: string[] = [];
		const complete = local.complete && (!base || !!inherited?.complete);
		for (const { object } of inherited?.byKey.values() ?? []) {
			checkCancellation(token);
			if (object.kind === 'Role') { baseRoles.add(object.name.toLowerCase()); }
		}
		if (extension && local.root) {
			const { dto } = await this.metadata.read(project, local.root.target, token);
			checkCancellation(token);
			if (Array.isArray(dto?.defaultRoles)) {
				for (const role of dto.defaultRoles) {
					if (typeof role === 'string') { defaultRoles.add(role.replace(/^Role\./i, '').toLowerCase()); }
				}
			}
		}
		const addObject = ({ target, object }: Item) => {
			checkCancellation(token);
			const { kind, name, fullName, uri } = object;
			const displayName = (catalog.labels[kind] || kind) + '.' + name;
			objects.set(fullName.toLowerCase(), { name, kind, displayName, fullName, objectUri: uri });
			if (extension && target.metadata?.targetVersion && catalog.rightsByKind[kind]?.length) {
				dependencies.set(uri, target.metadata.targetVersion);
				if (isAdopted(target.objectBelonging)) { adopted.push(fullName); }
			}
		};
		if (!extension && local.root) { addObject(local.root); }
		for (const item of local.byKey.values()) { addObject(item); }
		if (revision !== this.inventoryRevision(project.key)) { stale(); }
		return { objects: [...objects.values()].sort((a, b) => compareText(a.fullName, b.fullName)),
			complete, dependencies, defaultRoles, adopted, baseRoles };
	}
}
