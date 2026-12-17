import type { QueryGroup, QueryGroups } from '../../../contracts/sourceProvider';
import type { FileVersion } from '../../../contracts/inputs';
import * as path from 'node:path';
import type * as vscode from 'vscode';
import { objectFile } from '../../../../../shared/objectPaths';
import { ensureMdSparrowRuntime } from '../../../../metadata/mdSparrowBootstrap';
import { cachedByFiles } from '../../../../metadata/mdSparrowCache';
import { hasAdoptedProperties } from '../../../../metadata/isAdopted';
import { runMdSparrowParamsRead } from '../../../../metadata/mdSparrowParams';
import { queryTableMatches, type QueryTableField, type QueryTableSchema } from '../../../analysis/sdbl/queryTableSchema';
import { checkCancellation, SourceDataError, sourceError } from '../../../core/sourceError';
import { createSourceCache } from '../../../cache/cache';
import { sourceInputs, stale } from '../../freshness/inputs';
import { keyOfPath } from '../../../core/identity';
import type { MetadataObjectIdentity, MetadataProperties, ProjectRef, SourceRef, TargetDescriptor } from '../../../contracts/targets';
import type { MetadataResolvedTypeResult } from '../../../contracts/metadata';
import { bslSource } from '../../project/sourceOwnership';
import { createPendingHostCache } from '../../../cache/hostCache';
import { metadataSource, type Item } from '../metadataInventory';
import type { MetadataSourceProvider } from '../metadataSource';
import { fileUri, sameFile } from '../../project/projectSource';
import { commonOwners, composeQueryTables, queryFieldConflicts } from './queryMetadataComposition';
import { definitionInputs, fieldInputs, registerInputs, sameInputs, type DefinitionInputs } from './queryDefinitionInputs';
import { withTypeConflict } from '../composition/metadataEffectiveProperties';
import { completeTables, fieldDefinitions, queryIdentifier as identifier, queryLayer, type QueryLayer, readQueryMetadataNames, type QueryMetadataNames } from './queryMetadataDto';

type Token = vscode.CancellationToken;
type Upgrade = (types: FileVersion, token: Token, definitions?: QueryLayer['definitions']) => Promise<readonly QueryTableSchema[] | undefined>;
type LayerRead = {
	readonly id: number;
	readonly common?: string;
	readonly chart?: string;
	readonly layer: QueryLayer;
	readonly inputs?: DefinitionInputs;
	readonly missing?: boolean;
	readonly covered?: boolean;
};
type LayerEntry = { current: LayerRead; retryTypes?: boolean };

function cacheable(value: LayerRead): boolean {
	return value.inputs ? !!value.covered && (value.layer.retain || !!value.missing) : value.layer.complete;
}

/** Query-table metadata is read in Host, using the Code Style inventory and md-sparrow runtime. */
export class QueryMetadataSource {
	private readonly pending = createPendingHostCache<string, LayerEntry>();
	private readonly dictionary = createSourceCache<string, Promise<QueryMetadataNames | undefined>>();

