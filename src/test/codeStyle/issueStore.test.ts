import { TargetSources, createConfigurationCache } from '../../features/codeStyle/execution/targetSources';
import { TargetInputs } from '../../features/codeStyle/sources/freshness/inputs';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import syncFs from 'node:fs';
import type { Usage, ListProjection } from '../../features/codeStyle/contracts/inputs';
import { packDescriptor, unpackDescriptor, unpackInventorySlice } from '../../features/codeStyle/workers/inventorySlice';
import { inventoryChange } from '../../features/codeStyle/sources/project/metadataFilePaths';
import * as assert from 'node:assert';
import fs from 'node:fs/promises';
import { mock } from 'node:test';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { withFacts, issuedTicket, environment, type Environment, deferred } from './helpers';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import { fileUri, sourceRoots } from '../../features/codeStyle/sources/project/projectSource';
import { canonicalFileUri, projectKeyOf, targetKeyOf } from '../../features/codeStyle/core/identity';
import { RuleRegistry } from '../../features/codeStyle/core/ruleCatalog/ruleRegistry';
import { IssueStore, type CommitEntry } from '../../features/codeStyle/core/issueStore';
import { registerRules } from '../../features/codeStyle/rules/registerRules';
import type { ScanResult } from '../../features/codeStyle/core/types';
// Observe one target without retaining a reference to the mutable event payload.
function observeTargetChanges(store: IssueStore, targetUri: string) {
	const changes: { reason: string; uris: string[] }[] = [];
	const uri = canonicalFileUri(targetUri);
	const subscription = store.onDidChange(change => changes.push({ reason: change.reason, uris: [...change.uris] }));
	let from = 0;
	return {
		mark() { from = changes.length; },
		check(reason: string) {
			assert.deepStrictEqual(changes.slice(from).filter(change => change.reason === reason), [{ reason, uris: [uri] }]);
			from = changes.length;
		},
		assertUris(allowEmpty = false) {
			assert.ok(changes.every(change => allowEmpty ? change.uris.every(item => item === uri) : change.uris.includes(uri)));
		},
		dispose: () => subscription.dispose(),
	};
}
suite('Code Style: хранилище', () => {
	let e: Environment;
	setup(async () => { e = await environment(); });
	teardown(async () => { await e.cleanup(); });
	for (const kind of ['bsl', 'metadata'] as const) {
		test('#73: приём без файловых операций, проверка исходных фактов — ' + kind, async () => {
			const { store } = e;
			const configurationFile = path.join(e.dir, 'Configuration.xml'), objectFile = await e.write('Target.xml');
			const configurationVersion = await persistedVersion(fileUri(configurationFile));
			const targetVersion = await persistedVersion(fileUri(objectFile));
			const target = kind === 'bsl' ? e.target : { ...e.target, uri: fileUri(objectFile), sourceKind: kind,
				metadata: { objectFile, targetVersion, configurationFile, configurationVersion } };
			const dependencies = [{ uri: fileUri(path.join(e.dir, 'Absent.json')), version: null, generation: 0 },
				{ uri: fileUri(configurationFile), version: configurationVersion, generation: 0 }];
			const base = await e.ticket();
			const input = { ...base, target, dependencies, sourceVersion: kind === 'bsl' ? base.sourceVersion : targetVersion };
			const sourceTarget = { ...target, sourceVersion: input.sourceVersion };
			const inputs = new TargetInputs(input.project, sourceTarget, () => 0);
			inputs.initialFacts();
			inputs.known(sourceTarget.uri, input.sourceVersion);
			for (const dependency of dependencies) { inputs.known(dependency.uri, dependency.version); }
			const ticket = { ...input, target: sourceTarget, inputProof: inputs.proof(input) };
			const accept = kind === 'bsl' ? store.commitTarget.bind(store) : store.commitMetadata.bind(store);
			const sources = new TargetSources(ticket.project, ticket.target, new BslSourceProvider(),
				inputs, createConfigurationCache());
			const spies = [];
			const workspaceFs = { ...vscode.workspace.fs };
			const getter = mock.getter(vscode.workspace, 'fs', () => workspaceFs);
			try {
				for (const api of [syncFs, fs, workspaceFs]) {
					for (const name of Object.keys(api).filter(key =>
						/^(stat|statfs|lstat|fstat|realpath|read|readFile|readlink|readDirectory|readdir|open|opendir|access|exists|createReadStream)(Sync)?$/.test(key))) {
						spies.push({ name, spy: mock.method(api as unknown as Record<string, () => unknown>, name) });
					}
				}
				const collected = await sources.dependencies({ ruleId: ticket.ruleId, status: 'completed', issues: [],
					sourceVersion: ticket.sourceVersion, definitionRevision: 1, settingsRevision: 'r1', usedInputs: [],
					usedRelatedUris: dependencies.map(dep => canonicalFileUri(dep.uri)) });
				assert.deepStrictEqual(collected.map(dep => dep.version), [null, configurationVersion]);
				for (const invalid of [{ inputProof: undefined }, { inputProof: {} as typeof ticket.inputProof },
					{ sequence: 2 }, { runId: 'foreign' }, { project: { ...ticket.project } },
					{ target: { ...target, sourceKey: 'foreign' } }, { sourceVersion: 'wrong' },
					{ dependencies: [{ ...dependencies[0], version: 'wrong' }] },
					...target.metadata ? [{ target: { ...target, metadata: { ...target.metadata, configurationVersion: 'wrong' } } }] : []]) {
					assert.ok(!await store.commit({ ...ticket, ...invalid }, []));
					assert.ok(!await store.deactivatePair({ ...ticket, ...invalid }));
				}
				assert.ok(await store.commit(ticket, []));
				assert.ok(await store.deactivatePair(ticket));
				for (const status of ['completed', 'skipped'] as const) {
					const result = await accept([{ ticket, status, issues: [] },
						{ ticket: { ...ticket, ruleId: 'test-b' }, status: 'skipped', issues: [] }]);
					assert.deepStrictEqual(result.map(pair => pair.applied), [true, true]);
				}
				store.invalidateUri(target.uri);
				const stale = await accept([{ ticket, status: 'completed', issues: [] }, {
					ticket: { ...ticket, ruleId: 'test-b' }, status: 'cancelled', issues: [],
				}]);
				assert.deepStrictEqual(stale.map(pair => pair.applied), [false, false]);
				assert.deepStrictEqual(spies.filter(({ spy }) => spy.mock.callCount()).map(({ name }) => name), []);
			} finally { getter.mock.restore(); for (const { spy } of spies) { spy.mock.restore(); } }
		});
	}

	for (const single of [true, false]) {
		test('#73: новый metadata partial другого правила защищает покрытие, одиночный приём ' + single, async () => {
			const { store, project } = e;
			const objectFile = await e.write('Test.xml'), configurationFile = path.join(e.dir, 'Configuration.xml');
			const uri = fileUri(objectFile), root = fileUri(configurationFile);
			const configurationVersion = await persistedVersion(root), targetVersion = await persistedVersion(uri);
			const target = { ...e.target, sourceKind: 'metadata' as const, uri, metadata: {
				objectFile, configurationFile, targetVersion, configurationVersion,
			} };
			const shared = fileUri(await e.write('Shared.xml'));
			const prepare = async (sequence: number, ruleId: string) => withFacts({
				...await e.ticket(sequence, ruleId), target, sourceVersion: targetVersion, dependencies: [
					{ uri: root, generation: 0, version: configurationVersion },
					{ uri: shared, generation: 0, version: await persistedVersion(shared) },
				],
			});
			const older = await prepare(1, 'test-a');
			store.setRuleRevisions(project.key, { third: 'r1' });
			assert.ok(await store.commit({ ...older, ruleId: 'third' }, []));
			await e.write('Shared.xml', 'new');
			const newer = await prepare(2, 'test-b');
			const accept = async (ticket: typeof older) => single ? store.commit(ticket, [], ['field']) :
				(await store.commitMetadata([{ ticket, status: 'completed', issues: [], checkedPropertyKeys: ['field'] }]))[0].applied;
			assert.ok(await accept(newer));
			const revision = store.resultRevision(project.key);
			assert.equal(await accept(older), false);
			assert.equal(store.resultRevision(project.key), revision);
			assert.deepStrictEqual(store.getPairStates({ status: 'current' }).map(p => p.ruleId), ['test-b']);
		});
	}

	test('#96: OFF/ON восстанавливает только подтверждённые пары, не создавая нового выполнения', async () => {
		const { store, project: { key } } = e;
		const evidence = (enabled: boolean) => ({ enabled, semanticRevision: 'same-options', reusable: true });
		const set = (enabled: boolean) => store.setRuleRevisions(key, { 'test-a': enabled ? 'r1' : 'off' }, false, { 'test-a': evidence(enabled) });
		set(true);
		const t = await e.ticket();
		assert.ok(await store.commit(t, []));
		set(false);
		assert.equal(store.getPairStates({ status: 'current' }).length, 0);
		assert.ok(store.shouldKeepWatch(key));
		set(true);
		assert.equal(await store.commit(t, []), false, 'An old ON ticket is never revived');
		const target = { target: t.target, ruleIds: ['test-a', 'test-b'], observable: true };
		assert.deepStrictEqual(store.selectMissingBatch(key, 'next', [target]), [['test-b']]);
		assert.deepStrictEqual(store.getPairStates({ status: 'current' }).map(p => p.ruleId), ['test-a']);
		const pair = { ruleId: 'test-a', targetKey: t.target.targetKey, status: 'completed' as const };
		assert.equal(store.scanPairsCurrent(key, t.sequence + 1, [pair]), false, 'No fake commit');
		assert.equal(store.scanPairsCurrent(key, t.sequence + 1, [pair], 'next'), true);
		store.invalidateUri(t.target.uri);
		assert.equal(store.scanPairsCurrent(key, t.sequence + 1, [pair], 'next'), false);
		store.releaseReuse('next');
	});

	test('#96 A3: из 100 целей Store возвращает только 40 без подтверждённого результата', async () => {
		const { store, project } = e;
		const set = (enabled: boolean) => store.setRuleRevisions(project.key, { 'test-a': enabled ? 'r1' : 'off' }, false,
			{ 'test-a': { enabled, semanticRevision: 'same-options', reusable: true } });
		set(true);
		const base = await e.ticket();
		const targets = Array.from({ length: 100 }, (_, index) => {
			const uri = base.target.uri + '-' + index;
			return { ...base.target, uri, targetKey: uri };
		});
		for (const target of targets.slice(0, 60)) {
			const ticket = issuedTicket(store, { ...base, target });
			assert.ok(await store.commit(ticket, []));
		}
		set(false);
		set(true);
		const missing = store.selectMissingBatch(project.key, 'resume', targets.map(target => ({
			target, ruleIds: ['test-a'], observable: true,
		})));
		assert.deepStrictEqual(missing, targets.map((_, index) => index < 60 ? [] : ['test-a']));
		assert.equal(store.getPairStates({ status: 'current' }).length, 60);
		store.releaseReuse('resume');
	});

	for (const reason of ['metadataEnvironment', 'watch'] as const) {
		test('#96: подтверждённый пустой маршрут не требует обхода; адресный отзыв: ' + reason, () => {
			const { project: { key }, store, target: { sourceKey } } = e;
			const ruleId = 'test-a', kind = 'metadata' as const;
			const set = (enabled: boolean) => store.setRuleRevisions(key, { [ruleId]: enabled ? 'r1' : 'off' }, false,
				{ [ruleId]: { enabled, reusable: true, semanticRevision: 'same-options' } });
			set(true);
			store.applyCoverageInventory({ projectKey: key, sourceKey, kind, ruleId, projectGeneration: 0, inventoryGeneration: 0,
				sourceGeneration: 0, ruleEpoch: 0, ruleDefinitionRevision: 1, ruleRevision: 'r1', sequence: 1,
				observedAt: store.resultRevision(key) }, true, new Set());
			set(false);
			assert.equal(store.shouldKeepWatch(key), true);
			set(true);
			const routes = [{ sourceKey, ruleId, kind, observable: true }];
			assert.deepStrictEqual(store.planSettingsRoutes(key, 'toggle', routes), [true]);
			assert.deepStrictEqual(store.getPairStates(), [], 'No fake completed pair in an empty route');
			store.invalidateReuseInputs(key, 'watch', [path.join(e.target.sourceRoot, '..', 'OtherSource')]);
			assert.deepStrictEqual(store.planSettingsRoutes(key, 'neighbor', routes), [true]);
			store.invalidateReuseInputs(key, reason, reason === 'watch' ? [path.join(e.target.sourceRoot, 'CommonModules')] : undefined);
			assert.equal(store.scanPairsCurrent(key, 2, [], 'toggle'), false);
			assert.deepStrictEqual(store.planSettingsRoutes(key, 'later', routes), [false]);
		});
	}

	test('#96: смена MD-Sparrow не отзывает BSL-правило, не читавшее метаданные', async () => {
		const { store, project: { key } } = e;
		const ruleIds = ['test-a', 'test-b'];
		const evidence = Object.fromEntries(ruleIds.map(id => [id, { enabled: true, semanticRevision: 'same', reusable: true }]));
		store.setRuleRevisions(key, { 'test-a': 'r1', 'test-b': 'r1' }, false, evidence);
		const a = await e.ticket(), b = await e.ticket(1, 'test-b');
		assert.ok(await store.commit({ ...a, metadataRead: false }, []));
		assert.ok(await store.commit({ ...b, metadataRead: true }, [e.issue('one', 'test-b')]));
		store.invalidateReuseInputs(key, 'metadataEnvironment');
		assert.deepStrictEqual(store.getPairStates({ status: 'current' }).map(p => p.ruleId), ['test-a']);
		assert.deepStrictEqual(store.selectMissingBatch(key, 'after-jar', [{ target: a.target, ruleIds, observable: true }]), [['test-b']]);
		assert.equal(await store.commit({ ...b, metadataRead: true }, []), false);
		store.invalidateReuseInputs(key, 'encoding', [e.dir]);
		assert.deepStrictEqual(store.selectMissingBatch(key, 'after-encoding', [{ target: a.target, ruleIds, observable: true }]), [ruleIds]);
	});

	async function observed() {
		const { store, project, target } = e;
		const source = sourceRoots(project)[0];
		const root = canonicalFileUri(fileUri(source.entry));
		const version = await persistedVersion(root);
		const projection = (kind: string): ListProjection => Object.freeze({ uri: root, sourceKey: target.sourceKey, kind, objects: Object.freeze([]) });
		const ticket = async (id: string, usages: Usage[], sequence = 1, projections?: ListProjection[]) => (withFacts({
			...await e.ticket(sequence, id), projections,
			dependencies: [{ uri: root, version, generation: store.fileGeneration(root), inventory: true as const, usages }],
		}));
		return { source, root, version, projection, ticket };
	}

	test('Точное изменение состава, появление файла и смена только причины при одном URI', async () => {
		const { store } = e;
		const { source, version, projection, ticket } = await observed();
		const catalog = projection('Catalog');
		const file = path.join(e.dir, 'Catalogs', 'Cars.xml');
		const change = inventoryChange(source, file)!;
		const lookup = { reason: 'lookup', complete: true, candidates: [], name: 'catalog.goods' } as const;
		const list = { reason: 'kind', kind: 'Catalog', local: true } as const;
		assert.ok(await store.commit(await ticket('test-a', [list], 1, [catalog]), [e.issue()]));
		assert.ok(await store.commit(await ticket('test-b', [lookup]), []));
		const current = { version, complete: true, list: () => catalog, lookup: () => assert.fail('Посторонний поиск') };
		assert.deepStrictEqual(store.invalidateDescriptor(fileUri(file), { ...change, current }), []);
		const cars = { sourceKey: source.key, targetKey: change.key, uri: fileUri(file), kind: 'Catalog',
			name: 'Cars', fullName: 'Catalog.Cars', displayName: 'Справочник.Автомобили' };
		const changed = { ...current, list: () => ({ ...catalog, objects: [cars] }) };
		assert.deepStrictEqual(store.invalidateDescriptor(fileUri(file), { ...change, current: changed }).map(p => p.ruleId), ['test-a']);
		assert.deepStrictEqual(store.getIssues(), []);
		let publications = 0;
		store.onDidChangeProblems(() => publications++);
		assert.ok(await store.commit(await ticket('test-b', [{ ...lookup, name: change.name }], 2), []));
		assert.strictEqual(publications, 0);
		assert.deepStrictEqual(store.invalidateDescriptor(fileUri(file), { ...change, current: {
			...changed, lookup: () => ['Cars'],
		} }).map(p => p.ruleId).sort(), ['test-a', 'test-b']);
		store.removeRule('test-b', true);
		store.removeRule('test-a', true);
		assert.strictEqual(store.needsInventory(change), false);
	});

	test('#129: совпавший ключ не доказывает пустой lookup по непереданному имени', async () => {
		const { store } = e, { source, version, ticket } = await observed();
		const file = path.join(e.dir, 'Catalogs', 'Cars.xml'), change = inventoryChange(source, file)!;
		const lookups = [['known', change.name, change.key], ['other-name', 'catalog.other', change.key],
			['neighbor', 'catalog.unrelated', 'unrelated-key']] as const;
		store.setRuleRevisions(e.project.key, Object.fromEntries(lookups.map(([id]) => [id, 'r1'])));
		for (const [id, name, key] of lookups) {
			assert.ok(await store.commit(await ticket(id, [{ reason: 'lookup', name, key, candidates: [], complete: true }]), [e.issue(id, id)]));
		}
		// Decode at Data→Host then re-pack Host→Store; absence in a partial map is not a checked [].
		const current = unpackInventorySlice({ version, complete: true, lists: new Map([[change.kind, undefined]]),
			names: new Map([[change.name, []]]), keys: new Map([[change.key, ['key candidate']]]) });
		const roundTrip = unpackDescriptor(packDescriptor({ ...change, current }));
		assert.equal(roundTrip.current?.coversLookup?.('catalog.other', change.key), false);
		assert.deepStrictEqual(roundTrip.current?.lookup(change.name, change.key), []);
		assert.deepStrictEqual(roundTrip.current?.lookup(undefined, change.key), ['key candidate']);
		assert.deepStrictEqual(store.invalidateDescriptor(fileUri(file), roundTrip).map(p => p.ruleId), ['other-name']);
		assert.deepStrictEqual(store.getIssues().map(i => i.ruleId).sort(), ['known', 'neighbor']);
		const missing = unpackDescriptor(packDescriptor({ ...change, name: 'catalog.other', current }));
		assert.equal(missing.current?.coversLookup?.('catalog.other'), false, 'Uncovered lookup не становится проверенным [] при переупаковке');
	});

	for (const kind of ['CommonAttribute', 'DefinedType', 'ChartOfCharacteristicTypes']) {
		test('Описание вне S1, защита до первой записи и адресный отзыв ' + kind, async () => {
			const { store } = e;
			const { source, root, ticket } = await observed();
			const relative = kind === 'ChartOfCharacteristicTypes' ? 'ChartsOfCharacteristicTypes' : kind + 's';
			const file = path.join(e.dir, relative, 'Hidden.xml');
			const uri = canonicalFileUri(fileUri(file));
			const change = { ...inventoryChange(source, file)!, contentOnly: true };
			assert.strictEqual(change.kind, kind);
			const content = { reason: 'content', kind } as const;
			const done = store.beginSourceRead(root);
			try { assert.ok(!await store.commit(await ticket('test-a', [content]), [])); } finally { done(); }
			const reading = await ticket('test-a', [content], 2);
			store.setDirtyKind(uri, change, true);
			assert.ok(!await store.commit(reading, []));
			assert.ok(!await store.commit(await ticket('test-a', [content], 3), []));
			assert.ok(await store.commit(await ticket('test-b', [{ reason: 'kind', kind }]), []));
			store.setDirtyKind(uri, change, false);
			assert.ok(await store.commit(await ticket('test-a', [content], 4), [e.issue()]));
			assert.strictEqual(store.needsInventory(change), false);
			assert.deepStrictEqual(store.invalidateDescriptor(uri, change).map(p => p.ruleId), ['test-a']);
			assert.deepStrictEqual(store.getIssues(), []);
			assert.ok(await store.deactivatePair(await ticket('test-a', [content], 5)));
			assert.deepStrictEqual(store.invalidateDescriptor(uri, change).map(p => p.ruleId), ['test-a']);
		});
	}

	test('Подтверждение двух читателей локального списка и живого пропуска при внешней записи', async () => {
		const { store, project } = e;
		const { source, root, ticket, projection } = await observed();
		assert.strictEqual(store.rootConfirmation(root, project.key), undefined);
		const document = projection('Document');
		const local = { reason: 'kind', kind: 'Document', local: true } as const;
		store.setRuleRevisions(project.key, { a: 'r1', b: 'r1', c: 'r1', d: 'r1' });
		for (const id of ['a', 'b', 'c']) {
			const input = await ticket(id, [local], 1, [document]);
			if (id === 'c') { assert.ok(await store.deactivatePair(input)); }
			else { assert.ok(await store.commit(input, [e.issue(id, id)])); }
		}
		assert.ok(await store.commit(await ticket('d', [local, { reason: 'direct' }], 1, [document]), []));
		const confirm = store.rootConfirmation(root, project.key)!;
		await fs.writeFile(source.entry, '<new/>');
		const version = await persistedVersion(root);
		let lists = 0, comparisons = 0;
		const after = { ...document, get objects() { comparisons++; return []; } };
		assert.deepStrictEqual(confirm({ version, complete: true, list: () => { lists++; return after; }, lookup: () => [] })
			.map(p => p.ruleId), ['d']);
		assert.deepStrictEqual([lists, comparisons], [1, 1]);
		assert.deepStrictEqual(store.getIssues().map(i => i.id), ['a', 'b']);
		assert.strictEqual(store.knownSourceVersion(root), version);
		assert.deepStrictEqual(await store.changedVersionUris(project.key, () => true), []);
		const next = await ticket('d', [local], 2, [document]);
		assert.ok((await store.commitTarget([{ ticket: withFacts({ ...next, dependencies: [{ ...next.dependencies[0], version }] }),
			status: 'completed', issues: [] }]))[0].applied);
		assert.deepStrictEqual(store.getIssues().map(i => i.id), ['a', 'b']);
	});

	test('#131 A1: активная метацель и сохранённый BSL-вход выбирают владельца, место диагностики не выбирает', async () => {
		const { store, project, target } = e;
		const owner = canonicalFileUri(fileUri(await e.write('ExchangePlans/Sync.xml')));
		const file = await e.write('ExchangePlans/Sync/Ext/Content.xml');
		const query = { kind: 'metadata' as const, project, file };
		const selected = () => [...store.selectFiles(query).uris];
		const active = store.watchMetadataTargets([{ ...target, uri: owner, sourceKind: 'metadata' }]);
		try { assert.deepStrictEqual(selected(), [owner]); } finally { active.dispose(); }
		assert.deepStrictEqual(selected(), []); // No retained metadata basis and no remaining Host inventory.
		const display = e.issue('display', 'test-b');
		assert.ok(await store.commit(await e.ticket(1, 'test-b'), [{ ...display, location: { ...display.location, uri: owner } }]));
		assert.deepStrictEqual(selected(), []); // The same XML URI was only a presentation location.
		const version = await persistedVersion(owner);
		const reader = async (sequence: number) => withFacts({ ...await e.ticket(sequence),
			dependencies: [{ uri: owner, version, generation: store.fileGeneration(owner) }] });
		assert.ok(await store.commit(await reader(1), [e.issue('old')]));
		const late = await reader(2), owners = store.selectFiles(query);
		assert.deepStrictEqual([...owners.uris], [owner]);
		assert.deepStrictEqual(store.invalidateUri(fileUri(file), false, owners).map(pair => pair.ruleId), ['test-a']);
		const [outdated] = await store.commitTarget([{ ticket: late, status: 'completed', issues: [e.issue('late')] }]);
		assert.deepStrictEqual([outdated.applied, outdated.status, store.getIssues().map(i => i.id)], [false, 'stale', ['display']]);
		assert.ok(await store.commit(await reader(3), [e.issue('fresh')]));
		assert.deepStrictEqual(store.getIssues().map(i => i.id).sort(), ['display', 'fresh']);
	});

	test('#131 A2: отбор учитывает временный инвентарь вложенной подсистемы между снимками', async () => {
		const { store, project, target } = e;
		const file = path.join(e.dir, 'Subsystems/Sales/Subsystems/Orders/Ext/CommandInterface.xml');
		const query = { kind: 'metadata' as const, project, file };
		const pending = store.prepareSelection(query);
		try {
			assert.deepStrictEqual([...pending.resolve().uris], []);
			const uris = ['Sales', 'Sales/Subsystems/Orders', 'Sales/Subsystems/Other']
				.map(name => canonicalFileUri(fileUri(path.join(e.dir, 'Subsystems', name + '.xml'))));
			const inventory = store.watchMetadataTargets(uris.map(uri => ({ ...target, uri, sourceKind: 'metadata' })));
			inventory.dispose();
			assert.deepStrictEqual(store.selectFiles(query).uris, new Set());
			assert.deepStrictEqual(pending.result().uris, new Set(uris.slice(0, 2)));
		} finally { pending.dispose(); }
	});

	test('Локальный список не подтверждается при смене ownership', async () => {
		const { source, root, ticket, projection } = await observed();
		const object = { kind: 'Catalog', name: 'Cars', fullName: 'Catalog.Cars', displayName: 'Справочник.Cars',
			sourceKey: source.key, targetKey: 'cars', uri: fileUri(await e.write('Catalogs/Cars.xml')) };
		const list = { ...projection('Catalog'), objects: [object], ownership: ['Own'] };
		const input = await ticket('test-a', [{ reason: 'kind', kind: 'Catalog', local: true }], 1, [list]);
		assert.ok(await e.store.commit(input, [e.issue()]));
		const confirm = e.store.rootConfirmation(root, e.project.key)!;
		const affected = confirm({ version: 'new', complete: true, list: () => ({ ...list, ownership: ['Adopted'] }), lookup: () => [] });
		assert.deepStrictEqual(affected.map(pair => pair.ruleId), ['test-a']);
		assert.deepStrictEqual(e.store.getIssues(), []);
	});

	test('Появление необязательного файла до приёма и рассогласование пропуска до watcher', async () => {
		const { store } = e;
		const uri = fileUri(path.join(e.dir, 'missing.xml'));
		const dependencies = [{ uri, version: null, generation: 0 }];
		assert.ok(await store.deactivatePair(withFacts({ ...await e.ticket(), dependencies })));
		const pending = withFacts({ ...await e.ticket(2, 'test-b'), dependencies });
		await e.write('missing.xml');
		assert.ok(await store.commit(pending, []));
		const version = await persistedVersion(uri);
		const ticket = withFacts({ ...await e.ticket(3, 'test-b'), dependencies: [{ uri, version, generation: store.fileGeneration(uri) }] });
		assert.ok((await store.commitTarget([{ ticket, status: 'completed', issues: [] }]))[0].applied);
		assert.deepStrictEqual(await store.changedVersionUris(e.project.key, () => true), []);
		for (const dependencies of [[], ticket.dependencies]) {
			const late = withFacts({ ...await e.ticket(2), dependencies });
			const [result] = await store.commitTarget([{ ticket: late, status: 'completed', issues: [e.issue()] }]);
			assert.deepStrictEqual([result.applied, result.status], [false, 'stale']);
		}
	});

	test('Непроверенная пара видна отдельно от замечания, полное чтение снимает причину', async () => {
		const { project, store, target } = e;
		const issue = e.issue();
		const previous = { ...e.issue('previous'), anchor: 'unverified',profileId:'q',profileLabel:'',
			propertyDifferences:[{propertyKey:'unverified',message:'Q',actual:false,expected:''}] };
		const reason = { code: 'partial-source', reason: 'Источник не подтвердил остаток.', propertyKeys: ['unverified'] };
		const filter = { projectKey: project.key, targetKey: target.targetKey, ruleId: 'test-a' };
		assert.ok(await store.commit(await e.ticket(), [issue, previous]));
		const query = { kind: 'issues', filter, fields: ['id', 'profileId'] } as const;
		const narrow = store.read({ ...query, page: { limit: 1 } });
		assert.equal(narrow.total, 2);
		assert.equal(narrow.rows.length, 1);
		assert.ok(narrow.next);
		const page = { limit: 1, after: narrow.next };
		assert.throws(() => store.read({ ...query, fields: ['id'], page }), /Продолжение не соответствует/);
		const second = store.read({ ...query, page });
		assert.deepStrictEqual([narrow.rows[0].id, second.rows[0].id], [issue.id, previous.id].sort());
		assert.equal(second.next, undefined);
		assert.equal('message' in second.rows[0], false);
		const leaked=store.executeRead({filter},view=>view.issueRows(filter)[0]);
		assert.throws(()=>leaked.full(),/закрыто/);
		assert.ok(await store.commit(await e.ticket(2), [issue], ['verified'], ['unverified'], [reason]));
		assert.throws(()=>store.read({kind:'issues',filter,at:narrow.stamp}),/устарела/);
		const stale=store.read({kind:'issues',filter:{...filter,status:'stale'},fields:['id','profileId','profileLabel','propertyDifferences']});
		assert.deepEqual(stale.rows,[{id:previous.id,profileId:'q',profileLabel:'',propertyDifferences:previous.propertyDifferences}]);
		const state = store.query({ ...filter, status: 'current' });
		assert.equal(state.complete, false);
		assert.deepEqual(state.issues.map(item => item.id), [issue.id]);
		assert.deepEqual(store.query({ ...filter, status: 'stale' }).issues.map(item => item.id), [previous.id]);
		assert.deepEqual(state.errors, []);
		assert.deepEqual(state.pairStates.map(pair => [pair.ruleId, pair.targetKey, pair.unchecked]), [['test-a', target.targetKey, [reason]]]);
		reason.propertyKeys.pop();
		assert.deepEqual(store.query(filter).pairStates[0].unchecked?.[0].propertyKeys, ['unverified']);
		assert.ok(await store.commit(await e.ticket(3), [issue]));
		assert.equal(store.query(filter).pairStates[0].unchecked, undefined);
		assert.deepEqual(store.getIssues().map(item => item.id), [issue.id]);
		assert.deepEqual(store.query({ ...filter, status: 'stale' }).issues, []);
	});
	test('066 R1: снятие непроверенных свойств убирает только исторические связи', async () => {
		const { store } = e;
		const uri = fileUri(await e.write('Related.xml')), related = fileUri(await e.write('Historical.xml'));
		const dependencies = [{ uri, version: await persistedVersion(uri), generation: 0 }];
		const ticket = async (sequence: number) => (withFacts({ ...await e.ticket(sequence), dependencies }));
		const issue = e.issue();
		const historical = { ...issue, anchor: 'old', relatedLocations: [uri, related].map(uri => ({ ...issue.location, uri })) };
		assert.ok(await store.commit(await ticket(1), [historical]));
		assert.ok(await store.commit(await ticket(2), [], [], [], [{ code: 'partial', reason: 'Все свойства' }]));
		assert.deepStrictEqual(store.getIssues({ status: 'stale' }).map(row => row.id), [issue.id]);
		assert.ok(store.tracksUri(related));
		assert.strictEqual(store.knownSourceVersion(related), undefined);
		assert.ok(await store.commit(await ticket(3), [], [], [], [{ code: 'partial', reason: 'Часть', propertyKeys: ['other'] }]));
		assert.deepStrictEqual(store.getIssues({ status: 'all' }), []);
		assert.ok(!store.tracksUri(related));
		assert.ok(store.tracksUri(uri));
		assert.strictEqual(store.knownSourceVersion(uri), dependencies[0].version);
		assert.deepStrictEqual(store.invalidateUri(uri).map(row => row.ruleId), ['test-a']);
	});
	test('146: узкое чтение сортирует только пары с видимыми причинами', async () => {
		const { project, store, target } = e;
		const ids = ['visible-b', 'stale', 'hidden', 'error', 'complete', 'visible-a'];
		const setting = { enabled: true, semanticRevision: 'same-options', reusable: true };
		store.setRuleRevisions(project.key, Object.fromEntries(ids.map(id => [id, 'r1'])), false,
			Object.fromEntries(ids.map(id => [id, setting])));
		const unchecked = [{ code: 'partial-source', reason: 'Источник не подтвердил остаток.' }];
		for (const id of ids) {
			assert.ok(await store.commit(await e.ticket(1, id), [], undefined, undefined, id === 'complete' ? undefined : unchecked));
		}
		assert.ok(store.fail(await e.ticket(2, 'error'), 'error'));
		store.setRuleRevisions(project.key, { stale: 'r2', hidden: 'off' }, false, {
			stale: { ...setting, semanticRevision: 'changed-options' },
			hidden: { ...setting, enabled: false },
		});
		const filter = { projectKey: project.key, uri: target.uri, status: 'all' } as const;
		store.executeRead({ filter }, view => {
			assert.deepEqual(view.pairRows(filter, true).map(row => row.pick(['ruleId', 'unchecked'])),
				['visible-a', 'visible-b'].map(ruleId => ({ ruleId, unchecked })));
			assert.deepEqual(view.pairRows(filter).map(row => row.field('ruleId')), [...ids].sort());
		});
	});
	test('Адресная перепроверка восстанавливает текущую сводку всех непроверенных пар', async () => {
		const { project, store, target } = e;
		const unchecked = [{ code: 'partial-source', reason: 'Источник не подтвердил остаток.' }];
		const ruleIds = ['test-a', 'test-b'];
		const targetKey = target.targetKey;
		for (const id of ruleIds) { assert.ok(await store.commit(await e.ticket(1, id), [], undefined, undefined, unchecked)); }
		const scan: ScanResult = {
			runId: 'scan-1', projectKey: project.key, requested: { mode: 'full', projectRoot: project.root },
			actualTargets: [targetKey], inventoryCurrent: true, sourceCompleteness: { bsl: true },
			ruleEpochs: Object.fromEntries(ruleIds.map(id => [id, 0])),
			selectedRules: ruleIds.map(id => ({ id, sourceKinds: ['bsl'], area: 'bsl', category: 'style', severity: 'warning' })),
			pairs: ruleIds.map(ruleId => ({ ruleId, targetKey, sourceKey: target.sourceKey, status: 'completed', issues: 0, unchecked })),
			status: 'partial', complete: false, errors: [], issues: 0,
		};
		assert.ok(store.recordScan(scan));
		for (const [index, ruleId] of ruleIds.entries()) {
			assert.equal(store.query({ projectKey: project.key }).complete, false);
			assert.ok(await store.commit(await e.ticket(index + 2, ruleId), []));
			const scanPair = { ruleId, targetKey, sourceKey: target.sourceKey, status: 'completed', issues: 0 } as const;
			assert.ok(store.recordScan({ ...scan, runId: 'scan-' + (index + 2), status: 'completed', complete: true,
				requested: { mode: 'partial', projectRoot: project.root, pairs: [scanPair] }, pairs: [scanPair] }));
			assert.equal(store.query({ projectKey: project.key, ruleId }).complete, true);
		}
		const recovered = store.query({ projectKey: project.key });
		assert.equal(recovered.complete, true);
		assert.equal(recovered.scans.find(item => item.runId === scan.runId)?.complete, false);
		assert.ok(await store.deactivatePair(await e.ticket(4, ruleIds[1])));
		assert.equal(store.query({ projectKey: project.key }).complete, true);
		store.invalidateUri(target.uri);
		assert.equal(store.query({ projectKey: project.key }).complete, false);
	});
	test('П6 #50: появление второго определения перепроверяет обе BSL-пары до первой публикации', async () => {
		const { project, store, target } = e;
		store.setRuleRevisions(project.key, { 'test-a': 'r1', 'test-b': 'r1' });
		const root = fileUri(sourceRoots(project)[0].entry);
		const first = fileUri(path.join(e.dir, 'DefinedTypes', 'Первый.xml'));
		const second = fileUri(path.join(e.dir, 'DefinedTypes', 'Второй.xml'));
		const dependencies = [
			{ uri: root, version: await persistedVersion(root), generation: store.fileGeneration(root), inventory: true as const },
			{ uri: first, version: null, generation: store.fileGeneration(first) },
			{ uri: second, version: null, generation: store.fileGeneration(second) },
		];
		const entries = await Promise.all(['test-a', 'test-b'].map(async ruleId => ({
			ticket: issuedTicket(store, { ...await e.ticket(1, ruleId), dependencies }),
			status: 'completed' as const, issues: [e.issue(ruleId, ruleId)],
		})));
		const retries: string[][] = [];
		const subscription = store.onDidChangeBeforeCommit(pairs => retries.push(...pairs.map(pair => [pair.ruleId, pair.targetKey])));
		try {
			await e.write('DefinedTypes/Второй.xml');
			store.bumpInventory(project.key);
			assert.deepEqual(store.invalidateUri(second), []);
			assert.deepEqual((await store.commitTarget(entries)).map(({ applied, status }) => [applied, status]),
				[[false, 'stale'], [false, 'stale']]);
			assert.deepEqual(retries, [['test-a', target.targetKey], ['test-b', target.targetKey]]);
			assert.deepEqual(store.getIssues(), []);
		} finally { subscription.dispose(); }
	});
	test('ID-047: смена состава до первой публикации назначает повторную проверку', async () => {
		const { project, store } = e;
		const source = sourceRoots(project)[0];
		const root = fileUri(source.entry);
		const role = await e.write('Roles/Test.xml');
		const target = { ...e.target, sourceKind: 'metadata' as const, objectType: 'Role', name: 'Test',
			targetKey: targetKeyOf(source, 'metadata', role), uri: fileUri(role) };
		const retries: string[] = [];
		const subscription = store.onDidChangeBeforeCommit(pairs => retries.push(...pairs.map(pair => pair.targetKey)));
		try {
			for (const skip of [false, true]) {
				const ticket = issuedTicket(store, { ...await e.ticket(), target, sourceVersion: await persistedVersion(target.uri),
					dependencies: [{ uri: root, generation: store.fileGeneration(root), inventory: true, version: await persistedVersion(root) }] });
				store.bumpInventory(project.key);
				assert.equal(await (skip ? store.deactivatePair(ticket) : store.commit(ticket, [e.issue()])), false);
				assert.deepEqual(retries.splice(0), [target.targetKey]);
				assert.deepEqual(store.getIssues(), []);
			}
		} finally { subscription.dispose(); }
	});
	test('042-09-0002: история сохраняет JSON-форму и изолирует ошибки и вложенные данные', async () => {
		const { store, project, target: { sourceKey, targetKey } } = e;
		const error = { code: 'error', message: 'Ошибка', path: undefined };
		const pair = { issues: 1, sourceKey, status: 'completed' as const, targetKey, error: undefined, ruleId: 'test-a' };
		const extended = { ...pair, extra: { value: 1 }, optional: undefined };
		const scan: ScanResult = { runId: 'scan-1', projectKey: project.key, requested: { mode: 'full', projectRoot: project.root },
			status: 'partial', complete: false, actualTargets: [targetKey], issues: 3, errors: [error],
			pairs: [pair, { ...pair, sourceKey: undefined }, { ...pair, status: 'error', issues: 0, error }, extended] };
		const json = JSON.stringify(scan);
		assert.ok(store.recordScan(scan));
		pair.issues = 99;
		extended.extra.value = 2;
		error.message = 'Изменено';
		Object.assign(scan.requested, { mode: 'partial' });
		Object.assign(scan.actualTargets, ['другая цель']);
		const result = store.query();
		assert.deepStrictEqual(result.scans, [JSON.parse(json)]);
		assert.strictEqual(JSON.stringify(result.scans[0]), json);
		Object.assign(result.errors[0], { message: 'Изменена сводка' });
		assert.strictEqual(result.scans[0].errors[0].message, 'Ошибка');
		Object.assign(result.scans[0].pairs[0], { issues: 99 });
		Object.assign(result.scans[0].pairs[2].error!, { message: 'Изменена пара' });
		Object.assign(result.scans[0].actualTargets, ['другая цель']);
		assert.strictEqual(JSON.stringify(store.query().scans[0]), json);
		assert.strictEqual(store.query().errors[0].message, 'Ошибка');
		assert.ok(store.fail(await e.ticket(), 'error', error));
		const failed = store.query();
		assert.deepStrictEqual(Object.keys(failed.errors[0]), Object.keys(error));
		assert.notStrictEqual(failed.errors[0], failed.pairStates[0].error);
	});
	test('042-09-0002: 101-й запуск сохраняет активные, смена области очищает устаревшие', () => {
		const { store, project } = e;
		for (let i = 1; i <= 101; i++) {
			store.recordScan({ runId: 'scan-' + i, projectKey: project.key, requested: { mode: 'full', projectRoot: project.root },
				status: i === 1 ? 'queued' : i === 2 ? 'running' : 'completed',
				complete: i > 2, actualTargets: [], issues: 0, errors: [], pairs: [] });
		}
		const retained=[...store['results']['scans'].values()].map(scan=>scan.runId);
		assert.strictEqual(retained.length,100);
		assert.ok(!retained.includes('scan-3'));
		assert.deepStrictEqual(store.query().scans.map(scan => scan.runId), ['scan-101', 'scan-2', 'scan-1']);
		const filter={projectKey:project.key};
		assert.throws(() => store.read({ kind: ['scans'] as unknown as 'scans', filter }), /Недопустимый запрос Store/);
		const first = store.read({ kind: 'scans', filter, fields: ['runId'], page: { limit: 1 } });
		assert.ok(first.next);
		const rest = store.read({ kind: 'scans', filter, fields: ['runId'], page: { limit: 2, after: first.next } });
		assert.deepStrictEqual([...first.rows, ...rest.rows], [{ runId: 'scan-101' }, { runId: 'scan-2' }, { runId: 'scan-1' }]);
		const stamp=store.read({kind:'scans',filter,fields:['runId']}).stamp;
		const other={runId:'foreign-1',projectKey:'other',requested:{mode:'full' as const,projectRoot:'other'},
			status:'completed' as const,complete:true,actualTargets:[],issues:0,errors:[],pairs:[]};
		assert.ok(store.recordScan(other)); // Limit reached: eviction is visible to A even though B wrote.
		assert.throws(()=>store.read({kind:'scans',filter,at:stamp}),/устарела/);
		const latest=store.read({kind:'scans',filter,fields:['runId']});
		assert.ok(store.recordScan({...other,issues:1})); // Same B run, no eviction.
		assert.deepEqual(store.read({kind:'scans',filter,fields:['runId'],at:latest.stamp}).rows,latest.rows);
		store.invalidateProject(project.key);
		assert.strictEqual(store.query().scans[0].status, 'stale');
		store.applyCheckScope(project.key, { mode: 'changes' });
		assert.deepStrictEqual(store.query({projectKey:project.key}).scans, []);
	});
	test('042-09-0003: повторная запись равных замечаний сохраняет новый порядок вложенных ключей', async () => {
		const issue = e.issue();
		const start = { character: 0, line: 0 };
		assert.ok(await e.store.commit(await e.ticket(), [issue]));
		const next = { ...e.store.getIssues()[0], location: { ...issue.location, range: { ...issue.location.range, start } } };
		const revision = e.store.resultRevision(e.project.key);
		assert.ok(await e.store.commit(await e.ticket(2), [next]));
		assert.equal(e.store.resultRevision(e.project.key), revision);
		const result = e.store.getIssues();
		assert.deepStrictEqual(Object.keys(result[0].location.range.start), Object.keys(start));
		assert.strictEqual(JSON.stringify(result), JSON.stringify([next]));
	});
	test('038-09-0003: Git сверяется один раз на проект с фильтром запроса и сохраняет порядок истории', () => {
		const { store, project: { key } } = e;
		const other = projectKeyOf(path.join(e.root, '..', 'neighbor'));
		const errors = ['a', 'b', 'c'].map(sourceKey => ({ projectKey: key, sourceKey,
			code: 'gitStatusFailed', repositoryKey: sourceKey, message: 'Git ' + sourceKey }));
		let reads = 0;
		const apply = () => store.applyCheckScope(key, { mode: 'changes', git: { repositories: [],
			get errors() { reads++; return errors; },
			sources: errors.map(error => ({ sourceKey: error.sourceKey, state: 'error',
				repositoryKeys: [error.repositoryKey], errors: [error] })) } });
		apply();
		store.applyCheckScope(other, { mode: 'all' });
		const scan: ScanResult = { runId: 'scan-1', projectKey: key, requested: { mode: 'full', projectRoot: e.root },
			status: 'partial', actualTargets: [], pairs: [], complete: false, issues: 0, errors: [...errors] };
		store.recordScan(scan);
		store.recordScan({ ...scan, runId: 'scan-2', requested: { ...scan.requested, sourceKeys: ['b', 'c'] } });
		store.recordScan({ ...scan, runId: 'scan-3', projectKey: other, requested: { mode: 'full', projectRoot: other },
			status: 'completed', complete: true, errors: [] });
		for (const message of ['Первая причина', 'Новая причина']) {
			errors[1] = { ...errors[1], message };
			apply();
			reads = 0;
			const result = store.query();
			assert.deepStrictEqual(result.errors, [errors[1], errors[2], errors[0]]);
			assert.equal(result.complete, false);
			// Two scan requests are projected separately, plus one pass for the query filter.
			assert.equal(reads, 3);
			reads = 0;
			assert.deepStrictEqual(store.query({ sourceKey: 'b' }).errors, [errors[1]]);
			assert.equal(reads, 3);
			assert.equal(store.query({ projectKey: other }).complete, true);
		}
	});
	test('038-09-0002: после сбоя и инвалидации URI и статус по-разному отбирают замечания и пары', async () => {
		const { store, target } = e;
		const uri = fileUri(await e.write('Related.bsl'));
		const ticket = withFacts({ ...await e.ticket(), dependencies: [{ uri, version: await persistedVersion(uri), generation: 0 }] });
		const filter = { projectKey: e.project.key, sourceKey: target.sourceKey, targetKey: target.targetKey,
			ruleId: ticket.ruleId, area: ticket.area, category: ticket.category, severity: ticket.severity };
		assert.ok(await store.commit(ticket, [e.issue()]));
		assert.ok(store.fail(withFacts({ ...ticket, sequence: 2 }), 'error'));
		for (const stale of [false, true]) {
			if (stale) { assert.equal(store.invalidateUri(uri).length, 1); }
			for (const status of [undefined, 'current', 'stale', 'all'] as const) {
				const primary = store.query({ ...filter, uri: target.uri, status });
				const related = store.query({ ...filter, uri, status });
				const pair = !status || status === 'all' || status === (stale ? 'stale' : 'current');
				assert.deepStrictEqual(primary.pairStates.map(state => state.stale), pair ? [stale] : []);
				assert.deepStrictEqual(related.pairStates, primary.pairStates);
				const found = status === 'all' || status === (stale ? 'stale' : undefined);
				assert.deepStrictEqual(primary.issues.map(issue => issue.id), found ? ['one'] : []);
				assert.deepStrictEqual(related.issues, []);
				assert.equal(primary.complete, false);
			}
		}
	});
	test('038-09-0004: ревизия учитывает покрытие полей и зависимости пропуска, игнорирует номер запуска', async () => {
		const { store, project: { key }, target } = e;
		const revision = () => store.resultRevision(key);
		const commit = async (sequence: number, checked = ['a']) => {
			assert.ok(await store.commit(await e.ticket(sequence), [], checked));
			return revision();
		};
		const initial = await commit(1);
		assert.equal(await commit(2), initial);
		assert.equal(await commit(3, ['b']), initial + 1);
		store.invalidateFileCoverage(key, target.sourceKey, 'bsl', target.uri, 'changed', undefined, ['test-a']);
		const gap = revision();
		assert.equal(await commit(4, ['b']), gap + 1);
		const skip = async (sequence: number, uri: string) => {
			const dependencies = [{ uri, version: await persistedVersion(uri), generation: 0 }];
			assert.ok(await store.deactivatePair(withFacts({ ...await e.ticket(sequence), dependencies })));
			return revision();
		};
		const first = fileUri(await e.write('A.bsl')), second = fileUri(await e.write('B.bsl'));
		const skipped = await skip(5, first);
		assert.equal(await skip(6, first), skipped);
		assert.equal(await skip(7, second), skipped + 1);
	});
	test('017: текущая ошибка области сохраняется после вытеснения истории другими проектами', () => {
		const key = e.project.key, other = projectKeyOf(path.join(e.root, '..', 'neighbor'));
		const error = { projectKey: key, code: 'gitStatusFailed', message: 'status failed' };
		e.store.applyCheckScope(key, { mode: 'changes', error });
		const scan: ScanResult = { runId: 'scan-0', projectKey: key, requested: { mode: 'full', projectRoot: e.root },
			status: 'error', actualTargets: [], pairs: [], complete: false, issues: 0, errors: [error] };
		e.store.recordScan(scan);
		assert.deepEqual(e.store.query().errors, [error]);
		for (let i = 1; i <= 101; i++) {
			e.store.recordScan({ ...scan, runId: 'scan-' + i, projectKey: other, requested: { mode: 'full', projectRoot: other },
				status: 'completed', complete: true, errors: [] });
		}
		assert.deepEqual(e.store.query({ projectKey: key }).errors, [error]);
		assert.equal(e.store.query().complete, false);
		assert.deepEqual(e.store.query({ projectKey: other }).errors, []);
		assert.equal(e.store.query({ projectKey: other }).complete, true);
		e.store.applyCheckScope(key, { mode: 'all' });
		assert.deepEqual(e.store.query().errors, []);
	});
	test('017: запрос по URI вложенного проекта исключает ошибку области родителя', async () => {
		const parent = projectKeyOf(path.dirname(e.root));
		const error = { projectKey: parent, code: 'gitStatusFailed', message: 'parent status failed' };
		e.store.applyCheckScope(parent, { mode: 'changes', error });
		const scan: ScanResult = { runId: 'scan-1', projectKey: parent, requested: { mode: 'full', projectRoot: parent },
			status: 'error', actualTargets: [], pairs: [], complete: false, issues: 0, errors: [error] };
		e.store.recordScan(scan);
		assert.ok(await e.store.commit(await e.ticket(), [e.issue()]));
		e.store.recordScan({ ...scan, runId: 'scan-2', projectKey: e.project.key, requested: { mode: 'full', projectRoot: e.root },
			actualTargets: [e.target.targetKey], status: 'completed', complete: true, issues: 1, errors: [] });
		const child = e.store.query({ uri: e.target.uri });
		assert.equal(child.complete, true);
		assert.deepEqual(child.errors, []);
		assert.deepEqual(child.scans.map(item => item.projectKey), [e.project.key]);
		assert.deepEqual(e.store.query({ uri: fileUri(path.join(e.dir, 'Other.bsl')) }).errors, []);
		assert.deepEqual(e.store.query({ uri: fileUri(path.join(parent, 'Module.bsl')) }).errors, [error]);
	});
	test('смена настройки обновляет только применимые цели, включая правило без сохранённой пары', async () => {
		const registry = new RuleRegistry();
		registerRules(registry);
		const store = new IssueStore((id, target) => registry.supportsTarget(id, target));
		const broad = 'db-object-anyref-type', mixed = 'db-object-ref-non-ref-type', module = 'common-module-type';
		try {
			store.setRuleRevisions(e.project.key, { [broad]: 'r1', [mixed]: 'r1', [module]: 'r1' });
			const base = await e.ticket();
			const target = { ...e.target, uri: fileUri(await e.write('Documents/Test.xml')),
				objectType: 'Document', sourceKind: 'metadata' as const };
			assert.ok(await store.commit(issuedTicket(store, { ...base, target, ruleId: broad, sourceVersion: await persistedVersion(target.uri) }), []));
			const uris: string[] = [];
			store.onDidChange(change => uris.push(...change.uris));
			store.setRuleRevisions(e.project.key, { [module]: 'r2' });
			assert.deepStrictEqual(uris, []);
			store.setRuleRevisions(e.project.key, { [mixed]: 'r2' });
			assert.deepStrictEqual(uris, [canonicalFileUri(target.uri)]);
			assert.equal(store.getPairStates()[0].stale, false);
		} finally { store.dispose(); }
	});
	test('0037: Атомарная замена набора', async () => {
		assert.ok(await e.store.commit(await e.ticket(), [e.issue()]));
		assert.ok(await e.store.commit(await e.ticket(2), [e.issue('two'), e.issue('three')]));
		assert.deepStrictEqual(e.store.getIssues().map(i => i.id).sort(), ['three', 'two']);
		assert.ok(await e.store.commit(await e.ticket(3), []));
		assert.deepStrictEqual(e.store.getIssues(), []);
		assert.strictEqual(e.store.getPairStates()[0].status, 'completed');
	});
	test('066 A5/R5: изоляция снимков, отмена после очистки и барьер старого билета', async () => {
		const { store, project: { key }, target: { sourceKey } } = e;
		const scope = store.sourceScope;
		assert.deepStrictEqual(Object.keys(scope).sort(), ['snapshot', 'watch']);
		const check = (project: string) => {
			const snapshot = scope.snapshot(project);
			for (const [field, value] of Object.entries({ enabled: (): boolean => false, generation: (): number => 8, current: (): boolean => false,
				valid: false, hasDisabled: true, revision: 8, disabled: new Set([sourceKey]), generations: new Map([[sourceKey, 8]]) })) {
				Reflect.set(snapshot, field, value);
			}
			assert.ok(!(Reflect.get(snapshot, 'disabled') instanceof Set));
			assert.ok(!(Reflect.get(snapshot, 'generations') instanceof Map));
			for (const view of [snapshot, scope.snapshot(project)]) {
				assert.strictEqual(view.revision, 0);
				assert.ok(view.valid && !view.hasDisabled && view.enabled(sourceKey));
				assert.strictEqual(view.generation(sourceKey), 0);
				assert.ok(view.current(sourceKey, 0));
			}
			return snapshot;
		};
		check(key);
		check('other');
		const disabled = new Set<string>();
		store.applySourceScope(key, disabled);
		const ticket = await e.ticket(), pending = await e.ticket(2);
		assert.ok(await store.commit(ticket, [e.issue()]));
		const changes: string[] = [];
		store.onDidChange(event => changes.push(event.reason));
		disabled.add(sourceKey);
		const before = check(key);
		check('other');
		assert.deepStrictEqual(changes, []);
		assert.ok(await store.commit(pending, [e.issue()]));
		assert.strictEqual(store.getIssues().length, 1);
		const watch = scope.watch(key, [sourceKey], before, ticket.cancellation);
		const observed: unknown[] = [];
		watch.token.onCancellationRequested(() => observed.push(store.getIssues({ status: 'all' }), store.knownSourceVersion(e.target.uri)));
		try {
			assert.ok(store.applySourceScope(key, disabled).changed);
			assert.deepStrictEqual(observed, [[], undefined]);
			const after = scope.snapshot(key);
			assert.notStrictEqual(after.revision, before.revision);
			assert.ok(!after.enabled(sourceKey) && after.generation(sourceKey) !== before.generation(sourceKey));
			assert.ok(before.current(sourceKey, 0));
			assert.ok(!store.applySourceScope(key, disabled).changed);
			assert.ok(store.applySourceScope(key, new Set()).changed);
			assert.ok(!await store.commit({ ...pending, sequence: 3 }, [e.issue()]));
			assert.deepStrictEqual(store.getIssues({ status: 'all' }), []);
			check('other');
		} finally { watch.dispose(); }
	});
	test('016: отключение источника пакетно удаляет ошибки, пустые пары и покрытие с общего URI', async () => {
		const file = await e.write('Nested/Object.xml');
		e.project.layout.extensions.push({ dir: path.dirname(file), name: 'Nested', format: 'designer', isExtension: true });
		const extension = sourceRoots(e.project).find(source => source.kind === 'extension')!;
		const base = await e.ticket();
		const target = { ...e.target, sourceKey: extension.key, sourceRoot: extension.root, uri: fileUri(file),
			targetKey: targetKeyOf(extension, 'metadata', file), sourceKind: 'metadata' as const };
		const old = issuedTicket(e.store, { ...base, target, sourceVersion: await persistedVersion(target.uri) });
		e.store.applySourceScope(e.project.key, new Set());
		assert.ok(await e.store.commit(base, [e.issue('shared')]));
		const issues = Array.from({ length: 2048 }, (_, i) => ({ ...e.issue('nested-' + i),
			sourceKey: extension.key, targetKey: target.targetKey }));
		assert.ok(await e.store.commit(old, issues, ['property']));
		assert.ok(await e.store.commit({ ...old, ruleId: 'test-b' }, [], ['other']));
		e.store.invalidateUri(target.uri);
		assert.ok(e.store.fail({ ...old, sourceGeneration: e.store.fileGeneration(target.uri), ruleId: 'test-b' }, 'error'));
		const changes: string[][] = [];
		e.store.onDidChange(event => changes.push([...event.uris].sort()));
		const watch = e.store.sourceScope.watch(e.project.key, [extension.key], e.store.sourceScope.snapshot(e.project.key), old.cancellation);
		const observed: string[][] = [];
		watch.token.onCancellationRequested(() => observed.push(e.store.getIssues({ status: 'all' }).map(issue => issue.id)));
		try {
			e.store.applySourceScope(e.project.key, new Set([extension.key]));
			assert.deepStrictEqual(observed, [['shared']]);
		} finally { watch.dispose(); }
		assert.deepEqual(changes, [[target.uri, base.target.uri].map(canonicalFileUri).sort()]);
		assert.deepEqual(e.store.getIssues({ uri: base.target.uri, status: 'all' }).map(issue => issue.id), ['shared']);
		for (const status of ['all', 'stale', 'current'] as const) {
			assert.deepEqual(e.store.getPairStates({ sourceKey: extension.key, status }), []);
			assert.deepEqual(e.store.getIssues({ sourceKey: extension.key, status }), []);
		}
		assert.equal(e.store.getIssueTreeSummary('area').total, 1);
		assert.equal(e.store.tracksUri(target.uri), false);
		e.store.applySourceScope(e.project.key, new Set());
		const late = { ...old, sourceGeneration: e.store.fileGeneration(target.uri) };
		assert.equal(await e.store.commit(late, issues), false);
		assert.equal(e.store.fail(late, 'error'), false);
		assert.equal(await e.store.deactivatePair(late), false);
		assert.equal(e.store.getPairStates({ sourceKey: extension.key }).length, 0);
		assert.ok(await e.store.commit(base, [e.issue('neighbor')]));
	});
	test('011-04-0001: пустой и некорректный пакеты не меняют хранилище', async () => {
		let changes = 0;
		e.store.onDidChange(() => changes++);
		assert.deepStrictEqual(await e.store.commitTarget([]), []);
		const entry: CommitEntry = { ticket: await e.ticket(), status: 'completed', issues: [] };
		for (const mismatch of [{}, { ruleId: 'test-b', sequence: 2 }, { ruleId: 'test-b', projectKey: 'other' },
			{ ruleId: 'test-b', target: { ...e.target, targetKey: 'other' } }]) {
			await assert.rejects(e.store.commitTarget([entry, { ...entry, ticket: { ...entry.ticket, ...mismatch } }]));
		}
		assert.strictEqual(changes, 0);
		assert.deepStrictEqual(e.store.getPairStates(), []);
	});
	test('066 A4: ошибка подготовки второго результата не оставляет видимой части пакета', async () => {
		const { store, project } = e;
		const base = await e.ticket(), second = await e.ticket(2, 'test-b');
		assert.ok(await store.commit(base, [e.issue('old')]));
		const revision = store.resultRevision(project.key);
		const events: string[] = [];
		store.onDidChange(change => events.push(change.reason));
		const invalid = { ...e.issue('broken', second.ruleId), get message(): string { throw new Error('broken issue'); } };
		await assert.rejects(store.commitTarget([
			{ ticket: withFacts({ ...base, sequence: 2, runId: second.runId }), status: 'completed', issues: [e.issue('new')] },
			{ ticket: second, status: 'completed', issues: [invalid] },
		]), /broken issue/);
		assert.deepStrictEqual(store.getIssues().map(item => item.id), ['old']);
		assert.strictEqual(store.getIssueTreeSummary('area').total, 1);
		assert.strictEqual(store.resultRevision(project.key), revision);
		assert.deepStrictEqual(events, []);
		assert.ok(await store.commit(withFacts({ ...base, sequence: 2 }), [e.issue('new')]));
	});
	test('011-04-0003: успешной паре нужна собственная исходная версия', async () => {
		const base = await e.ticket();
		const missing: CommitEntry = { ticket: { ...base, sourceVersion: '' }, status: 'completed', issues: [e.issue()] };
		const valid: CommitEntry = { ticket: { ...base, ruleId: 'test-b' }, status: 'completed', issues: [e.issue('b', 'test-b')] };
		let changes = 0;
		e.store.onDidChange(() => changes++);
		for (const batch of [[missing], [valid, missing]]) {
			const results = await e.store.commitTarget(batch);
			const result = results.find(pair => pair.ruleId === 'test-a')!;
			assert.deepStrictEqual([result.status, result.applied, result.issues], ['stale', false, 0]);
			assert.deepStrictEqual(e.store.getPairStates({ ruleId: 'test-a' }), []);
		}
		assert.strictEqual(changes, 1);
		assert.deepStrictEqual(e.store.getIssues({ status: 'current' }).map(issue => issue.id), ['b']);
	});
	for (const mutation of ['save', 'delete', 'dirty']) {
		test('011-06-0007: событие отзывает замечания всего модуля — ' + mutation, async () => {
			const base = await e.ticket();
			const entries: CommitEntry[] = ['test-a', 'test-b'].map(id => ({ ticket: { ...base, ruleId: id },
				status: 'completed', issues: [e.issue(id, id)] }));
			await e.store.commitTarget(entries);
			const uri = vscode.Uri.parse(e.target.uri);
			let doc: vscode.TextDocument | undefined;
			if (mutation === 'save') { await fs.writeFile(uri.fsPath, 'Изменено на диске'); }
			else if (mutation === 'delete') { await fs.unlink(uri.fsPath); }
			else {
				doc = await vscode.workspace.openTextDocument(uri);
				const edit = new vscode.WorkspaceEdit();
				edit.insert(uri, new vscode.Position(0, 0), 'Черновик');
				assert.ok(await vscode.workspace.applyEdit(edit));
			}
			try {
				const events: { total: number; ruleIds: string[] }[] = [];
				e.store.onDidChange(change => events.push({ total: e.store.getIssueTreeSummary('severity').total,
					ruleIds: change.issueBuckets.map(bucket => bucket.ruleId).sort() }));
				e.store.invalidateUri(uri.toString());
				const [late] = await e.store.commitTarget([{ ...entries[0], ticket: base,
					status: mutation === 'dirty' ? 'skipped' : 'completed', issues: [] }]);
				assert.deepStrictEqual([late.applied, late.status, late.issues], [false, 'stale', 0]);
				assert.deepStrictEqual(e.store.getIssues({ status: 'current' }), []);
				assert.strictEqual(e.store.getPairStates({ status: 'stale' }).length, 2);
				assert.deepStrictEqual(events, [{ total: 0, ruleIds: ['test-a', 'test-b'] }]);
			} finally { await doc?.save(); }
		});
	}
	for (const change of ['watcher', 'dirty XML', 'late', 'module', 'dirty module']) {
		test('066 A2: изменение XML и модуля — ' + change, async () => {
			const { store, target } = e;
			const base = await e.ticket(), xml = fileUri(await e.write('Dependency.xml'));
			const version = await persistedVersion(xml);
			const batch = (sequence: number): CommitEntry[] => ['test-a', 'test-b'].map((ruleId, i) => ({
				ticket: withFacts({ ...base, ruleId, sequence, dependencies: i ? [] : [{ uri: xml, version, generation: 0 }] }),
				status: 'completed', issues: [e.issue(ruleId + sequence, ruleId)],
			}));
			const current = () => store.getIssues({ status: 'current' }).map(issue => issue.id).sort();
			await store.commitTarget(batch(1));
			assert.deepStrictEqual(current(), ['test-a1', 'test-b1']);
			const events: string[][] = [];
			store.onDidChange(() => events.push(current()));
			const module = canonicalFileUri(target.uri), dependency = canonicalFileUri(xml);
			const incoming = batch(2);
			const dirty = change.startsWith('dirty');
			const affected = change.endsWith('module') ? module : dependency;
			const uri = vscode.Uri.parse(affected);
			const document = dirty ? await vscode.workspace.openTextDocument(uri) : undefined;
			try {
				if (dirty) {
					const edit = new vscode.WorkspaceEdit();
					edit.insert(uri, new vscode.Position(0, 0), 'Черновик');
					assert.ok(await vscode.workspace.applyEdit(edit));
				} else { await fs.writeFile(uri.fsPath, 'Новая версия на диске'); }
				if (change !== 'late') { store.invalidateUri(affected); }
				const results = await store.commitTarget(incoming);
				const expected = affected === module ? [] : ['test-b2'];
				if (change === 'late') {
					assert.deepStrictEqual(current(), ['test-a2', 'test-b2']);
					assert.deepStrictEqual(store.invalidateUri(xml).map(pair => pair.ruleId), ['test-a']);
				}
				assert.deepStrictEqual(results.map(row => row.status),
					[change === 'late' ? 'completed' : 'stale', affected === module ? 'stale' : 'completed']);
				assert.deepStrictEqual(current(), expected);
				assert.deepStrictEqual(events, change === 'late' ? [['test-a2', 'test-b2'], expected] :
					affected === module ? [[]] : [['test-b1'], expected]);
			} finally { await document?.save(); }
		});
	}
	test('066 A2/R2: повторный приём отозванной пары сохраняет порядок события пакета', async () => {
		const { store } = e, base = await e.ticket();
		const uri = fileUri(await e.write('Shared.xml'));
		const dependencies = [{ uri, version: await persistedVersion(uri), generation: 0 }];
		const entries = ['test-a', 'test-b'].map(ruleId => ({
			ticket: withFacts({ ...base, ruleId, dependencies }), status: 'completed' as const, issues: [e.issue(ruleId, ruleId)],
		}));
		assert.deepStrictEqual((await store.commitTarget(entries)).map(row => row.applied), [true, true]);
		await e.write('Shared.xml', 'Новая версия');
		const events: string[][] = [];
		store.onDidChange(event => events.push([...event.ruleIds]));
		const ticket = withFacts({ ...base, sequence: 2, dependencies: [{ uri, version: await persistedVersion(uri), generation: 0 }] });
		assert.deepStrictEqual((await store.commitTarget([{ ...entries[0], ticket }])).map(row => row.applied), [true]);
		assert.deepStrictEqual(events, [['test-a', 'test-b']]);
		assert.deepStrictEqual(store.getIssues({ status: 'current' }).map(row => row.id), ['test-a']);
	});
	test('011-06-0007: отклонённый пакет сохраняет более новый результат и не уведомляет повторно', async () => {
		const old = await e.ticket(), cancellation = new vscode.CancellationTokenSource();
		try {
			await fs.writeFile(vscode.Uri.parse(e.target.uri).fsPath, 'Изменено на диске');
			const fresh = await e.ticket(3);
			await e.store.commitTarget([{ ticket: fresh, status: 'completed', issues: [e.issue('new')] }]);
			let events = 0;
			e.store.onDidChange(() => events++);
			cancellation.cancel();
			for (const ticket of [old, { ...old, ruleId: 'test-b' }, withFacts({ ...fresh, sequence: 4, cancellation: cancellation.token })]) {
				const [result] = await e.store.commitTarget([{ ticket, status: 'completed', issues: [e.issue('late')] }]);
				assert.strictEqual(result.applied, false);
				assert.strictEqual(result.issues, 0);
			}
			assert.deepStrictEqual(e.store.getIssues({ status: 'current' }).map(issue => issue.id), ['new']);
			assert.strictEqual(events, 0);
		} finally { cancellation.dispose(); }
	});
	test('0038: Изоляция соседних пар и проектов', async () => {
		const other = await environment();
		try {
			await e.store.commit(await e.ticket(), [e.issue()]);
			await e.store.commit(await e.ticket(2, 'test-b'), [e.issue('neighbor', 'test-b')]);
			e.store.setRuleRevisions(other.project.key, { 'test-a': 'r1' });
			await e.store.commit(await other.ticket(), [other.issue('other')]);
			await e.store.commit(await e.ticket(3), []);
			assert.deepStrictEqual(e.store.getIssues().map(i => i.id).sort(), ['neighbor', 'other']);
			assert.strictEqual(e.store.getPairStates().length, 3);
		}
		finally {
			await other.cleanup();
		}
	});
	test('Снимок проверенных полей и различий защищён от мутации и отзывается при инвалидации', async () => {
		const keys = ['flag'], difference = { propertyKey: 'flag', actual: false, expected: true, message: 'Флаг' };
		const unverified = ['other'], finding = { propertyKey: 'flag', message: 'Тип' };
		const observation = observeTargetChanges(e.store, e.target.uri);
		try {
			const ticket = await e.ticket();
			observation.mark();
			await e.store.commit(ticket, [{ ...e.issue(), profileId: 'profile', propertyDifferences: [difference],
				propertyFindings: [finding] }], keys, unverified);
			observation.check('commit');
			unverified.pop();
			finding.message = '';
			keys.push('other');
			difference.actual = true;
			const filter = { targetKey: ticket.target.targetKey };
			const first = e.store.query(filter);
			assert.deepStrictEqual(first.pairStates[0].checkedPropertyKeys, ['flag']);
			assert.deepStrictEqual(first.pairStates[0].unverifiedPropertyKeys, ['other']);
			assert.strictEqual(first.issues[0].propertyFindings![0].message, 'Тип');
			(first.pairStates[0].unverifiedPropertyKeys as string[]).pop();
			(first.issues[0].propertyFindings![0] as typeof finding).message = '';
			assert.deepStrictEqual(e.store.query(filter).pairStates[0].unverifiedPropertyKeys, ['other']);
			assert.strictEqual(e.store.query(filter).issues[0].propertyFindings![0].message, 'Тип');
			assert.strictEqual(first.issues[0].propertyDifferences![0].actual, false);
			(first.pairStates[0].checkedPropertyKeys as string[]).pop();
			(first.issues[0].propertyDifferences![0] as typeof difference).actual = true;
			assert.deepStrictEqual(e.store.query(filter).pairStates[0].checkedPropertyKeys, ['flag']);
			assert.strictEqual(e.store.query(filter).issues[0].propertyDifferences![0].actual, false);
			await e.store.commit(await e.ticket(2), [], ['flag'], ['other']);
			observation.check('commit');
			e.store.invalidateUri(e.target.uri);
			observation.check('invalidate');
			assert.strictEqual(e.store.query(filter).pairStates[0].checkedPropertyKeys, undefined);
			assert.strictEqual(e.store.query(filter).pairStates[0].unverifiedPropertyKeys, undefined);
			observation.assertUris();
		} finally { observation.dispose(); }
	});
	test('0039: Инвалидация исходника и зависимости', async () => {
		const uri = fileUri(await e.write('Related.bsl', 'dependency'));
		const ticket = withFacts({ ...await e.ticket(), dependencies: [{ uri, version: await persistedVersion(uri), generation: 0 }] });
		await e.store.commit(ticket, [e.issue()]);
		await e.store.commit(await e.ticket(2, 'test-b'), [e.issue('neighbor', 'test-b')]);
		assert.strictEqual(e.store.invalidateUri(uri).length, 1);
		assert.deepStrictEqual(e.store.getIssues().map(i => i.id), ['neighbor']);
		assert.strictEqual(e.store.getIssues({ status: 'stale' }).length, 1);
		e.store.invalidateUri(e.target.uri);
		assert.deepStrictEqual(e.store.getIssues(), []);
	});
	test('042-09-0004: удаление фиксирует общие и пропущенные URI до вызова подписчиков', async () => {
		const { store } = e;
		const base = await e.ticket(), skip = await e.ticket(2, 'test-b');
		const directory = fileUri(e.dir);
		const target = async (name: string) => ({ ...e.target, uri: fileUri(await e.write(name)), targetKey: name });
		const second = await target('Second.bsl'), late = await target('Late.bsl');
		assert.ok(await store.commit(base, [e.issue()]));
		assert.ok(await store.deactivatePair(skip));
		assert.ok(await store.deactivatePair(withFacts({ ...skip, target: second, sourceVersion: await persistedVersion(second.uri) })));
		let added = false;
		const subscription = store.onDidChange(() => {
			subscription.dispose();
			store.removeRule('test-b', true);
			added = store.fail(withFacts({ ...base, target: late }), 'error');
		});
		assert.deepStrictEqual(store.removeDirectory(directory), []);
		assert.ok(added);
		assert.deepStrictEqual([e.target, second, late].map(item => store.fileGeneration(item.uri)), [1, 1, 0]);
		assert.deepStrictEqual(store.removeDirectory(directory), []);
		assert.strictEqual(store.removeDirectory(directory), undefined);
	});
	test('0040: Технические ошибки сохраняют результат', async () => {
		await e.store.commit(await e.ticket(), [e.issue()]);
		for (const status of ['error', 'cancelled', 'unsupported'] as const) {
			assert.ok(e.store.fail(await e.ticket(2), status, { code: status, message: 'Тестовые данные' }));
			assert.deepStrictEqual(e.store.getIssues().map(i => i.id), ['one']);
			assert.strictEqual(e.store.getPairStates()[0].error?.code, status);
		}
	});
	test('0041: Старый full не перезаписывает новый partial', async () => {
		for (const status of ['completed', 'error', 'cancelled'] as const) {
			const old = await e.ticket(1);
			const gate = deferred<void>();
			const pending = (async () => { await gate.promise; return status === 'completed' ? e.store.commit(old, [e.issue('old')]) : e.store.fail(old, status); })();
			assert.ok(await e.store.commit(await e.ticket(2), [e.issue('new')]));
			gate.resolve();
			assert.strictEqual(await pending, false);
			assert.deepStrictEqual(e.store.getIssues().map(i => i.id), ['new']);
			assert.strictEqual(e.store.getPairStates()[0].stale, false);
		}
	});
	test('Отменённая пара теряет текущие поля и замечания, более новая проверка сохраняется', async () => {
		const cancelled = new vscode.CancellationTokenSource();
		try {
			cancelled.cancel();
			await e.store.commit(await e.ticket(1), [e.issue()], ['flag']);
			const ticket = { ...await e.ticket(2), cancellation: cancelled.token };
			assert.ok(e.store.fail(ticket, 'cancelled'));
			assert.deepStrictEqual(e.store.getIssues({ status: 'current' }), []);
			assert.strictEqual(e.store.getPairStates()[0].checkedPropertyKeys, undefined);
			await e.store.commit(await e.ticket(3), [], ['flag']);
			assert.strictEqual(e.store.fail(ticket, 'cancelled'), false);
			assert.deepStrictEqual(e.store.getPairStates()[0].checkedPropertyKeys, ['flag']);
		} finally { cancelled.dispose(); }
	});
	test('0042: Отказ устаревшим tickets', async () => {
		await e.store.commit(await e.ticket(), [e.issue()]);
		let events = 0;
		const subscription = e.store.onDidChange(change => {
			if (change.reason === 'commit') {
				events++;
			}
		});
		const source = new vscode.CancellationTokenSource();
		source.cancel();
		try {
			const base = await e.ticket(2);
			for (const patch of [{ sourceVersion: 'old' }, { settingsRevision: 'old' }, { cancellation: source.token },
				{ dependencies: [{ uri: e.target.uri, version: 'old', generation: 0 }] }]) {
				assert.strictEqual(await e.store.commit({ ...base, ...patch }, []), false);
			}
			assert.strictEqual(events, 0);
			assert.strictEqual(e.store.getIssues().length, 1);
		}
		finally {
			source.dispose();
			subscription.dispose();
		}
	});
	for (const removal of ['rule', 'sources', 'project', 'dispose']) {
		test('066 R5: первая запись после очистки не восстанавливает проект — ' + removal, async () => {
			const { store, project, target } = e;
			const ticket = await e.ticket();

			switch (removal) {
				case 'rule':
					store.removeRule(ticket.ruleId, true);
					store.setRuleRevisions(project.key, { [ticket.ruleId]: ticket.settingsRevision });
					break;
				case 'sources': store.removeSources(project.key, [target.sourceKey]); break;
				case 'project': store.removeProject(project.key); break;
				case 'dispose': store.dispose(); break;
			}
			assert.strictEqual(await store.commit(ticket, [e.issue('late')]), false);
			assert.strictEqual(store.fail(ticket, 'error'), false);
			assert.strictEqual(store.tracksUri(target.uri), false);
			assert.deepStrictEqual(store.getPairStates(), []);
			if (removal === 'dispose') { assert.throws(() => store.read({ kind: 'pairs' }), /закрыто/); }
		});
	}
	test('0042: Настройки A → B → A инвалидируют старый ticket только своего правила', async () => {
		const original = await e.ticket(), independent = await e.ticket(1, 'test-b');
		e.store.setRuleRevisions(e.project.key, { 'test-a': 'r2' });
		e.store.setRuleRevisions(e.project.key, { 'test-a': 'r1' });
		assert.strictEqual(await e.store.commit(original, [e.issue()]), false);
		assert.ok(await e.store.commit(independent, [e.issue('b', 'test-b')]));
		assert.ok(await e.store.commit(await e.ticket(2), [e.issue('fresh')]));
		assert.deepStrictEqual(e.store.getIssues().map((issue) => issue.id), ['fresh', 'b']);
	});
	test('0044: Проверка выбранного правила или пары не удостоверяет весь проект или цель', async () => {
		const targetKey = e.target.targetKey, ruleId = 'test-a', projectKey = e.project.key;
		assert.ok(await e.store.commit(await e.ticket(), [e.issue()]));
		const scan: ScanResult = { runId: 'scan-1', projectKey,
			requested: { mode: 'partial', projectRoot: e.root, pairs: [{ targetKey, ruleId }] },
			selectedRules: [{ id: ruleId, area: 'bsl', category: 'style', severity: 'warning', sourceKinds: ['bsl'] }],
			ruleRevisions: { [ruleId]: 'r1' }, ruleEpochs: { [ruleId]: 0 },
			actualTargets: [targetKey], pairs: [{ targetKey, ruleId, status: 'completed', issues: 1 }],
			inventoryEpoch: 0, inventoryCurrent: true, sourceCompleteness: { bsl: true },
			complete: true, status: 'completed', issues: 1, errors: [] };
		e.store.recordScan(scan);
		assert.strictEqual(e.store.query({ projectKey, ruleId, targetKey }).complete, true);
		assert.strictEqual(e.store.query({ projectKey, targetKey }).complete, false);
		assert.strictEqual(e.store.query({ projectKey, uri: e.target.uri }).complete, false);
		assert.strictEqual(e.store.query({ projectKey, ruleId }).complete, false);
		e.store.recordScan({ ...scan, runId: 'scan-2', requested: { mode: 'full', projectRoot: e.root, ruleIds: [ruleId] },
			status: 'noApplicableRules', selectedRules: [], pairs: [], actualTargets: [] });
		assert.strictEqual(e.store.query({ projectKey }).complete, false);
	});
	test('0044: История удалённого проекта очищена, опоздавшее событие не восстанавливает её', () => {
		const epoch = e.store.projectGeneration(e.project.key);
		const scan: ScanResult = { runId: 'scan-1', projectKey: e.project.key,
			requested: { mode: 'full', projectRoot: e.root }, actualTargets: [], pairs: [],
			complete: false, status: 'running', issues: 0, errors: [] };
		assert.ok(e.store.recordScan(scan, epoch));
		assert.strictEqual(e.store.query().scans.length, 1);
		e.store.removeProject(e.project.key);
		assert.strictEqual(e.store.recordScan({ ...scan, status: 'completed', complete: true }, epoch), false);
		assert.deepStrictEqual(e.store.query().scans, []);
	});
	test('012-06-0007: сводка файла учитывает проходы всех его проектов, неизвестный URI остаётся непроверенным', async () => {
		const ticket = await e.ticket(), uri = e.target.uri, ruleId = ticket.ruleId;
		assert.ok(await e.store.commit(ticket, [e.issue()]));
		const owner: ScanResult = { runId: 'scan-1', projectKey: e.project.key, requested: { projectRoot: e.root, mode: 'full' },
			actualTargets: [e.target.targetKey], pairs: [{ targetKey: e.target.targetKey, ruleId, status: 'completed', issues: 1 }],
			complete: true, status: 'completed', issues: 1, errors: [] };
		e.store.recordScan(owner);
		const other = { ...e.project, root: e.dir, key: projectKeyOf(e.dir) };
		const otherScan: ScanResult = { ...owner, runId: 'scan-2', projectKey: other.key, requested: { projectRoot: other.root, mode: 'full' },
			actualTargets: [], pairs: [], issues: 0 };
		const error = { code: 'sourceEnumerateFailed', message: 'metadata', projectKey: other.key, sourceKind: 'metadata' as const };
		for (const errors of [[], [error]]) {
			e.store.recordScan({ ...otherScan, errors, complete: !errors.length, status: errors.length ? 'partial' : 'completed' });
			for (const filter of [{ uri }, { targetKey: e.target.targetKey }]) {
				const known = e.store.query(filter);
				assert.deepStrictEqual(known.scans.map(scan => scan.projectKey), [owner.projectKey]);
				assert.deepStrictEqual(known.errors, []);
				assert.ok(known.complete);
			}
			const unknown = e.store.query({ uri: uri + '.unknown' });
			assert.deepStrictEqual(unknown.scans.map(scan => scan.projectKey), [other.key, owner.projectKey]);
			assert.deepStrictEqual(unknown.errors, errors);
			assert.strictEqual(unknown.complete, false);
		}
		e.store.recordScan({ ...otherScan, actualTargets: [e.target.targetKey] });
		assert.ok(e.store.query({ targetKey: e.target.targetKey }).scans.some(scan => scan.projectKey === other.key));
		// An explicit request is evidence of overlap even before this project's first commit.
		const explicit: ScanResult = { ...otherScan, runId: 'scan-3', requested: { projectRoot: other.root, mode: 'partial', files: [uri] } };
		e.store.recordScan({ ...explicit, status: 'queued', complete: false });
		assert.strictEqual(e.store.query({ uri }).complete, false);
		assert.ok(e.store.query({ uri }).scans.some(scan => scan.runId === 'scan-3'));
		const source = sourceRoots(other)[0];
		const target = { ...e.target, projectKey: other.key, sourceKey: source.key,
			targetKey: targetKeyOf(source, 'bsl', vscode.Uri.parse(uri).fsPath) };
		e.store.setRuleRevisions(other.key, { [ruleId]: ticket.settingsRevision });
		assert.ok(await e.store.commit(issuedTicket(e.store, { ...ticket, project: other, projectKey: other.key, target }), []));
		const checked = { actualTargets: [target.targetKey], pairs: [{ targetKey: target.targetKey, ruleId, status: 'completed' as const, issues: 0 }] };
		e.store.recordScan({ ...explicit, ...checked });
		e.store.recordScan({ ...otherScan, runId: 'scan-4', ...checked });
		const shared = e.store.query({ uri });
		assert.deepStrictEqual(shared.scans.map(scan => scan.projectKey), [other.key, owner.projectKey]);
		assert.ok(shared.complete);
		e.store.invalidateUri(uri);
		assert.strictEqual(e.store.query({ uri, status: 'current' }).complete, false);
	});
	test('0043: Очистка полного обхода ограничена scope', async () => {
		await e.store.commit(await e.ticket(), [e.issue()]);
		await e.store.commit(await e.ticket(2, 'test-b'), [e.issue('neighbor', 'test-b')]);
		const input = { projectKey: e.project.key, inventoryGeneration: 0, projectGeneration: 0, sequence: 3,
			ruleIds: ['test-a'], kinds: ['bsl'] as const, applicablePairs: new Set<string>() };
		e.store.bumpInventory(e.project.key);
		assert.strictEqual(e.store.reconcileFull(input), false);
		assert.strictEqual(e.store.getIssues().length, 2);
		assert.ok(e.store.reconcileFull({ ...input, inventoryGeneration: 1 }));
		assert.deepStrictEqual(e.store.getIssues().map(i => i.id), ['neighbor']);
	});
	test('042-09-0006: последовательное удаление сохраняет порядок, новые и чужие пары и отзывает старый билет', async () => {
		const { store, project } = e;
		const other = await environment();
		try {
			const base = await e.ticket();
			const events: { uris: readonly string[]; buckets: string[] }[] = [];
			const files = [e.target.uri, fileUri(await e.write('Two.bsl')), fileUri(await e.write('Three.xml')),
				fileUri(await e.write('Four.bsl'))];
			for (const [index, uri] of files.entries()) {
				const target = { ...e.target, uri, targetKey: index ? uri : e.target.targetKey,
					sourceKind: index === 2 ? 'metadata' as const : 'bsl' as const };
				assert.ok(await store.commit(withFacts({ ...base, target, sourceVersion: await persistedVersion(uri), sequence: index + 1 }),
					[{ ...e.issue(), targetKey: target.targetKey, location: { ...e.issue().location, uri } }]));
			}
			store.setRuleRevisions(other.project.key, { 'test-a': 'r1' });
			assert.ok(await store.commit(await other.ticket(), [other.issue()]));
			store.onDidChange(change => events.push({ uris: change.uris, buckets: change.issueBuckets.map(key => key.uri) }));
			const input = { projectKey: project.key, inventoryGeneration: 0, projectGeneration: 0, sequence: 3,
				ruleIds: ['test-a'], kinds: ['bsl'] as const, applicablePairs: new Set<string>() };
			assert.ok(store.reconcileFull({ ...input, ruleEpochs: { 'test-a': 1 } }));
			assert.strictEqual(events.length, 0);
			assert.ok(store.reconcileFull(input));
			const removed = files.slice(0, 2).map(canonicalFileUri);
			assert.deepStrictEqual(events, [{ uris: removed, buckets: removed }]);
			assert.strictEqual(await store.commit(base, []), false);
			assert.strictEqual(store.getIssues().length, 3);
			store.removeProject(project.key);
			assert.deepStrictEqual(events[1].buckets, files.slice(2).map(canonicalFileUri));
			assert.deepStrictEqual(events[2].uris, files.slice(2).map(canonicalFileUri));
			assert.deepStrictEqual(store.getIssues().map(issue => issue.projectKey), [other.project.key]);
			assert.deepStrictEqual([...store['freshness']['settings'].keys()], [JSON.stringify([other.project.key, 'test-a'])]);
		} finally { await other.cleanup(); }
	});
	test('0044: Фильтры, копии, события и удаление', async () => {
		const observation = observeTargetChanges(e.store, e.target.uri);
		try {
			await e.store.commit(await e.ticket(), [e.issue()]);
			observation.check('commit');
			const filter = { projectKey: e.project.key, sourceKey: e.target.sourceKey, targetKey: e.target.targetKey,
				uri: e.target.uri, ruleId: 'test-a', area: 'bsl' as const, category: 'style' as const, severity: 'warning' as const, status: 'current' as const };
			const found = e.store.getIssues(filter);
			assert.strictEqual(found.length, 1);
			Object.assign(found[0].location.range.start, { line: 99 });
			assert.strictEqual(e.store.getIssues()[0].location.range.start.line, 0);
			assert.deepStrictEqual(e.store.getIssues({ ...filter, severity: 'error' }), []);
			e.store.removeUri(e.target.uri);
			observation.check('remove');
			assert.deepStrictEqual(e.store.getIssues({ status: 'all' }), []);
			observation.assertUris(true);
			await e.store.commit(await e.ticket(2), [e.issue()]);
			e.store.removeProject(e.project.key);
			assert.deepStrictEqual(e.store.getPairStates(), []);
		}
		finally {
			observation.dispose();
		}
	});
});
