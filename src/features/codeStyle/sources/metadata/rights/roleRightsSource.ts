import type { FileVersion } from '../../../contracts/inputs';
import * as path from 'node:path';
import type * as vscode from 'vscode';
import { objectFile, roleRightsFileOf } from '../../../../../shared/objectPaths';
import { isAdopted } from '../../../../metadata/isAdopted';
import { ensureMdSparrowRuntime, type MdSparrowRuntime } from '../../../../metadata/mdSparrowBootstrap';
import { cachedByFiles, runtimeSalt } from '../../../../metadata/mdSparrowCache';
import { runMdSparrowParamsRead, type MdSparrowParams } from '../../../../metadata/mdSparrowParams';
import { mdSparrowSchemaFlagFromConfigurationXml } from '../../../../metadata/mdSparrowSchemaVersion';
import type { RoleRightsObject, RoleRightsSnapshot } from '../../../core/metadata/roleRights';
import { createWeakCache } from '../../../cache/cache';
import { createHostCache, createPendingHostCache } from '../../../cache/hostCache';
import { batchFileVersion, persistedVersion, SourceDataError, verifyDescriptorVersion } from '../../../core/sourceVersion';
import { compareText } from '../../../core/stableIdentity';
import type { ProjectRef, SourceRef, TargetDescriptor } from '../../../contracts/targets';
import type { MetadataSourceProvider } from '../metadataSource';
import { fileUri, prepareProjectSources, sameFile } from '../../project/projectSource';
import { lookup } from '../composition/metadataComposition';
import { completeForKind, metadataSource, observeLookup, stale, type Item } from '../metadataInventory';
import { baseConfiguration } from '../../project/sourceOwnership';
import { roleRightsCatalog, roleRightsData } from './roleRightsDto';
import { checkCancellation } from '../../../core/sourceError';

