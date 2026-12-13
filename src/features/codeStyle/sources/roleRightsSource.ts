import * as path from 'node:path';
import type * as vscode from 'vscode';
import { objectFile, roleRightsFileOf } from '../../../shared/objectPaths';
import { ensureMdSparrowRuntime, type MdSparrowRuntime } from '../../metadata/mdSparrowBootstrap';
import { cachedByFiles, runtimeSalt } from '../../metadata/mdSparrowCache';
import { runMdSparrowParamsRead, type MdSparrowParams } from '../../metadata/mdSparrowParams';
import { mdSparrowSchemaFlagFromConfigurationXml } from '../../metadata/mdSparrowSchemaVersion';
import type { RoleRightsObject, RoleRightsSnapshot } from '../core/roleRights';
import { persistedVersion, SourceDataError, verifyDescriptorVersion } from '../core/sourceVersion';
import { compareText } from '../core/stableIdentity';
import type { ProjectRef, SourceRef, TargetDescriptor } from '../core/types';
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
		const configurationVersion = await fileVersion(fileUri(source.entry));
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
		const { objects } = await shared(cache, source.key, JSON.stringify([revision, configurationVersion, stamp]), token,
			token => this.compose(project, source, revision, configurationVersion, catalog, token), value => value.complete && catalog.valid);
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
		const data = await shared(this.pending, key, JSON.stringify(salt), token, token =>
			cachedByFiles(key, [metadata.objectFile, rightsFile], salt, async () => {
				const dto = await readJson(runtime, { op: 'cf-role-rights-get', objectXml: metadata.objectFile, schemaVersion },
					project.root, token);
				const result = roleRightsData(dto, () => checkCancellation(token));
				await verify(token);
				return result;
			}, () => true), () => false);
		await verify(token);
		const owners = new Set(objects.map(object => object.fullName.toLowerCase()));
		const records = data.records.filter(({ fullName }) => {
			check();
			const key = fullName.toLowerCase();
			return owners.has(key) || owners.has(key.split('.').slice(0, 2).join('.'));
		});
		return {
			status: 'ready', roleName: name, rightsUri, records, objects, rightsByKind: catalog.rightsByKind, complete: false,
			incomplete: { key: 'role-rights-source-unverified', reason: 'Штатный источник прав не подтверждает полноту записей и флагов по умолчанию.' },
		};
	}

	private async compose(project: ProjectRef, source: SourceRef, revision: number, version: string,
		catalog: Catalog, token: Token): Promise<Composition> {
		const local = await this.metadata.inventory.get(project, source, version, revision, token);
		const objects = new Map<string, RoleRightsObject>();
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
		return { objects: [...objects.values()].sort((a, b) => compareText(a.fullName, b.fullName)), complete: local.complete };
	}
}
