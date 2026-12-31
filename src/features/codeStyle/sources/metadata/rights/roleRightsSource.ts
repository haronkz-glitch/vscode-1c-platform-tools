import type { FileVersion } from '../../../contracts/inputs';
import * as path from 'node:path';
import type * as vscode from 'vscode';
import { objectFile } from '../../../../../shared/objectPaths';
import { roleRightsFileOf } from './roleRightsPath';
import { isAdopted } from '../isAdopted';
import type { MetadataReadEnvironment, MetadataReadCache as MetadataReads } from '../metadataReadCache';
import type { MdSparrowParams } from '../../../../metadata/mdSparrowParams';
import { sourceInputs } from '../../freshness/inputs';
import type { RoleRightsObject, RoleRightsSnapshot } from '../../../core/metadata/roleRights';
import { createWeakCache } from '../../../cache/cache';
import { createHostCache } from '../../../cache/hostCache';
import { SourceDataError } from '../../../core/sourceVersion';
import { compareText } from '../../../core/stableIdentity';
import type { ProjectRef, SourceRef, TargetDescriptor } from '../../../contracts/targets';
import type { MetadataSourceProvider } from '../metadataSource';
import { filePath, fileUri, sameFile } from '../../project/sourcePaths';
import { lookup } from '../composition/metadataComposition';
import { completeForKind, metadataSource, observeLookup, stale, type Item } from '../metadataInventory';
import { baseConfiguration } from '../../project/sourceOwnership';
import { roleRightsCatalog, roleRightsData } from './roleRightsDto';
import { checkCancellation } from '../../../core/sourceError';

type Token = vscode.CancellationToken;
type Catalog = ReturnType<typeof roleRightsCatalog>;
type Composition = {
	objects: RoleRightsObject[];
	readonly owners?: ReadonlyMap<string, RoleRightsObject>;
	complete: boolean;
	missingDefinitions: boolean;
	defaultRoles: Set<string>;
};
export class RoleRightsSource {
	private readonly compositions = createWeakCache((_: ProjectRef) =>
		createWeakCache((_: Catalog) => createHostCache<string, Composition>()));
	constructor(private readonly reads: MetadataReads, private readonly metadata: MetadataSourceProvider,
		private readonly inventoryRevision: (key: string) => number = () => 0) {}

	private async readJson(environment: MetadataReadEnvironment, params: MdSparrowParams, cwd: string, token: Token) {
		const result = await this.reads.read(environment, cwd, params, token);
		if (result.exitCode !== 0) { throw new Error(result.stderr.trim() || result.stdout.trim() || 'Ошибка чтения ' + params.op); }
		return { json: JSON.parse(result.stdout) as unknown, length: result.stdout.length };
	}

