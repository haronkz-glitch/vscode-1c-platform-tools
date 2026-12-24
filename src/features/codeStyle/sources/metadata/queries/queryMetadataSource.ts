import type { QueryGroup, QueryGroups } from '../../../contracts/sourceProvider';
import type { FileVersion } from '../../../contracts/inputs';
import * as path from 'node:path';
import type * as vscode from 'vscode';
import { objectFile } from '../../../../../shared/objectPaths';
import { hasAdoptedProperties } from '../isAdopted';
import type { MetadataReadEnvironment, MetadataReadCache as MetadataReads } from '../metadataReadCache';
import { queryTableMatches, type QueryTableField, type QueryTableSchema } from '../../../analysis/sdbl/queryTableSchema';
import { checkCancellation, SourceDataError, sourceError } from '../../../core/sourceError';
import { sourceInputs, stale } from '../../freshness/inputs';
import { keyOfPath } from '../../../core/identity';
import type { MetadataObjectIdentity, MetadataProperties, ProjectRef, SourceRef, TargetDescriptor } from '../../../contracts/targets';
import type { MetadataResolvedTypeResult } from '../../../contracts/metadata';
import { bslSource } from '../../project/sourceOwnership';
import { createPendingHostCache } from '../../../cache/hostCache';
import { metadataSource, type Item } from '../metadataInventory';
import type { MetadataSourceProvider } from '../metadataSource';
import { fileUri, sameFile } from '../../project/sourcePaths';
import { commonOwners, composeQueryTables, queryFieldConflicts } from './queryMetadataComposition';
import { definitionFile, definitionInputs, fieldInputs, registerInputs, sameInputs, type DefinitionInputs } from './queryDefinitionInputs';
import { withTypeConflict } from '../composition/metadataEffectiveProperties';
import { completeTables, fieldDefinitions, queryIdentifier as identifier, queryLayer, type QueryLayer, readQueryMetadataNames, type QueryMetadataNames } from './queryMetadataDto';

type Token = vscode.CancellationToken;
type Upgrade = (types: FileVersion, token: Token, definitions?: QueryLayer['definitions']) => Promise<readonly QueryTableSchema[] | undefined>;
type RawLayer = {
	readonly layer: QueryLayer;
	readonly unchangedSinceRead: (files: Iterable<string>) => boolean;
};
type LayerRead = RawLayer & {
	readonly id: number;
	readonly common?: string;
	readonly chart?: string;
	readonly inputs?: DefinitionInputs;
	readonly missing?: boolean;
	readonly covered?: boolean;
};
type LayerEntry = { current: LayerRead; retryTypes?: boolean };

function cacheable(value: LayerRead): boolean {
	return value.inputs ? !!value.covered && (value.layer.retain || !!value.missing) : value.layer.complete;
}

function definitionsCurrent(value: RawLayer, inputs?: DefinitionInputs): boolean {
	return !inputs || value.unchangedSinceRead(inputs.keys());
}

/** Query-table metadata is read using the Code Style inventory and md-sparrow runtime. */
export class QueryMetadataSource {
	private readonly pending = createPendingHostCache<string, LayerEntry>();
	constructor(private readonly reads: MetadataReads, private readonly metadata: MetadataSourceProvider,
		private readonly inventoryRevision: (projectKey: string) => number = () => 0) {}

	async read(project: ProjectRef, target: TargetDescriptor, name: readonly string[], fileVersion: FileVersion,
		token: Token, consumer?: object, forMember = false, local?: MetadataObjectIdentity): Promise<QueryTableSchema | undefined> {
		try { return await this.readOwned(project, target, name, fileVersion, token, consumer, forMember, local); }
		catch (error) {
			checkCancellation(token);
			throw sourceError(error);
		}
	}