type Token = vscode.CancellationToken;
type Catalog = ReturnType<typeof roleRightsCatalog>;
type Composition = {
	objects: RoleRightsObject[];
	complete: boolean;
	missingDefinitions: boolean;
	defaultRoles: Set<string>;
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
	private readonly compositions = createWeakCache((_: ProjectRef) =>
		createWeakCache((_: Catalog) => createHostCache<string, Composition>()));
	private readonly catalog = createHostCache<string, Catalog>();
	private readonly pending = createPendingHostCache<string, ReturnType<typeof roleRightsData>>();

	constructor(private readonly context: vscode.ExtensionContext, private readonly metadata: MetadataSourceProvider,
		private readonly inventoryRevision: (key: string) => number = () => 0) {}

	async read(project: ProjectRef, target: TargetDescriptor, fileVersion: FileVersion,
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
		const read = batchFileVersion(fileVersion);
		const rightsVersion = await read(rightsUri);
		check();
		const configurationVersion = await read(fileUri(source.entry), { reason: 'all' });
		check();
		const targetVersion = await verifyDescriptorVersion(target);
		check();
		const runtime = await ensureMdSparrowRuntime(this.context, project.root);
		check();
		const runtimeVersion = await runtimeSalt(runtime);
		this.metadata.inventory.observeRuntime(runtime.jarPath, runtimeVersion);
		const stamp = JSON.stringify([runtime.jarPath, runtimeVersion]);
		const catalog = await this.catalog.getOrCompute('labels', stamp, token,
			async token => roleRightsCatalog(await readJson(runtime, { op: 'cf-enum-labels' }, project.root, token)), value => value.valid);
		check();
		if (revision !== this.inventoryRevision(project.key)) { stale(); }
		const cache = this.compositions.getOrCompute(project).getOrCompute(catalog);
		const composition = await cache.getOrCompute(source.key, JSON.stringify([revision, configurationVersion, stamp]), token,
			token => this.compose(project, source, revision, configurationVersion, catalog, token), value => value.complete && catalog.valid);
		check();
		const { complete: inventoryComplete, defaultRoles, dependencies } = composition;
		const isDefault = defaultRoles.has(name.toLowerCase());
		let nativeDefaultRole = isDefault && /^(own|native)$/i.test(target.objectBelonging ?? '');
		if (isDefault && !target.objectBelonging) {
			const base = baseConfiguration(project, source, paths);
			if (base) {
				const version = await fileVersion(fileUri(base.entry), { reason: 'version' });
				const inventory = await this.metadata.inventory.get(project, base, version, revision, token);
				observeLookup(fileVersion, base, inventory, 'Role.' + name);
				nativeDefaultRole = completeForKind('Role', inventory.objectsComplete, inventory.complete) &&
					!inventory.byName.has('role.' + name.toLowerCase());
			}
		}
		if (nativeDefaultRole) {
			const dependency = batchFileVersion(fileVersion);
			for (const [uri, version] of dependencies) {
				check();
				if (await dependency(uri) !== version) { stale(); }
			}
		}
		check();
		const schemaVersion = metadata.schemaVersion ?? await mdSparrowSchemaFlagFromConfigurationXml(source.entry);
		const key = 'code-style-role-rights-dto|' + target.targetKey;
		const salt = [stamp, schemaVersion, rightsVersion, targetVersion];
		const verify = async (token: Token) => {
			checkCancellation(token);
			await verifyDescriptorVersion(target);
			if (await persistedVersion(rightsUri, false, true) !== rightsVersion ||
				revision !== this.inventoryRevision(project.key)) { stale(); }
			checkCancellation(token);
		};
		await verify(token);
		const data = await this.pending.getOrCompute(key, JSON.stringify([revision, configurationVersion, salt]), token, token =>
			cachedByFiles(key, [metadata.objectFile, rightsFile], salt, async () => {
				const dto = await readJson(runtime, { op: 'cf-role-rights-get', objectXml: metadata.objectFile, schemaVersion },
					project.root, token);
				const result = roleRightsData(dto, () => checkCancellation(token));
				await verify(token);
				return result;
			}, () => true));
		await verify(token);
		const { objects, adopted, unresolved } = source.kind === 'extension' ?
			await this.extensionObjects(project, source, target, composition, catalog, data.records, nativeDefaultRole, fileVersion, token) :
			{ objects: composition.objects, adopted: [], unresolved: false };
		const owners = new Set(objects.map(object => object.fullName.toLowerCase()));
		const records = data.records.filter(({ fullName }) => {
			check();
			const key = fullName.toLowerCase();
			return owners.has(key) || owners.has(key.split('.').slice(0, 2).join('.'));
		});
		const reason = !inventoryComplete ? 'Не подтверждён состав объектов метаданных.' :
			!catalog.valid ? 'Не подтверждён каталог применимости прав.' :
			source.kind === 'extension' && !nativeDefaultRole ? 'Не подтверждено наследование прав в расширении.' : undefined;
		const missingDefinitions = composition.missingDefinitions && !reason && !unresolved && catalog.rightsByKind.DefinedType?.length !== 0;
		return {
			status: 'ready', roleName: name, rightsUri, ...data, records, objects, rightsByKind: catalog.rightsByKind,
			complete: !reason && !unresolved && !missingDefinitions, incomplete: reason ? { key: 'role-rights-source-unverified', reason } :
				unresolved ? { key: 'role-rights-adoption', reason: 'Не подтверждено заимствование отдельных объектов роли.' } :
				missingDefinitions ? { key: 'role-rights-definitions', reason: 'Не подтверждён состав определяемых типов.' } : undefined,
			extension: source.kind === 'extension' ? { nativeDefaultRole, adopted: nativeDefaultRole ? adopted : [] } : undefined,
		};
	}

	private async extensionObjects(project: ProjectRef, source: SourceRef, target: TargetDescriptor, local: Composition,
		catalog: Catalog, records: readonly { fullName: string }[], nativeDefaultRole: boolean, fileVersion: FileVersion, token: Token) {
		const objects = [...local.objects];
		const adopted: string[] = [];
		const composition = await this.metadata.composition.snapshot(project, target, fileVersion, token);
		if (!composition) { return { objects, adopted, unresolved: true }; }
		let unresolved = false;
		const owners = new Set(objects.map(object => object.fullName.toLowerCase()));
		const external = new Set(records.map(record => record.fullName.toLowerCase().split('.').slice(0, 2).join('.')));
		for (const key of external) {
			checkCancellation(token);
			if (owners.has(key)) { continue; }
			const item = lookup(composition, fileVersion, key);
			if (!item || !composition.roots.some(root => root.key === item.object.sourceKey && root.kind === 'configuration')) {
				unresolved = true;
				continue;
			}
			const group = await this.metadata.composition.readGroup(project, composition, item, fileVersion, token);
			if (group.ownerStatus === 'ambiguous') { unresolved = true; continue; }
			const { kind, name, fullName, uri } = group.object;
			objects.push({ kind, name, fullName, objectUri: uri, displayName: (catalog.labels[kind] || kind) + '.' + name });
		}
		if (nativeDefaultRole) {
			for (const { fullName, objectUri } of local.objects) {
				if (!objectUri || !local.dependencies.has(objectUri)) { continue; }
				lookup(composition, fileVersion, fullName);
				const candidates = composition.layers.get(fullName.toLowerCase());
				const item = candidates?.find(layer => layer.object.sourceKey === source.key);
				if (!item || !isAdopted(item.target.objectBelonging) && candidates?.length === 1 && item.target.objectBelonging) { continue; }
				const group = await this.metadata.composition.readGroup(project, composition, item, fileVersion, token);
				if (group.layers.length > 1 && group.layers.some(layer => layer.item === item)) { adopted.push(fullName); }
				else if (group.provenance.issues.length) { unresolved = true; }
			}
		}
		return { objects: objects.sort((a, b) => compareText(a.fullName, b.fullName)), adopted, unresolved };
	}

	private async compose(project: ProjectRef, source: SourceRef, revision: number, version: string,
		catalog: Catalog, token: Token): Promise<Composition> {
		const local = await this.metadata.inventory.get(project, source, version, revision, token);
		const objects = new Map<string, RoleRightsObject>();
		const defaultRoles = new Set<string>();
		const dependencies = new Map<string, string>();
		if (source.kind === 'extension' && local.root) {
			const { dto } = await this.metadata.read(project, local.root.target, token);
			checkCancellation(token);
			if (Array.isArray(dto?.defaultRoles)) {
				for (const role of dto.defaultRoles) {
					if (typeof role === 'string') { defaultRoles.add(role.replace(/^Role\./i, '').toLowerCase()); }
				}
			}
		}
		const addObject = ({ object, target }: Item) => {
			checkCancellation(token);
			const { kind, name, fullName, uri } = object;
			const displayName = (catalog.labels[kind] || kind) + '.' + name;
			objects.set(fullName.toLowerCase(), { name, kind, displayName, fullName, objectUri: uri });
			if (defaultRoles.size && target.metadata?.targetVersion && catalog.rightsByKind[kind]?.length) {
				dependencies.set(uri, target.metadata.targetVersion);
			}
		};
		if (source.kind === 'configuration' && local.root) { addObject(local.root); }
		for (const item of local.byKey.values()) {
			if (local.byName.get(item.object.fullName.toLowerCase()) === item) { addObject(item); }
		}
		if (revision !== this.inventoryRevision(project.key)) { stale(); }
		return {
			objects: [...objects.values()].sort((a, b) => compareText(a.fullName, b.fullName)),
			complete: local.objectsComplete && local.byName.size === local.byKey.size,
			missingDefinitions: !local.complete,
			defaultRoles, dependencies,
		};
	}
}