	async read(project: ProjectRef, target: TargetDescriptor, fileVersion: FileVersion,
		token: Token, rights?: { uri: string; version: string }): Promise<RoleRightsSnapshot> {
		const check = () => checkCancellation(token);
		check();
		const { metadata, name } = target;
		const inputs = sourceInputs(project);
		const { paths } = inputs;
		const source = metadataSource(project, target, paths);
		if (!metadata || !name || !source || target.objectType !== 'Role' ||
			!/^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(name) ||
			!sameFile(path.join(source.root, objectFile(source.format, 'Роль', name)!), metadata.objectFile)) {
			throw new SourceDataError('unsupportedSource', 'Описание роли не принадлежит выбранному источнику.');
		}
		const revision = this.inventoryRevision(project.key);
		const rightsUri = rights?.uri ?? fileUri(roleRightsFileOf(metadata.objectFile));
		if (!rights) { inputs.resolve(rightsUri).admit(source.key); }
		const files = this.reads.files([metadata.objectFile, filePath(rightsUri) ?? roleRightsFileOf(metadata.objectFile)]);
		const configuration = this.reads.files([source.entry]);
		const rightsVersion = rights?.version ?? await fileVersion(rightsUri);
		const configurationVersion = await fileVersion(fileUri(source.entry), { reason: 'all' });
		const environment = await this.reads.environment(project, token);
		const runtimeFacts = [environment.stamp, environment.support];
		const { value: catalog } = await this.reads.cached(['rights-labels', project.key, project.root], runtimeFacts, [], token,
			environment.current, async active => {
				const { json, length } = await this.readJson(environment, { op: 'cf-enum-labels' }, project.root, active);
				return { value: roleRightsCatalog(json), length };
			}, entry => entry.value.valid && entry.length <= 4_000_000);
		check();
		if (revision !== this.inventoryRevision(project.key)) { stale(); }
		const cache = this.compositions.getOrCompute(project).getOrCompute(catalog);
		const composition = await cache.getOrCompute(source.key, JSON.stringify([revision, inputs.run, inputs.removedAt(source.key), configurationVersion]), token,
			token => this.compose(project, source, revision, configurationVersion, catalog, token), value => value.complete && catalog.valid);
		check();
		const { complete: inventoryComplete, defaultRoles } = composition;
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
		const survey = inputs.survey(source);
		const current = () => {
			environment.current();
			files.current();
			if (revision !== this.inventoryRevision(project.key) || survey !== inputs.survey(source)) { stale(); }
		};
		const params = { op: 'cf-role-rights-get', objectXml: metadata.objectFile } as const;
		const data = await this.reads.cached(['rights-dto', project.key, project.root, source.key, rightsUri],
			[...runtimeFacts, rightsVersion, files.stamp, params], [revision, survey?.id], token, current,
			async active => {
				const { json } = await this.readJson(environment, params, project.root, active);
				return roleRightsData(json, () => checkCancellation(active));
			}, () => true);
		check();
		if (revision !== this.inventoryRevision(project.key)) { stale(); }
		const { objects, adopted, unresolved } = source.kind === 'extension' ?
			await this.extensionObjects(project, source, target, composition, catalog, data.records, nativeDefaultRole, fileVersion, token) :
			{ objects: composition.objects, adopted: [], unresolved: false };
		current();
		configuration.current();
		const owners = composition.owners ?? new Set(objects.map(object => object.fullName.toLowerCase()));
		let { rightsByKind } = catalog;
		const records = data.records.filter(({ fullName }) => {
			check();
			const key = fullName.toLowerCase();
			if (!owners.has(key) && !owners.has(key.split('.').slice(0, 2).join('.'))) { return false; }
			if (key.startsWith('language.') && rightsByKind.Language?.length === 0) {
				// Явная запись ставит под сомнение применимость только для этой роли.
				rightsByKind = Object.assign(Object.create(null), rightsByKind);
				delete rightsByKind.Language;
			}
			return true;
		});
		const reason = !inventoryComplete ? 'Не подтверждён состав объектов метаданных.' :
			!catalog.valid ? 'Не подтверждён каталог применимости прав.' :
			source.kind === 'extension' && !nativeDefaultRole ? 'Не подтверждено наследование прав в расширении.' : undefined;
		const missingDefinitions = composition.missingDefinitions && !reason && !unresolved && catalog.rightsByKind.DefinedType?.length !== 0;
		return {
			status: 'ready', roleName: name, rightsUri, ...data, records, objects, rightsByKind,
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
			for (const { fullName, kind } of local.objects) {
				if (!catalog.rightsByKind[kind]?.length) { continue; }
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
		if (source.kind === 'extension' && local.root) {
			const { dto } = await this.metadata.read(project, local.root.target, token);
			checkCancellation(token);
			if (Array.isArray(dto?.defaultRoles)) {
				for (const role of dto.defaultRoles) {
					if (typeof role === 'string') { defaultRoles.add(role.replace(/^Role\./i, '').toLowerCase()); }
				}
			}
		}
		const addObject = ({ object }: Item) => {
			checkCancellation(token);
			const { kind, name, fullName, uri } = object;
			const displayName = (catalog.labels[kind] || kind) + '.' + name;
			objects.set(fullName.toLowerCase(), { name, kind, displayName, fullName, objectUri: uri });

		};
		if (source.kind === 'configuration' && local.root) { addObject(local.root); }
		for (const item of local.byKey.values()) {
			if (local.byName.get(item.object.fullName.toLowerCase()) === item) { addObject(item); }
		}
		if (revision !== this.inventoryRevision(project.key)) { stale(); }
		return {
			objects: [...objects.values()].sort((a, b) => compareText(a.fullName, b.fullName)),
			...(source.kind === 'configuration' && { owners: objects }),
			complete: local.objectsComplete && local.byName.size === local.byKey.size,
			missingDefinitions: !local.complete,
			defaultRoles,
		};
	}
}
