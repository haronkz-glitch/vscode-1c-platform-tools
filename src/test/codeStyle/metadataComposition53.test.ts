import { callbackEngine } from './callbackEngine';
import { sourceCalls } from './sourceCalls';
import { TargetSources, createConfigurationCache } from '../../features/codeStyle/execution/targetSources';
import { filePath } from '../../features/codeStyle/sources/project/projectSource';
import { Session } from 'node:inspector';
import type { Relations } from '../../features/codeStyle/sources/metadata/composition/metadataComposition';
import { createHostCache } from '../../features/codeStyle/cache/hostCache';
import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { CancellationTokenSource } from 'vscode';
import { fileUri } from '../../features/codeStyle/sources/project/projectSource';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import { composeQueryTables } from '../../features/codeStyle/sources/metadata/queries/queryMetadataComposition';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { fixture } from './composition53Fixture';
import { effective, environment, rule, token, type Environment } from './helpers';

const sale = 'Document.Sale', a = 'AccumulationRegister.A', b = 'AccumulationRegister.B';
const relation = 'documentPostingRegisters';
const attribute = (name: string) => ({ name, type: { types: ['xs:string'] }, objectBelonging: 'Own' });

suite('Code Style #53: состав и связи', () => {
	let e: Environment;
	setup(async () => { e = await environment(); });
	teardown(async () => e.cleanup());

	test('#71: исходящие связи читают только многослойный регистр', async () => {
		const { provider, add } = await fixture(e);
		const c = 'AccumulationRegister.C', d = 'AccumulationRegister.D';
		await add(sale, { document: { registerRecords: [a, b, c, d] } });
		const registers = await Promise.all([a, b, c, d].map(name => add(name, {})));
		await add(c, {}, 'x');
		const host = new TargetSources(e.project, e.target, provider, () => 0, createConfigurationCache());
		const calls = sourceCalls();
		const read = provider.read;
		const phases: number[] = [];
		provider.read = async (...args) => {
			phases.push(calls.roots());
			return read(...args);
		};
		try {
			const result = await provider.consumers.relations(e.project, e.target, sale, relation, 'outgoing',
				host['metadataConsumer']().fileVersion, token);
			assert.ok(result.status === 'ready');
			assert.deepEqual(result.objects.map(object => object.fullName), [a, b, c, d]);
			assert.deepEqual(phases, [0, 0, 0]);
			assert.equal(calls.roots(), 0);
			assert.deepEqual(registers.map(reg => calls.stat(filePath(reg.uri)!)), [0, 0, 1, 0]);
		} finally { calls.restore(); }
	});

	test('#71: входящие связи переиспользуют версии документов и индекс состава', async () => {
		const { provider, snapshot, add } = await fixture(e);
		const docs = await Promise.all([add(sale, {}), add(sale, {}, 'x'), add('Document.Other', {})]);
		const register = await add(a, {});
		const host = () => new TargetSources(e.project, e.target, provider, () => 0, createConfigurationCache());
		const reader = host()['metadataConsumer']().fileVersion;
		const calls = sourceCalls();
		try {
			await provider.composition.readGroup(e.project, snapshot, snapshot.byKey.get(docs[0].targetKey)!, reader, token);
			assert.equal(calls.roots(), 0);
			assert.deepEqual(docs.map(doc => calls.stat(filePath(doc.uri)!)), [1, 1, 0]);
			const other = host()['metadataConsumer']().fileVersion;
			const incoming = () => provider.consumers.relations(e.project, e.target, a, relation, 'incoming', other, token);
			calls.reset();
			assert.equal((await incoming()).status, 'ready');
			assert.equal(calls.roots(), 0);
			assert.deepEqual(docs.map(doc => calls.stat(filePath(doc.uri)!)), [1, 1, 1]);
			assert.equal(calls.stat(filePath(register.uri)!), 0);
			calls.reset();
			assert.equal((await incoming()).status, 'ready');
			assert.deepEqual(calls.stats(e.root), []);
			const another = host()['metadataConsumer']();
			assert.equal((await provider.consumers.relations(e.project, e.target, a, relation, 'incoming', another.fileVersion, token)).status, 'ready');
			assert.deepEqual(docs.map(doc => calls.stat(filePath(doc.uri)!)), [0, 0, 0]);
			assert.ok(docs.every(doc => another.group.uris.has(canonicalFileUri(doc.uri))));
		} finally { calls.restore(); }
	});

	test('Раскрытие CatalogRef перечисляет вид, CatalogRef.X ищет только имя', async () => {
		const { provider, add } = await fixture(e);
		await add('Catalog.X', {});
		await add('Catalog.Y', {});
		const rules = ['broad', 'single'].map(id => rule(id, {
			requires: ['metadata.resolveType'],
			async check({ metadata }) {
				const description = { types: [id === 'broad' ? 'cfg:CatalogRef' : 'cfg:CatalogRef.X'] };
				const value = await metadata.resolveType(description);
				assert.ok(value.status === 'ready' && value.complete);
				assert.deepEqual(value.type.alternatives.map(t => t.object?.name), id === 'broad' ? ['X', 'Y'] : ['X']);
				return [];
			},
		}));
		const { pairs } = await callbackEngine().checkTarget(e.project, e.target, new BslSourceProvider(provider),
			rules, { broad: effective, single: effective }, token, () => 0);
		for (const pair of pairs) {
			assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
			const usages = pair.dependencies.flatMap(dep => dep.usages ?? []);
			assert.equal(usages.some(u => u.reason === 'kind' && u.kind === 'Catalog'), pair.ruleId === 'broad');
			assert.equal(usages.some(u => u.reason === 'lookup' && u.name === 'catalog.x'), pair.ruleId === 'single');
		}
	});

	test('Общая входящая связь сохраняет неразрешённый конец у обоих читателей', async () => {
		const { provider, add } = await fixture(e);
		await add(sale, { document: { posting: 'ALLOW', registerRecords: [a, b] } });
		await add(a, {});
		const rules = ['first', 'other'].map(id => rule(id, {
			requires: ['metadata.relations'],
			async check({ metadata }) {
				const result = await metadata.relations(a, relation, 'incoming');
				assert.equal(result.status, 'ready');
				return [];
			},
		}));
		const { pairs } = await callbackEngine().checkTarget(e.project, e.target, new BslSourceProvider(provider),
			rules, { first: effective, other: effective }, token, () => 0);
		for (const pair of pairs) {
			assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
			const usages = pair.dependencies.flatMap(dep => dep.usages ?? []);
			assert.ok(usages.some(u => u.reason === 'lookup' && u.name === b.toLowerCase() && !u.candidates.length));
			assert.ok(usages.some(u => u.reason === 'kind' && u.kind === 'Document'));
		}
	});

	test('#65 M1: отбор на 20 000 объектах и новый состав с теми же ключами', async function () {
		this.timeout(10_000);
		const provider = (await fixture(e)).provider;
		for (const count of [339, 1]) {
			const { snapshot, add, selection, version } = await fixture(e);
			const register = 'AccountingRegister.Main';
			const owner = await add(sale, {});
			await add(register, {});
			const item = snapshot.byKey.get(owner.targetKey)!;
			for (let i = 0; i < 19_998; i++) {
				const kind = i % 250 === 0 ? 'ChartOfAccounts' : i % 100 === 1 ? 'CommonAttribute' : 'Catalog';
				const name = 'T' + i;
				snapshot.byKey.set(name, { target: item.target, object: { ...owner, kind, name, fullName: kind + '.' + name, targetKey: name } });
			}
			provider.composition.snapshot = async () => snapshot;
			let neighbors;
			for (let i = 1; i <= count; i++) {
				const accounting = i % 10 === 0;
				const result = await provider.consumers.queryObjects(e.project, e.target, accounting ? register : sale, version, token, {});
				assert.ok(result);
				neighbors ??= result.neighbors;
				assert.equal(result.neighbors, neighbors);
				assert.equal(result.common, undefined);
			}
			assert.deepEqual(selection(), [1, 20_000]);
		}
	});

	test('#65 M1: пропуск до отбора, пустой набор, слои, отмена и смена версии XML', async () => {
		const { provider, add, selection, version } = await fixture(e);
		await add(sale, {});
		await add(a, {});
		await add(a, { objectBelonging: 'Own' }, 'x');
		const query = (name: string) => provider.consumers.queryObjects(e.project, e.target, name, version, token, {});
		assert.equal(await query(a), undefined);
		assert.deepEqual(selection(), [0, 0]);
		assert.equal((await query(sale))?.common, undefined);
		assert.deepEqual(selection(), [1, 3]);

		const layered = await fixture(e);
		await layered.add(sale, {});
		const first = await layered.add('CommonAttribute.First', {});
		const adopted = await layered.add('CommonAttribute.First', {}, 'x');
		const second = await layered.add('CommonAttribute.Second', { objectBelonging: 'Own' }, 'y');
		const read = (cancellation = token) => layered.provider.consumers.queryObjects(e.project, e.target, sale, layered.version, cancellation, {});
		const cancelled = new CancellationTokenSource();
		try {
			cancelled.cancel();
			await assert.rejects(read(cancelled.token), { code: 'cancelled' });
		} finally { cancelled.dispose(); }
		const expected = [first, adopted, second].map(object => object.uri);
		for (const changed of [false, true]) {
			if (changed) { await e.write(adopted.targetKey + '.xml', '<changed/>'); }
			layered.checks.length = layered.reads.length = 0;
			const result = await read();
			assert.deepEqual([...result!.common!.values()].flatMap(group => group?.layers.map(layer => layer.item.object.uri)), expected);
			assert.deepEqual(layered.checks, expected);
			if (changed) { assert.deepEqual(layered.reads, [adopted.targetKey]); }
		}
		assert.deepEqual(layered.selection(), [1, 4]);
	});

	test('#65 M1: старый состав освобождается при живом потребителе', async () => {
		const { provider } = await fixture(e);
		async function release() {
			const { snapshot, add, version } = await fixture(e);
			await add(sale, {});
			await add('CommonAttribute.Field', {});
			provider.composition.snapshot = async () => snapshot;
			assert.ok(await provider.consumers.queryObjects(e.project, e.target, sale, version, token));
			return new WeakRef(snapshot);
		}
		const previous = await release();
		provider.composition.snapshot = async () => undefined;
		const session = new Session();
		session.connect();
		try {
			await new Promise<void>(resolve => setImmediate(resolve));
			await new Promise<void>((resolve, reject) => session.post('HeapProfiler.collectGarbage', error => error ? reject(error) : resolve()));
			assert.equal(previous.deref(), undefined);
			assert.equal(await provider.consumers.queryObjects(e.project, e.target, sale, async () => '', token), undefined);
		} finally { session.disconnect(); }
	});

	test('Независимый потребитель на локальном стенде и в Worker, оба порядка слоёв и выборок', async function () {
		this.timeout(30_000);
		const path = fixturePath('codeStyle', 'issue53-composition.cjs');
		const script = createRequire(__filename)(path) as RuleDefinition;
		const id = script.id;
		const bindings = new Map([[id, { id, kind: 'module' as const, definitionRevision: 1, path, fingerprint: fingerprint(path) }]]);
		const pool = new WorkerPool(fixturePath('..', '..', '..', 'out/codeStyle/worker.js'), 1);
		try {
			await pool.start();
			for (const reverse of [true, false]) {
				const { add, provider } = await fixture(e);
				await add(a, {}); await add(b, {});
				await add(sale, { document: { posting: 'DENY', registerRecords: [a] }, attributes: [attribute('Value')],
					tabularSections: [{ name: 'Rows', attributes: [attribute('uuid')] }, { name: 'Document' }] });
				for (const layer of reverse ? ['y', 'x'] : ['x', 'y']) {
					const table = { name: 'Rows', objectBelonging: 'Adopted', extendedConfigurationObject: layer, attributes: [attribute(layer)] };
					await add(sale, layer === 'x' ? {
						document: { posting: 'ALLOW', registerRecords: [b], propertyStates: { posting: 'Extended' } }, tabularSections: [table],
					} : { document: { registerRecords: [] }, attributes: [{ name: 'Value', objectBelonging: 'Adopted',
						extendedConfigurationObject: 'X', ExtendedConfigurationObject: 'Y',
						type: { types: ['xs:decimal'] }, propertyStates: { type: 'Extended' } }], tabularSections: [table,
						{ name: 'Document', objectBelonging: 'Adopted', attributes: [attribute('Posting')] }] }, layer);
				}
				const engine = callbackEngine();
				const run = (worker: boolean) => engine.checkTarget(e.project, e.target, new BslSourceProvider(provider), [script],
					{ [id]: { ...effective, options: { reverse } } }, token, () => 0, undefined, undefined,
					worker ? { runId: 'issue53-' + reverse, bindings, pool, dispatch: (_token, start) => start() } : undefined);
				const host = await run(false);
				assert.equal(host.pairs[0].status, 'completed', JSON.stringify(host.pairs[0].error));
				assert.deepEqual((await run(true)).pairs, host.pairs);
			}
		} finally { await pool.dispose(); }
	});

	test('Разные UUID заимствований одной ТЧ не доказывают добавленные поля', async () => {
		const { provider, add, version, checks } = await fixture(e);
		const name = 'Rows';
		await add(sale, { document: { registerRecords: [] }, tabularSections: [{ name, attributes: [attribute('uuid')] }] });
		for (const id of ['x', 'y']) {
			await add(sale, { document: { registerRecords: [] }, tabularSections: [{ name, objectBelonging: 'Adopted',
				extendedConfigurationObject: id, attributes: [attribute(id)] }] }, id);
		}
		const props = await provider.readMetadataProperties(e.project, e.target, sale, version, token);
		const result = await provider.readMetadataMembers(e.project, e.target, sale, name, version, token, undefined,
			{ select: 'presence', names: ['uuid', 'X', 'Y'] });
		assert.ok(props.status === 'ready' && result.status === 'ready' && 'fields' in result);
		assert.deepEqual([props.complete, ...result.fields.map(field => field.alternatives[0].state)], [false, 'present', 'unknown', 'unknown']);
		assert.equal(new Set(checks).size, 3);
	});

	test('База и оба представления ссылок проверяются совместно у ТЧ, поля и объекта', async () => {
		for (const reverse of [false, true]) {
			const { provider, add, version, snapshot } = await fixture(e);
			const own = (name: string) => ({ name, uuid: 'X', attributes: [attribute('Base')] });
			const base = await add(sale, { scalars: { UUID: 'base' }, document: { registerRecords: [a] },
				tabularSections: [own('Known'), { ...own('Inconsistent'), UUID: 'Y' }, { name: 'Unknown' }],
				attributes: [{ ...attribute('Field'), uuid: 'X' }, attribute('Neighbor')] });
			for (const layer of reverse ? ['y', 'x'] : ['x', 'y']) {
				const adopted = { objectBelonging: 'Adopted', extendedConfigurationObject: layer };
				await add(sale, { document: { registerRecords: [] }, extendedConfigurationObject: 'BASE',
					attributes: [{ ...adopted, name: 'Field', scalars: { ExtendedConfigurationObject: 'Y' },
						type: { types: ['xs:decimal'] }, propertyStates: { type: 'Extended' } }],
					tabularSections: ['Known', 'Inconsistent', 'Unknown'].map(name => ({ ...adopted, name,
						extendedConfigurationObject: name === 'Unknown' ? 'X' : layer, attributes: [attribute(layer)] })) }, layer);
			}
			const item = snapshot.byKey.get(base.targetKey)!;
			const group = await provider.composition.readGroup(e.project, snapshot, item, version, token);
			const tables = await composeQueryTables(item, async ({ object: owner }) => ['Known', 'Inconsistent', 'Unknown'].map(section => ({
				owner, object: sale, objectKind: 'Document', name: sale + '.' + section, kind: 'tabularSection', parameters: [],
				complete: true, fields: owner === base && section === 'Unknown' ? [] : [{ name: owner === base ? 'Base' : owner.sourceKey, kind: 'attribute' }],
			})), group);
			for (const [section, names] of [['Known', ['Base', 'x']], ['Inconsistent', ['Base']], ['Unknown', ['x', 'y']]] as const) {
				const members = await provider.readMetadataMembers(e.project, e.target, sale, section, version, token);
				assert.ok(members.status === 'ready' && 'members' in members);
				assert.deepEqual(members.members.map(member => member.name).sort(), names);
				const table = tables?.find(table => table.name.endsWith('.' + section));
				assert.deepEqual(table?.fields.map(field => field.name).sort(), names);
			}
			const fields = await provider.readMetadataMembers(e.project, e.target, sale, undefined, version, token);
			assert.ok(fields.status === 'ready' && 'members' in fields);
			const type = fields.members.find(field => field.name === 'Field')?.type;
			assert.deepEqual(type?.declaration.types, ['xs:string']);
			assert.equal(type?.complete, false);
			assert.ok(type?.incomplete.some(issue => issue.reason.includes('attributes["field"].uuid')));
			assert.equal(fields.members.find(field => field.name === 'Neighbor')?.type.complete, true);
			const selected = await provider.readMetadataMembers(e.project, e.target, sale, undefined, version, token, undefined,
				{ select: 'types', names: ['Field', 'Neighbor'] });
			assert.ok(selected.status === 'ready' && 'select' in selected && selected.select === 'types');
			assert.deepEqual(selected.fields.map(item => [item.alternatives[0].state, item.complete]), [['present', false], ['present', true]]);
			const main = await composeQueryTables(item, async ({ object: owner }) => [{
				owner, object: sale, objectKind: 'Document', name: sale, kind: 'main', parameters: [], complete: true,
				fields: ['Field', 'Neighbor'].map(name => ({ name, kind: 'attribute', type: { types: ['xs:string'] } })),
			}], group);
			assert.ok(main);
			assert.deepEqual(main[0].fields.map(field => field.name), ['Field', 'Neighbor']);
			for (const field of main[0].fields) {
				const result = await provider.queryMetadata.fieldType(e.project, e.target, main[0], field, version, token);
				assert.ok(result.status === 'ready');
				assert.deepEqual(result.type, fields.members.find(member => member.name === field.name)?.type);
			}
		}
	});

	test('document.posting не перекрывается полем Document.Posting', async () => {
		const { provider, add, version } = await fixture(e);
		await add(sale, { document: { posting: 'DENY', registerRecords: [] }, tabularSections: [{ name: 'Document' }] });
		await add(sale, { document: { posting: 'ALLOW', registerRecords: [], propertyStates: { posting: 'Extended' } } }, 'x');
		await add(sale, { document: { registerRecords: [] }, tabularSections: [{ name: 'Document', objectBelonging: 'Adopted',
			attributes: [attribute('Posting')] }] }, 'y');
		const props = await provider.readMetadataProperties(e.project, e.target, sale, version, token, undefined, { select: ['document.posting'] });
		assert.ok(props.status === 'ready');
		assert.deepEqual([props.properties?.document?.posting, props.propertyOrigins?.['document.posting']?.sourceKey], ['ALLOW', 'x']);
	});

	test('Одноимённый собственный документ не считается заимствованием', async () => {
		const { provider, add, version } = await fixture(e);
		const base = await add(sale, { document: { registerRecords: [a] } });
		const other = await add(sale, { objectBelonging: 'Own', document: { registerRecords: [b] } }, 'x');
		const ambiguous = await provider.readMetadataProperties(e.project, e.target, sale, version, token);
		assert.equal(ambiguous.status, 'skipped');
		for (const [object, register] of [[base, a], [other, b]] as const) {
			const props = await provider.readMetadataProperties(e.project, e.target, object, version, token);
			assert.ok(props.status === 'ready' && !props.complete);
			assert.deepEqual(props.properties?.document?.registerRecords, [register]);
			const local = await provider.readMetadataProperties(e.project, e.target, { ...object, view: 'local' }, version, token);
			assert.ok(local.status === 'ready' && local.complete);
			assert.deepEqual(local.properties?.document?.registerRecords, [register]);
		}
	});

	test('Отдельное изменение свойства или поля не переносит происхождение на Posted', async () => {
		for (const changed of ['property', 'field']) {
			const { provider, add, version, snapshot } = await fixture(e);
			const base = await add(sale, { document: { posting: 'DENY', registerRecords: [] }, tabularSections: [{ name: 'Document' }] });
			const extension = await add(sale, changed === 'property'
				? { document: { posting: 'ALLOW', registerRecords: [], propertyStates: { posting: 'Extended' } } }
				: { document: { registerRecords: [] }, tabularSections: [{ name: 'Document', objectBelonging: 'Adopted',
					attributes: [attribute('Posting')] }] }, 'x');
			const props = await provider.readMetadataProperties(e.project, e.target, sale, version, token);
			assert.ok(props.status === 'ready');
			assert.equal(props.propertyOrigins?.['document.posting'], changed === 'property' ? extension : undefined);
			const item = snapshot.byKey.get(base.targetKey)!;
			const group = await provider.composition.readGroup(e.project, snapshot, item, version, token);
			const tables = await composeQueryTables(item, async ({ object: owner }) => [{
				owner, object: sale, objectKind: 'Document', name: sale, kind: 'main', parameters: [], complete: true,
				fields: [{ name: 'Проведен', nameEn: 'Posted', kind: 'standard', source: owner.sourceKey }],
			}], group);
			assert.equal(tables?.[0].fields[0]?.source, changed === 'property' ? 'x' : 'cf');
		}
	});

	test('Исходящие связи используют только документ и его регистры', async () => {
		const { provider, add, version, checks, reads } = await fixture(e);
		await add(sale, { document: { registerRecords: [a] } });
		await add(sale, { document: { registerRecords: [b, a.toLowerCase()] } }, 'x');
		await add(a, {}); await add(b, {});
		await add('Document.Other', { document: { registerRecords: [] } });
		const outgoing = await provider.readMetadataRelations(e.project, e.target, sale, relation, 'outgoing', version, token);
		assert.deepEqual([checks.length, reads.length], [2, 2]);
		assert.ok(outgoing.status === 'ready' && outgoing.complete);
		const props = await provider.readMetadataProperties(e.project, e.target, sale, version, token);
		assert.ok(props.status === 'ready' && props.complete);
		assert.deepEqual([props.properties?.document?.registerRecords, outgoing.objects.map(object => object.fullName),
			checks.some(uri => uri.includes('Other'))], [[a, b], [a, b], false]);
		const dirty = (uri: string) => uri.includes('Other') ? Promise.reject(new Error('dirtySource')) : version(uri);
		assert.deepEqual(await provider.readMetadataRelations(e.project, e.target, sale, relation, 'outgoing', dirty, token), outgoing);
		await assert.rejects(provider.readMetadataRelations(e.project, e.target, a, relation, 'incoming', dirty, token), /dirtySource/u);
	});

	test('Запрос флага не читает списки движений', async () => {
		const { provider, add, version, snapshot } = await fixture(e);
		let lists = 0;
		await add(sale, { document: { posting: 'ALLOW', get registerRecords() { lists++; return [a]; } } });
		await add(sale, { document: { posting: 'DENY', propertyStates: { posting: 'Extended' },
			get registerRecords() { lists++; return [b]; } } }, 'x');
		const props = await provider.readMetadataProperties(e.project, e.target, sale, version, token, undefined,
			{ select: ['document.posting'] });
		assert.ok(props.status === 'ready' && props.complete);
		assert.deepEqual([lists, !!snapshot.relations.peekReady('documentPostingRegisters'), props.properties?.document?.posting], [0, false, 'DENY']);
	});

	test('После отказа чтения документа другое правило повторяет тот же запрос регистратора', async () => {
		const { provider, add } = await fixture(e);
		const doc = await add(sale, { document: { registerRecords: [a] } });
		await add(a, {});
		const read = provider.read;
		let attempts = 0;
		provider.read = async (...args) => {
			if (args[1].uri === doc.uri && !attempts++) { throw new Error('Temporary failure'); }
			return read(...args);
		};
		const scripts = ['first', 'retry'].map(id => rule(id, { requires: ['metadata.members'], async check({ metadata }) {
			const result = await metadata.members(a, { select: 'types', names: ['Recorder'] });
			assert.ok(result.status === 'ready' && result.complete);
			return [];
		} }));
		const { pairs } = await callbackEngine().checkTarget(e.project, e.target, new BslSourceProvider(provider), scripts,
			{ first: effective, retry: effective }, token, () => 0);
		assert.match(pairs[0].error?.message ?? '', /Temporary failure/u);
		assert.deepEqual([attempts, pairs[1].status, pairs[1].dependencies.some(dep => dep.uri === canonicalFileUri(doc.uri))], [2, 'completed', true]);
	});

	test('Список имён сохраняет неподтверждённое имя, но не исключённый слой', async () => {
		const { provider, add, version, checks } = await fixture(e);
		const missing = 'InformationRegister.Missing';
		await add(sale, { uuid: 'base', document: { registerRecords: [a, missing] } });
		const invalid = await add(sale, { extendedConfigurationObject: 'base', ExtendedConfigurationObject: 'other',
			document: { registerRecords: [b] } }, 'x');
		await add(sale, { document: {} }, 'y');
		await add(a, {}); await add(b, {});
		const props = await provider.readMetadataProperties(e.project, e.target, sale, version, token);
		assert.ok(props.status === 'ready' && !props.complete);
		assert.ok(props.provenance?.issues.includes('uuid-mismatch:x') && checks.includes(invalid.uri));
		assert.deepEqual(props.properties?.document?.registerRecords, [a, missing]);
		const outgoing = await provider.readMetadataRelations(e.project, e.target, sale, relation, 'outgoing', version, token);
		assert.ok(outgoing.status === 'ready' && !outgoing.complete);
		assert.deepEqual(outgoing.objects.map(object => object.fullName), [a]);
		const local = await provider.readMetadataProperties(e.project, e.target, { ...invalid, view: 'local' }, version, token);
		assert.ok(local.status === 'ready' && local.complete);
		assert.deepEqual(local.properties?.document?.registerRecords, [b]);
		const incoming = await provider.readMetadataRelations(e.project, e.target, a, relation, 'incoming', version, token);
		assert.ok(incoming.status === 'ready' && !incoming.complete);
		assert.deepEqual(incoming.objects.map(object => object.fullName), [sale]);
	});

	test('Тип регистратора и зависимости одного факта при двух запросах', async () => {
		const { provider, add, version, checks, snapshot } = await fixture(e);
		const doc = await add(sale, { document: { registerRecords: [a] } });
		const register = await add(a, {});
		const metadataTarget = {};
		const field = { kind: 'standard', nameEn: 'Recorder', name: 'Регистратор' };
		const table = { owner: register, kind: 'main' as const, name: a, object: a, objectKind: register.kind,
			fields: [field], parameters: [], complete: true };
		const direct = await provider.queryMetadata.fieldType(e.project, e.target, table, { ...field, type: { types: ['xs:string'] } }, version, token);
		assert.ok(direct.status === 'ready' && direct.complete);
		await add('InformationRegister.Other', { register: { writeMode: 'INDEPENDENT' }, attributes: [attribute('Recorder')] });
		await provider.readMetadataMembers(e.project, e.target, 'InformationRegister.Other', undefined, version, token, undefined,
			{ select: 'types', names: ['Recorder'] });
		for (const selection of [{ select: 'names' }, { select: 'presence', names: ['Recorder'] }, { select: 'types', names: ['Active'] }] as const) {
			await provider.readMetadataMembers(e.project, e.target, a, undefined, version, token, { metadataTarget }, selection);
		}
		assert.deepEqual([!!snapshot.relations.peekReady('documentPostingRegisters'), checks.includes(doc.uri)], [false, false]);
		const failed = (uri: string) => uri === doc.uri ? Promise.reject(new Error('test failure')) : version(uri);
		await assert.rejects(provider.readMetadataMembers(e.project, e.target, a, undefined, failed, token, { metadataTarget },
			{ select: 'types', names: ['Recorder'] }), /test failure/u);
		let first;
		for (const name of ['Recorder', 'Регистратор']) {
			const reader = new TargetSources(e.project, e.target, provider, () => 0, createConfigurationCache())['metadataConsumer']();
			const result = await provider.readMetadataMembers(e.project, e.target, a, undefined, reader.fileVersion, token,
				{ metadataTarget }, { select: 'types', names: [name] });
			assert.ok(result.status === 'ready' && 'select' in result && result.select === 'types');
			const type = result.fields[0].alternatives[0].member?.type;
			assert.deepEqual([type?.complete, type?.alternatives.map(value => value.object?.fullName), reader.group.uris.has(canonicalFileUri(doc.uri)),
				!!snapshot.relations.peekReady('documentPostingRegisters')], [true, [sale], true, true]);
			first ??= type;
			assert.equal(type, first);
		}
		const query = await provider.queryMetadata.fieldType(e.project, e.target, table, field, version, token);
		assert.ok(query.status === 'ready');
		assert.deepEqual(query.type, first);
		const conflict = await provider.queryMetadata.fieldType(e.project, e.target, table,
			{ ...field, type: { types: ['xs:string'], typeIds: ['unknown-id'] } }, version, token);
		assert.ok(conflict.status === 'ready' && !conflict.complete);
		assert.deepEqual(conflict.type.alternatives.map(alt => alt.name), ['xs:string', 'cfg:DocumentRef.Sale']);
	});

	test('Входящие переиспользуют обход внутри одного запроса и повторяют учёт зависимостей у другого', async () => {
		const { provider, add, version, checks, reads } = await fixture(e);
		const doc = await add(sale, { document: { registerRecords: [a, b] } });
		await add('Document.Other', { document: { registerRecords: [b] } });
		await add(a, {}); await add(b, {});
		const consumer = {};
		for (const ref of [a, b]) {
			const result = await provider.readMetadataRelations(e.project, e.target, ref, relation, 'incoming', version, token, consumer);
			assert.ok(result.status === 'ready' && result.complete);
			assert.equal(result.objects.length, ref === a ? 1 : 2);
		}
		assert.deepEqual([checks.length, reads.length], [4, 2]);
		checks.length = 0;
		await provider.readMetadataRelations(e.project, e.target, b, relation, 'incoming', uri => version(uri), token, consumer);
		assert.deepEqual([checks.includes(doc.uri), checks.length, reads.length], [true, 2, 2]);
	});

	test('На одной цели входящие разных снимков и узкие запросы не обмениваются зависимостями', async () => {
		const { provider, add, snapshot } = await fixture(e);
		const base = await add(sale, { document: { posting: 'ALLOW', registerRecords: [a] } });
		const layer = await add(sale, { document: { registerRecords: [b] } }, 'x');
		const other = await add('Document.Other', { document: { registerRecords: [] } }, 'y');
		const first = await add(a, {}), second = await add(b, {});
		const local = { ...snapshot, documents: snapshot.documents.filter(item => item.object.sourceKey === 'cf'),
			relations: createHostCache<string, Relations>(), consumers: new WeakMap() };
		const snapshotFor = provider.composition.snapshot;
		provider.composition.snapshot = async (...args) => {
			const composed = await snapshotFor(...args);
			const ref = args[5];
			return typeof ref === 'object' && ref.view === 'local' ? local : composed;
		};
		const scripts = ['composed', 'local', 'narrow'].map(id => rule(id, {
			requires: ['metadata.relations', 'metadata.properties', 'metadata.members'],
			async check({ metadata }) {
				if (id === 'narrow') {
					await metadata.properties(sale, { select: ['document.posting'] });
					await metadata.relations(sale, relation, 'outgoing');
					await metadata.members(first, { select: 'presence', names: ['Recorder'] });
				} else {
					const ref = id === 'local' ? { ...second, view: 'local' as const } : second;
					const result = await metadata.relations(ref, relation, 'incoming');
					assert.ok(result.status === 'ready');
					assert.deepEqual(result.objects.map(object => object.fullName), id === 'local' ? [] : [sale]);
				}
				return [];
			},
		}));
		const { pairs } = await callbackEngine().checkTarget(e.project, e.target, new BslSourceProvider(provider), scripts,
			{ composed: effective, local: effective, narrow: effective }, token, () => 0);
		const expected = [[base, layer, other], [base], [base, layer, first]];
		assert.deepEqual(pairs.map(pair => pair.status), ['completed', 'completed', 'completed']);
		assert.deepEqual(pairs.map(pair => new Set(pair.dependencies.map(dep => dep.uri))),
			expected.map(objects => new Set([canonicalFileUri(fileUri(snapshot.roots[0].entry)), ...objects.map(object => canonicalFileUri(object.uri))])));
	});

	test('Отмена потребителя и временный отказ не мешают следующему правилу получить связи', async () => {
		for (const cancel of [false, true]) {
			const { provider, add } = await fixture(e);
			const doc = await add(sale, { document: { registerRecords: [a, b] } });
			await add(a, {}); await add(b, {});
			const first = new CancellationTokenSource();
			const read = provider.read;
			let attempts = 0;
			provider.read = async (...args) => {
				if (!attempts++) {
					if (!cancel) { throw new Error('Temporary failure'); }
					first.cancel();
				}
				return read(...args);
			};
			const scripts = ['first', 'second'].map(id => rule(id, { requires: ['metadata.relations'], async check({ metadata }) {
				const result = await metadata.relations(id === 'first' ? a : b, relation, 'incoming');
				assert.ok(result.status === 'ready' && result.complete);
				assert.deepEqual(result.objects.map(object => object.fullName), [sale]);
				return [];
			} }));
			try {
				const { pairs } = await callbackEngine().checkTarget(e.project, e.target, new BslSourceProvider(provider), scripts,
					{ first: effective, second: effective }, token, () => 0, id => id === 'first' ? first.token : token);
				assert.deepEqual(pairs.map(pair => pair.status), [cancel ? 'cancelled' : 'error', 'completed']);
				assert.equal(attempts, cancel ? 1 : 2);
				assert.ok(pairs[1].dependencies.some(dep => dep.uri === canonicalFileUri(doc.uri)));
			} finally { first.dispose(); }
		}
	});

	test('Пустой и неполный набор регистраторов оставляет неизвестность', async () => {
		const { provider, add, version } = await fixture(e);
		await add(a, {}); await add(b, {});
		await add(sale, { document: { registerRecords: [a] } });
		await add('Document.Other', { document: {} });
		for (const ref of [a, b]) {
			const result = await provider.readMetadataMembers(e.project, e.target, ref, undefined, version, token);
			assert.ok(result.status === 'ready' && 'members' in result);
			const type = result.members.find(member => member.aliases.includes('Recorder'))?.type;
			assert.ok(type && !type.complete && type.incomplete.length);
			assert.deepEqual(type.alternatives.map(alt => alt.object?.fullName), ref === a ? [sale] : []);
		}
	});

	test('Один общий реквизит не требует перебора остальных групп', async () => {
		const { provider, add, version, groups, reads } = await fixture(e);
		await add(sale, {});
		for (let i = 0; i < 20; i++) {
			await add('CommonAttribute.Field' + i, { commonAttribute: { autoUse: 'USE', type: { types: ['xs:string'] } } });
		}
		for (const select of ['presence', 'types'] as const) {
			const result = await provider.readMetadataMembers(e.project, e.target, sale, undefined, version, token,
				undefined, { select, names: ['field2'] });
			assert.ok(result.status === 'ready' && result.complete);
		}
		assert.deepEqual([groups(), reads.length], [0, 2]);
	});

	test('#125: выборки реквизитов делят разметку только на подтверждённой версии и в одном представлении', async () => {
		const { provider, add, version, checks, reads } = await fixture(e);
		const object = await add(sale, {});
		const consumer = { metadataTarget: {} };
		let visits = 0, changed = false;
		const read = provider.read;
		provider.read = async (...args) => {
			const result = await read(...args);
			assert.equal(result.kind, 'metadata');
			assert.ok(result.dto);
			return { ...result, dto: { ...result.dto, get attributes() {
				visits++;
				return [attribute(changed ? 'UpdatedField' : 'OriginalField')];
			} } };
		};
		const names = ['OriginalField', 'UpdatedField'];
		const project = (select: 'presence' | 'types', view?: 'local') => provider.readMetadataMembers(e.project, e.target,
			{ ...object, view }, undefined, version, token, consumer, { select, names });
		const presence = await project('presence');
		assert.ok(presence.status === 'ready' && 'select' in presence && presence.select === 'presence');
		assert.deepEqual(presence.fields.map(field => field.alternatives.map(item => item.state)), [['present'], ['absent']]);
		const initialVisits = visits;
		assert.ok(initialVisits > 0);
		const types = await project('types');
		assert.ok(types.status === 'ready' && 'select' in types && types.select === 'types');
		assert.deepEqual(types.fields.map(field => field.alternatives.map(item => item.state)), [['present'], ['absent']]);
		assert.equal(visits, initialVisits);
		assert.equal(reads.length, 1);
		assert.deepEqual(checks.filter(uri => uri === object.uri), [object.uri, object.uri]);
		const local = await project('presence', 'local');
		assert.ok(local.status === 'ready' && 'select' in local && local.select === 'presence');
		assert.equal(visits, initialVisits * 2);
		changed = true;
		await e.write(object.targetKey + '.xml', 'descriptor version two');
		const current = await project('presence');
		assert.ok(current.status === 'ready' && 'select' in current && current.select === 'presence');
		assert.deepEqual(current.fields.map(field => field.alternatives.map(item => item.state)), [['absent'], ['present']]);
		assert.equal(visits, initialVisits * 3);
		assert.equal(reads.length, 2);
		assert.deepEqual(checks.filter(uri => uri === object.uri), Array(4).fill(object.uri));
	});
});