	private async readOwned(project: ProjectRef, target: TargetDescriptor, name: readonly string[], fileVersion: FileVersion,
		token: Token, consumer: object | undefined, forMember: boolean, local?: MetadataObjectIdentity): Promise<QueryTableSchema | undefined> {
		checkCancellation(token);
		if (target.projectKey !== project.key || name.length < 2 || name.length > 3 ||
			!name.every(part => identifier.test(part))) { return undefined; }
		const sources = sourceInputs(project);
		const { paths } = sources;
		const source = target.sourceKind === 'bsl' ? bslSource(project, target, paths) : metadataSource(project, target, paths);
		if (!source) { return undefined; }
		const revision = this.inventoryRevision(project.key);
		const environment = await this.reads.environment(project, token);
		const names = await this.reads.cached(['query-names', project.key, project.root], [environment.stamp], [], token,
			environment.current, () => readQueryMetadataNames(environment.runtime.jarPath), () => true);
		const kind = names?.objects.get(name[0].toLowerCase());
		if (!names || !kind) { return undefined; }
		const groups = !local && !forMember ? (consumer as { queryGroups?: QueryGroups } | undefined)?.queryGroups : undefined;
		const types = groups ? groups.types : fileVersion;
		const key = JSON.stringify([kind.en, name[1].toLowerCase(), environment.stamp, environment.support]);
		checkCancellation(token);
		const ready = await groups?.peek(key);
		if (ready) {
			ready.assertCurrent(token);
			const matches = ready.tables.filter(table => queryTableMatches(table, name));
			if (matches.length !== 1) { return; }
			groups!.withTypes = ready.withTypes;
			if (!types || ready.typed) { return matches[0]; }
			const { tables, reusable } = await ready.withTypes(types, token);
			ready.assertCurrent(token);
			if (!tables) { return; }
			if (reusable && completeTables(tables)) { groups!.seedIfAbsent(key, { ...ready, typed: true, tables }); }
			const typed = tables.filter(table => queryTableMatches(table, name));
			return typed.length === 1 ? typed[0] : undefined;
		}
		const snapshot = await this.metadata.consumers.queryObjects(project, target, `${kind.en}.${name[1]}`, fileVersion, token, consumer, local);
		if (!snapshot) { return undefined; }
		const { item, group, common } = snapshot;
		let eligible = snapshot.complete && !!groups;
		const upgrades = new Map<Item, Upgrade>();
		const layerChecks = new Set<() => void>();
		const definitionsByLayer = new Map<Item, { root: SourceRef; inputs: DefinitionInputs; current(): void }>();
		const assertCurrent = (active: Token) => {
			checkCancellation(active);
			environment.current();
			if (revision !== this.inventoryRevision(project.key)) { stale(); }
			for (const check of layerChecks) { check(); }
			for (const definitions of definitionsByLayer.values()) { definitions.current(); }
		};
		const readLayer = async (item: Item, properties?: MetadataProperties) => {
			const tables = await this.readLayer(item, properties, {
				project, snapshot, environment, names, kind, revision, fileVersion, types, token, forMember,
				incomplete: () => { eligible = false; },
				upgrade: read => upgrades.set(item, read),
				watch: check => layerChecks.add(check),
				capture: (root, inputs, current) => {
					definitionsByLayer.get(item)?.current();
					current();
					definitionsByLayer.set(item, { root, inputs, current });
				},
			});
			if (!tables) { eligible = false; }
			return tables;
		};
		const schemas = group || common ? await composeQueryTables(item, readLayer, group, common) : await readLayer(item);
		assertCurrent(token);
		if (groups && schemas) {
			let typed = types ? schemas : undefined;
			const withTypes: QueryGroup['withTypes'] = async (reader, token, definitions) => {
				assertCurrent(token);
				// A field reader needs its own inputs even after another rule requested the full schema.
				if (typed && (eligible || definitions)) {
					for (const { root, inputs } of definitionsByLayer.values()) {
						await registerInputs(definitions ? fieldInputs(inputs, root, definitions) : inputs, reader);
					}
					assertCurrent(token);
					return { tables: typed, reusable: eligible };
				}
				const load = (item: Item) => upgrades.get(item)?.(reader, token, definitions) ?? Promise.resolve(undefined);
				const tables = await (group || common ? composeQueryTables(item, load, group, common) : load(item));
				assertCurrent(token);
				if (eligible || !definitions) { typed = tables; }
				return { tables, reusable: eligible };
			};
			groups.withTypes = withTypes;
			if (eligible && completeTables(schemas)) {
				groups.seedIfAbsent(key, { assertCurrent, typed: !!types, tables: schemas, withTypes });
			}
		}
		const matching = schemas?.filter(schema => queryTableMatches(schema, name));
		if (matching?.length !== 1) { return undefined; }
		if (local) { return { ...matching[0], owner: local }; }
		return snapshot.complete ? matching[0] : { ...matching[0], complete: false, nestedTablesComplete: false };
	}