	constructor(private readonly context: vscode.ExtensionContext, private readonly metadata: MetadataSourceProvider,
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
		const names = await this.dictionary.getOrCompute(project.key, async () => {
			const runtime = await ensureMdSparrowRuntime(this.context, project.root);
			return readQueryMetadataNames(runtime.jarPath);
		});
		const kind = names?.objects.get(name[0].toLowerCase());
		if (!names || !kind) { return undefined; }
		const revision = this.inventoryRevision(project.key);
		const current = (active: Token, surveys: QueryGroup['surveys']) => {
			checkCancellation(active);
			if (revision !== this.inventoryRevision(project.key)) { stale(); }
			for (const [root, id] of surveys) {
				if (sources.survey(root)?.id !== id) { stale(); }
			}
		};
		const groups = !local && !forMember ? (consumer as { queryGroups?: QueryGroups } | undefined)?.queryGroups : undefined;
		const types = groups ? groups.types : fileVersion;
		const key = kind.en + '.' + name[1].toLowerCase();
		checkCancellation(token);
		const ready = await groups?.peek(key);
		if (ready) {
			if (ready.revision !== revision) { stale(); }
			current(token, ready.surveys);
			const matches = ready.tables.filter(table => queryTableMatches(table, name));
			if (matches.length !== 1) { return; }
			groups!.withTypes = ready.withTypes;
			if (!types || ready.typed) { return matches[0]; }
			const { tables, reusable } = await ready.withTypes(types, token);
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
		const surveys = new Map<SourceRef, number | undefined>();
		const definitionsByRoot = new Map<SourceRef, DefinitionInputs>();
		const readLayer = async (item: Item, properties?: MetadataProperties) => {
			const tables = await this.readLayer(item, properties, {
				project, snapshot, names, kind, revision, fileVersion, types, token, forMember, surveys,
				incomplete: () => { eligible = false; },
				upgrade: read => upgrades.set(item, read),
				capture: (root, inputs) => definitionsByRoot.set(root, inputs),
			});
			if (!tables) { eligible = false; }
			return tables;
		};
		const schemas = group || common ? await composeQueryTables(item, readLayer, group, common) : await readLayer(item);
		current(token, surveys);
		if (groups && schemas) {
			let typed = types ? schemas : undefined;
			const withTypes: QueryGroup['withTypes'] = async (reader, token, definitions) => {
				// A field reader needs its own inputs even after another rule requested the full schema.
				if (typed && (eligible || definitions)) {
					current(token, surveys);
					for (const [root, inputs] of definitionsByRoot) {
						await registerInputs(definitions ? fieldInputs(inputs, root, definitions) : inputs, reader);
					}
					current(token, surveys);
					return { tables: typed, reusable: eligible };
				}
				const load = (item: Item) => upgrades.get(item)?.(reader, token, definitions) ?? Promise.resolve(undefined);
				const tables = await (group || common ? composeQueryTables(item, load, group, common) : load(item));
				current(token, surveys);
				if (eligible || !definitions) { typed = tables; }
				return { tables, reusable: eligible };
			};
			groups.withTypes = withTypes;
			if (eligible && completeTables(schemas)) {
				groups.seedIfAbsent(key, { revision, surveys, typed: !!types, tables: schemas, withTypes });
			}
		}
		const matching = schemas?.filter(schema => queryTableMatches(schema, name));
		if (matching?.length !== 1) { return undefined; }
		if (local) { return { ...matching[0], owner: local }; }
		return snapshot.complete ? matching[0] : { ...matching[0], complete: false, nestedTablesComplete: false };
	}

	private async readLayer(item: Item, properties: MetadataProperties | undefined, context: {
		project: ProjectRef; snapshot: NonNullable<Awaited<ReturnType<MetadataSourceProvider['consumers']['queryObjects']>>>;
		names: QueryMetadataNames; kind: { en: string; ru: string };
		revision: number; fileVersion: FileVersion; types?: FileVersion; token: Token; forMember: boolean;
		surveys: Map<SourceRef, number | undefined>;
		incomplete(): void;
		upgrade(read: Upgrade): void;
		capture(root: SourceRef, inputs: DefinitionInputs): void;
	}) {
		const { project, snapshot, names, kind, revision, fileVersion, types, token, forMember } = context;
		const { roots } = snapshot;
		const owner = item.target;
		const root = roots.find(root => root.key === owner.sourceKey);
		const object = owner.metadata;
		if (!root || !object || object.schemaSupported === false || !owner.name) { return undefined; }
		const relative = objectFile(root.format, kind.ru, owner.name);
		if (!relative || !sameFile(path.join(root.root, relative), object.objectFile)) { return undefined; }
		const objectVersion = snapshot.group?.layers.find(layer => layer.item === item)?.version ?? await fileVersion(owner.uri);
		const neighbors = snapshot.neighbors.get(root.key)!;
		const { survey } = neighbors;
		context.surveys.set(root, survey?.id);
		const common = commonOwners.has(kind.en) ? neighbors.siblings.getOrCompute('ОбщийРеквизит') : '';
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
					const key = keyOfPath(file);
					const value = survey.versions.get(key) ?? null;
					chart = JSON.stringify([key, value]);
					await registerInputs(new Map([[key, value]]), fileVersion);
				} else { chart = undefined; }
			} else if (ref !== '') {
				fileVersion.observe?.(fileUri(root.entry), { reason: 'content', kind: 'ChartOfAccounts' });
				chart = neighbors.siblings.getOrCompute('ПланСчетов');
			}
		}
		const schemaVersion = await this.metadata.schemaVersion(project, root, owner);
		const inputs = sourceInputs(project);
		const current = (active: Token) => {
			checkCancellation(active);
			if (revision !== this.inventoryRevision(project.key) || survey !== inputs.survey(root)) { stale(); }
		};
		const read = async (active: Token) => {
			const runtime = await ensureMdSparrowRuntime(this.context, project.root);
			current(active);
			const result = await runMdSparrowParamsRead(runtime, {
				op: 'cf-md-query-tables', objectXml: object.objectFile, schemaVersion, lang: 'ru',
			}, { cwd: project.root, token: active }).catch(error => { checkCancellation(active); throw error; });
			current(active);
			if (result.exitCode !== 0) {
				throw new SourceDataError('sourceReadFailed', `cf-md-query-tables: ${result.stderr.trim() || result.stdout.trim()}`);
			}
			return queryLayer(JSON.parse(result.stdout) as unknown, names, `${kind.ru}.${owner.name}`, item.object);
		};
		if (forMember) { return (await read(token)).tables; }
		if (!survey || common === undefined || chart === undefined) {
			context.incomplete();
			const layer = await read(token);
			const partial = (value: QueryLayer) => value.tables?.map(table => ({ ...table, complete: false, nestedTablesComplete: false }));
			const upgrade: Upgrade = async (reader, token, definitions) => {
				current(token);
				if (!survey) { return partial(layer); }
				const facts = definitionInputs(root, survey, layer);
				context.capture(root, facts.inputs);
				await registerInputs(definitions ? fieldInputs(facts.inputs, root, definitions) : facts.inputs, reader);
				return partial(facts.layer);
			};
			if (types) { return upgrade(types, token); }
			context.upgrade(upgrade);
			return partial(layer);
		}
		const key = JSON.stringify(['code-style-query-tables', project.key, root.key, object.objectFile]);
		const stamp = JSON.stringify([objectVersion, root.format, schemaVersion, 'ru']);
		const prepare = (layer: QueryLayer, full: boolean): LayerRead => {
			const base = { id: survey.id, common, chart, layer };
			if (!full) { return base; }
			return { ...base, ...definitionInputs(root, survey, layer) };
		};
		const replace = (entry: LayerEntry, previous: LayerRead, result: LayerRead, active: Token) => {
			if (entry.current !== previous) { stale(); }
			current(active);
			if (!cacheable(result)) { return { current: result }; }
			entry.current = result;
			entry.retryTypes = false;
			return entry;
		};
		const readCached = async (active: Token): Promise<LayerEntry> => {
			let cold = false;
			const entry = await cachedByFiles<LayerEntry>(key, [], [stamp], async () => {
				cold = true;
				return { current: prepare(await read(active), !!types) };
			}, ({ current: value }) => {
				current(active);
				return cacheable(value);
			});
			const previous = entry.current;
			if (cold || previous.common === common && previous.chart === chart) { return entry; }
			return replace(entry, previous, prepare(await read(active), !!types), active);
		};
		const sharing = JSON.stringify([stamp, revision, survey.id]);
		const entry = await this.pending.getOrCompute(key, sharing, token, readCached);
		const upgrade: Upgrade = async (reader, token, definitions) => {
			const ready = entry.current;
			const result = ready.id === survey.id && ready.inputs ? entry :
				await this.pending.getOrCompute('types:' + key, sharing, token, async active => {
					current(active);
					const previous = entry.current;
					if (previous.common !== common || previous.chart !== chart) { stale(); }
					const { layer, inputs } = previous;
					if (inputs && (previous.id === survey.id || (previous.layer.retain || previous.missing) && sameInputs(inputs, survey, root))) {
						if (previous.id !== survey.id) { entry.current = { ...previous, id: survey.id }; }
						return entry;
					}
					const local = !inputs && !entry.retryTypes && (previous.id === survey.id || !layer.definitions.length);
					const result = prepare(local ? layer : await read(active), true);
					const updated = replace(entry, previous, result, active);
					// Keep good names, but do not promote the same unusable expansion on the next request.
					if (local && updated !== entry) { entry.retryTypes = true; }
					return updated;
				});
			current(token);
			const { inputs, layer } = result.current;
			if (inputs) {
				context.capture(root, inputs);
				await registerInputs(definitions ? fieldInputs(inputs, root, definitions) : inputs, reader);
			}
			if (!layer.retain) { context.incomplete(); }
			return layer.tables;
		};
		if (!entry.current.layer.complete) { context.incomplete(); }
		if (types) { return upgrade(types, token); }
		current(token);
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
