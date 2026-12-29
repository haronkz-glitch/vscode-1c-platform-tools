import { callbackEngine } from './callbackEngine';
import { sourceCalls } from './sourceCalls';
import { inventoryChange } from '../../features/codeStyle/sources/project/metadataFilePaths';
import * as assert from 'node:assert';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import fs, { unlink, writeFile } from 'node:fs/promises';
import { mock } from 'node:test';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { checkRelatedRoles } from './relatedRolesFormats';
import { checkRoleRightsFormat, metadataRuntime, metadataWriter, rightsXml, roleFixture } from './roleRightsFormats';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { checkMetadataObjects } from './metadataObjectsFormats';
import { messageProviderMetadata } from './task119Fixtures';
import { checkAdoptedFlags } from './adoptedFlagsFormats';
import { issuedTicket, environment, type Environment, rule, token, deferred, effective, readClientFlags } from './helpers';
import { plannerFixture } from './plannerFixture';
import { ScanPlanner } from '../../features/codeStyle/core/scanPlanner';
import { unconfirmedBslRules } from '../../features/codeStyle/core/bslSaveResults';
import { ScanScheduler } from '../../features/codeStyle/core/scheduler';
import * as scanWorkQueue from '../../features/codeStyle/core/scanWorkQueue';
import { RuleRegistry } from '../../features/codeStyle/core/ruleCatalog/ruleRegistry';
import { SourceRegistry } from '../../features/codeStyle/sources/sourceRegistry';
import { SettingsProvider } from '../../features/codeStyle/core/settings';
import { CodeStyleEngine } from '../../features/codeStyle/execution/engine';
import { IssueStore } from '../../features/codeStyle/core/issueStore';
import * as scanSelection from '../../features/codeStyle/core/scanSelection';
import * as identity from '../../features/codeStyle/core/identity';
import { ChangedTargets } from '../../features/codeStyle/core/checkScope';
import * as projects from '../../features/codeStyle/sources/project/projectSource';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import { FormSourceProvider } from '../../features/codeStyle/sources/forms/formSource';
import { formDataPathMissingMemberRule } from '../../features/codeStyle/rules/forms/form-data-path-missing-member.check';
import * as sourceVersion from '../../features/codeStyle/core/sourceVersion';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { exportedRule, fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import type { PairResult, ScanResult, ScanScope } from '../../features/codeStyle/core/types';
import type { SourceInventory, SourceProvider } from '../../features/codeStyle/contracts/sourceProvider';
import type { SourceKind, TargetDescriptor } from '../../features/codeStyle/contracts/targets';
import type { DispatchMessage } from '../../features/codeStyle/workers/dispatcherProtocol';
suite('Code Style: Planner', () => {
	let e: Environment;
	let rules: RuleRegistry;
	let sources: SourceRegistry;
	let planner: ScanPlanner;
	let disabledSources: string[];
	let resolving: (() => Promise<void>) | undefined;
	setup(async () => {
		e = await environment();
		disabledSources = [];
		resolving = undefined;
		rules = new RuleRegistry();
		rules.register(rule());
		rules.register(rule('test-b'));
		sources = new SourceRegistry();
		sources.register(new BslSourceProvider());
		const subject = await plannerFixture(async root => {
			await resolving?.();
			return root === e.root ? e.project : undefined;
		});
		const settings = new SettingsProvider(rules), safeRead = settings.safeRead.bind(settings);
		settings.safeRead = root => ({ ...safeRead(root), disabledSources, checkMode: e.store.checkScope(e.project.key).mode });
		planner = new subject.ScanPlanner(rules, sources, settings, callbackEngine(), e.store);
	});
	teardown(async () => { planner.dispose(); await e.cleanup(); });

	for (const kind of ['processor', 'report'] as const) {
		test(`#97: полный проход правила форм по ${kind === 'processor' ? 'EPF' : 'ERF'} сообщает unsupported`, async () => {
			const name = 'External';
			const group = kind === 'processor' ? 'ExternalDataProcessor' : 'ExternalReport';
			const entry = await e.write(`${name}/${name}.xml`,
				`<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.21"><${group}/></MetaDataObject>`);
			await e.write(`${name}/Forms/Main/Ext/Form.xml`, '<Form/>');
			const external = { dir: path.dirname(entry), kind, format: 'designer' as const, name, file: name };
			e.project.layout.configuration = undefined;
			e.project.layout[kind === 'processor' ? 'processors' : 'reports'] = [external];
			const metadata = { readCommonModuleFlags() {}, schemaVersion: () => assert.fail('Формы EPF/ERF не читаются') };
			sources.register(new FormSourceProvider(metadata as unknown as ConstructorParameters<typeof FormSourceProvider>[0],
				{} as ConstructorParameters<typeof FormSourceProvider>[1]));
			rules.register(formDataPathMissingMemberRule);
			const scan = await planner.scan({ projectRoot: e.root, mode: 'full', ruleIds: [formDataPathMissingMemberRule.id] },
				'external-forms', 1, token);
			assert.strictEqual(scan.status, 'unsupported', JSON.stringify(scan));
			assert.strictEqual(scan.complete, false);
			assert.deepStrictEqual(scan.actualTargets, []);
			assert.deepStrictEqual(scan.pairs, []);
			assert.deepStrictEqual(scan.errors.map(error => [error.code, error.sourceKind, error.path]),
				[['unsupportedSource', 'form', entry]]);
		});
	}

	for (const format of ['designer', 'edt'] as const) {
		test('ID-043: адресные проверки прав, Git и md-sparrow, ' + format, async function () {
			const jar = process.env.MD_SPARROW_JAR;
			if (!jar) { this.skip(); }
			this.timeout(60_000);
			await checkRoleRightsFormat(e, format, jar, rules, sources, planner);
		});
		test('ID-047: смена связанной роли, адресная проверка и Git, ' + format, async function () {
			const jar = process.env.MD_SPARROW_JAR;
			if (!jar) { this.skip(); }
			this.timeout(60_000);
			await checkRelatedRoles(e, format, jar, rules, sources, planner);
		});
		test('ID-046: свойства и связи метаданных, ' + format, async function () {
			const jar = process.env.MD_SPARROW_JAR;
			if (!jar) { this.skip(); }
			this.timeout(60_000);
			await checkMetadataObjects(e, format, jar, rules, sources, planner);
		});
	}

	test('#53: незаполненный DefinedType не лишает достоверности роли, документы и Delete', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(60_000);
		const config = metadataRuntime(e.root, jar);
		try {
			const { object, file } = await roleFixture(e, 'designer', [['Document', 'Sale'], ['DefinedType', 'Missing']]);
			await object('Document', 'Sale', 5);
			await writeFile(file, rightsXml(true));
			const provider = new MetadataSourceProvider(createMockExtensionContext(e.root));
			const inventory = await provider.enumerate(e.project, {}, token);
			assert.deepEqual(inventory.errors.map(error => error.code), ['metadataTypeDefinitionMissing']);
			const role = inventory.targets.find(target => target.objectType === 'Role' && target.name === 'Test')!;
			const probe = rule('test-53', { sourceKinds: ['metadata'], check: async ({ metadata }) => {
				const facts = [];
				for (const options of [undefined, { view: 'composed' }] as const) {
					for (const kind of ['Role', 'Document', 'DefinedType']) {
						const list = await metadata.list(kind, options);
						assert.ok(list.status === 'ready');
						facts.push(list.complete);
					}
				}
				for (const rights of [await metadata.roleRights(), await metadata.roleRights({ names: ['Delete'] })]) {
					assert.ok(rights.status === 'ready');
					const sale = [...rights.effectiveRights('Delete')].find(row => row.fullName === 'Document.Sale');
					facts.push(sale?.value, sale?.origin);
				}
				assert.deepEqual(facts, [true, true, false, true, true, false, true, 'default', true, 'default']);
				return [];
			} });
			const { pairs: [pair] } = await callbackEngine().checkTarget(e.project, role, provider, [probe],
				{ [probe.id]: { ...effective, area: 'metadata' } }, token, () => 0);
			assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
			const { rule: deletion } = exportedRule(createRequire(__filename)(fixturePath('../../../user-rules/right-delete.js')));
			const check = async () => {
				const { pairs: [audit] } = await callbackEngine().checkTarget(e.project, role, provider, [deletion],
					{ [deletion.id]: { ...effective, options: { excludeRoleNamePattern: '', excludeObjectNamePattern: '' } } }, token, () => 0);
				assert.equal(audit.status, 'completed', JSON.stringify(audit.error));
				return audit;
			};
			const confirmed = await check();
			assert.match(confirmed.issues.find(issue => issue.anchor === 'document.sale:delete')!.message, /по умолчанию/u);
			assert.deepEqual(confirmed.unchecked ?? [], []);
			await unlink(file);
			await provider.enumerate(e.project, {}, token);
			const unknown = await check();
			assert.deepEqual(unknown.issues, []);
			assert.deepEqual(unknown.unchecked?.map(reason => reason.code), ['role-rights-unavailable']);
		} finally { config.mock.restore(); await stopMdSparrowResidents(); }
	});

	test('#53: Planner принимает отсутствие типа в CF и CFE на целях BSL и метаданных', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(60_000);
		const config = metadataRuntime(e.root, jar);
		try {
			const { role } = await roleFixture(e, 'designer');
			const extension = metadataWriter((name, text) => e.write('Ext/' + name, text), 'designer');
			await extension('Configuration', 'Configuration', 8, '<DefinedType>Missing</DefinedType>', '<ObjectBelonging>Adopted</ObjectBelonging>');
			e.project.layout.extensions.push({ dir: path.join(e.dir, 'Ext'), format: 'designer', name: 'Ext', isExtension: true });
			const provider = new MetadataSourceProvider(createMockExtensionContext(e.root), key => e.store.inventoryRevision(key));
			const read = provider.read.bind(provider);
			// Designer 0.8.0 не возвращает состав DefinedType. Подставляем только его после появления файла.
			provider.read = async (...args) => {
				const target = args[1];
				if (target.objectType !== 'DefinedType') { return read(...args); }
				return { kind: 'metadata', uri: target.uri, version: target.metadata!.targetVersion!,
					dto: { kind: 'definedType', internalName: 'Missing', definedType: { type: { types: ['xs:string'] } } } };
			};
			sources.register(provider);
			sources.get('bsl')!.resolveMetadataType = provider.resolveMetadataType;
			const appear = () => extension('DefinedType', 'Missing', 9, '', '<Type><v8:Type>xs:string</v8:Type></Type>');
			let early = false;
			const id = 'test-53';
			rules.register(rule(id, { sourceKinds: ['metadata', 'bsl'], check: async ({ metadata }) => {
				const result = await metadata.resolveType({ typeSets: ['cfg:DefinedType.Missing'] });
				assert.ok(result.status === 'ready');
				if (early) { await appear(); e.store.bumpInventory(e.project.key); }
				if (result.complete) { assert.equal(result.type.alternatives[0].name, 'xs:string'); }
				return result.complete ? [] : { issues: [], unchecked: [{ code: 'missing-type', reason: result.incomplete!.reason }] };
			} }));
			const files = [e.target.uri, projects.fileUri(role)];
			let sequence = 0;
			const scan = (targets = files) => planner.scan({ projectRoot: e.root, mode: 'partial',
				files: targets, ruleIds: [id] }, 'missing-' + ++sequence, sequence, token);
			const retries: string[] = [];
			const subscription = e.store.onDidChangeBeforeCommit(pairs => retries.push(...pairs.map(pair => pair.sourceKind)));
			const result = await scan();
			assert.deepEqual(result.pairs.map(pair => [pair.status, pair.unchecked?.[0]?.code]),
				[['completed', 'missing-type'], ['completed', 'missing-type']], JSON.stringify(result));
			assert.deepEqual(retries, []);
			const file = await appear();
			e.store.bumpInventory(e.project.key);
			const root = projects.sourceForFile(e.project, file)!;
			const affected = e.store.invalidateDescriptor(projects.fileUri(file), inventoryChange(root, file)!);
			assert.deepEqual(affected.map(pair => pair.sourceKind).sort(), ['bsl', 'metadata']);
			const updated = await scan();
			assert.deepEqual(updated.pairs.map(pair => [pair.status, pair.unchecked]), [['completed', undefined], ['completed', undefined]]);
			early = true;
			for (const target of files) {
				await unlink(file);
				e.store.bumpInventory(e.project.key);
				assert.deepEqual((await scan([target])).pairs.map(pair => pair.status), ['stale']);
			}
			assert.deepEqual(retries.sort(), ['bsl', 'metadata']);
			subscription.dispose();
		} finally { config.mock.restore(); await stopMdSparrowResidents(); }
	});

	const bsl = () => sources.get('bsl') as BslSourceProvider;
	function beforeBatch(step: number, action: () => Promise<void>) {
		const enumerate = bsl().enumerateBatches.bind(bsl());
		bsl().enumerateBatches = (...args) => {
			const iterator = enumerate(...args), next = iterator.next.bind(iterator);
			let count = 0;
			iterator.next = async () => {
				if (++count === step) { await action(); }
				return next();
			};
			return iterator;
		};
	}
	async function nestedModule() {
		const dir = path.join(e.dir, 'Nested');
		e.project.layout.extensions.push({ dir, name: 'Nested', format: 'designer', isExtension: true });
		const file = await e.write('Nested/Second.bsl');
		const source = projects.sourceForFile(e.project, file)!;
		return { sourceKey: source.key, uri: projects.fileUri(file), targetKey: identity.targetKeyOf(source, 'bsl', file) };
	}
	function select(disabled: string[]) {
		disabledSources = disabled;
		e.store.applySourceScope(e.project.key, new Set(disabled));
	}
	test('017: изменения ограничивают полное перечисление, частичные цели и пары до запуска поставщика', async () => {
		const nested = await nestedModule();
		const changed = new ChangedTargets(e.project, [{ path: projects.filePath(e.target.uri)!, exists: true }]);
		e.store.applyCheckScope(e.project.key, { mode: 'changes', changed });
		const enumerate = mock.method(sources.get('bsl')!, 'enumerate');
		const full = { projectRoot: e.root, mode: 'full' } as const;
		const result = await planner.scan(full, 'run-1', 1, token);
		assert.deepEqual(result.actualTargets, [e.target.targetKey]);
		assert.deepEqual(result.pairs.map(pair => pair.ruleId), ['test-a', 'test-b']);
		assert.deepEqual(result.inventorySources, [e.target.sourceKey]);
		assert.equal(result.checkMode, 'changes');
		assert.equal(result.complete, true);
		assert.deepEqual(enumerate.mock.calls[0].arguments[1].files, [e.target.uri]);
		assert.deepEqual(enumerate.mock.calls[0].arguments[1].sourceKeys, [e.target.sourceKey]);
		for (const selector of [{ files: [nested.uri] }, { targetKeys: [nested.targetKey] },
			{ pairs: [{ ruleId: 'test-a', targetKey: nested.targetKey }] }]) {
			const scope = { projectRoot: e.root, mode: 'partial' as const, ...selector };
			const none = await planner.scan(scope, 'run-2', 2, token);
			assert.equal(none.status, 'noApplicableRules');
			assert.deepEqual(none.requested, scope);
			assert.deepEqual(none.errors, []);
		}
		e.store.applyCheckScope(e.project.key, { mode: 'changes', changed: new ChangedTargets(e.project, []) });
		const empty = await planner.scan(full, 'run-3', 3, token);
		assert.equal(empty.complete, true);
		assert.deepEqual([empty.inventoryTargetCount, empty.inventorySources, empty.actualTargets], [0, [], []]);
		assert.equal(enumerate.mock.callCount(), 1);
		assert.equal(e.store.recordScan(empty), true);
		assert.equal(e.store.query({ projectKey: e.project.key }).complete, true);
		assert.equal(e.store.query({ projectKey: e.project.key, targetKey: e.target.targetKey }).complete, false);
	});
	test('017: устаревший обход после повторного появления тех же путей не публикует результат', async () => {
		const entered = deferred<void>(), release = deferred<void>();
		resolving = () => { entered.resolve(); return release.promise; };
		const selected = { mode: 'changes' as const, changed: new ChangedTargets(e.project,
			[{ path: projects.filePath(e.target.uri)!, exists: true }]) };
		e.store.applyCheckScope(e.project.key, selected);
		const scan = planner.scan({ projectRoot: e.root, mode: 'full' }, 'run-1', 1, token);
		await entered.promise;
		e.store.applyCheckScope(e.project.key, { mode: 'all' });
		e.store.applyCheckScope(e.project.key, selected);
		release.resolve();
		const result = await scan;
		assert.deepEqual([result.status, result.complete, result.issues, result.pairs], ['stale', false, 0, []]);
		assert.equal(e.store.recordScan(result), false);
	});
	test('017: неподдерживаемый явный файл диагностируется сам по себе и рядом с изменённым модулем', async () => {
		const changed = new ChangedTargets(e.project, [{ path: projects.filePath(e.target.uri)!, exists: true }]);
		e.store.applyCheckScope(e.project.key, { mode: 'changes', changed });
		const bad = projects.fileUri(await e.write('Configuration.txt'));
		const scan = (files: string[]) => planner.scan({ projectRoot: e.root, mode: 'partial', files }, 'run-1', 1, token);
		const invalid = await scan([bad]);
		assert.deepEqual([invalid.complete, invalid.status, invalid.errors[0]?.code], [false, 'unsupported', 'unsupportedSource']);
		const mixed = await scan([bad, e.target.uri]);
		assert.deepEqual([mixed.complete, mixed.status, mixed.actualTargets, mixed.errors[0]?.code],
			[false, 'partial', [e.target.targetKey], 'unknownTarget']);
	});
	test('016: полный проход и объединение явных селекторов передают только владельцев выбранных целей', async () => {
		const nested = await nestedModule();
		const enumerate = mock.method(bsl(), 'enumerate');
		const batches = mock.method(bsl(), 'enumerateBatches');
		const base = { projectRoot: e.root, mode: 'partial' } as const;
		const pair = { targetKey: nested.targetKey, ruleId: 'test-a' };
		select([nested.sourceKey]);
		for (const scope of [{ ...base, mode: 'full' as const }, { ...base, files: [nested.uri, e.target.uri] },
			{ ...base, targetKeys: [nested.targetKey, e.target.targetKey] }, { ...base, files: [e.target.uri], pairs: [pair] }]) {
			const result = await planner.scan(scope, 'mixed', 1, token);
			assert.deepEqual(result.requested, scope);
			assert.deepEqual(result.actualTargets, [e.target.targetKey]);
			assert.deepEqual(result.errors, []);
			assert.deepEqual(result.inventorySources, [e.target.sourceKey]);
			const route = scope.mode === 'full' ? batches : enumerate;
			assert.deepEqual(route.mock.calls.at(-1)!.arguments[1].sourceKeys, [e.target.sourceKey]);
		}
		assert.deepEqual([batches.mock.callCount(), enumerate.mock.callCount()], [1, 3]);
		batches.mock.resetCalls();
		enumerate.mock.resetCalls();
		for (const scope of [{ ...base, pairs: [pair] }, { ...base, files: [nested.uri + '.absent'] },
			{ ...base, targetKeys: [nested.targetKey] }, { ...base, mode: 'full' as const, sourceKeys: [] }]) {
			const result = await planner.scan(scope, 'excluded', 2, token);
			assert.deepEqual([result.status, result.inventorySources, result.actualTargets, result.pairs, result.issues],
				['noApplicableRules', [], [], [], 0]);
		}
		select([nested.sourceKey, e.target.sourceKey]);
		const missing = await planner.scan({ ...base, files: ['http://other/Module.bsl'], targetKeys: ['unknown'] }, 'missing', 3, token);
		assert.deepEqual(missing.errors.map(error => error.code), ['unsupportedSource', 'unknownTarget']);
		assert.equal((await planner.scan({ ...base, mode: 'full' }, 'empty', 4, token)).status, 'noApplicableRules');
		assert.equal(enumerate.mock.callCount(), 0);
		assert.equal(batches.mock.callCount(), 0);
	});
	test('016: изменение при разрешении проекта останавливает старое перечисление', async () => {
		const entered = deferred<void>(), release = deferred<void>();
		resolving = () => { entered.resolve(); return release.promise; };
		const enumerate = mock.method(bsl(), 'enumerate');
		const batches = mock.method(bsl(), 'enumerateBatches');
		const run = planner.scan({ projectRoot: e.root, mode: 'full' }, 'resolve', 1, token);
		await entered.promise;
		select([e.target.sourceKey]);
		select([]);
		release.resolve();
		assert.equal((await run).status, 'stale');
		assert.equal(enumerate.mock.callCount(), 0);
		assert.equal(batches.mock.callCount(), 0);
	});
	test('016: отсутствие файла и цели одного источника не добавляет ошибок соседу', async () => {
		const nested = await nestedModule();
		const provider = sources.get('bsl')!;
		const enumerate = provider.enumerate.bind(provider);
		provider.enumerate = (project, selection, cancel) =>
			enumerate(project, { sourceKeys: selection.sourceKeys, files: [e.target.uri] }, cancel);
		const scope = { projectRoot: e.root, mode: 'partial', files: [nested.uri + '.missing', e.target.uri],
			targetKeys: [nested.targetKey + '.missing'], pairs: [{ ruleId: 'test-a', targetKey: nested.targetKey + '.other' }] } as const;
		const run = await planner.scan(scope, 'scan-1', 1, token);
		assert.deepEqual(run.errors.map(error => [error.code, error.sourceKey]), Array(3).fill(['unknownTarget', nested.sourceKey]));
		e.store.recordScan(run);
		assert.deepEqual(e.store.query({ sourceKey: e.target.sourceKey }).errors, []);
		select([nested.sourceKey]);
		assert.deepEqual(e.store.query().errors, []);
		assert.deepEqual(e.store.query({ sourceKey: e.target.sourceKey }).errors, []);
	});
	test('016: сбой при приёме результата помечается источником цели', async () => {
		const nested = await nestedModule();
		const commit = e.store.commitTarget.bind(e.store);
		e.store.commitTarget = async entries => {
			if (entries[0].ticket.target.sourceKey === nested.sourceKey) { throw new Error('commit failed'); }
			return commit(entries);
		};
		const run = await planner.scan({ projectRoot: e.root, mode: 'full' }, 'scan-1', 1, token);
		assert.deepEqual(run.errors.map(error => [error.code, error.sourceKey, error.targetKey]),
			[['targetCheckFailed', nested.sourceKey, nested.targetKey]]);
		e.store.recordScan(run);
		select([nested.sourceKey]);
		assert.deepEqual(e.store.query().errors, []);
	});
	test('016: сводка различает фактическое покрытие, пустой выбор и историю после смены области', async () => {
		const nested = await nestedModule();
		rules.register(issueRule('bsl'));
		const scope = { projectRoot: e.root, mode: 'full' } as const;
		const filter = { projectKey: e.project.key };
		const scan = async (id: number, sourceKeys?: string[]) => {
			const result = await planner.scan({ ...scope, sourceKeys }, 'scan-' + id, id, token);
			e.store.recordScan(result);
		};
		await scan(1, [nested.sourceKey]);
		assert.equal(e.store.query(filter).complete, false);
		assert.equal(e.store.query({ ...filter, sourceKey: nested.sourceKey }).complete, true);
		assert.equal(e.store.query({ ...filter, sourceKey: e.target.sourceKey }).complete, false);
		await scan(2);
		assert.equal(e.store.query(filter).complete, true);
		select([nested.sourceKey]);
		const history = e.store.query(filter);
		assert.equal(history.complete, false);
		assert.deepEqual(history.scans[0].actualTargets, [e.target.targetKey]);
		assert.equal(history.scans[0].issues, 1);
		assert.deepEqual(history.pairStates.map(pair => [pair.ruleId, pair.sourceKey, pair.stale]).sort(),
			['issue-bsl', 'test-a', 'test-b'].map(id => [id, e.target.sourceKey, false]));
		await scan(3);
		assert.equal(e.store.query(filter).complete, true);
		assert.equal(e.store.query({ ...filter, sourceKey: nested.sourceKey }).complete, false);
		select([nested.sourceKey, e.target.sourceKey]);
		await scan(4);
		const empty = e.store.query(filter);
		assert.deepEqual([empty.scans[0].inventorySources, empty.issues, empty.pairStates], [[], [], []]);
		select([]);
		assert.equal(e.store.query(filter).complete, false);
	});
	function trackWatches() {
		const scope = e.store.sourceScope, watch = scope.watch.bind(scope);
		const subscriptions: { keys: readonly string[]; token: vscode.CancellationToken; disposed: number }[] = [];
		scope.watch = (...args) => {
			const linked = watch(...args);
			const entry = { keys: args[1], token: linked.token, disposed: 0 };
			subscriptions.push(entry);
			return { token: linked.token, dispose() { entry.disposed++; linked.dispose(); } };
		};
		return subscriptions;
	}
	test('#57: два перечисления и одна подписка целей на источник в каждом запуске', async () => {
		const nested = await nestedModule();
		const targets = [await metadataTarget(), await metadataTarget('Second.xml')];
		registerMetadata(async () => inventory(targets));
		const subscriptions = trackWatches();
		const keys = [e.target.sourceKey, nested.sourceKey, e.target.sourceKey];
		for (const [index, key] of keys.entries()) {
			const scan = await planner.scan({ projectRoot: e.root, mode: 'full', sourceKeys: [key] }, 'watch-' + index, index + 1, token);
			assert.equal(scan.actualTargets.length, key === nested.sourceKey ? 1 : 3);
			const current = subscriptions.slice(index * 3);
			assert.deepStrictEqual(current.map(item => [item.keys, item.disposed]), [[[key], 1], [[key], 1], [[key], 1]]);
		}
		assert.equal(new Set(subscriptions.map(item => item.token)).size, 9);
	});
	test('016: отмена общего enumerate повторяет оставшийся источник, старый reconcile сохраняет новые пары', async () => {
		const nested = await nestedModule();
		const entered = deferred<vscode.CancellationToken>(), release = deferred<void>();
		const subscriptions = trackWatches();
		const inputs: (readonly string[] | undefined)[] = [];
		const enumerate = bsl().enumerateBatches.bind(bsl());
		bsl().enumerateBatches = (project, selection, cancel) => {
			inputs.push(selection.sourceKeys);
			const iterator = enumerate(project, selection, cancel);
			if (inputs.length === 1) {
				const next = iterator.next.bind(iterator);
				iterator.next = async () => { entered.resolve(cancel); await release.promise; return next(); };
			}
			return iterator;
		};
		const scope = { projectRoot: e.root, mode: 'full' } as const;
		const old = planner.scan(scope, 'old', 1, token);
		try {
			const first = await entered.promise;
			select([nested.sourceKey]);
			assert.equal(first.isCancellationRequested, true);
			select([]);
			const fresh = await planner.scan({ ...scope, sourceKeys: [nested.sourceKey] }, 'fresh', 2, token);
			assert.deepEqual(fresh.actualTargets, [nested.targetKey]);
			release.resolve();
			const result = await old;
			assert.equal(result.complete, false);
			assert.deepEqual(result.inventorySources, [e.target.sourceKey]);
			assert.deepEqual(result.actualTargets, [e.target.targetKey]);
			assert.deepEqual(inputs.slice(1), [[nested.sourceKey], [e.target.sourceKey]]);
			assert.strictEqual(subscriptions[0].token, first);
			assert.deepStrictEqual(subscriptions.map(item => item.disposed), [1, 1, 1, 1, 1]);
			assert.equal(new Set(subscriptions.map(item => item.token)).size, 5);
			assert.equal(e.store.getPairStates({ sourceKey: nested.sourceKey }).length, 2);
		} finally { release.resolve(); await old; }
	});
	test('016: отключение при выполнении правила отзывает только его источник и принятую сводку', async () => {
		const nested = await nestedModule(), entered = deferred<vscode.CancellationToken>(), release = deferred<void>();
		rules.register(rule('hold', { check: async context => {
			if (context.target.sourceKey === nested.sourceKey) { entered.resolve(context.cancellation); await release.promise; }
			return [{ message: 'remark', location: { ...e.issue().location, uri: context.target.uri } }];
		} }));
		const scope = { projectRoot: e.root, mode: 'full', ruleIds: ['hold'] } as const;
		// Keep the attempt open so disabling the source always creates a retry watcher.
		beforeBatch(2, () => release.promise);
		const subscriptions = trackWatches();
		const run = planner.scan(scope, 'hold', 1, token);
		try {
			const cancellation = await entered.promise;
			select([nested.sourceKey]);
			assert.ok(cancellation.isCancellationRequested);
			select([]);
			release.resolve();
			const result = await run;
			assert.deepEqual(result.actualTargets, [e.target.targetKey]);
			assert.equal(result.complete, false);
			assert.equal(result.issues, 1);
			assert.deepStrictEqual(subscriptions.map(item => item.disposed), [1, 1, 1, 1]);
			assert.equal(e.store.getPairStates({ sourceKey: nested.sourceKey }).length, 0);
		} finally { release.resolve(); await run; }
	});
	for (const stage of ['read', 'commit'] as const) {
		test('016: выключение и включение до ответа ' + stage + ' сохраняет новую проверку', async () => {
			const entered = deferred<void>(), release = deferred<void>();
			const hold = async () => { entered.resolve(); await release.promise; };
			if (stage === 'read') {
				const provider = sources.get('bsl')!, read = provider.read.bind(provider);
				provider.read = async (...args) => { provider.read = read; await hold(); return read(...args); };
			} else {
				const commit = e.store.commitTarget.bind(e.store);
				e.store.commitTarget = async entries => { e.store.commitTarget = commit; await hold(); return commit(entries); };
			}
			rules.register(rule('reader', { prefetch: ['target'], check: context => [{
				message: 'snapshot', location: { ...e.issue().location, uri: context.target.uri },
			}] }));
			const scope = { projectRoot: e.root, mode: 'full', ruleIds: ['reader'] } as const;
			const old = planner.scan(scope, 'scan-1', 1, token);
			try {
				await Promise.race([entered.promise, old.then(result => assert.fail(JSON.stringify(result)))]);
				select([e.target.sourceKey]);
				select([]);
				const fresh = await planner.scan(scope, 'scan-2', 2, token);
				assert.equal(fresh.issues, 1);
				release.resolve();
				const late = await old;
				assert.equal(late.complete, false);
				assert.deepEqual([late.actualTargets, late.pairs, late.issues], [[], [], 0]);
				assert.equal(e.store.getIssues({ status: 'current' }).length, 1);
			} finally { release.resolve(); await old; }
		});
	}
	test('016: при занятом Worker отменённое назначение освобождает очередь до запуска потока', async () => {
		await workerRule('background', 'return [];');
		const subject = workerPlanner(), waiting = deferred<void>();
		const queue = scanWorkQueue.ScanWorkQueue.prototype;
		const ready = queue.ready;
		const available = mock.method(subject.pool, 'restoreAndCountAvailable', () => 0);
		const execute = mock.method(subject.pool, 'execute');
		queue.ready = function<T>(kind: SourceKind, cancel: vscode.CancellationToken, dispatch: () => Promise<T>) {
			const result = ready.call(this, kind, cancel, dispatch) as Promise<T>;
			waiting.resolve();
			return result;
		};
		try {
			const scan = subject.scan(['background']);
			await Promise.race([waiting.promise, scan.then(result => assert.fail(JSON.stringify(result)))]);
			select([e.target.sourceKey]);
			select([]);
			const result = await scan;
			assert.deepEqual(result.actualTargets, []);
			assert.equal(result.complete, false);
			assert.equal(execute.mock.callCount(), 0);
			available.mock.restore();
			assert.equal((await subject.scan(['background'])).status, 'completed');
			assert.equal(execute.mock.callCount(), 1);
		} finally { queue.ready = ready; available.mock.restore(); execute.mock.restore(); await subject.dispose(); }
	});

	function configuredPlanner(maxConcurrency: number, engine = callbackEngine()): ScanPlanner {
		const settings = new SettingsProvider(rules);
		settings.safeRead = root => ({ settings: { ...settings.read(root), maxConcurrency } });
		return new (planner.constructor as typeof ScanPlanner)(rules, sources, settings, engine, e.store);
	}

	async function workerRule(id: string, body: string, prefetch?: readonly ('target' | 'configuration')[], supportsTarget?: () => boolean) {
		const definition = rule(id, { prefetch, supportsTarget, requires: ['read', 'readRelated'],
			check: () => assert.fail('Проверка должна выполняться в Worker') });
		const script = `module.exports = {...${JSON.stringify(definition)},
			async check(ctx) { ${body} }
		};`;
		const path = await e.write(id + '.cjs', script);
		rules.addUserRules([definition], new Map([[id, {
			kind: 'module', path, fingerprint: createHash('sha256').update(script).digest('hex'),
		}]]));
		return path;
	}
	function workerPlanner(maxConcurrency?: number, full = false, dispatched = false, scanOnSave?: boolean) {
		const pool = new WorkerPool(fixturePath('../../../out/codeStyle/worker.js'), dispatched ? 4 : 1, undefined,
			dispatched ? fixturePath('../../../out/codeStyle/dispatcher.js') : undefined);
		const settings = new SettingsProvider(rules);
		if (maxConcurrency !== undefined || scanOnSave !== undefined) {
			settings.safeRead = root => ({ settings: { ...settings.read(root),
				...(maxConcurrency !== undefined && { maxConcurrency }), ...(scanOnSave !== undefined && { scanOnSave }) } });
		}
		const subject = new (planner.constructor as typeof ScanPlanner)(rules, sources, settings, new CodeStyleEngine(), e.store, pool);
		const scan = (ruleIds: string[], forRule = (_id: string) => token) => subject.scan(
			full ? { projectRoot: e.root, mode: 'full', ruleIds } :
				{ projectRoot: e.root, files: [e.target.uri], mode: 'partial', ruleIds }, 'worker', 1, token, forRule);
		return { scan, pool, subject, dispose: () => { subject.dispose(); return pool.dispose(); } };
	}

	const row = (targetKey: string, status: PairResult['status'], ruleId = 'test-a'): PairResult =>
		({ targetKey, ruleId, status, issues: 0 });
	for (const variant of ['empty', 'single', 'cancelled', 'rejected'] as const) {
		test('#136: доставка строк fence обработчикам сохранений — ' + variant, async () => {
			const delivered: [string, readonly PairResult[] | undefined][] = [], retries: string[] = [];
			const pairs = [row('A', 'completed'), row('A', 'error'), row('B', 'cancelled'), row('D', 'completed')];
			const keys = variant === 'empty' ? [] : variant === 'single' ? ['B'] : ['C1', 'A', 'B', 'C2'];
			let registered: string[] | undefined;
			const subject = await plannerFixture(async () => e.project, async ({ saves }) => {
				for (const key of keys) {
					saves.set(key[0], accepted => {
						delivered.push([key, accepted]);
						const local = [{ ...row(key[0], 'completed'), applied: true }];
						if (unconfirmedBslRules(['test-a'], accepted, local).length) { retries.push(key); }
					});
				}
				registered = [...saves.keys()];
				return { targets: [], errors: [], revision: 'empty', complete: true };
			});
			const requested: ScanScope = { projectRoot: e.root, mode: 'full' };
			const finished: ScanResult = { requested, projectKey: e.project.key, runId: 'saves', complete: false,
				status: 'cancelled', actualTargets: ['A', 'B', 'D'], pairs, errors: [], issues: 0 };
			const abandoned: string[] = [];
			const pool = {
				onDidChangeCapacity: () => new vscode.Disposable(() => {}),
				dispatcher: { nextId: () => 1, send() {} },
				storeClient: { available: true, storeGeneration: 1, ready() {}, project() {}, openRun() {}, endPlanning() {},
					abandonRun: (id: string) => abandoned.push(id),
					async fence() {
						if (variant === 'rejected') { throw new Error('Отказ fence'); }
						return finished;
					} },
			} as unknown as WorkerPool;
			const active = new subject.ScanPlanner(rules, sources, new SettingsProvider(rules), callbackEngine(), e.store, pool);
			try {
				const result = await active.scan(requested, 'saves', 1, token);
				assert.deepStrictEqual(registered, variant === 'empty' ? [] : variant === 'single' ? ['B'] : ['C', 'A', 'B']);
				if (variant === 'rejected') {
					assert.deepStrictEqual(abandoned, ['saves']);
					assert.strictEqual(result.status, 'error');
					assert.strictEqual(result.errors.at(-1)?.code, 'workerFailed');
				} else { assert.strictEqual(result, finished); }
				assert.deepStrictEqual(delivered, variant === 'cancelled' ? [['C2', []], ['A', [pairs[0], pairs[1]]], ['B', [pairs[2]]]] :
					variant === 'single' ? [['B', [pairs[2]]]] : []);
				assert.deepStrictEqual(retries, variant === 'cancelled' ? ['C2', 'B'] : variant === 'single' ? ['B'] : []);
			} finally { active.dispose(); }
		});
	}
	test('#136: подтверждение любой строкой и порядок повторов, локально только applied', () => {
		const ids = ['x', 'z', 'y', 'w', 'z'];
		const pairs = [row('A', 'completed', 'x'), row('A', 'error', 'x'),
			row('A', 'error', 'y'), row('A', 'skipped', 'y'), row('A', 'stale', 'z')];
		const local = pairs.map(pair => ({ ...pair, applied: pair.ruleId !== 'x' }));
		assert.deepStrictEqual(unconfirmedBslRules(ids, pairs), ['z', 'w', 'z']);
		assert.deepStrictEqual(unconfirmedBslRules(ids, undefined, local), ['x', 'z', 'w', 'z']);
		assert.deepStrictEqual(unconfirmedBslRules(['x'], undefined, local), ['x']);
	});
	test('#136: перекрывающиеся проходы ждут подтверждения только от принявших правило', () => {
		const passes = [['x', 'y', 'w'], ['y', 'w', 'z']];
		const finish: ((rows: PairResult[]) => void)[] = [], retries: string[][] = [];
		for (const ids of passes) {
			planner['updates'].set((_update, fallback) => {
				finish.push(rows => fallback(unconfirmedBslRules(ids, rows)));
				return ids;
			}, () => {});
		}
		const { projectKey, targetKey, sourceKey } = e.target;
		const claimed = planner.updateBsl({ projectKey, targetKey, sourceKey, version: 'new', sequence: 1, generation: 0 },
			ids => retries.push(ids));
		assert.deepStrictEqual([...claimed], ['x', 'y', 'w', 'z']);
		finish[0]([]);
		assert.deepStrictEqual(retries, [['x']]);
		finish[1]([row(targetKey, 'completed', 'y')]);
		assert.deepStrictEqual(retries, [['x'], ['w', 'z']]);
	});
	test('#80: full discovery sends 2003 descriptors while eight commits are held', async function () {
		this.timeout(60_000);
		for (let i = 0; i < 2002; i += 64) {
			await Promise.all(Array.from({ length: Math.min(64, 2002 - i) }, (_, j) => e.write((i + j) + '.bsl')));
		}
		await workerRule('probe', 'return [];');
		const { subject, pool, dispose } = workerPlanner(8, true, true);
		const client = pool.dispatcher!;
		const end = deferred<void>(), full = deferred<void>(), ninth = deferred<void>(), last = deferred<void>();
		const first = deferred<void>(), rest = deferred<void>(), finish = deferred<void>();
		const batches: (number | string)[] = [];
		let starts = 0, bound = 0, commits = 0;
		beforeBatch(1, async () => { assert.equal(starts, 1); });
		const send = client.send.bind(client);
		client.send = message => {
			send(message);
			if (message.type === 'batch') { batches.push(message.entries.length); }
			if (message.type === 'end') { batches.push('end'); end.resolve(); }
			if (message.type === 'bind') { bound++; }
		};
		const coverage = mock.method(e.store, 'applyCoverageInventory');
		const context = new AsyncLocalStorage<string>();
		let tickets = 0;
		const ticket = e.store.ticket.bind(e.store);
		e.store.ticket = data => {
			assert.equal(context.getStore(), data.runId);
			tickets++;
			return ticket(data);
		};
		const commit = e.store.commitTarget.bind(e.store);
		e.store.commitTarget = async entries => {
			const index = ++commits;
			if (index === 8) { full.resolve(); }
			if (index === 9) { ninth.resolve(); }
			if (index === 2003) { last.resolve(); await finish.promise; }
			else { await (index === 1 ? first : rest).promise; }
			return commit(entries);
		};
		const run = context.run('all', () => subject.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['probe'] }, 'all',
			1, token, undefined, () => starts++));
		const early = run.then(result => assert.fail(JSON.stringify(result.errors.slice(0, 2))));
		try {
			await Promise.race([Promise.all([end.promise, full.promise]), early]);
			assert.deepStrictEqual(batches, [...Array(125).fill(16), 3, 'end']);
			assert.deepStrictEqual([starts, bound, tickets], [1, 8, 8]);
			first.resolve();
			await Promise.race([ninth.promise, early]);
			assert.deepStrictEqual([bound, tickets], [9, 9]);
			rest.resolve();
			await Promise.race([last.promise, early]);
			assert.equal(coverage.mock.callCount(), 0);
			finish.resolve();
			const result = await run;
			assert.ok(result.complete, JSON.stringify(result.errors.slice(0, 2)));
			assert.equal(result.pairs.length, 2003);
			assert.equal(coverage.mock.callCount(), 1);
			assert.deepStrictEqual([client['scans'].size, pool['pending'].size, client['requests'].size], [0, 0, 0]);
		} finally {
			first.resolve(); rest.resolve(); finish.resolve();
			await run;
			await dispose();
		}
	});

	test('#80: a prepared partial target keeps its admission ID through dispatch and commit', async () => {
		await workerRule('prepared', 'return [];');
		const { pool, scan, dispose } = workerPlanner(1, false, true);
		const client = pool.dispatcher!, send = client.send.bind(client);
		const events = new Map<number, string[]>();
		client.send = message => {
			if ('operationId' in message) {
				const id = message.operationId;
				events.set(id, [...events.get(id) ?? [], message.type]);
			}
			send(message);
		};
		try {
			const result = await scan(['prepared']);
			assert.equal(result.status, 'completed', JSON.stringify(result.errors));
			assert.deepStrictEqual([...events.values()].filter(types => types.includes('ready')),
				[['request', 'ready', 'release']]);
		} finally { await dispose(); }
	});

	function recordDispatch(pool: WorkerPool) {
		const client = pool.dispatcher!, send = client.send.bind(client);
		const messages: DispatchMessage[] = [];
		client.send = message => { messages.push(message); send(message); };
		return messages;
	}
	function terminalScan(scheduler: ScanScheduler, accept = (_result: ScanResult) => true) {
		const pending = deferred<ScanResult>();
		const sub = scheduler.onDidChangeScanState(result => {
			if (result.status === 'queued' || result.status === 'running' || !accept(result)) { return; }
			sub.dispose();
			pending.resolve(result);
		});
		return pending.promise;
	}

	test('#85: полный проход и одиночное сохранение передают описания и получают одинаковый результат', async function () {
		this.timeout(15_000);
		await Promise.all(Array.from({ length: 34 }, (_, i) => e.write(i + '.bsl', '\uFEFFМодуль ' + i)));
		const file = projects.filePath(e.target.uri)!;
		await writeFile(file, '\uFEFFМодуль');
		const range = e.issue().location.range;
		await workerRule('reader', `const { text } = await ctx.read();
			return [{message: text, location: {uri: ctx.target.uri, range: ${JSON.stringify(range)}}}];`, ['target']);
		const { subject, pool, dispose } = workerPlanner(3, true, true, true);
		const scheduler = new ScanScheduler(subject, rules, e.store);
		const messages = recordDispatch(pool);
		const coverage = mock.method(e.store, 'applyCoverageInventory');
		const fullInventory = mock.method(bsl(), 'enumerateBatches');
		const providerRead = mock.method(bsl(), 'read');
		const hostReads = mock.method(fs, 'readFile');
		const calls = sourceCalls();
		const uri = identity.canonicalFileUri(e.target.uri);
		const scope: ScanScope = { projectRoot: e.root, mode: 'partial', files: [uri], ruleIds: ['reader'] };
		const batchSizes = () => messages.flatMap(message => message.type === 'batch' ? [message.entries.length] : []);
		const bindCount = () => messages.filter(message => message.type === 'bind').length;
		const readyCount = () => messages.filter(message => message.type === 'ready').length;
		try {
			const full = await scheduler.run({ projectRoot: e.root, mode: 'full', ruleIds: ['reader'] });
			assert.ok(full.complete, JSON.stringify(full.errors));
			assert.deepStrictEqual(batchSizes(), [16, 16, 3]);
			assert.deepStrictEqual([bindCount(), readyCount(), full.pairs.length], [35, 0, 35]);
			const first = e.store.getIssues({ status: 'current' }).find(issue => issue.targetKey === e.target.targetKey);
			assert.equal(first?.message, 'Модуль');
			const version = await persistedVersion(uri);
			const generation = e.store.sourceScope.snapshot(e.project.key).generation(e.target.sourceKey);
			const observation = { generation, version, sequence: 51, written: true };
			for (const [observed, sequence] of [[observation, 51], [{ ...observation, version: 'older' }, 0],
				[{ ...observation, generation: generation + 1 }, 0]] as const) {
				messages.length = 0;
				calls.reset();
				hostReads.mock.resetCalls();
				const saved = terminalScan(scheduler);
				scheduler.scheduleBslFile(e.root, uri, ['reader'], e.target.sourceKey, observed);
				const partial = await saved;
				assert.ok(partial.complete, JSON.stringify(partial.errors));
				assert.equal(partial.requested.mode, 'partial');
				assert.deepStrictEqual(partial.pairs, full.pairs.filter(pair => pair.targetKey === e.target.targetKey));
				const result = e.store.getIssues({ status: 'current' }).find(issue => issue.targetKey === e.target.targetKey);
				assert.deepStrictEqual(result, first);
				assert.deepStrictEqual(batchSizes(), [1]);
				const batch = messages.find(message => message.type === 'batch')!;
				const { target, generation: describedGeneration, sequence: describedSequence, input, ...rest } = batch.entries[0];
				assert.ok(input);
				assert.deepStrictEqual([target.targetKey, target.sourceVersion, describedGeneration, describedSequence, identity.keyOfPath(input.fsPath)],
					[e.target.targetKey, version, generation, sequence, identity.keyOfPath(file)]);
				assert.deepStrictEqual(rest, { retained: false });
				const bind = messages.find(message => message.type === 'bind')!;
				assert.deepStrictEqual(Object.keys(bind).sort(), ['flags', 'ids', 'measure', 'operationId', 'type']);
				assert.deepStrictEqual(bind.ids, ['reader']);
				assert.deepStrictEqual([bindCount(), readyCount(), messages.filter(message => message.type === 'request').length], [1, 0, 1]);
				assert.deepStrictEqual([calls.stat(file), calls.real(file), providerRead.mock.callCount()], [1, 0, 0]);
				assert.ok(!hostReads.mock.calls.some(call => typeof call.arguments[0] === 'string' &&
					identity.keyOfPath(call.arguments[0]) === identity.keyOfPath(file)));
				assert.strictEqual(subject['updates'].size, 0);
			}
			assert.equal(coverage.mock.callCount(), 1);
			assert.equal(fullInventory.mock.callCount(), 1);
			messages.length = 0;
			assert.ok((await scheduler.run(scope)).complete);
			assert.deepStrictEqual([batchSizes(), bindCount(), readyCount()], [[], 0, 1]);
			const ready = messages.find(message => message.type === 'ready')!;
			assert.deepStrictEqual(Object.keys(ready).sort(), ['flags', 'measure', 'operationId', 'task', 'type']);
			messages.length = 0;
			assert.ok((await scheduler.run({ ...scope, files: undefined, ruleIds: undefined,
				pairs: [{ ruleId: 'reader', targetKey: e.target.targetKey }] })).complete);
			assert.deepStrictEqual([batchSizes(), bindCount(), readyCount()], [[], 0, 1]);
			await workerRule('predicate', 'return [];', undefined, () => true);
			messages.length = 0;
			const fallback = terminalScan(scheduler);
			scheduler.scheduleBslFile(e.root, uri, ['predicate'], e.target.sourceKey, observation);
			assert.ok((await fallback).complete);
			assert.deepStrictEqual([batchSizes(), bindCount(), readyCount()], [[1], 0, 1]);
			const reserve = messages.find(message => message.type === 'ready')!;
			assert.equal(messages.some(message => message.type === 'request' && message.operationId === reserve.operationId), false);
			messages.length = 0;
			e.store.applyCheckScope(e.project.key, { mode: 'changes', changed: new ChangedTargets(e.project, [{ path: file, exists: true }]) });
			const git = await scheduler.run(scope);
			assert.ok(git.complete, JSON.stringify(git.errors));
			assert.deepStrictEqual([git.checkMode, batchSizes(), bindCount(), readyCount()], ['changes', [], 0, 1]);
		} finally {
			scheduler.dispose();
			coverage.mock.restore(); fullInventory.mock.restore(); providerRead.mock.restore(); hostReads.mock.restore(); calls.restore();
			await dispose();
		}
	});

	for (const reason of ['file', 'source'] as const) {
		test('#85: отмена ожидающего сохранения — ' + reason, async function () {
			this.timeout(12_000);
			const a = e.target;
			const neighbor = reason === 'file' ? (await bsl().enumerate(e.project,
				{ files: [projects.fileUri(await e.write('Neighbor.bsl'))] }, token)).targets[0] : await nestedModule();
			await workerRule('saved', 'return [];');
			const { subject, pool, dispose } = workerPlanner(1, false, true, true);
			const scheduler = new ScanScheduler(subject, rules, e.store);
			const queue = new scanWorkQueue.ScanWorkQueue(pool);
			const client = pool.dispatcher!, messages = recordDispatch(pool), send = client.send.bind(client);
			const held = deferred<void>(), release = deferred<void>();
			const queued = deferred<Extract<DispatchMessage, { type: 'batch' }>>();
			let blocker: Promise<void> | undefined;
			client.send = message => {
				if (message.type === 'batch' && !blocker) {
					blocker = queue.run('other', 'metadata', 1, token, () => { held.resolve(); return release.promise; });
					queued.resolve(message);
				}
				send(message);
			};
			const tickets = mock.method(e.store, 'ticket');
			const targets = reason === 'file' ? [a, neighbor] : [a];
			const observations = await Promise.all(targets.map(async target => ({ generation: 0,
				sequence: 1, written: true, version: await persistedVersion(target.uri) })));
			const uri = identity.canonicalFileUri(a.uri);
			const old = terminalScan(scheduler);
			try {
				const time = Date.now(), clock = mock.method(Date, 'now', () => time);
				try {
					for (const [index, target] of targets.entries()) {
						scheduler.scheduleBslFile(e.root, identity.canonicalFileUri(target.uri), ['saved'], target.sourceKey, observations[index]);
					}
				} finally { clock.mock.restore(); }
				const batch = await Promise.race([queued.promise, old.then(result => assert.fail(JSON.stringify(result)))]);
				await held.promise;
				assert.equal(batch.entries.length, targets.length);
				assert.equal(tickets.mock.callCount(), 0);
				if (reason === 'source') {
					select([a.sourceKey]);
					assert.ok(!(await old).complete);
					assert.deepStrictEqual(messages.filter(message => message.type === 'revoke').map(message => message.change),
						[{ kind: 'sources', sourceKeys: [a.sourceKey] }]);
					assert.equal(tickets.mock.callCount(), 0);
					return;
				}
				const file = projects.filePath(a.uri)!;
				for (const [sequence, text] of [[2, 'Вторая'], [3, 'Последняя запись']] as const) {
					await writeFile(file, text);
					e.store.invalidateUri(uri);
					scheduler.cancelForFile(uri);
					scheduler.scheduleBslFile(e.root, uri, ['saved'], a.sourceKey,
						{ ...observations[0], sequence, version: await persistedVersion(uri) });
				}
				const late = { type: 'activate', attempt: batch.attempt, operationId: client.nextId(), targetKey: a.targetKey, sequence: 1 };
				client['thread']!.emit('message', late);
				await new Promise<void>(resolve => setImmediate(resolve));
				assert.equal(tickets.mock.callCount(), 0);
				assert.ok(messages.some(message => message.type === 'revoke' && message.change.kind === 'target' && message.change.targetKey === a.targetKey));
				const latest = terminalScan(scheduler, result => result.requested.files?.length === 1);
				release.resolve();
				const oldResult = await old;
				assert.deepStrictEqual([oldResult.status, oldResult.complete], ['partial', false]);
				assert.deepStrictEqual(new Map(oldResult.pairs.map(pair => [pair.targetKey, pair.status])),
					new Map([[a.targetKey, 'cancelled'], [neighbor.targetKey, 'completed']]));
				assert.equal(oldResult.pairs.length, 2);
				assert.ok((await latest).complete);
				assert.deepStrictEqual(messages.flatMap(message => message.type === 'batch' ? message.entries : [])
					.filter(entry => entry.target.targetKey === a.targetKey).map(entry => entry.sequence), [1, 3]);
				assert.deepStrictEqual(tickets.mock.calls.map(call => call.arguments[0].target.targetKey), [neighbor.targetKey, a.targetKey]);
			} finally {
				release.resolve();
				await blocker;
				tickets.mock.restore();
				scheduler.dispose(); queue.dispose(); await dispose();
			}
		});
	}

	for (const firstCompleted of [false, true]) {
		test('#85: повторная запись при активной partial, первая цель завершена — ' + firstCompleted, async function () {
			this.timeout(12_000);
			const { target } = e;
			const file = projects.filePath(target.uri)!;
			await writeFile(file, '\uFEFFСтарая запись');
			const neighbor = projects.fileUri(await e.write('Neighbor.bsl', '\uFEFFСоседний модуль'));
			const range = e.issue().location.range;
			await workerRule('saved', `const { text } = await ctx.read();
				return [{message: text, location: {uri: ctx.target.uri, range: ${JSON.stringify(range)}}}];`);
			const { subject, pool, dispose } = workerPlanner(2, false, true, true);
			const scheduler = new ScanScheduler(subject, rules, e.store);
			const messages = recordDispatch(pool);
			const held = deferred<void>(), release = deferred<void>(), committed = deferred<void>();
			const uri = identity.canonicalFileUri(target.uri);
			const neighborUri = identity.canonicalFileUri(neighbor);
			const version = await persistedVersion(uri), neighborVersion = await persistedVersion(neighborUri);
			const submit = pool.submit.bind(pool), commit = e.store.commitTarget.bind(e.store);
			pool.submit = async (...args) => {
				const result = await submit(...args);
				if (args[0].sourceVersion === (firstCompleted ? neighborVersion : version)) {
					held.resolve();
					await release.promise;
				}
				return result;
			};
			e.store.commitTarget = async entries => {
				const result = await commit(entries);
				if (entries.some(entry => entry.ticket.sourceVersion === version)) { committed.resolve(); }
				return result;
			};
			const old = terminalScan(scheduler, result => result.requested.files?.length === 2);
			const latest = terminalScan(scheduler, result => result.requested.files?.length === 1);
			try {
				const time = Date.now(), clock = mock.method(Date, 'now', () => time);
				try {
					for (const [file, stamp] of [[uri, version], [neighborUri, neighborVersion]]) {
						scheduler.scheduleBslFile(e.root, file, ['saved'], target.sourceKey,
							{ generation: 0, version: stamp, sequence: 1, written: true });
					}
				} finally { clock.mock.restore(); }
				await Promise.race([held.promise, old.then(result => assert.fail(JSON.stringify(result)))]);
				if (firstCompleted) { await committed.promise; }
				assert.equal(subject['updates'].size, 0);
				for (const [sequence, text] of [[2, 'Промежуточная запись'], [3, 'Последняя запись']] as const) {
					await writeFile(file, '\uFEFF' + text);
					e.store.invalidateUri(uri);
					scheduler.cancelForFile(uri);
					scheduler.scheduleBslFile(e.root, uri, ['saved'], target.sourceKey,
						{ generation: 0, sequence, written: true, version: await persistedVersion(uri) });
				}
				release.resolve();
				const prior = await old;
				assert.equal(prior.pairs.length, 2);
				assert.deepStrictEqual(prior.pairs.filter(pair => pair.targetKey === target.targetKey).map(pair => pair.status),
					[firstCompleted ? 'completed' : 'cancelled']);
				assert.ok((await latest).complete);
				const bound = messages.filter(message => message.type === 'bind');
				assert.equal(bound.length, 3);
				assert.deepStrictEqual(messages.flatMap(message => message.type === 'batch' ? message.entries : [])
					.filter(entry => entry.target.targetKey === target.targetKey).map(entry => entry.sequence), [1, 3]);
				assert.deepStrictEqual(e.store.getIssues({ status: 'current' }).map(issue => issue.message).sort(),
					['Последняя запись', 'Соседний модуль']);
			} finally {
				release.resolve();
				e.store.commitTarget = commit;
				scheduler.dispose(); await dispose();
			}
		});
	}

	test('#80: empty discovery starts once before next, pre-cancelled discovery never starts', async () => {
		await unlink(projects.filePath(e.target.uri)!);
		const { subject, dispose } = workerPlanner(8, true, true);
		const cancel = new vscode.CancellationTokenSource();
		let starts = 0, advances = 0;
		beforeBatch(1, async () => { advances++; assert.equal(starts, 1); });
		const run = () => subject.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['test-a'] }, 'empty', 1,
			cancel.token, undefined, () => starts++);
		try {
			await run();
			assert.deepStrictEqual([starts, advances], [1, 1]);
			cancel.cancel();
			await run();
			assert.deepStrictEqual([starts, advances], [1, 1]);
		} finally { cancel.dispose(); await dispose(); }
	});

	test('#80: dispatcher exit during enumeration closes the iterator and rejects coverage', async () => {
		await Promise.all(Array.from({ length: 34 }, (_, i) => e.write(i + '.bsl')));
		const { subject, pool, scan, dispose } = workerPlanner(1, true, true);
		const client = pool.dispatcher!;
		beforeBatch(2, async () => { await client['thread']!.terminate(); });
		const iterator = bsl().enumerateBatches.bind(bsl());
		let closed = false;
		bsl().enumerateBatches = (...args) => {
			const source = iterator(...args), close = source.return.bind(source);
			source.return = value => { closed = true; return close(value); };
			return source;
		};
		try {
			const result = await scan(['test-a']);
			assert.equal(result.complete, false);
			assert.ok(result.errors.length);
			assert.ok(closed);
			assert.equal(subject['updates'].size, 0);
			assert.equal(client['scans'].size, 0);
		} finally { await dispose(); }
	});

	test('#80: losing one source after end preserves its neighbor without another traversal', async () => {
		const nested = await nestedModule();
		const { pool, scan, dispose } = workerPlanner(1, true, true);
		const client = pool.dispatcher!, send = client.send.bind(client);
		const batches = mock.method(bsl(), 'enumerateBatches');
		client.send = message => {
			send(message);
			if (message.type === 'end') { select([nested.sourceKey]); }
		};
		try {
			const result = await scan(['test-a']);
			assert.deepStrictEqual(result.pairs.map(pair => pair.targetKey), [e.target.targetKey]);
			assert.equal(batches.mock.callCount(), 1);
			assert.equal(result.complete, false);
		} finally { await dispose(); }
	});

	for (const state of ['waiting', 'running', 'cancelled']) {
		test('#80: save after end updates one ' + state + ' module or restores onSave', async () => {
			await e.write('Neighbor.bsl');
			await workerRule('reader', 'await ctx.read(); return [];', ['target']);
			const { pool, subject, dispose } = workerPlanner(1, true, true);
			const cancel = new vscode.CancellationTokenSource();
			const entered = deferred<void>(), end = deferred<void>(), release = deferred<void>();
			const decode = vscode.workspace.decode;
			const decoding = mock.method(vscode.workspace, 'decode', async (...args: Parameters<typeof decode>) => {
				entered.resolve();
				await release.promise;
				return decode(...args);
			});
			const client = pool.dispatcher!, send = client.send.bind(client);
			const discovered: TargetDescriptor[] = [];
			let generation = 0;
			client.send = message => {
				send(message);
				if (message.type === 'batch') {
					discovered.push(...message.entries.map(entry => entry.target));
					generation = message.entries[0].generation;
				}
				if (message.type === 'end') { end.resolve(); }
			};
			const checked = mock.method(bsl(), 'prepareWorkerBslRead');
			const fallback: string[][] = [];
			const run = subject.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['reader'] }, 'save', 1, cancel.token);
			try {
				await Promise.race([Promise.all([entered.promise, end.promise]), run.then(result => assert.fail(JSON.stringify(result.errors)))]);
				const index = state === 'running' ? 0 : 1;
				const { uri, projectKey, targetKey, sourceKey, sourceVersion } = discovered[index];
				if (state === 'waiting') {
					await writeFile(projects.filePath(uri)!, 'intermediate');
					e.store.invalidateUri(uri);
					const stamp = await persistedVersion(uri);
					assert.equal(subject.updateBsl({ projectKey, targetKey, sourceKey, generation,
						version: stamp, sequence: 10 }, ids => fallback.push(ids)).size, 1);
				}
				await writeFile(projects.filePath(uri)!, 'version eleven');
				const version = await persistedVersion(uri);
				e.store.invalidateUri(uri);
				const update = { projectKey, targetKey, sourceKey, generation, version, sequence: 11 };
				assert.deepStrictEqual([...subject.updateBsl(update, ids => fallback.push(ids))], ['reader']);
				assert.equal(discovered[index].sourceVersion, sourceVersion);
				if (state === 'cancelled') { cancel.cancel(); }
				release.resolve();
				const result = await run;
				assert.equal(subject['updates'].size, 0);
				assert.equal(client['scans'].size, 0);
				assert.equal(subject.updateBsl({ ...update, sequence: 12 }, () => assert.fail()).size, 0);
				if (state === 'cancelled') {
					assert.equal(result.complete, false);
					assert.deepStrictEqual(fallback, [['reader']]);
					return;
				}
				assert.deepStrictEqual(fallback, []);
				assert.ok(result.complete, JSON.stringify(result.errors));
				assert.equal(result.pairs.length, 2);
				const calls = checked.mock.calls.map(call => call.arguments[1]);
				assert.deepStrictEqual(calls.filter(target => target.targetKey === targetKey).map(target => target.sourceVersion),
					state === 'running' ? [sourceVersion, version] : [version]);
				assert.equal(calls.filter(target => target.targetKey !== targetKey).length, 1);
			} finally {
				release.resolve();
				await run;
				decoding.mock.restore();
				cancel.dispose();
				await dispose();
			}
		});
	}

	function addScript(script: string) {
		const { rule } = exportedRule(createRequire(__filename)(script));
		rules.addUserRules([rule], new Map([[rule.id, {
			kind: 'module', path: script, fingerprint: fingerprint(script),
		}]]));
	}

	for (const format of ['designer', 'edt'] as const) {
		const ids = ['bsp-reuse', 'bsp-predefined-values'];
		const addBsp = () => ids.forEach(id => addScript(fixturePath('../../../user-rules', id + '.js')));
		test('ID-051: флаги заимствованного модуля, ' + format, async function () {
			const jar = process.env.MD_SPARROW_JAR;
			if (!jar) { this.skip(); }
			this.timeout(60_000);
			addBsp();
			const probe = rule('probe', { requires: ['bsl.readCommonModuleFlags'] });
			addScript(await e.write('probe.cjs', `module.exports = { ...${JSON.stringify(probe)},
				async check(ctx) {
					const flags = await ctx.bsl.readCommonModuleFlags();
					return [{ message: JSON.stringify(flags ?? null), location: { uri: ctx.target.uri, range: ${JSON.stringify(e.issue().location.range)} } }];
				}
			};`));
			const subject = workerPlanner();
			try {
				const all = [...ids, probe.id];
				await checkAdoptedFlags(e, format, jar, sources, all, () => subject.scan(all));
			} finally { await subject.dispose(); }
		});

		test('ID-041-01-0001: появление описания общего модуля, ' + format, async () => {
			const edt = format === 'edt';
			const configuration = { ...e.project.layout.configuration!, format };
			e.project = { ...e.project, layout: { ...e.project.layout, configuration } };
			addBsp();
			const provider = sources.get('bsl')!;
			provider.readCommonModuleFlags = readClientFlags;
			provider.readMetadataProperties = await messageProviderMetadata(format,e.write);
			const subject = workerPlanner();
			try {
				const calls = ['Message("hello");', 'PredefinedValue("Catalog.X.Default");'];
				const flag = '<ClientManagedApplication>true</ClientManagedApplication>';
				const xml = '<CommonModule>' + (edt ? flag : '<Properties>' + flag + '</Properties>') + '</CommonModule>';
				for (const count of [0, 1, 2]) {
					const name = 'Late' + count;
					const base = (edt ? 'src/' : '') + 'CommonModules/' + name;
					const file = await e.write(base + (edt ? '/Module.bsl' : '/Ext/Module.bsl'), calls.slice(0, count).join('\n') || 'X = 1;');
					const descriptor = base + (edt ? '/' + name + '.mdo' : '.xml');
					const uri = projects.fileUri(path.join(e.dir, descriptor));
					e.target = { ...e.target, uri: projects.fileUri(file) };
					const before = await subject.scan(ids);
					assert.deepStrictEqual(before.pairs.map(pair => pair.status), ['completed', 'completed'], JSON.stringify(before.errors));
					assert.strictEqual(e.store.getIssues().length, 0);
					assert.equal(before.pairs.filter(pair => pair.unchecked?.some(reason => reason.code === 'common-module-flags')).length, count===2?1:0);
					assert.strictEqual(e.store.tracksUri(uri), count > 0);
					assert.strictEqual(e.store.knownSourceVersion(uri), undefined);
					await e.write(descriptor, xml);
					assert.deepStrictEqual(e.store.invalidateUri(uri).map(pair => pair.ruleId).sort(), ids.slice(0, count).sort());
					assert.deepStrictEqual(e.store.getIssues(), []);
				}
				const fresh = await subject.scan(ids);
				assert.deepStrictEqual(fresh.pairs.map(pair => pair.issues), [1, 1], JSON.stringify(fresh.errors));
				const issues = e.store.getIssues();
				assert.deepEqual(issues.map(issue => issue.ruleId).sort(), ['bsp-predefined-values', 'bsp-reuse']);
				assert.ok(issues.every(issue => issue.message.includes('Клиент')));
			} finally { await subject.dispose(); }
		});
	}

	test('ID-013-08-0020: предикаты и отмена дают полный пакет вместе с одной worker-парой', async () => {
		await workerRule('skip', 'return [];', ['target'], () => false);
		await workerRule('broken', 'return [];', ['target'], () => { throw Error('predicate'); });
		await workerRule('stopped', 'return [];', ['target']);
		let reads = 0;
		sources.get('bsl')!.read = async () => { reads++; throw Error('unexpected read'); };
		await workerRule('worker', "if (!require('node:worker_threads').threadId) throw Error('host'); return [];");
		const subject = workerPlanner(), stopped = new vscode.CancellationTokenSource();
		stopped.cancel();
		try {
			const result = await subject.scan(['skip', 'broken', 'stopped', 'worker'], id => id === 'stopped' ? stopped.token : token);
			assert.deepStrictEqual(result.pairs.map(p => [p.ruleId, p.status]), [
				['broken', 'error'], ['skip', 'skipped'], ['stopped', 'cancelled'], ['worker', 'completed'],
			], JSON.stringify(result.errors));
			assert.ok(result.errors.some(e => e.code === 'supportsTargetFailed'));
			assert.strictEqual(reads, 0);
		} finally { stopped.dispose(); await subject.dispose(); }
	});
	test('ID-013-06-0003: адресная отмена на ленивом чтении сохраняет снимок соседнего правила', async () => {
		for (const id of ['reader-a', 'reader-b']) { await workerRule(id, 'await ctx.read(); return [];'); }
		sources.get('bsl')!.read = async () => assert.fail('Ожидалось чтение в Worker');
		const reading = deferred<void>(), resume = deferred<void>();
		const original = vscode.workspace.decode;
		const decode = mock.method(vscode.workspace, 'decode', async (...args: Parameters<typeof original>) => {
			reading.resolve();
			await resume.promise;
			return original(...args);
		});
		const subject = workerPlanner(1), cancel = new vscode.CancellationTokenSource();
		const scan = subject.scan(['reader-a', 'reader-b'], id => id === 'reader-a' ? cancel.token : token);
		try {
			await Promise.race([reading.promise, scan.then(result => assert.fail(JSON.stringify(result.errors)))]);
			cancel.cancel(); resume.resolve();
			const result = await scan;
			assert.deepStrictEqual(result.pairs.map(p => [p.ruleId, p.status]), [['reader-a', 'cancelled'], ['reader-b', 'completed']]);
			assert.strictEqual(decode.mock.callCount(), 1);
		} finally { resume.resolve(); cancel.dispose(); decode.mock.restore(); await subject.dispose(); }
	});
	test('Отмена одного правила во время prefetch оставляет соседнюю проверку в Worker', async () => {
		await workerRule('first-rule', 'return [];');
		await workerRule('worker-rule', "if (!require('node:worker_threads').threadId) throw Error('host'); return [];", ['target']);
		const provider = sources.get('bsl')!, read = provider.read.bind(provider);
		Object.defineProperty(provider, 'prepareWorkerBslRead', { value: undefined });
		const entered = deferred<void>(), resume = deferred<void>(), cancel = new vscode.CancellationTokenSource();
		provider.read = async (...args) => { entered.resolve(); await resume.promise; return read(...args); };
		const subject = workerPlanner();
		try {
			const scan = subject.scan(['first-rule', 'worker-rule'], id => id === 'first-rule' ? cancel.token : token);
			await Promise.race([entered.promise, scan.then(result => assert.fail(JSON.stringify(result.errors)))]);
			cancel.cancel();
			resume.resolve();
			assert.deepStrictEqual((await scan).pairs.map(p => [p.ruleId, p.status]),
				[['first-rule', 'cancelled'], ['worker-rule', 'completed']]);
		} finally { resume.resolve(); cancel.dispose(); await subject.dispose(); }
	});
	test('Произвольное исключение одного скрипта сохраняет результат соседнего правила', async () => {
		await workerRule('broken', 'throw Object.create(null);');
		await workerRule('neighbor', 'return [];');
		const subject = workerPlanner();
		try {
			const result = await subject.scan(['broken', 'neighbor']);
			assert.deepStrictEqual(result.pairs.map(p => [p.ruleId, p.status, p.error?.code]),
				[['broken', 'error', 'ruleCheckFailed'], ['neighbor', 'completed', undefined]]);
		} finally { await subject.dispose(); }
	});
	test('ID-013-03-0009: ошибка prefetch влияет только на правило, запросившее снимок', async () => {
		await workerRule('descriptor', 'return [];', ['target']);
		await workerRule('reader', 'await ctx.read(); return [];');
		sources.get('bsl')!.read = async () => assert.fail('Ожидалось чтение в Worker');
		const decode = mock.method(vscode.workspace, 'decode', async () => { throw new Error('decode failed'); });
		const subject = workerPlanner();
		try {
			const result = await subject.scan(['descriptor', 'reader']);
			assert.deepStrictEqual(result.pairs.map(p => [p.ruleId, p.status]), [['descriptor', 'completed'], ['reader', 'error']],
				JSON.stringify(result.errors));
			assert.strictEqual(decode.mock.callCount(), 1);
		} finally { decode.mock.restore(); await subject.dispose(); }
	});
	for (const outcome of ['changed', 'stale', 'failed', 'cancelled']) {
		test('#73: общее первое чтение до появления обратных связей — ' + outcome, async () => {
			const file = await e.write('New.json', '{}'), uri = projects.fileUri(file);
			const cancellation = new vscode.CancellationTokenSource();
			const ids = ['first', 'second'];
			for (const id of ids) {
				rules.register(rule(id, { check: async ctx => { await ctx.readRelated(uri); return []; } }));
			}
			const retried: string[] = [];
			e.store.onDidChangeBeforeCommit(pairs => retried.push(...pairs.map(pair => pair.ruleId)));
			let calls = 0;
			const read = mock.method(fs, 'readFile', new Proxy(fs.readFile, { apply(method, receiver, args) {
				if (typeof args[0] !== 'string' || identity.keyOfPath(args[0]) !== identity.keyOfPath(file)) {
					return Reflect.apply(method, receiver, args);
				}
				calls++;
				assert.ok(e.store.tracksUri(uri));
				if (outcome === 'changed') { e.store.invalidateUri(uri); }
				if (outcome === 'cancelled') { cancellation.cancel(); }
				throw new sourceVersion.SourceDataError(outcome === 'failed' ? 'sourceReadFailed' : 'staleSource', outcome);
			} }));
			try {
				const result = await planner.scan({ mode: 'partial', projectRoot: e.root, files: [e.target.uri],
					ruleIds: [...ids, 'test-a'] }, 'first', 1, token, id => id === 'test-a' ? token : cancellation.token);
				assert.equal(calls, 1);
				assert.deepStrictEqual(retried.sort(), outcome === 'changed' ? ids : []);
				assert.equal(result.pairs.find(pair => pair.ruleId === 'test-a')?.status, 'completed');
				assert.equal(e.store.tracksUri(uri), false);
				assert.equal(e.store['freshness']['active'].size, 0);
			} finally { read.mock.restore(); cancellation.dispose(); }
		});
	}

	test('#73: явная и автоматическая partial делят исходное чтение одного и пяти правил', async () => {
		const uri = projects.fileUri(await e.write('Related.json', '{}'));
		const excluded = await e.write('Excluded/Module.bsl');
		e.project = { ...e.project, excludedRoots: [path.dirname(excluded)] };
		const ids = ['one', 'two', 'three', 'four', 'five'];
		for (const id of ids) { await workerRule(id, `await ctx.readRelated(${JSON.stringify(uri)}); return [];`); }
		const subject = workerPlanner();
		const execute = mock.method(subject.pool, 'execute');
		const calls = sourceCalls();
		const retries = mock.fn();
		e.store.onDidChangeBeforeCommit(retries);
		const file = vscode.Uri.parse(e.target.uri).fsPath, related = vscode.Uri.parse(uri).fsPath;
		try {
			for (const count of [1, 5]) {
				calls.reset();
				const scan = await subject.scan(ids.slice(0, count));
				assert.equal(scan.status, 'completed', JSON.stringify(scan));
				assert.equal(scan.pairs.length, count);
				assert.deepStrictEqual([calls.stat(file), calls.stat(related), calls.real(file), calls.real(related)], [1, 1, 0, 0]);
			}
			assert.equal(retries.mock.callCount(), 0);
			const scheduler = new ScanScheduler(subject.subject, rules, e.store);
			try {
				for (const background of [false, true]) {
					for (const target of [e.target.uri, projects.fileUri(excluded)]) {
						calls.reset();
						execute.mock.resetCalls();
						const result = await scheduler['start']({ mode: 'partial', projectRoot: e.root, files: [target], ruleIds: ids }, background);
						assert.equal(execute.mock.callCount(), Number(target === e.target.uri), JSON.stringify(result));
						assert.equal(calls.stat(file), Number(target === e.target.uri));
						assert.deepStrictEqual([calls.real(file), calls.real(excluded)], [0, 0]);
					}
				}
			} finally { scheduler.dispose(); }
		} finally { execute.mock.restore(); calls.restore(); await subject.dispose(); }
	});

	test('ID-013-08-0020: кеш связанного файла сохраняет исходное поколение для каждого потребителя', async () => {
		await writeFile(vscode.Uri.parse(e.target.uri).fsPath, '\uFEFFПроцедура Тест()\nКонецПроцедуры');
		const uri = projects.fileUri(await e.write('Related.xml', '<object/>'));
		const other = projects.fileUri(await e.write('Other.xml', '<other/>'));
		const location = { uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } };
		for (const id of ['reader-a', 'reader-b']) {
			await workerRule(id, `await ctx.readRelated(ctx.target.uri); await ctx.readRelated(${JSON.stringify(uri)}); return [];`);
		}
		for (const [id, file] of [['location-a', uri], ['location-b', other]]) {
			await workerRule(id, `await ctx.read(); return [{message: "Location", location: ${JSON.stringify({ ...location, uri: file })}}];`);
		}
		await workerRule('independent', 'return [];');
		const commit = e.store.commitTarget.bind(e.store), subject = workerPlanner();
		const retried: string[] = [];
		e.store.onDidChangeBeforeCommit(pairs => retried.push(...pairs.map(p => p.ruleId)));
		e.store.commitTarget = async entries => {
			assert.strictEqual(entries.length, 5);
			for (const { ticket } of entries) {
				const source = ticket.ruleId === 'location-b' ? other : uri;
				const expected = ticket.ruleId === 'independent' ? [] : [[identity.canonicalFileUri(source), 0]];
				assert.deepStrictEqual(ticket.dependencies.map(d => [d.uri, d.generation]), expected);
			}
			await writeFile(vscode.Uri.parse(uri).fsPath, '<changed/>');
			e.store.invalidateUri(uri);
			return commit(entries);
		};
		try {
			const result = await subject.scan(['reader-a', 'reader-b', 'location-a', 'location-b', 'independent']);
			assert.deepStrictEqual(result.pairs.map(p => [p.ruleId, p.status]), [
				['independent', 'completed'], ['location-a', 'stale'], ['location-b', 'completed'], ['reader-a', 'stale'], ['reader-b', 'stale'],
			], JSON.stringify(result.errors));
			assert.deepStrictEqual(retried.sort(), ['location-a', 'reader-a', 'reader-b']);
			assert.equal(e.store['freshness']['active'].size, 0);
		} finally { await subject.dispose(); }
	});
	for (const removed of [false, true]) {
		test('Файл ' + (removed ? 'удалён' : 'изменён') + ' между enumerate и прямым чтением', async () => {
			await workerRule('reader', 'await ctx.read(); return [];', ['target']);
			await workerRule('descriptor', 'return [];');
			const provider = sources.get('bsl')!;
			const enumerate = provider.enumerate.bind(provider);
			provider.enumerate = async (...args) => {
				const inventory = await enumerate(...args);
				const file = vscode.Uri.parse(e.target.uri).fsPath;
				if (removed) { await unlink(file); }
				else { await writeFile(file, '\uFEFFИзменившийся BSL-модуль'); }
				return inventory;
			};
			const subject = workerPlanner();
			const execute = mock.method(subject.pool, 'execute');
			try {
				const result = await subject.scan(['reader', 'descriptor']);
				assert.strictEqual(execute.mock.callCount(), 1);
				const [call] = execute.mock.calls;
				const task = call.arguments[0];
				assert.ok(task.bslInput);
				assert.doesNotMatch(JSON.stringify(task), /"documentation"|"changes"/);
				assert.strictEqual(task.sourceVersion, e.target.sourceVersion);
				assert.strictEqual((await call.result)?.bslRead?.state, removed ? 'failed' : 'read');
				assert.deepStrictEqual(result.pairs.map(pair => pair.status), ['completed', removed ? 'error' : 'completed']);
			} finally { execute.mock.restore(); await subject.dispose(); }
		});
	}
	test('Dirty до приёма отклоняет пакет с прочитанным Worker-снимком', async () => {
		const uri = vscode.Uri.parse(e.target.uri);
		await writeFile(uri.fsPath, '\uFEFFПерем Тест;');
		const document = await vscode.workspace.openTextDocument(uri);
		await workerRule('reader', 'await ctx.read(); return [];', ['target']);
		const entered = deferred<void>(), release = deferred<void>();
		const commit = e.store.commitTarget.bind(e.store);
		e.store.commitTarget = async entries => {
			assert.strictEqual(entries[0].status, 'completed');
			entered.resolve();
			await release.promise;
			return commit(entries);
		};
		const subject = workerPlanner();
		const scan = subject.scan(['reader']);
		try {
			await Promise.race([entered.promise, scan.then(result => assert.fail(JSON.stringify(result.errors)))]);
			const edit = new vscode.WorkspaceEdit();
			edit.insert(uri, new vscode.Position(0, 0), '// unsaved');
			assert.ok(await vscode.workspace.applyEdit(edit));
			release.resolve();
			assert.deepStrictEqual((await scan).pairs.map(pair => pair.status), ['stale']);
			assert.deepStrictEqual(e.store.getPairStates(), []);
		} finally {
			release.resolve();
			await Promise.allSettled([scan]);
			if (document.isDirty) { await document.save(); }
			await subject.dispose();
		}
	});
	test('ID-013-04-0006: изменившийся модуль получает ошибку, соседнее правило продолжает работу', async () => {
		const path = await workerRule('changed', 'return [];');
		await workerRule('neighbor', 'return [];');
		await writeFile(path, 'throw Error("Changed content must never run");');
		const subject = workerPlanner();
		try {
			const result = await subject.scan(['changed', 'neighbor']);
			assert.deepStrictEqual(result.pairs.map(p => [p.ruleId, p.status]), [['changed', 'error'], ['neighbor', 'completed']]);
			assert.deepStrictEqual(result.errors.map(e => e.code), ['userRuleVersionMismatch']);
		} finally { await subject.dispose(); }
	});
	async function metadataTarget(name = 'Test.xml'): Promise<TargetDescriptor> {
		const file = await e.write(name, '<object/>');
		return { ...e.target, sourceKind: 'metadata', sourceVersion: undefined, uri: projects.fileUri(file),
			targetKey: identity.targetKeyOf({ key: e.target.sourceKey }, 'metadata', file) };
	}
	const inventory = (targets: readonly TargetDescriptor[]): SourceInventory => ({
		targets, complete: true, revision: 'fixture', errors: [],
	});
	const issueRule = (kind: SourceKind) => rule('issue-' + kind, { sourceKinds: [kind],
		check: ({ target }) => [{ message: kind, location: { ...e.issue().location, uri: target.uri } }],
	});
	function registerMetadata(enumerate: SourceProvider['enumerate']): void {
		rules.register(issueRule('metadata'));
		sources.register({ kind: 'metadata', enumerate, read: async () => assert.fail('Правило не читает содержимое XML') });
	}

	async function addModules(count: number) {
		return Promise.all(Array.from({ length: count }, (_, i) => e.write('Z' + i + '.bsl')));
	}
	async function withBlockedSecondBatch(start: () => Promise<ScanResult>, check: () => Promise<void>) {
		const entered = deferred<void>(), release = deferred<void>(), committed = deferred<void>();
		beforeBatch(2, async () => { entered.resolve(); await release.promise; });
		const sub = e.store.onDidChange(event => {
			if (event.reason === 'commit' && e.store.getIssues({ status: 'current' }).length) { committed.resolve(); }
		});
		let finished = false;
		const run = start().finally(() => { finished = true; });
		try {
			await Promise.all([entered.promise, committed.promise]);
			assert.equal(finished, false);
			assert.ok(e.store.getIssues({ status: 'current' }).length);
			await check();
		} finally { release.resolve(); sub.dispose(); await run; }
		return run;
	}
	test('BSL publishes while next batch is still blocked', async () => {
		await addModules(16);
		rules.register(issueRule('bsl'));
		const run = await withBlockedSecondBatch(() => planner.scan({ projectRoot: e.root, mode: 'full' }, 'early', 1, token),
			async () => assert.ok(e.store.getIssues({ status: 'current' }).length <= 16));
		assert.equal(run.issues, 17);
	});
	test('full BSL batch reaches real Worker before enumeration finishes', async () => {
		await addModules(32);
		await workerRule('thread', `
			if (require('node:worker_threads').threadId === 0) throw new Error('Host');
			await ctx.read();
			return [{ message: 'worker', location: { uri: ctx.target.uri, range: ${JSON.stringify(e.issue().location.range)} } }];
		`);
		const subject = workerPlanner(8, true);
		const execute = mock.method(subject.pool, 'execute');
		try {
			const result = await withBlockedSecondBatch(() => subject.scan(['thread']), async () => {
				const task = execute.mock.calls[0].arguments[0];
				assert.ok(task.bslInput);
				assert.equal(task.sourceVersion, await persistedVersion(task.target.uri));
			});
			assert.equal(result.complete, true, JSON.stringify(result.errors));
			assert.equal(execute.mock.callCount(), 33);
			assert.equal(e.store.getIssues({ status: 'current' }).length, 33);
		} finally { await subject.dispose(); }
	});
	test('BSL early target reads a related module that is not inventoried yet', async () => {
		await addModules(15);
		const uri = projects.fileUri(await e.write('ZZ.bsl', 'related'));
		rules.register(rule('early', { requires: ['readRelated'], check: async context => {
			if (context.target.targetKey !== e.target.targetKey) { return []; }
			const snapshot = await context.readRelated(uri);
			return [{ message: snapshot.text, location: e.issue().location }];
		} }));
		const commit = mock.method(e.store, 'commitTarget');
		await withBlockedSecondBatch(() => planner.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['early'] }, 'read', 1, token),
			async () => {
				const ticket = commit.mock.calls.flatMap(call => call.arguments[0]).find(entry => entry.ticket.target.targetKey === e.target.targetKey)!.ticket;
				assert.deepEqual(ticket.dependencies.map(dep => [dep.uri, dep.version]), [[identity.canonicalFileUri(uri), await persistedVersion(uri)]]);
				assert.equal(e.store.getIssues()[0].message, 'related');
			});
	});
	test('BSL schedules batch two while a target in batch one is blocked', async () => {
		await addModules(16);
		const release = deferred<void>(), last = deferred<void>();
		const starts = new Set<string>();
		rules.register(rule('hold-first', { check: async ({ target }) => {
			starts.add(target.targetKey);
			if (starts.size === 1) { await release.promise; }
			if (starts.size === 17) { last.resolve(); }
			return [];
		} }));
		const subject = configuredPlanner(8);
		const run = subject.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['hold-first'] }, 'hold', 1, token);
		try {
			await last.promise;
			assert.equal(starts.size, 17);
		} finally { release.resolve(); await run; subject.dispose(); }
		assert.equal((await run).pairs.length, 17);
	});
	test('BSL batch work stays bounded at limits 1, 2 and 8', async () => {
		const xml = await metadataTarget();
		registerMetadata(async () => inventory([xml]));
		const original = scanWorkQueue.ScanWorkQueue.prototype.run;
		for (const limit of [1, 2, 8]) {
			const count = limit === 1 ? 33 : 1000;
			const targets = Array.from({ length: count }, (_, i) => ({ ...e.target, targetKey: e.target.targetKey + '-' + i }));
			const checked: string[] = [];
			let advances = 0, pending = 0, peak = 0, terminals = 0;
			const engine = callbackEngine();
			const metadata = deferred<void>(), started = deferred<void>();
			const check = engine.checkTarget.bind(engine);
			engine.checkTarget = async (...args) => {
				const [, target, , rules] = args;
				if (target.sourceKind === 'metadata') {
					metadata.resolve();
					await started.promise;
					return check(...args);
				}
				checked.push(target.targetKey);
				if (limit > 1 && checked.length === 1) { started.resolve(); await metadata.promise; }
				return { pairs: rules.map(rule => ({ target, ruleId: rule.id, status: 'skipped', sourceVersion: '', dependencies: [], issues: [] })),
					sourceVersion: '' };
			};
			bsl().enumerateBatches = async function* () {
				for (let i = 0; i < count; i += 16) { advances++; yield targets.slice(i, i + 16); }
				advances++;
				return inventory(targets);
			};
			let calls = 0;
			scanWorkQueue.ScanWorkQueue.prototype.run = function<T>(runId: string, kind: SourceKind, max: number,
				cancel: vscode.CancellationToken, callback: () => Promise<T>): Promise<T> {
				if (kind === 'metadata') { return original.bind(this)<T>(runId, kind, max, cancel, callback); }
				calls++;
				peak = Math.max(peak, ++pending);
				return original.bind(this)<T>(runId, kind, max, cancel, callback).finally(() => { pending--; });
			};
			const scheduler = new ScanScheduler(configuredPlanner(limit, engine), rules, e.store);
			const sub = scheduler.onDidChangeScanState(scan => {
				if (scan.status !== 'queued' && scan.status !== 'running') { terminals++; }
			});
			try {
				const scan = await scheduler.run({ projectRoot: e.root, mode: 'full', ruleIds: limit === 1 ? ['test-a'] : ['test-a', 'issue-metadata'] });
				const expected = targets.map(target => target.targetKey).sort();
				assert.deepStrictEqual(checked.sort(), expected);
				assert.deepStrictEqual(scan.pairs.filter(pair => pair.ruleId === 'test-a').map(pair => pair.targetKey).sort(), expected);
				assert.deepEqual([peak, pending, calls, advances, terminals], [limit, 0, count + advances, Math.ceil(count / 16) + 1, 1]);
				if (limit > 1) { assert.equal(scan.pairs.filter(pair => pair.ruleId === 'issue-metadata').length, 1); }
			} finally {
				scanWorkQueue.ScanWorkQueue.prototype.run = original;
				sub.dispose();
				scheduler.dispose();
			}
		}
	});
	function coverage(sourceKey: string, id = 'issue-bsl') {
		return e.store.coverageErrors(e.project, projects.sourceRoots(e.project).filter(root => root.key === sourceKey), [rules.get(id)!]);
	}
	function extraRoot(name: string) {
		const dir = path.join(e.dir, name);
		e.project.layout.extensions.push({ dir, name, format: 'designer', isExtension: true });
		return projects.sourceForFile(e.project, path.join(dir, 'Module.bsl'))!.key;
	}
	test('BSL batch retry keeps only current source generations and versions', () => checkBatchRetry(planner));
	test('#80: dispatched retry preserves unaffected results and rejects stale versions', async () => {
		const { subject, pool, dispose } = workerPlanner(8, true, true);
		try { await checkBatchRetry(subject, pool); }
		finally { await dispose(); }
	});
	async function checkBatchRetry(subject: ScanPlanner, pool?: WorkerPool) {
		const nested = await nestedModule(), healthy = extraRoot('Other');
		await e.write('Other/Module.bsl');
		const changed = await e.write('Change.bsl'), gone = await e.write('Gone.bsl');
		const entered = deferred<void>(), release = deferred<void>();
		const visits: string[] = [];
		const visit = async (target: typeof e.target) => {
			visits.push(target.uri);
			if (target.sourceKey === nested.sourceKey) { entered.resolve(); await release.promise; }
		};
		if (pool) {
			await workerRule('hold', `return [{ message: 'seen', location: { uri: ctx.target.uri,
				range: ${JSON.stringify(e.issue().location.range)} } }];`);
			const submit = pool.submit.bind(pool);
			pool.submit = async (task, ...args) => {
				await visit(task.target);
				return submit(task, ...args);
			};
		} else {
			rules.register(rule('hold', { check: async ({ target }) => {
				await visit(target);
				return [{ message: 'seen', location: { ...e.issue().location, uri: target.uri } }];
			} }));
		}
		const reconcile = mock.method(e.store, 'reconcileFull');
		const batches = mock.method(bsl(), 'enumerateBatches');
		beforeBatch(2, async () => { await release.promise; });
		const run = subject.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['hold'] }, 'retry', 1, token);
		try {
			await Promise.race([entered.promise, run.then(result => assert.fail(JSON.stringify(result.errors)))]);
			select([nested.sourceKey]);
			select([]);
			await writeFile(changed, 'v2');
			await unlink(gone);
			release.resolve();
			const result = await run;
			assert.equal(batches.mock.callCount(), 2);
			const stale = result.errors.filter(error => error.code === 'staleSource');
			assert.deepEqual(stale.map(error => identity.keyOfPath(error.path!)).sort(), [changed, gone].map(identity.keyOfPath).sort());
			assert.deepEqual(reconcile.mock.calls.map(call => call.arguments[0].sourceKeys), [[healthy]]);
			assert.equal(e.store.getIssues({ sourceKey: nested.sourceKey }).length, 0);
			assert.equal(visits.filter(uri => uri === e.target.uri).length, 1);
			assert.deepEqual(result.pairs.filter(pair => pair.targetKey === e.target.targetKey).map(pair => pair.status), ['completed']);
			assert.equal(new Set(visits).size, visits.length);
		} finally { release.resolve(); await run; }
	}
	for (const variant of ['changed', 'partial', 'ENOENT', 'EACCES'] as const) {
		const name = variant === 'changed' ? 'BSL retry revokes the published old version without a file event'
			: variant === 'partial' ? 'BSL retry demotion preserves a higher-sequence partial'
			: 'BSL retry distinguishes ENOENT from EACCES: ' + variant;
		test(name, async () => {
			const nested = await nestedModule();
			const file = projects.filePath(e.target.uri)!;
			const dependent = projects.fileUri(await e.write('Dependent.bsl'));
			const independent = projects.fileUri(await e.write('Independent.bsl'));
			rules.register(rule('issue-bsl', { check: async ({ target, readRelated }) => {
				if (target.uri === dependent) { await readRelated(e.target.uri); }
				return [{ message: 'issue', location: { ...e.issue().location, uri: target.uri } }];
			} }));
			rules.register(rule('skip-related', { check: async ({ target, readRelated }) => {
				if (target.uri !== dependent) { return []; }
				await readRelated(e.target.uri);
				return { status: 'skipped' };
			} }));
			const scope = { projectRoot: e.root, mode: 'full', ruleIds: ['issue-bsl', 'skip-related'] } as const;
			const seed = await planner.scan(scope, 'seed', 1, token);
			assert.ok(seed.complete, JSON.stringify(seed.errors));
			assert.deepEqual(coverage(e.target.sourceKey), []);
			const dependentKey = seed.pairs.find(pair => pair.ruleId === 'skip-related' && pair.status === 'skipped')!.targetKey;
			const skipId = IssueStore.pairId(e.project.key, 'skip-related', dependentKey);
			const isCurrentSkip = () => e.store['freshness'].currentSkip(skipId);
			const current = (uri: string) => e.store.getIssues({ status: 'current' }).filter(issue => issue.location.uri === identity.canonicalFileUri(uri));
			const stable = current(independent);
			assert.equal(stable.length, 1);
			const published = deferred<void>(), blocked = deferred<void>(), release = deferred<void>();
			const observed = deferred<void>(), resume = deferred<void>();
			const commit = e.store.commitTarget.bind(e.store);
			let finished = 0;
			e.store.commitTarget = async entries => {
				const results = await commit(entries);
				if (++finished === 4) { published.resolve(); }
				return results;
			};
			const revoke = mock.method(e.store, 'invalidateBslRetryInput');
			const enumerate = bsl().enumerateBatches.bind(bsl());
			let attempts = 0, verifying = false;
			bsl().enumerateBatches = (...args) => {
				const iterator = enumerate(...args), next = iterator.next.bind(iterator);
				const attempt = ++attempts;
				let step = 0;
				iterator.next = async () => {
					if (++step === 2 && attempt === 1) { blocked.resolve(); await release.promise; }
					const result = await next();
					if (result.done && attempt === 2) {
						if (variant === 'changed' || variant === 'partial') { await writeFile(file, 'version three'); }
						verifying = true;
					}
					return result;
				};
				return iterator;
			};
			const stat = mock.method(fs, 'stat', new Proxy(fs.stat, { apply(method, receiver, args: [string, unknown]) {
				if (verifying && identity.keyOfPath(args[0]) === identity.keyOfPath(file)) {
					verifying = false;
					if (variant === 'EACCES') { throw Object.assign(new Error('denied'), { code: 'EACCES' }); }
					if (variant === 'partial') {
						return Reflect.apply(method, receiver, args).then(async (value: unknown) => { observed.resolve(); await resume.promise; return value; });
					}
				}
				return Reflect.apply(method, receiver, args);
			} }));
			const proof = () => ({
				sequence: e.store['freshness'].sequence(IssueStore.pairId(e.project.key, 'issue-bsl', e.target.targetKey)),
				coverage: e.store['coverage'].pairSequence(e.project.key, e.target.sourceKey, 'bsl', 'issue-bsl', identity.canonicalFileUri(e.target.uri)),
			});
			let partialProof;
			const run = planner.scan(scope, 'retry', 2, token);
			try {
				await Promise.all([published.promise, blocked.promise]);
				assert.equal(current(e.target.uri)[0].sourceVersion, e.target.sourceVersion);
				assert.equal(current(dependent).length, 1);
				assert.ok(isCurrentSkip());
				select([nested.sourceKey]);
				if (variant === 'ENOENT' || variant === 'EACCES') { await unlink(file); }
				else { await writeFile(file, 'v2'); }
				release.resolve();
				if (variant === 'partial') {
					await observed.promise;
					const partial = await planner.scan({ ...scope, mode: 'partial', files: [e.target.uri, independent] }, 'newer', 3, token);
					assert.ok(partial.complete, JSON.stringify(partial.errors));
					partialProof = proof();
					assert.equal(partialProof.sequence, 3);
					assert.ok(partialProof.coverage > 0);
					resume.resolve();
				}
				const result = await run;
				assert.equal(attempts, 2);
				assert.equal(verifying, false);
				assert.equal(result.complete, false);
				assert.deepEqual(result.errors.filter(error => error.code === 'staleSource').map(error => error.targetKey), [e.target.targetKey]);
				assert.equal(revoke.mock.callCount(), variant === 'EACCES' ? 0 : 1);
				assert.deepEqual(current(independent), stable);
				// In the partial case the newer scan, not this retry, revoked the dependent pairs.
				const revokedHere = variant === 'changed' || variant === 'ENOENT';
				assert.equal(result.issues, revokedHere ? 1 : 2);
				assert.deepEqual(result.pairs.filter(pair => pair.targetKey === dependentKey)
					.map(pair => [pair.ruleId, pair.status, pair.issues, pair.unchecked]), [
					['issue-bsl', revokedHere ? 'stale' : 'completed', revokedHere ? 0 : 1, undefined],
					['skip-related', revokedHere ? 'stale' : 'skipped', 0, undefined],
				]);
				const states = e.store.getPairStates({ ruleId: 'issue-bsl', targetKey: e.target.targetKey });
				assert.equal(states.length, 1);
				if (variant === 'partial') {
					assert.equal(current(e.target.uri)[0].sourceVersion, await persistedVersion(e.target.uri));
					assert.equal(states[0].stale, false);
					assert.deepEqual(proof(), partialProof);
					assert.ok(!coverage(e.target.sourceKey).some(error => error.targetKey === e.target.targetKey ||
						(error.path && identity.keyOfPath(error.path) === identity.keyOfPath(file))));
				} else if (variant === 'EACCES') {
					assert.equal(current(e.target.uri)[0].sourceVersion, e.target.sourceVersion);
					assert.ok(isCurrentSkip());
					assert.ok(coverage(e.target.sourceKey).length);
				} else {
					assert.deepEqual(current(e.target.uri), []);
					assert.deepEqual(current(dependent), []);
					assert.ok(states[0].stale);
					assert.ok(!isCurrentSkip());
					assert.ok(coverage(e.target.sourceKey).length);
					assert.ok(coverage(e.target.sourceKey, 'skip-related').length);
					const input = revoke.mock.calls[0].arguments[0];
					assert.equal(input.issuedVersion, e.target.sourceVersion);
					assert.equal(input.observedVersion, variant === 'ENOENT' ? null : await persistedVersion(e.target.uri));
				}
			} finally { release.resolve(); resume.resolve(); await run; stat.mock.restore(); }
		});
	}
	for (const mode of ['cancel', 'fatal', 'fatal-cancel'] as const) {
		test('BSL batch cancellation or fatal iteration does not reconcile incomplete sources: ' + mode, async () => {
			const nested = await nestedModule();
			rules.register(issueRule('bsl'));
			const scope = { projectRoot: e.root, mode: 'full', ruleIds: ['issue-bsl'] } as const;
			const scheduler = new ScanScheduler(planner, rules, e.store);
			assert.ok((await scheduler.run(scope)).complete);
			for (const key of [nested.sourceKey, e.target.sourceKey]) { assert.deepEqual(coverage(key), []); }
			const active = deferred<void>(), release = deferred<void>(), iteration = deferred<void>();
			const closed = deferred<void>(), close = deferred<void>();
			const reconcile = mock.method(e.store, 'reconcileFull'), revoke = mock.method(e.store, 'invalidateBslRetryInput');
			const commit = e.store.commitTarget.bind(e.store);
			let calls = 0, steps = 0, settled = false, settledBeforeClose = false;
			e.store.commitTarget = async entries => {
				calls++;
				active.resolve();
				await release.promise;
				try { return await commit(entries); } finally { settled = true; }
			};
			const iterator = bsl().enumerateBatches(e.project, {}, token);
			iterator.next = async () => {
				if (++steps === 1) { return { done: false, value: [e.target] }; }
				await active.promise;
				iteration.resolve();
				if (mode === 'cancel') {
					scheduler.cancelProject(e.project.key);
					return { done: false, value: [e.target] };
				}
				throw new Error('inventory failed');
			};
			const finish = iterator.return.bind(iterator);
			iterator.return = async value => {
				settledBeforeClose = settled;
				closed.resolve();
				await close.promise;
				return finish(value);
			};
			bsl().enumerateBatches = () => iterator;
			const terminals: ScanResult[] = [];
			const sub = scheduler.onDidChangeScanState(scan => {
				if (scan.status !== 'queued' && scan.status !== 'running') { terminals.push(scan); }
			});
			const run = scheduler.run(scope);
			try {
				await iteration.promise;
				await new Promise<void>(resolve => setImmediate(resolve));
				assert.equal(terminals.length, 0);
				if (mode === 'fatal-cancel') { scheduler.cancelProject(e.project.key); }
				release.resolve();
				await closed.promise;
				assert.equal(settledBeforeClose, true);
				assert.equal(terminals.length, 0);
				close.resolve();
				const result = await run;
				assert.deepEqual([steps, calls, terminals.length, reconcile.mock.callCount(), revoke.mock.callCount()], [2, 1, 1, 0, 0]);
				assert.equal(result.complete, false);
				assert.equal(e.store.getIssues({ status: 'current', sourceKey: nested.sourceKey }).length, 1);
				if (mode !== 'fatal') { assert.equal(result.status, 'cancelled'); }
				if (mode !== 'cancel') { assert.ok(result.errors.some(error => error.code === 'sourceEnumerateFailed')); }
				if (mode === 'fatal') {
					for (const key of [nested.sourceKey, e.target.sourceKey]) {
						assert.deepEqual(coverage(key).map(error => error.code), ['sourceEnumerateFailed']);
					}
				}
			} finally { release.resolve(); close.resolve(); await run; sub.dispose(); scheduler.dispose(); }
		});
	}
	for (const mode of ['interrupted', 'terminal', 'missing'] as const) {
		const terminal = mode !== 'interrupted';
		const name = mode === 'missing' ? 'BSL fatal commit retains directory errors from the terminal inventory'
			: 'BSL fatal commit in live source wins over retry of disabled sibling' + (terminal ? ' after inventory' : '');
		test(name, async () => {
			const nested = await nestedModule(), healthy = extraRoot('Healthy');
			await e.write('Healthy/Module.bsl');
			const xml = await metadataTarget();
			registerMetadata(async () => inventory([xml]));
			rules.register(issueRule('bsl'));
			const scope = { projectRoot: e.root, mode: 'full', ruleIds: ['issue-bsl', 'issue-metadata'] } as const;
			const scheduler = new ScanScheduler(planner, rules, e.store);
			assert.ok((await scheduler.run(scope)).complete);
			for (const key of [healthy, e.target.sourceKey, nested.sourceKey]) { assert.deepEqual(coverage(key), []); }
			if (mode === 'missing') {
				await fs.rename(path.dirname(projects.filePath(nested.uri)!), path.join(e.root, 'offline'));
			}
			const entered = deferred<void>(), release = deferred<void>(), advanced = deferred<void>(), resume = deferred<void>();
			const closed = deferred<void>(), close = deferred<void>();
			const reconcile = mock.method(e.store, 'reconcileFull');
			const commit = e.store.commitTarget.bind(e.store);
			e.store.commitTarget = async entries => {
				if (entries[0].ticket.target.sourceKey !== e.target.sourceKey) { return commit(entries); }
				entered.resolve();
				await release.promise;
				throw new Error('commit failed');
			};
			const enumerate = bsl().enumerateBatches.bind(bsl());
			const watchers: vscode.CancellationToken[] = [];
			bsl().enumerateBatches = (...args) => {
				watchers.push(args[2]);
				const iterator = enumerate(...args), next = iterator.next.bind(iterator), finish = iterator.return.bind(iterator);
				let step = 0;
				iterator.next = async () => {
					if (++step === 1) { return next(); }
					if (terminal) {
						const result = await next();
						assert.ok(result.done);
						advanced.resolve();
						return result;
					}
					advanced.resolve();
					await resume.promise;
					return { done: false, value: [] };
				};
				iterator.return = async value => { closed.resolve(); await close.promise; return finish(value); };
				return iterator;
			};
			const terminals: ScanResult[] = [];
			const sub = scheduler.onDidChangeScanState(scan => {
				if (scan.status !== 'queued' && scan.status !== 'running') { terminals.push(scan); }
			});
			const run = scheduler.run(scope);
			try {
				await Promise.all([entered.promise, advanced.promise]);
				if (mode !== 'missing') { select([nested.sourceKey]); }
				assert.equal(watchers[0].isCancellationRequested, mode !== 'missing');
				assert.equal(terminals.length, 0);
				release.resolve();
				resume.resolve();
				if (!terminal) {
					await closed.promise;
					assert.equal(terminals.length, 0);
					close.resolve();
				}
				const result = await run;
				assert.equal(watchers.length, 1);
				assert.equal(terminals.length, 1);
				assert.deepEqual(result.sourceCompleteness, { bsl: false, metadata: true });
				assert.equal(result.inventoryTargetCount, 1);
				assert.equal(result.inventoryRevision, 'metadata:fixture');
				if (mode === 'missing') {
					assert.deepEqual(result.errors.filter(error => error.code === 'bslEnumerate')
						.map(error => [error.sourceKind, error.sourceKey]), [['bsl', nested.sourceKey]]);
					assert.deepEqual(coverage(nested.sourceKey).map(error => error.code), ['bslEnumerate']);
				}
				assert.deepEqual(result.errors.filter(error => error.code === 'targetCheckFailed').map(error => error.sourceKey), [e.target.sourceKey]);
				assert.ok(reconcile.mock.calls.every(call => !call.arguments[0].kinds?.includes('bsl')));
				assert.deepEqual(coverage(e.target.sourceKey).map(error => [error.code, error.targetKey]), [['targetCheckFailed', e.target.targetKey]]);
				assert.deepEqual(coverage(healthy), []);
			} finally { release.resolve(); resume.resolve(); close.resolve(); await run; sub.dispose(); scheduler.dispose(); }
		});
	}
	test('BSL batch engine error leaves other rules and targets running', async () => {
		await addModules(16);
		rules.register(issueRule('bsl'));
		rules.register(rule('broken', { check: ({ target }) => {
			if (target.targetKey === e.target.targetKey) { throw new Error('engine error'); }
			return [];
		} }));
		const result = await planner.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['broken', 'issue-bsl'] }, 'engine', 1, token);
		assert.equal(result.issues, 17);
		assert.equal(result.pairs.length, 34);
		assert.equal(result.pairs.filter(pair => pair.status === 'error').length, 1);
		assert.equal(result.sourceCompleteness?.bsl, true);
	});
	test('BSL scheduled full batches enumerate only one selected root', async () => {
		const nested = await nestedModule();
		const batches = mock.method(bsl(), 'enumerateBatches');
		const scheduler = new ScanScheduler(planner, rules, e.store);
		try {
			for (const single of [true, false]) {
				const terminal = deferred<ScanResult>();
				const sub = scheduler.onDidChangeScanState(scan => {
					if (scan.status !== 'queued' && scan.status !== 'running') { terminal.resolve(scan); }
				});
				if (single) { scheduler.scheduleSource(e.root, nested.sourceKey, 'bsl'); }
				else { scheduler.scheduleSources(e.root, [nested.sourceKey]); }
				const result = await terminal.promise;
				sub.dispose();
				assert.deepEqual(result.actualTargets, [nested.targetKey]);
				assert.equal(result.requested.mode, 'full');
			}
			assert.deepEqual(batches.mock.calls.map(call => call.arguments[1].sourceKeys), [[nested.sourceKey], [nested.sourceKey]]);
		} finally { scheduler.dispose(); }
	});
	test('BSL done without terminal inventory stops after one next and fails coverage', async () => {
		const iterator = bsl().enumerateBatches(e.project, {}, token);
		const close = mock.method(iterator, 'return');
		let calls = 0;
		iterator.next = async () => {
			if (++calls > 1) { throw new Error('next after done'); }
			return { done: true, value: undefined as unknown as SourceInventory };
		};
		bsl().enumerateBatches = () => iterator;
		const reconcile = mock.method(e.store, 'reconcileFull');
		const result = await planner.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['test-a'] }, 'missing-terminal', 1, token);
		assert.deepEqual([calls, close.mock.callCount(), reconcile.mock.callCount()], [1, 0, 0]);
		assert.deepEqual(result.errors.map(error => error.code), ['sourceEnumerateFailed']);
		assert.equal(result.sourceCompleteness?.bsl, false);
		assert.equal(result.complete, false);
		assert.deepEqual(coverage(e.target.sourceKey, 'test-a').map(error => error.code), ['sourceEnumerateFailed']);
	});
	test('BSL retry retains revoked rule diagnostics and rejects a new owner of an issued key', async () => {
		const nested = await nestedModule();
		const { targets: [former] } = await bsl().enumerate(e.project, { files: [nested.uri] }, token);
		const replacement = { ...e.target, targetKey: former.targetKey };
		rules.register(rule('broken', { check: () => { throw new Error('old source'); } }));
		const checked = deferred<void>();
		const commit = e.store.commitTarget.bind(e.store);
		e.store.commitTarget = async entries => {
			const result = await commit(entries);
			checked.resolve();
			return result;
		};
		let attempts = 0;
		bsl().enumerateBatches = async function* () {
			if (++attempts === 1) {
				yield [former];
				await checked.promise;
				select([nested.sourceKey]);
				return inventory([former]);
			}
			yield [replacement];
			return inventory([replacement]);
		};
		const reconcile = mock.method(e.store, 'reconcileFull');
		const result = await planner.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['broken'] }, 'owner', 1, token);
		assert.equal(attempts, 2);
		assert.deepEqual(result.pairs, []);
		assert.equal(result.sourceCompleteness?.bsl, false);
		assert.equal(reconcile.mock.callCount(), 0);
		assert.deepEqual(result.errors.filter(error => error.code === 'ruleCheckFailed').map(error => [error.ruleId, error.targetKey]),
			[['broken', former.targetKey]]);
		assert.deepEqual(result.errors.filter(error => error.code === 'resultsUnavailable').map(error => [error.sourceKey, error.targetKey]),
			[[replacement.sourceKey, replacement.targetKey]]);
		assert.ok(coverage(e.target.sourceKey, 'broken').length);
	});
	test('F4: обе записи сохраняют отдельный общий контекст запуска и принадлежность файлов', async () => {
		const xml = await metadataTarget();
		registerMetadata(async project => {
			assert.strictEqual(project, e.project);
			return inventory([xml]);
		});
		rules.register(issueRule('bsl'));
		const metadata = mock.method(e.store, 'commitMetadata'), batch = mock.method(e.store, 'commitTarget');
		let previous;
		for (const sequence of [1, 2]) {
			const scan = await planner.scan({ projectRoot: e.root, mode: 'full' }, 'scan-' + sequence, sequence, token);
			assert.equal(scan.status, 'completed');
			assert.equal(metadata.mock.callCount(), sequence);
			assert.equal(batch.mock.callCount(), sequence);
			const { project } = metadata.mock.calls.at(-1)!.arguments[0][0].ticket;
			assert.notStrictEqual(project, e.project);
			assert.notStrictEqual(project, previous);
			assert.deepStrictEqual(project, e.project);
			for (const { ticket } of batch.mock.calls.at(-1)!.arguments[0]) {
				assert.strictEqual(ticket.project, project);
			}
			for (const target of [xml, e.target]) {
				const [file] = e.store.getIssueTreeFiles({ grouping: 'severity', groupKey: 'warning',
					ruleId: 'issue-' + target.sourceKind }, true);
				assert.equal(file.count, 1);
				assert.strictEqual(file.context?.project, project);
				assert.equal(file.context?.target?.uri, target.uri);
			}
			previous = project;
		}
	});

	test('ID-042-02-0006: targetKeys сохраняет диагностику метаданных при точном выборе BSL', async () => {
		const xml = await metadataTarget();
		const failure = { code: 'metadataTreeFailed', message: 'Ошибка дерева', sourceKey: e.target.sourceKey };
		let broken = false;
		registerMetadata(async (_project, selection) => broken
			? { ...inventory([]), complete: false, errors: [failure] }
			: inventory(selection.targetKeys?.includes(xml.targetKey) ? [xml] : []));
		const scope = { projectRoot: e.root, mode: 'partial', targetKeys: [e.target.targetKey] } as const;
		const single = await planner.scan(scope, 'single', 1, token);
		assert.deepEqual(single.sourceCompleteness, { bsl: true, metadata: true });
		assert.match(single.inventoryRevision!, /\|metadata:fixture$/);
		assert.ok(single.selectedRules?.some(rule => rule.id === 'issue-metadata'));
		assert.deepEqual(single.actualTargets, scope.targetKeys);
		const mixed = await planner.scan({ ...scope, targetKeys: [...scope.targetKeys, xml.targetKey, 'invalid'] }, 'mixed', 2, token);
		assert.deepEqual(mixed.actualTargets, [e.target.targetKey, xml.targetKey].sort());
		assert.deepEqual(mixed.errors.map(item => item.code), ['unknownTarget']);
		broken = true;
		const failed = await planner.scan(scope, 'broken', 3, token);
		assert.deepEqual(failed.sourceCompleteness, { bsl: true, metadata: false });
		assert.deepEqual(failed.errors.map(item => item.code), ['metadataTreeFailed']);
		assert.equal(failed.complete, false);
		const file = identity.keyOfPath(path.join(e.dir, 'prefix|bsl|suffix', 'Test.xml'));
		const sourceKey = e.target.sourceKey;
		assert.deepEqual(scanSelection.resolveScanSelection(e.project, scope).scanTarget(sourceKey + '|metadata|' + file),
			{ file, sourceKey, kind: 'metadata' });
	});

	test('ID-038-02-0001: пара не сужает покрытие прямого выбора при пустом XML', async () => {
		const xml = await metadataTarget(), neighbor = await metadataTarget('Neighbor.xml');
		registerMetadata(async () => inventory([]));
		rules.register(rule('second', { sourceKinds: ['metadata'] }));
		const applied = mock.method(e.store, 'applyCoverageInventory');
		const scan = await planner.scan({ projectRoot: e.root, mode: 'partial', files: [xml.uri],
			ruleIds: ['issue-metadata'], pairs: [xml, neighbor].map(target => ({ targetKey: target.targetKey, ruleId: 'second' })) },
			'empty-xml', 1, token);
		assert.deepEqual([scan.status, scan.complete], ['unsupported', false]);
		assert.deepEqual(applied.mock.calls.map(({ arguments: [route, , , , uri] }) => [route.ruleId, uri]), [
			['issue-metadata', identity.canonicalFileUri(xml.uri)],
			['second', identity.canonicalFileUri(xml.uri)],
			['second', identity.canonicalFileUri(neighbor.uri)],
		]);
	});
	test('ID-023-04-0009/0011: сбой инвентаря XML, независимые цели и подтверждённые изменения', async () => {
		const xml = await metadataTarget(), neighbor = await metadataTarget('Neighbor.xml');
		const xmlPath = projects.filePath(xml.uri)!;
		const withMetadata = ['issue-metadata'];
		const opts = { projectRoot: e.root, ruleIds: withMetadata };
		const errors = () => e.store.coverageErrors(e.project, projects.sourceRoots(e.project), [rules.get(withMetadata[0])!]);
		const fileFailure = { code: 'metadataTargetFailed', message: 'Не удалось получить описатель XML',
			projectKey: e.project.key, sourceKey: xml.sourceKey, sourceKind: xml.sourceKind, path: xmlPath };
		let targets = [xml, neighbor];
		let broken = false;
		let waitForInventory: (() => Promise<void>) | undefined;
		registerMetadata(async (_project, selection) => {
			const selected = targets.filter(target => !selection.files || selection.files.includes(target.uri));
			const unavailable = broken && selected.includes(xml);
			await waitForInventory?.();
			if (unavailable) {
				return { ...inventory(selected.filter(target => target !== xml)), complete: false, errors: [fileFailure] };
			}
			return inventory(selected);
		});
		const full = { ...opts, mode: 'full' as const };
		const partial = (target: TargetDescriptor) => ({ ...opts, mode: 'partial' as const, files: [target.uri] });
		assert.equal((await planner.scan(full, 'initial', 1, token)).status, 'completed');
		assert.deepEqual(errors(), []);
		broken = true;
		assert.equal((await planner.scan(partial(xml), 'failed', 2, token)).complete, false);
		assert.ok(errors().some(error => error.code === fileFailure.code && error.path === xmlPath));
		assert.equal((await planner.scan(partial(neighbor), 'independent', 3, token)).status, 'completed');
		assert.ok(errors().some(error => error.code === fileFailure.code));
		broken = false;
		assert.equal((await planner.scan(partial(xml), 'recovered', 4, token)).status, 'completed');
		assert.deepEqual(errors(), []);

		const started = deferred<void>(), release = deferred<void>(), stopped = new vscode.CancellationTokenSource();
		broken = true;
		waitForInventory = () => { started.resolve(); return release.promise; };
		const late = planner.scan(partial(xml), 'late', 5, stopped.token);
		try {
			await started.promise;
			waitForInventory = undefined;
			broken = false;
			assert.equal((await planner.scan(partial(xml), 'newer', 6, token)).status, 'completed');
		} finally {
			stopped.cancel();
			release.resolve();
			await late;
			stopped.dispose();
		}
		assert.equal((await late).status, 'cancelled');
		assert.deepEqual(errors(), []);

		const oldStarted = deferred<void>(), oldRelease = deferred<void>();
		waitForInventory = () => { oldStarted.resolve(); return oldRelease.promise; };
		const older = planner.scan(partial(xml), 'older-success', 7, token);
		try {
			await oldStarted.promise;
			waitForInventory = undefined;
			broken = true;
			assert.equal((await planner.scan(partial(xml), 'newer-error', 8, token)).complete, false);
		} finally { oldRelease.resolve(); await older; }
		assert.ok(errors().some(error => error.code === fileFailure.code));
		broken = false;
		assert.equal((await planner.scan(partial(xml), 'recovered-newer', 9, token)).status, 'completed');
		assert.deepEqual(errors(), []);

		await unlink(xmlPath);
		targets = [neighbor];
		e.store.invalidateFileCoverage(e.project.key, xml.sourceKey, 'metadata', xml.uri, 'deleted', undefined, withMetadata);
		e.store.removeUri(xml.uri);
		const created = await metadataTarget('Created.xml');
		targets.push(created);
		e.store.invalidateFileCoverage(e.project.key, xml.sourceKey, 'metadata', created.uri, 'changed', undefined, withMetadata);
		assert.ok(errors().length > 0);
		assert.equal((await planner.scan(partial(created), 'created', 10, token)).status, 'completed');
		assert.deepEqual(errors(), []);
		assert.deepEqual(e.store.getIssues({ ruleId: withMetadata[0] }).map(issue => issue.targetKey).sort(),
			[created.targetKey, neighbor.targetKey].sort());
	});

	test('ID-013-06-0004: адресная отмена при приёме metadata-пары сохраняет соседа', async () => {
		const xml = await metadataTarget(), cancelled = new vscode.CancellationTokenSource();
		registerMetadata(async () => inventory([xml]));
		rules.register(rule('second', { sourceKinds: ['metadata'] }));
		const commit = e.store.commitMetadata.bind(e.store);
		e.store.commitMetadata = entries => {
			if (entries.some(entry => entry.ticket.ruleId === 'issue-metadata')) { cancelled.cancel(); }
			return commit(entries);
		};
		try {
			const scan = await planner.scan({ projectRoot: e.root, mode: 'full', sourceKinds: ['metadata'] },
				'cancel-commit', 1, token, id => id === 'issue-metadata' ? cancelled.token : token);
			assert.deepStrictEqual(scan.pairs.map(p => [p.ruleId, p.status]), [['issue-metadata', 'cancelled'], ['second', 'completed']]);
			assert.deepStrictEqual(e.store.getIssues({ ruleId: 'issue-metadata' }), []);
		} finally { cancelled.dispose(); }
	});

	for (const heldKind of ['bsl', 'metadata'] as const) {
		test('ID-012-06-0003: результат другого вида принят до конца перечисления ' + heldKind, async () => {
			const metadata = await metadataTarget();
			const started = deferred<void>(), release = deferred<void>(), committed = deferred<void>();
			const held = async () => { started.resolve(); await release.promise; };
			registerMetadata(async () => {
				if (heldKind === 'metadata') { await held(); }
				return inventory([metadata]);
			});
			rules.register(issueRule('bsl'));
			if (heldKind === 'bsl') { beforeBatch(1, held); }
			const readyKind = heldKind === 'bsl' ? 'metadata' : 'bsl';
			const subscription = e.store.onDidChange(event => {
				if (event.reason === 'commit' && event.ruleIds.includes('issue-' + readyKind)) { committed.resolve(); }
			});
			const subject = configuredPlanner(2);
			const run = subject.scan({ projectRoot: e.root, mode: 'full' }, 'independent', 1, token);
			try {
				await started.promise;
				await committed.promise;
				assert.equal(e.store.getIssues({ ruleId: 'issue-' + readyKind, status: 'current' }).length, 1);
				assert.equal(e.store.getIssues({ ruleId: 'issue-' + heldKind, status: 'current' }).length, 0);
				release.resolve();
				const result = await run;
				assert.equal(result.complete, true, JSON.stringify(result.errors));
				assert.deepEqual(result.sourceCompleteness, { bsl: true, metadata: true });
				assert.equal(result.issues, 2);
			} finally { release.resolve(); await run; subscription.dispose(); subject.dispose(); }
		});
	}
	test('ID-012-06-0003: исключение перечисления сохраняет результат соседнего вида', async () => {
		rules.register(issueRule('bsl'));
		const dependency = projects.fileUri(await e.write('Related.xml', '<object/>'));
		rules.register(rule('both-kinds', { sourceKinds: ['bsl', 'metadata'], check: async context => {
			await context.readRelated(dependency);
			return [];
		} }));
		registerMetadata(async () => { throw new Error('enumeration failed'); });
		const subscriptions = trackWatches();
		const scan = await planner.scan({ projectRoot: e.root, mode: 'full' }, 'failed-enumerate', 1, token);
		assert.deepStrictEqual(subscriptions.map(item => item.disposed), [1, 1, 1]);
		assert.equal(scan.status, 'partial');
		assert.deepEqual(scan.sourceCompleteness, { bsl: true, metadata: false });
		assert.deepEqual(scan.errors.map(error => [error.code, error.sourceKind]), [['sourceEnumerateFailed', 'metadata']]);
		assert.deepEqual(scan.actualTargets, [e.target.targetKey]);
		assert.equal(e.store.getIssues({ ruleId: 'issue-bsl', status: 'current' }).length, 1);
		e.store.recordScan(scan);
		for (const filter of [{ uri: e.target.uri }, { targetKey: e.target.targetKey }, { uri: e.target.uri, ruleId: 'both-kinds' }]) {
			const summary = e.store.query(filter);
			assert.deepEqual(summary.errors, []);
			assert.equal(summary.complete, true);
		}
		for (const filter of [{}, { uri: dependency }, { uri: dependency + '.unknown' }, { ruleId: 'both-kinds' }]) {
			const summary = e.store.query(filter);
			assert.deepEqual(summary.errors.map(error => error.code), ['sourceEnumerateFailed']);
			assert.equal(summary.complete, false);
		}
	});
	for (const directKind of ['bsl', 'metadata'] as const) {
		test('ID-012-06-0007: сводка прямой цели с зависимыми парами того же и другого вида — ' + directKind, async () => {
			const secondBsl = projects.fileUri(await e.write('Second.bsl'));
			const mainXml = await metadataTarget(), secondXml = await metadataTarget('Second.xml');
			registerMetadata(async () => inventory([mainXml, secondXml]));
			const main = identity.canonicalFileUri(directKind === 'bsl' ? e.target.uri : mainXml.uri);
			const second = identity.canonicalFileUri(directKind === 'bsl' ? secondBsl : secondXml.uri);
			rules.register(rule('read-neighbor', { sourceKinds: ['bsl', 'metadata'], check: async ({ target, readRelated }) => {
				if (target.sourceKind !== directKind) { await readRelated(second); }
				else if (identity.canonicalFileUri(target.uri) === second) { await readRelated(main); }
				return [];
			} }));
			const scope = { projectRoot: e.root, mode: 'full' } as const;
			const seed = await planner.scan(scope, 'scan-1', 1, token);
			assert.ok(seed.complete, JSON.stringify(seed.errors));
			e.store.recordScan(seed);
			const otherKind = directKind === 'bsl' ? 'metadata' : 'bsl';
			const fail = async () => { throw new Error('inventory unavailable'); };
			if (otherKind === 'bsl') { beforeBatch(1, fail); }
			else { sources.get(otherKind)!.enumerate = fail; }
			const scan = await planner.scan(scope, 'scan-2', 2, token);
			e.store.recordScan(scan);
			const direct = e.store.query({ uri: main });
			assert.ok(direct.pairStates.some(state => state.uri === main));
			assert.ok(direct.pairStates.some(state => state.uri === second));
			assert.deepEqual(direct.errors, []);
			assert.ok(direct.complete);
			const mixed = e.store.query({ uri: second });
			assert.deepEqual(mixed.errors.map(error => error.sourceKind), [otherKind]);
			assert.equal(mixed.complete, false);
		});
	}
	test('ID-012-06-0004: обе очереди публикуют результаты до исчерпания соседней', async () => {
		const bslCount = 12, metadataCount = 4;
		await Promise.all(Array.from({ length: bslCount - 1 }, (_, i) => e.write('Module-' + i + '.bsl')));
		const metadata = await Promise.all(Array.from({ length: metadataCount }, (_, i) => metadataTarget('Object-' + i + '.xml')));
		registerMetadata(async () => inventory(metadata));
		rules.register(issueRule('bsl'));
		const subject = configuredPlanner(1);
		const published: string[] = [];
		const sub = e.store.onDidChange(event => {
			if (event.reason === 'commit') { published.push(...event.ruleIds); }
		});
		try {
			const run = await subject.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['issue-bsl', 'issue-metadata'] },
				'mixed-backlogs', 1, token);
			assert.equal(run.status, 'completed', JSON.stringify(run.errors));
			assert.equal(run.issues, bslCount + metadataCount);
			assert.equal(published.filter(id => id === 'issue-bsl').length, bslCount);
			assert.equal(published.filter(id => id === 'issue-metadata').length, metadataCount);
			assert.ok(published.indexOf('issue-bsl') < published.lastIndexOf('issue-metadata'));
			assert.ok(published.indexOf('issue-metadata') < published.lastIndexOf('issue-bsl'));
		} finally { sub.dispose(); subject.dispose(); }
	});
	test('ID-012-06-0005: два незавершённых BSL-запуска уступают метаданным освободившийся слот', async () => {
		await e.write('Second.bsl');
		const metadata = await metadataTarget();
		registerMetadata(async () => inventory([metadata]));
		const entered = deferred<void>();
		const gates = Array.from({ length: 4 }, () => deferred<void>());
		let active = 0;
		for (const id of ['hold-one', 'hold-two']) {
			rules.register(rule(id, { check: async () => {
				const gate = gates[active++];
				if (active === gates.length) { entered.resolve(); }
				await gate.promise;
				return [];
			} }));
		}
		const scheduler = new ScanScheduler(configuredPlanner(4), rules, e.store);
		const terminals: ScanResult[] = [];
		const sub = scheduler.onDidChangeScanState(scan => {
			if (scan.status !== 'queued' && scan.status !== 'running') { terminals.push(scan); }
		});
		const scope = { projectRoot: e.root, mode: 'full' } as const;
		const pending = ['hold-one', 'hold-two'].map(id => scheduler.run({ ...scope, ruleIds: [id] }));
		try {
			await entered.promise;
			const metaRun = scheduler.run({ ...scope, sourceKinds: ['metadata'] });
			pending.push(metaRun);
			gates[0].resolve();
			const scan = await metaRun;
			assert.equal(scan.status, 'completed', JSON.stringify(scan.errors));
			assert.deepEqual(terminals.map(x => x.runId), [scan.runId]);
			assert.equal(e.store.getIssues({ ruleId: 'issue-metadata', status: 'current' }).length, 1);
		} finally {
			gates.forEach(gate => gate.resolve());
			await Promise.all(pending);
			sub.dispose();
			scheduler.dispose();
		}
	});
	test('ID-012-06-0006: число операций в очереди ограничено потребителями, быстрые цели уступают цикл событий', async () => {
		const targets = Array.from({ length: 1000 }, (_, i) => ({ ...e.target, targetKey: e.target.targetKey + '-' + i }));
		sources = new SourceRegistry();
		sources.register({ kind: 'bsl', enumerate: async () => inventory(targets), read: async () => assert.fail() });
		const engine = callbackEngine();
		let checks = 0, checksAtYield = -1;
		const yielded = deferred<void>();
		engine.checkTarget = async (_project, target, _provider, rules) => {
			if (++checks === 1) { setImmediate(() => { checksAtYield = checks; yielded.resolve(); }); }
			return { pairs: rules.map(rule => ({ target, ruleId: rule.id, status: 'skipped', sourceVersion: '', dependencies: [], issues: [] })),
				sourceVersion: '' };
		};
		const original = scanWorkQueue.ScanWorkQueue.prototype.run;
		let inFlight = 0, peak = 0;
		scanWorkQueue.ScanWorkQueue.prototype.run = function<T>(runId: string, kind: SourceKind, limit: number,
			cancel: vscode.CancellationToken, callback: () => Promise<T>): Promise<T> {
			peak = Math.max(peak, ++inFlight);
			return original.bind(this)<T>(runId, kind, limit, cancel, callback).finally(() => { inFlight--; });
		};
		const subject = configuredPlanner(8, engine);
		try {
			const scan = await subject.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['test-a'] }, 'bounded', 1, token);
			await yielded.promise;
			assert.equal(scan.pairs.length, targets.length);
			assert.equal(peak, 8);
			assert.equal(inFlight, 0);
			assert.equal(checksAtYield, 8);
		} finally {
			scanWorkQueue.ScanWorkQueue.prototype.run = original;
			subject.dispose();
		}
	});
	test('ID-038-02-0001/0004: прямой выбор и точная пара одной цели не расширяют соседний корень', async () => {
		const nested = await nestedModule();
		const pair = { targetKey: e.target.targetKey, ruleId: 'test-b' };
		const requested: ScanScope = { projectRoot: e.root, mode: 'partial',
			files: [e.target.uri, nested.uri, e.target.uri], ruleIds: ['test-a'], pairs: [pair, pair] };
		const scan = await planner.scan(requested, 'mixed', 1, token);
		assert.equal(scan.status, 'completed');
		assert.equal(scan.complete, true);
		assert.deepEqual(scan.pairs.filter(p => p.targetKey === e.target.targetKey).map(p => p.ruleId), ['test-a', 'test-b']);
		assert.deepEqual(scan.pairs.filter(p => p.targetKey === nested.targetKey).map(p => p.ruleId), ['test-a']);
		for (const mode of ['partial', 'full'] as const) {
			const scope = { ...requested, mode, ruleIds: [], files: mode === 'full' ? undefined : requested.files };
			const selected = await planner.scan(scope, mode, mode === 'partial' ? 2 : 3, token);
			assert.deepEqual(selected.requested, scope);
			assert.deepEqual(selected.pairs.map(p => [p.ruleId, p.targetKey]), [['test-b', e.target.targetKey]]);
		}
	});
	test('ID-012-06-0007: точные пары и sourceKeys не расширяют запрошенные цели и правила', async () => {
		const secondUri = projects.fileUri(await e.write('Second.bsl'));
		const { targets: [second] } = await sources.get('bsl')!.enumerate(e.project, { files: [secondUri] }, token);
		const requested: ScanScope = { projectRoot: e.root, mode: 'partial', sourceKeys: [e.target.sourceKey], sourceKinds: ['bsl'],
			pairs: [{ ruleId: 'test-a', targetKey: e.target.targetKey }, { ruleId: 'test-b', targetKey: second.targetKey }] };
		const scan = await planner.scan(requested, 'pairs-with-source', 1, token);
		assert.ok(scan.complete);
		assert.deepEqual(scan.pairs.map(({ ruleId, targetKey }) => [ruleId, targetKey]).sort(),
			[['test-a', e.target.targetKey], ['test-b', second.targetKey]]);
		const unknown = await planner.scan({ ...requested, sourceKeys: ['unknown-source'] }, 'unknown-source', 2, token);
		assert.equal(unknown.status, 'unsupported');
		assert.equal(unknown.errors[0]?.code, 'unknownSource');
		assert.deepEqual(unknown.actualTargets, []);
	});
	test('ID-012-06-0007: полный inventory очищает только свой вид при ошибке соседнего', async () => {
		const metadata = await metadataTarget();
		registerMetadata(async () => inventory([metadata]));
		rules.register(issueRule('bsl'));
		const scope = { projectRoot: e.root, mode: 'full' } as const;
		assert.equal((await planner.scan(scope, 'seed-both', 1, token)).issues, 2);
		beforeBatch(1, async () => { throw new Error('inventory unavailable'); });
		sources.get('metadata')!.enumerate = async () => inventory([]);
		const scan = await planner.scan(scope, 'clean-metadata', 2, token);
		assert.equal(scan.complete, false);
		assert.deepEqual(scan.sourceCompleteness, { bsl: false, metadata: true });
		assert.equal(e.store.getIssues({ ruleId: 'issue-metadata', status: 'current' }).length, 0);
		assert.equal(e.store.getIssues({ ruleId: 'issue-bsl', status: 'current' }).length, 1);
	});
	test('ID-012-06-0016: два debounce-плана обрабатывают собственные файлы, noApplicableRules обходит занятый слот', async () => {
		const files = await Promise.all(['First.bsl', 'Second.bsl'].map(async file => projects.fileUri(await e.write(file))));
		const entered = deferred<void>(), hold = deferred<void>();
		rules.register(rule('hold-slot', { check: async () => { entered.resolve(); await hold.promise; return []; } }));
		const scheduler = new ScanScheduler(configuredPlanner(1), rules, e.store);
		const statuses = new Map<string, ScanResult['status'][]>();
		const reserved = files.map(() => deferred<void>());
		const finished = files.map(() => deferred<ScanResult>());
		const sub = scheduler.onDidChangeScanState(scan => {
			const states = statuses.get(scan.runId) ?? [];
			states.push(scan.status);
			statuses.set(scan.runId, states);
			if (!scan.requested.ruleIds?.includes('test-a')) { return; }
			const index = files.indexOf(scan.requested.files?.[0] ?? '');
			if (index < 0) { return; }
			if (scan.status === 'queued') { reserved[index].resolve(); }
			else if (scan.status !== 'running') { finished[index].resolve(scan); }
		});
		const active = scheduler.run({ projectRoot: e.root, mode: 'partial', files: [e.target.uri], ruleIds: ['hold-slot'] });
		try {
			await entered.promise;
			scheduler.schedule(e.root, files[0], ['test-a']);
			await reserved[0].promise;
			scheduler.schedule(e.root, files[1], ['test-a']);
			await reserved[1].promise;
			const empty = await scheduler.run({ projectRoot: e.root, mode: 'full', ruleIds: ['absent'] });
			assert.deepEqual(statuses.get(empty.runId), ['queued', 'noApplicableRules']);
			hold.resolve();
			const scans = await Promise.all(finished.map(pending => pending.promise));
			assert.equal(new Set(scans.map(scan => scan.runId)).size, 2);
			for (const [index, scan] of scans.entries()) {
				assert.deepEqual(scan.requested.files, [files[index]]);
				assert.equal(scan.complete, true);
				assert.equal(scan.pairs.length, 1);
				assert.deepEqual(statuses.get(scan.runId), ['queued', 'running', 'completed']);
				assert.equal(e.store.getPairStates({ uri: files[index], ruleId: 'test-a' }).length, 1);
			}
		} finally {
			hold.resolve();
			sub.dispose();
			scheduler.dispose();
			await active;
		}
	});
	test('ID-012-06-0016: ошибка приёма цели ждёт соседний маршрут и запрещает очистку неполного вида', async () => {
		const metadata = await metadataTarget();
		const entered = deferred<void>(), release = deferred<void>(), failed = deferred<void>();
		registerMetadata(async () => { entered.resolve(); await release.promise; return inventory([metadata]); });
		const commit = e.store.commitTarget.bind(e.store);
		e.store.commitTarget = async () => { failed.resolve(); throw new Error('commit failed'); };
		const reconcile = e.store.reconcileFull.bind(e.store);
		const reconciled: SourceKind[] = [];
		e.store.reconcileFull = input => { reconciled.push(...input.kinds); return reconcile(input); };
		const subject = configuredPlanner(2);
		let terminal = false;
		const run = subject.scan({ projectRoot: e.root, mode: 'full' }, 'route-error', 1, token)
			.then(result => { terminal = true; return result; });
		try {
			await Promise.all([entered.promise, failed.promise]);
			await new Promise<void>(done => setImmediate(done));
			assert.equal(terminal, false);
			assert.deepEqual(reconciled, []);
			release.resolve();
			const scan = await run;
			assert.equal(scan.status, 'partial');
			assert.deepEqual(scan.sourceCompleteness, { bsl: false, metadata: true });
			assert.deepEqual(reconciled, ['metadata']);
			assert.deepEqual(scan.actualTargets, [metadata.targetKey]);
			assert.ok(scan.errors.some(error => error.code === 'targetCheckFailed' && error.sourceKind === 'bsl' &&
				error.targetKey === e.target.targetKey));
		} finally {
			release.resolve();
			await run;
			e.store.reconcileFull = reconcile;
			e.store.commitTarget = commit;
			subject.dispose();
		}
	});
	test('ID-012-06-0016: общая отмена ожидает активные операции, поздний пакет не принимается', async () => {
		await e.write('Second.bsl');
		const metadata = await metadataTarget();
		const meta = deferred<void>(), bsl = deferred<void>(), releaseMeta = deferred<void>(), releaseBsl = deferred<void>();
		registerMetadata(async () => { meta.resolve(); await releaseMeta.promise; return inventory([metadata]); });
		let checked = 0;
		rules.register(rule('cancel-bsl', { check: async ({ target }) => {
			checked++;
			bsl.resolve();
			await releaseBsl.promise;
			return [{ message: 'late', location: { ...e.issue().location, uri: target.uri } }];
		} }));
		const source = new vscode.CancellationTokenSource();
		const subject = configuredPlanner(2);
		let terminal = false;
		const run = subject.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['cancel-bsl', 'issue-metadata'] },
			'cancel-route', 1, source.token).then(scan => { terminal = true; return scan; });
		try {
			await Promise.all([meta.promise, bsl.promise]);
			source.cancel();
			releaseBsl.resolve();
			await new Promise<void>(done => setImmediate(done));
			assert.equal(terminal, false);
			releaseMeta.resolve();
			const scan = await run;
			assert.equal(scan.status, 'cancelled');
			assert.equal(scan.complete, false);
			assert.equal(checked, 1);
			assert.ok(scan.errors.every(error => error.code !== 'sourceEnumerateFailed'));
			assert.deepEqual(e.store.getIssues({ status: 'current' }), []);
		} finally {
			source.cancel();
			releaseBsl.resolve();
			releaseMeta.resolve();
			await run;
			source.dispose();
			subject.dispose();
		}
	});
	test('0044: Ожидающая или активная точная пара другого правила не меняет полноту', async () => {
		const full = await planner.scan({ projectRoot: e.root, mode: 'full' }, 'scan-1', 1, token);
		e.store.recordScan(full);
		const targetKey = e.target.targetKey;
		for (const status of ['queued', 'running'] as const) {
			e.store.recordScan({ runId: 'scan-2', projectKey: e.project.key, status,
				requested: { projectRoot: e.root, mode: 'partial', pairs: [{ targetKey, ruleId: 'test-b' }] },
				complete: false, actualTargets: [], pairs: [], issues: 0, errors: [] });
			const a = e.store.query({ ruleId: 'test-a' });
			assert.strictEqual(a.complete, true);
			assert.deepStrictEqual(a.scans.map((scan) => scan.runId), [full.runId]);
			assert.strictEqual(e.store.query({ ruleId: 'test-b' }).complete, false);
		}
	});
	test('0044: Ошибка соседней цели не входит в сводку успешного файла', async () => {
		const broken = projects.fileUri(await e.write('Broken.bsl'));
		const ruleId = 'test-file-error';
		rules.register(rule(ruleId, { check: ({ target }) => {
			if (identity.canonicalFileUri(target.uri) === identity.canonicalFileUri(broken)) { throw new Error('broken'); }
			return [];
		} }));
		const result = await planner.scan({ projectRoot: e.root, mode: 'full', ruleIds: [ruleId] }, 'scan-1', 1, token);
		assert.strictEqual(result.status, 'partial');
		e.store.recordScan(result);
		for (const target of [{ uri: e.target.uri }, { targetKey: e.target.targetKey }]) {
			const summary = e.store.query({ ...target, ruleId });
			assert.deepStrictEqual(summary.errors, []);
			assert.strictEqual(summary.complete, true);
		}
		assert.ok(e.store.query({ uri: broken, ruleId }).errors.length);
	});
	test('0044: Проверенный watcher-ом файл имеет полную сводку в пределах вида источника', async () => {
		const scope = { mode: 'partial' as const, projectRoot: e.root, files: [e.target.uri], sourceKinds: ['bsl'] as const };
		const run = await planner.scan(scope, 'scan-1', 1, token);
		e.store.recordScan(run);
		assert.strictEqual(e.store.query({ uri: e.target.uri }).complete, true);
		assert.strictEqual(e.store.query({ projectKey: e.project.key }).complete, false);
		rules.register(rule('test-query', { sourceKinds: ['query'] }));
		const second = projects.fileUri(await e.write('Second.bsl'));
		e.store.recordScan(await planner.scan({ ...scope, files: [second] }, 'scan-2', 2, token));
		assert.strictEqual(e.store.query({ uri: second }).complete, false);
	});
	test('0044: Инвалидация скрытой фильтром current пары сохраняет неполную сводку', async () => {
		const result = await planner.scan({ projectRoot: e.root, mode: 'full' }, 'scan-1', 1, token);
		e.store.recordScan(result);
		assert.strictEqual(e.store.query({ uri: e.target.uri, status: 'current' }).complete, true);
		e.store.invalidateUri(e.target.uri);
		const stale = e.store.query({ uri: e.target.uri, status: 'current' });
		assert.deepStrictEqual(stale.pairStates, []);
		assert.strictEqual(stale.complete, false);
	});
	test('0045: Изменение постороннего inventory во время адресной проверки сохраняет её полноту', async () => {
		const ruleId = 'test-inventory';
		rules.register(rule(ruleId, { check: () => { e.store.bumpInventory(e.project.key); return []; } }));
		const result = await planner.scan({ projectRoot: e.root, mode: 'partial', files: [e.target.uri],
			ruleIds: [ruleId] }, 'scan-1', 1, token);
		assert.strictEqual(result.status, 'completed');
		assert.strictEqual(result.complete, true);
		e.store.recordScan(result);
		e.store.bumpInventory(e.project.key);
		assert.strictEqual(e.store.query({ uri: e.target.uri, ruleId }).complete, true);
	});
	test('0045: full и partial по файлу, цели и паре сохраняют запрошенную область', async () => {
		const base = { projectRoot: e.root };
		const scopes = [{ ...base, mode: 'full' as const }, { ...base, mode: 'partial' as const, files: [e.target.uri] },
			{ ...base, mode: 'partial' as const, targetKeys: [e.target.targetKey] },
			{ ...base, mode: 'partial' as const, pairs: [{ ruleId: 'test-a', targetKey: e.target.targetKey }] }];
		for (const [index, scope] of scopes.entries()) {
			const result = await planner.scan(scope, 'test-' + index, index + 1, token);
			assert.strictEqual(result.status, 'completed');
			assert.deepStrictEqual(result.actualTargets, [e.target.targetKey]);
			assert.strictEqual(result.pairs.length, index === 3 ? 1 : 2);
			assert.deepStrictEqual(result.requested, scope);
		}
		const missing = await planner.scan({ ...base, mode: 'full', ruleIds: ['missing'] }, 'missing', 5, token);
		assert.strictEqual(missing.status, 'noApplicableRules');
	});
	test('0048: Planner ограничивает параллельные цели снимком maxConcurrency', async () => {
		await e.write('Second.bsl');
		await e.write('Third.bsl');
		const gates = new Map<string, ReturnType<typeof deferred<void>>>();
		let nextStarted = deferred<void>();
		const twoStarted = deferred<void>();
		const thirdStarted = deferred<void>();
		let active = 0;
		let maximum = 0;
		const controlledRules = new RuleRegistry();
		controlledRules.register(rule('test-a', { check: async (ctx) => {
				const gate = deferred<void>();
				gates.set(ctx.target.uri, gate);
				nextStarted.resolve();
				active++;
				maximum = Math.max(maximum, active);
				if (gates.size === 2) {
					twoStarted.resolve();
				}
				if (gates.size === 3) {
					thirdStarted.resolve();
				}
				await gate.promise;
				active--;
				return [];
			} }));
		const settings = new SettingsProvider(controlledRules);
		const original = settings.read.bind(settings);
		let concurrency = 2;
		settings.safeRead = root => ({ settings: { ...original(root), maxConcurrency: concurrency } });
		const controlled = new (planner.constructor as typeof ScanPlanner)(controlledRules, sources, settings, callbackEngine(), e.store);
		const pending = controlled.scan({ projectRoot: e.root, mode: 'full' }, 'concurrency', 1, token);
		await twoStarted.promise;
		assert.strictEqual(gates.size, 2);
		concurrency = 1;
		[...gates.values()][0].resolve();
		await thirdStarted.promise;
		for (const gate of gates.values()) {
			gate.resolve();
		}
		assert.strictEqual((await pending).status, 'completed');
		assert.strictEqual(maximum, 2);
		gates.clear();
		maximum = 0;
		nextStarted = deferred<void>();
		const nextRun = controlled.scan({ projectRoot: e.root, mode: 'full' }, 'concurrency-one', 2, token);
		for (let count = 1; count <= 3; count++) {
			await nextStarted.promise;
			assert.strictEqual(gates.size, count);
			nextStarted = deferred<void>();
			[...gates.values()][count - 1].resolve();
		}
		assert.strictEqual((await nextRun).status, 'completed');
		assert.strictEqual(maximum, 1);
	});
	test('0045: Пустой partial не перечисляет проект; all-skipped возвращает noApplicableRules', async () => {
		const provider = sources.get('bsl')!;
		const enumerate = provider.enumerate.bind(provider);
		const batches = mock.method(bsl(), 'enumerateBatches');
		let enumerations = 0;
		provider.enumerate = (...args) => { enumerations++; return enumerate(...args); };
		const empty = await planner.scan({ projectRoot: e.root, mode: 'partial', files: [] }, 'empty', 1, token);
		assert.strictEqual(empty.complete, false);
		assert.strictEqual(enumerations, 0);
		assert.strictEqual(batches.mock.callCount(), 0);
		rules.register(rule('test-skip', { supportsTarget: () => false, check: () => assert.fail('skipped') }));
		const skipped = await planner.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['test-skip'] }, 'skip', 2, token);
		assert.deepStrictEqual(skipped.pairs.map((pair) => pair.status), ['skipped']);
		assert.deepStrictEqual(skipped.actualTargets, [e.target.targetKey]);
		assert.strictEqual(skipped.status, 'noApplicableRules');
		assert.strictEqual(skipped.complete, true);
	});
	test('0048: Общий лимит целей и FIFO между full и partial одного проекта', async () => {
		for (let i = 0; i < 4; i++) { await e.write(i + '.bsl'); }
		const started = deferred<void>(), release = deferred<void>();
		const order: string[] = [];
		let active = 0, maxActive = 0;
		const controlled = new RuleRegistry();
		for (const id of ['test-full', 'test-file']) {
			controlled.register(rule(id, { check: async () => {
				active++;
				maxActive = Math.max(maxActive, active);
				order.push(id);
				if (order.length === 1) { started.resolve(); await release.promise; }
				active--;
				return [];
			} }));
		}
		const settings = new SettingsProvider(controlled);
		settings.safeRead = (root) => ({ settings: { ...settings.read(root), maxConcurrency: 1 } });
		const shared = new (planner.constructor as typeof ScanPlanner)(controlled, sources, settings, callbackEngine(), e.store);
		const full = shared.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['test-full'] }, 'full-1', 1, token);
		await started.promise;
		const partial = shared.scan({ projectRoot: e.root, mode: 'partial', files: [e.target.uri], ruleIds: ['test-file'] }, 'partial-2', 2, token);
		await new Promise<void>((done) => setImmediate(done));
		release.resolve();
		const results = await Promise.all([full, partial]);
		assert.ok(results.every((scan) => scan.complete));
		assert.strictEqual(maxActive, 1);
		assert.ok(order.indexOf('test-file') > 0 && order.indexOf('test-file') < order.lastIndexOf('test-full'));
	});
	test('0050: ошибка одного поставщика сохраняет успешные пары и непосещённые замечания', async () => {
		rules.register(rule('test-metadata', { area: 'metadata', sourceKinds: ['metadata'] }));
		const revision = new SettingsProvider(rules).read(e.root).rules['test-metadata'].revision;
		e.store.setRuleRevisions(e.project.key, { 'test-metadata': revision });
		const target = { ...e.target, sourceKind: 'metadata' as const, targetKey: 'unvisited',
			uri: projects.fileUri(await e.write('Unvisited.xml')) };
		const ticket = issuedTicket(e.store, { ...await e.ticket(), ruleId: 'test-metadata', target,
			settingsRevision: revision, sourceVersion: await persistedVersion(target.uri) });
		assert.ok(await e.store.commit(ticket, [{ ...e.issue('old', 'test-metadata'), targetKey: target.targetKey }]));
		let unsupportedSourceKeys: string[] = [];
		sources.register({ kind: 'metadata', enumerate: async () => ({ targets: [], complete: false, revision: '',
			unsupportedSourceKeys, errors: [{ code: 'runtime', message: 'Ошибка внешнего источника' }] }),
			read: async () => assert.fail('Нет целей') });
		const result = await planner.scan({ projectRoot: e.root, mode: 'full' }, 'partial', 1, token);
		assert.strictEqual(result.complete, false);
		assert.ok(['partial', 'error', 'unsupported'].includes(result.status));
		assert.ok(result.pairs.filter(p => p.status === 'completed').length >= 2);
		assert.ok(result.errors.some(error => error.code === 'runtime'));
		assert.deepStrictEqual(e.store.getIssues({ targetKey: target.targetKey }).map((issue) => issue.id), ['old']);
		unsupportedSourceKeys = [target.sourceKey];
		await planner.scan({ projectRoot: e.root, mode: 'full' }, 'unsupported', 2, token);
		assert.deepStrictEqual(e.store.getPairStates({ targetKey: target.targetKey }), []);
	});
	test('0054: Ошибка настроек одного правила сохраняет независимые проверки и учитывает scope', async () => {
		const registry = new RuleRegistry();
		const options = { limit: { type: 'number', default: 3, integer: true } } as const;
		const seen: unknown[] = [];
		registry.register(rule('test-a', { options }));
		registry.register(rule('test-b', { options, check: ctx => { seen.push(ctx.settings.options.limit); return []; } }));
		const settings = new SettingsProvider(registry), read = settings.safeRead.bind(settings);
		const saved = { 'test-a': { options: { limit: null } }, 'test-b': { options: { limit: 2 } } };
		settings.safeRead = root => read(root, { get: (key: string, fallback: unknown) =>
			key === 'codeStyle.projectRules' ? { [e.project.key]: saved } : fallback } as vscode.WorkspaceConfiguration);
		const controlled = new (planner.constructor as typeof ScanPlanner)(registry, sources, settings, callbackEngine(), e.store);
		const all = await controlled.scan({ projectRoot: e.root, mode: 'full' }, 'settings-1', 1, token);
		assert.strictEqual(all.status, 'partial');
		assert.deepStrictEqual(all.errors.map((error) => [error.ruleId, error.code]), [['test-a', 'invalidSettings']]);
		assert.deepStrictEqual(all.pairs.map((pair) => [pair.ruleId, pair.status]), [['test-b', 'completed']]);
		e.store.recordScan(all);
		assert.strictEqual(e.store.query({ projectKey: e.project.key }).complete, false);
		assert.strictEqual(e.store.query({ projectKey: e.project.key, ruleId: 'test-b' }).complete, true);
		saved['test-b'].options.limit = 10;
		const onlyB = await controlled.scan({ projectRoot: e.root, mode: 'full', ruleIds: ['test-b'] }, 'settings-2', 2, token);
		assert.strictEqual(onlyB.status, 'completed');
		assert.deepStrictEqual(seen, [2, 10]);
		controlled.dispose();
	});
});