	private async readLayer(item: Item, properties: MetadataProperties | undefined, context: {
		project: ProjectRef; snapshot: NonNullable<Awaited<ReturnType<MetadataSourceProvider['consumers']['queryObjects']>>>;
		environment: MetadataReadEnvironment;
		names: QueryMetadataNames; kind: { en: string; ru: string };
		revision: number; fileVersion: FileVersion; types?: FileVersion; token: Token; forMember: boolean;
		watch(current: () => void): void;
		incomplete(): void;
		upgrade(read: Upgrade): void;
		capture(root: SourceRef, inputs: DefinitionInputs, current: () => void): void;
	}) {
		const { project, snapshot, environment, names, kind, revision, fileVersion, types, token, forMember } = context;
		const { roots } = snapshot;
		const owner = item.target;
		const root = roots.find(root => root.key === owner.sourceKey);
		const object = owner.metadata;
		if (!root || !object || object.schemaSupported === false || !owner.name) { return undefined; }
		const relative = objectFile(root.format, kind.ru, owner.name);
		if (!relative || !sameFile(path.join(root.root, relative), object.objectFile)) { return undefined; }
		const observed = [this.reads.files([object.objectFile, root.entry])];
		const objectVersion = snapshot.group?.layers.find(layer => layer.item === item)?.version ?? await fileVersion(owner.uri);
		const neighbors = snapshot.neighbors.get(root.key)!;
		const { survey } = neighbors;
		const inputs = sourceInputs(project);
		const current = () => {
			environment.current();
			for (const input of observed) { input.current(); }
			if (revision !== this.inventoryRevision(project.key) || survey !== inputs.survey(root)) { stale(); }
		};
		context.watch(current);
		const siblings = (kind: string) => {
			const group = neighbors.siblings.getOrCompute(kind);
			if (group) { observed.push(this.reads.files(group.files)); }
			return group?.stamp;
		};
		const common = commonOwners.has(kind.en) ? siblings('ОбщийРеквизит') : '';
		let chart: string | undefined = '';
		if (kind.en === 'AccountingRegister') {
			const dto = properties ?? (await this.metadata.read(project, owner, token)).dto;
			if (!dto || !properties && hasAdoptedProperties(dto, dto.scalars, dto.accountingRegister)) { return undefined; }
			const scalars = dto.scalars as Readonly<Record<string, unknown>> | undefined;
			const ref = scalars?.ChartOfAccounts ?? scalars?.chartOfAccounts;
			const name = typeof ref === 'string' && /^ChartOfAccounts\./iu.test(ref) && ref.slice(ref.indexOf('.') + 1);
			if (name && identifier.test(name)) {
				const file = path.join(root.root, objectFile(root.format, 'ПланСчетов', name)!);
				if (survey?.includes(root.root, file)) {
					observed.push(this.reads.files([file]));
					const key = keyOfPath(file);
					const value = survey.versions.get(key) ?? null;
					chart = JSON.stringify([key, value]);
					await registerInputs(new Map([[key, value]]), fileVersion);
				} else { chart = undefined; }
			} else if (ref !== '') {
				fileVersion.observe?.(fileUri(root.entry), { reason: 'content', kind: 'ChartOfAccounts' });
				chart = siblings('ПланСчетов');
			}
		}
		const schemaVersion = await this.metadata.schemaVersion(project, root, owner);
		const params = { op: 'cf-md-query-tables', objectXml: object.objectFile, schemaVersion, lang: 'ru' } as const;
		const read = async (active: Token): Promise<RawLayer> => {
			current();
			// The response can identify dependencies that were unknown before the read.
			const unchangedSinceRead = this.reads.inputCheckpoint();
			const result = await this.reads.readQueryTables(environment, project.root, params, active);
			current();
			if (result.exitCode !== 0) {
				throw new SourceDataError('sourceReadFailed', `cf-md-query-tables: ${result.stderr.trim() || result.stdout.trim()}`);
			}
			return { layer: queryLayer(JSON.parse(result.stdout) as unknown, names, `${kind.ru}.${owner.name}`, item.object),
				unchangedSinceRead };
		};
		const registerDefinitions = async (value: RawLayer, inputs: DefinitionInputs, reader: FileVersion,
			definitions?: QueryLayer['definitions']) => {
			const definitionsAreCurrent = () => { if (!definitionsCurrent(value, inputs)) { stale(); } };
			context.capture(root, inputs, definitionsAreCurrent);
			await registerInputs(definitions ? fieldInputs(inputs, root, definitions) : inputs, reader);
			current();
			definitionsAreCurrent();
		};
		if (forMember || !survey || common === undefined || chart === undefined) {
			const raw = await read(token);
			const paths = raw.layer.definitions.map(definition => definitionFile(root, definition));
			context.watch(() => { if (!raw.unchangedSinceRead(paths)) { stale(); } });
			if (forMember) { return raw.layer.tables; }
			context.incomplete();
			const partial = (value: QueryLayer) => value.tables?.map(table => ({ ...table, complete: false, nestedTablesComplete: false }));
			const upgrade: Upgrade = async (reader, token, definitions) => {
				checkCancellation(token);
				current();
				if (!survey) { return partial(raw.layer); }
				const facts = definitionInputs(root, survey, raw.layer);
				await registerDefinitions(raw, facts.inputs, reader, definitions);
				return partial(facts.layer);
			};
			if (types) { return upgrade(types, token); }
			context.upgrade(upgrade);
			return partial(raw.layer);
		}
		const key = ['query-tables', project.key, project.root, root.key, object.objectFile];
		const facts = [environment.stamp, environment.support, objectVersion, root.format, params, observed.map(input => input.stamp)];
		const generation = [revision, survey.id];
		const sharing = JSON.stringify([facts, generation]);
		const prepare = (raw: RawLayer, full: boolean): LayerRead => {
			const base = { id: survey.id, common, chart, layer: raw.layer, unchangedSinceRead: raw.unchangedSinceRead };
			if (!full) { return base; }
			return { ...base, ...definitionInputs(root, survey, raw.layer) };
		};
		const reusable = (value: LayerRead) => {
			if (!definitionsCurrent(value, value.inputs)) { stale(); }
			return cacheable(value);
		};
		const replace = (entry: LayerEntry, previous: LayerRead, result: LayerRead, active: Token) => {
			if (entry.current !== previous) { stale(); }
			checkCancellation(active);
			current();
			if (!reusable(result)) { return { current: result }; }
			entry.current = result;
			entry.retryTypes = false;
			return entry;
		};
		let entry = await this.reads.cached<LayerEntry>(key, facts, generation, token, current,
			async active => ({ current: prepare(await read(active), !!types) }), value => reusable(value.current));
		const previous = entry.current;
		if (previous.common !== common || previous.chart !== chart || !definitionsCurrent(previous, previous.inputs)) {
			const prior = entry;
			entry = await this.pending.getOrCompute(JSON.stringify(key), sharing, token,
				async active => replace(prior, previous, prepare(await read(active), !!types), active));
		}
		const upgrade: Upgrade = async (reader, token, definitions) => {
			const ready = entry.current;
			const result = ready.id === survey.id && ready.inputs && definitionsCurrent(ready, ready.inputs) ? entry :
				await this.pending.getOrCompute(JSON.stringify(['types', ...key]), sharing, token, async active => {
					checkCancellation(active);
					current();
					const previous = entry.current;
					if (previous.common !== common || previous.chart !== chart) { stale(); }
					const { layer, inputs } = previous;
					if (inputs && definitionsCurrent(previous, inputs) &&
						(previous.id === survey.id || (previous.layer.retain || previous.missing) && sameInputs(inputs, survey, root))) {
						if (previous.id !== survey.id) { entry.current = { ...previous, id: survey.id }; }
						return entry;
					}
					const local = !inputs && !entry.retryTypes && (previous.id === survey.id || !layer.definitions.length)
						? prepare(previous, true) : undefined;
					const result = local && definitionsCurrent(local, local.inputs) ? local : prepare(await read(active), true);
					const updated = replace(entry, previous, result, active);
					// Keep good names, but do not promote the same unusable expansion on the next request.
					if (local === result && updated !== entry) { entry.retryTypes = true; }
					return updated;
				});
			checkCancellation(token);
			current();
			const { inputs, layer } = result.current;
			if (inputs) { await registerDefinitions(result.current, inputs, reader, definitions); }
			if (!layer.retain) { context.incomplete(); }
			return layer.tables;
		};
		if (!entry.current.layer.complete) { context.incomplete(); }
		if (types) { return upgrade(types, token); }
		checkCancellation(token);
		current();
		context.upgrade(upgrade);
		return entry.current.layer.tables;
	}

	async fieldType(project: ProjectRef, target: TargetDescriptor, table: QueryTableSchema, field: QueryTableField,
		fileVersion: FileVersion, token: Token, consumer?: object, withTypes?: QueryGroup['withTypes']): Promise<MetadataResolvedTypeResult> {
		const number = table.kind === 'main' && table.owner?.kind === 'Document' && field.kind === 'standard' &&
			field.nameEn?.toLowerCase() === 'number' ? await this.metadata.objects.documentNumberType(project, target, table.owner,
				fileVersion, token, consumer) : undefined;
		// A names request can still need one column's expansion to follow a reference.
		const definitions = !number && field.type?.typeSets?.length ? fieldDefinitions(field) : undefined;
		const expanded = definitions?.length || !number && field.type?.typeIds?.length;
		if (expanded && withTypes) {
			const { tables } = await withTypes(fileVersion, token, definitions ?? []);
			const typed = tables?.find(candidate => candidate.name === table.name);
			const column = typed?.fields.find(candidate => candidate.name === field.name);
			if (!typed || !column) { stale(); }
			table = typed;
			field = column;
		}
		const direct = await this.metadata.objects.type(project, target, number ?? field.type ?? {}, fileVersion, token, consumer,
			expanded ? table.typeCompositions : undefined, table.owner);
		if (direct.status !== 'ready') { return direct; }
		const issue = queryFieldConflicts.get(field);
		let type = direct.type;
		if (issue) { type = withTypeConflict(type, issue); }
		else if (field.kind === 'standard' && field.nameEn?.toLowerCase() === 'recorder' && table.owner) {
			type = await this.metadata.consumers.recorderType(project, target, table.owner, type, fileVersion, token, consumer);
		}
		else { return direct; }
		return { status: 'ready', type, complete: type.complete, incomplete: type.incomplete[0] };
	}
}
