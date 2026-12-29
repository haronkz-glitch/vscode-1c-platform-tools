import { callbackEngine } from './callbackEngine';
import * as formPaths from '../../features/codeStyle/sources/forms/formPaths';
import { TargetInputs, sourceInputs } from '../../features/codeStyle/sources/freshness/inputs';
import * as fileSelection from '../../features/codeStyle/core/store/fileSelection';
import * as layoutOwnership from '../../features/codeStyle/core/store/layoutOwnership';
import * as settingsScanWork from '../../features/codeStyle/core/settingsScanWork';
import * as settingsObservation from '../../features/codeStyle/core/settingsObservation';
import * as sourcePlatform from '../../features/codeStyle/core/sourcePlatform';
import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import syncFs from 'node:fs';
import { compositionSources } from '../../features/codeStyle/sources/project/sourceOwnership';
import * as path from 'node:path';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { loadSubject } from './loadSubject';
import { MetadataReads } from '../../features/codeStyle/sources/metadata/metadataReads';
import * as sourceError from '../../features/codeStyle/core/sourceError';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { metadataRuntime, metadataWriter } from './roleRightsFormats';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { withFacts, issuedTicket, deferred, environment, type Environment, rule, token, effective } from './helpers';
import { CodeStyleEvents } from '../../features/codeStyle/core/events';
import { RuleRegistry } from '../../features/codeStyle/core/ruleCatalog/ruleRegistry';
import { SettingsProvider } from '../../features/codeStyle/core/settings';
import { ScanScheduler, SETTINGS_GIT_SLOT } from '../../features/codeStyle/core/scheduler';
import { CheckModeProjects, type CheckModeGit } from '../../features/codeStyle/core/checkModeProjects';
import type { GitStatusResult } from '../../features/codeStyle/git/gitStatus';
import { IssueStore } from '../../features/codeStyle/core/issueStore';
import * as identity from '../../features/codeStyle/core/identity';
import * as projects from '../../features/codeStyle/sources/project/projectSource';
import * as edtBindings from '../../features/codeStyle/sources/project/edtBindings';
import * as metadataFilePaths from '../../features/codeStyle/sources/project/metadataFilePaths';
import * as layout from '../../shared/projectLayout';
import { logger } from '../../shared/logger';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import type { ProjectRef } from '../../features/codeStyle/contracts/targets';
suite('Code Style: события', () => {
	let e: Environment;
	let events: CodeStyleEvents;
	let signals: vscode.Disposable[];
	let dirty: vscode.EventEmitter<vscode.TextDocumentChangeEvent>;
	let saved: vscode.EventEmitter<vscode.TextDocument>;
	let closed: vscode.EventEmitter<vscode.TextDocument>;
	let metadata: vscode.EventEmitter<string[]>;
	let watcher: vscode.EventEmitter<vscode.Uri>;
	let created: vscode.EventEmitter<vscode.Uri>;
	let deleted: vscode.EventEmitter<vscode.Uri>;
	let renamed: vscode.EventEmitter<vscode.FileRenameEvent>;
	let configuration: vscode.EventEmitter<vscode.ConfigurationChangeEvent>;
	let layoutChanged: vscode.EventEmitter<void>;
	let projectsNow: ProjectRef[];
	let complete: boolean;
	let resolutions: number;
	let version: string;
	let unreadable: boolean;
	let fingerprints: number;
	let fingerprintGate: Promise<void> | undefined;
	let markerError: string | undefined;
	let newDirectory: string | undefined;
	let directoryStat: (() => Promise<void>) | undefined;
	let textDocuments: vscode.TextDocument[];
	let cancelledRules: string[][];
	let settingsEvents: string[];
	let rules: RuleRegistry;
	let createEvents: (rules: RuleRegistry, modes?: CheckModeProjects,
		refine?: ConstructorParameters<typeof CodeStyleEvents>[6],
		readInputChanged?: ConstructorParameters<typeof CodeStyleEvents>[7]) => CodeStyleEvents;
	let queue: ScanScheduler;
	let settings: SettingsProvider;
	let auto: boolean;
	let scopes: unknown[][];
	let bslFiles: Parameters<ScanScheduler['scheduleBslFile']>[];
	let confirmed: Parameters<ScanScheduler['confirmBslSave']>[];
	let pendingSources: string[][];
	const settle = async () => {
		for (let i = 0; i < 12; i++) {
			await Promise.resolve();
		}
	};
	setup(async () => {
		e = await environment();
		auto = true;
		scopes = [];
		bslFiles = [];
		confirmed = [];
		pendingSources = [];
		signals = [];
		dirty = new vscode.EventEmitter();
		saved = new vscode.EventEmitter();
		closed = new vscode.EventEmitter();
		metadata = new vscode.EventEmitter();
		watcher = new vscode.EventEmitter();
		created = new vscode.EventEmitter();
		deleted = new vscode.EventEmitter();
		renamed = new vscode.EventEmitter();
		configuration = new vscode.EventEmitter();
		layoutChanged = new vscode.EventEmitter();
		signals.push(dirty, saved, closed, metadata, watcher, created, deleted, renamed, configuration, layoutChanged);
		projectsNow = [e.project];
		complete = true;
		resolutions = 0;
		version = 'changed-version';
		unreadable = false;
		fingerprints = 0;
		fingerprintGate = undefined;
		markerError = undefined;
		newDirectory = undefined;
		directoryStat = undefined;
		textDocuments = [];
		cancelledRules = [];
		settingsEvents = [];
		const noEvent = () => new vscode.Disposable(() => undefined);
		rules = new RuleRegistry();
		rules.register(rule('test-a', { sourceKinds: ['bsl', 'metadata'] }));
		rules.register(rule('test-b'));
		settings = new SettingsProvider(rules);
		const read = settings.safeRead.bind(settings);
		settings.safeRead = root => {
			const result = read(root);
			return result.settings ? { ...result, settings: { ...result.settings, scanOnSave: auto,
				rules: Object.fromEntries(Object.entries(result.settings.rules).map(([id, value]) => [id, { ...value, revision: 'r1' }])) } } : result;
		};
		queue = { scopeResult: () => undefined, cancelForFile: () => undefined, cancelProject: (_key: string, backgroundOnly?: boolean) => {
			if (backgroundOnly) { pendingSources.length = 0; }
		},
			cancelSources: () => undefined, scheduleSources: (root: string, keys: string[]) => {
				pendingSources.push(keys); scopes.push([root, keys]);
			},
			cancelRules: (_root: string, ids: string[]) => cancelledRules.push(ids),
			replaceSettings: (root: string, ids: readonly string[], enabled: ReadonlySet<string>, after: (enqueue: () => void) => void) => {
				const requested = ids.filter(id => enabled.has(id));
				if (requested.length) { after(() => scopes.push([root, undefined, requested])); }
			},
			scheduleBslFile: (...args: Parameters<ScanScheduler['scheduleBslFile']>) => {
				bslFiles.push(args);
				const [root, uri, ids, sourceKey] = args;
				scopes.push([root, uri, ids, ['bsl'], [sourceKey]]);
			},
			confirmBslSave: (...args: Parameters<ScanScheduler['confirmBslSave']>) => confirmed.push(args),
			schedule: (...scope: unknown[]) => { scopes.push(scope); }, scheduleSource: (...scope: unknown[]) => { scopes.push(scope); }, schedulePairs: (...scope: unknown[]) => { scopes.push(scope); } } as unknown as ScanScheduler;
		const workspace = Object.create(vscode.workspace);
		Object.defineProperties(workspace, Object.fromEntries(Object.entries({ textDocuments, workspaceFolders: [],
			fs: { stat: async (uri: vscode.Uri) => {
				if (directoryStat) { await directoryStat(); }
				return { type: uri.fsPath === newDirectory ? vscode.FileType.Directory : vscode.FileType.File, ctime: 10, mtime: 20 };
			} },
			onDidChangeTextDocument: dirty.event, onDidSaveTextDocument: saved.event,
			onDidCloseTextDocument: closed.event, onDidDeleteFiles: noEvent, onDidRenameFiles: renamed.event, onDidChangeConfiguration: configuration.event,
			createFileSystemWatcher: () => ({ onDidChange: watcher.event, onDidCreate: created.event, onDidDelete: deleted.event, dispose: () => undefined }),
		}).map(([key, value]) => [key, { value, configurable: true }])));
		const api = { ...vscode, workspace };
		const dependencies = {
			'../sources/project/edtBindings': edtBindings,
			'../sources/project/metadataFilePaths': metadataFilePaths,
			'../sources/forms/formPaths': formPaths,
			'node:path': path,
			'node:fs/promises': { lstat: fs.lstat, constants: { R_OK: 4 }, access: async () => {}, stat: async () => {
				if (markerError) { throw Object.assign(new Error(markerError), { code: markerError }); }
				return { isFile: () => true };
			} },
			vscode: api, '../../../shared/projectLayout': layout, './identity': identity, '../../../shared/logger': { logger },
			'./store/fileSelection': fileSelection, './store/layoutOwnership': layoutOwnership, './sourcePlatform': sourcePlatform,
			'../git/gitMarkerWatch': { watchGitTopology: () => new vscode.Disposable(() => undefined) },
			'../../metadata/metadataFileChanges': { onDidChangeMetadataFiles: metadata.event },
			'../../../shared/projectLayoutWatch': {
				onDidChangeProjectLayout: (listener: (change: { projects: boolean }) => void) =>
					layoutChanged.event(() => listener({ projects: false })),
				onDidInvalidateProjectLayout: noEvent,
			},
			'./sourceError': sourceError,
			'../../../shared/workspaceProjects': { onDidChangeProjects: noEvent,
				projectsSnapshot: () => ({ projects: projectsNow, candidates: [], complete }) },
			'./ruleCatalog/ruleRegistry': { RuleRegistry }, './settings': { SettingsProvider }, './issueStore': { IssueStore }, './scheduler': { ScanScheduler, SETTINGS_GIT_SLOT }, './settingsScanWork': settingsScanWork, './settingsObservation': settingsObservation,
			'../sources/project/projectSource': { ...projects,
				projectsForWorkspace: async () => { resolutions++; return projectsNow; },
				workspaceProjectResolutions: async () => {
					resolutions++;
					return projectsNow.map(project => ({ key: project.key, resolve: async () => project }));
				},
			},
			'../sources/bsl/bslSource': { fileFingerprint: async () => {
				fingerprints++;
				if (fingerprintGate) { await fingerprintGate; }
				if (unreadable) { throw new Error('Временный отказ доступа'); }
				return version;
			} },
		};
		const projectEvents = await loadSubject('core/eventProjects.ts', dependencies);
		const subject = await loadSubject<{ CodeStyleEvents: typeof CodeStyleEvents }>(
			'core/events.ts', { ...dependencies, './eventProjects': projectEvents });
		createEvents = (registry, modes, refine, readInputChanged) => new subject.CodeStyleEvents(registry, settings, e.store, queue,
			event => settingsEvents.push(event.projectKey), modes, refine, readInputChanged);
		events = createEvents(rules);
		await settle();
		assert.deepStrictEqual(scopes, [[e.root]]);
		scopes.length = 0;
	});
	teardown(async () => {
		events?.dispose();
		for (const signal of signals) {
			signal.dispose();
		}
		await e.cleanup();
	});
	async function hiddenInput(extension = false) {
		const dir = extension ? path.join(e.dir, 'Extra') : e.dir;
		const project = extension ? { ...e.project, layout: { ...e.project.layout, extensions: [
			{ dir, name: 'Extra', format: 'designer' as const, isExtension: true },
		] } } : e.project;
		if (extension) {
			await e.write('Extra/Configuration.xml');
			projectsNow = [project];
			layoutChanged.fire();
			await settle();
		}
		const entry = path.join(dir, 'Configuration.xml');
		const source = projects.sourceForFile(project, entry)!;
		if (extension) { e.store.applySourceScope(project.key, new Set([source.key])); }
		const root = projects.fileUri(entry);
		const version = await persistedVersion(root);
		const uri = vscode.Uri.file(path.join(dir, 'DefinedTypes', 'Inner.xml'));
		const ticket = async (sequence: number, id = 'test-a') => (withFacts({ ...await e.ticket(sequence, id), project,
			dependencies: [{ uri: root, version, generation: e.store.fileGeneration(root), inventory: true as const,
				usages: [{ reason: 'content' as const, kind: 'DefinedType' }] }] }));
		scopes.length = 0;
		return { project, uri, ticket, root, version, source };
	}

	test('#86: событие XML отклоняет старое чтение до fingerprint при отключённой автопроверке', async () => {
		auto = false;
		events.dispose();
		const reads = new MetadataReads(createMockExtensionContext(e.root));
		signals.push(reads);
		events = createEvents(rules, undefined, undefined, (file, structural) => reads.fileChanged(file, structural));
		await events['projects'].ready;
		scopes.length = 0;
		const file = await e.write('CommonModules/Test.xml', '<object/>');
		const started = deferred<void>(), release = deferred<string>();
		const fingerprint = deferred<void>();
		fingerprintGate = fingerprint.promise;
		const read = (operation: () => Promise<string>) => {
			const input = reads.files([file]);
			return reads.cached([e.root, e.dir, file], [input.stamp], [], token, input.current, operation, () => true);
		};
		const old = assert.rejects(read(() => { started.resolve(); return release.promise; }), { code: 'staleSource' });
		try {
			await started.promise;
			await e.write('CommonModules/Test.xml', '<object changed="true"/>');
			metadata.fire([file]);
			await settle();
			assert.equal(fingerprints, 1);
			release.resolve('old');
			await old;
			assert.equal(await read(async () => 'new'), 'new');
			assert.equal(await read(async () => assert.fail('Повторное чтение')), 'new');
		} finally { release.resolve('old'); fingerprint.resolve(); await settle(); }
		assert.deepEqual(scopes, []);
	});

	for (const save of [true, false]) {
		test('Первая пара с dirty при включении ждёт очистки без повторного назначения, сохранение ' + save, async () => {
			const { project, uri, ticket, root } = await hiddenInput();
			const activate = (active: boolean) => events.applySourceSettings(project.key,
				{ ...settings.safeRead(e.root), disabledSources: active ? [] : [e.target.sourceKey] }, project);
			const change = (isDirty: boolean) => {
				const document = { uri, isDirty } as vscode.TextDocument;
				textDocuments.splice(0, textDocuments.length, document);
				if (save && !isDirty) { saved.fire(document); }
				else { dirty.fire({ document } as vscode.TextDocumentChangeEvent); }
			};
			const commit = async (sequence: number) => (await e.store.commitTarget([{
				ticket: await ticket(sequence), status: 'completed', issues: [e.issue()],
			}]))[0].applied;
			activate(false);
			change(true);
			activate(true);
			await settle();
			scopes.length = 0;
			let retries = 0;
			e.store.onDidChangeBeforeCommit(() => retries++);
			assert.ok(!await commit(1));
			const id = identity.canonicalFileUri(uri.toString());
			assert.strictEqual(events['dirty'].get(id)?.root, identity.canonicalFileUri(root));
			assert.ok(e.store.isDirtyFile(id));
			assert.ok(!events['reads'].has(id));
			const revision = e.store.inventoryRevision(project.key);
			change(true);
			assert.strictEqual(e.store.inventoryRevision(project.key), revision);
			assert.ok(!await commit(2));
			await settle();
			assert.deepStrictEqual([retries, scopes], [0, []]);
			change(false);
			await settle();
			const pairs = () => scopes.filter(scope => Array.isArray(scope[1]));
			assert.deepStrictEqual(pairs(), [[e.root, [{ ruleId: 'test-a', targetKey: e.target.targetKey }], e.target.sourceKey]]);
			assert.ok(await commit(3));
			change(true);
			assert.deepStrictEqual(e.store.getIssues(), []);
			activate(false);
			change(false);
			await settle();
			activate(true);
			await settle();
			assert.ok(await commit(4));
		});
	}

	for (const directory of [true, false]) {
		test('Ошибка чтения отключённого CFE, барьер и атомарный отзыв, каталог ' + directory, async () => {
			const { project, uri, ticket } = await hiddenInput(true);
			const { store } = e;
			const [active] = projects.sourceRoots(project);
			const gate = deferred<void>();
			if (directory) {
				directoryStat = async () => { await gate.promise; throw Object.assign(new Error('denied'), { code: 'EACCES' }); };
			} else { unreadable = true; fingerprintGate = gate.promise; }
			assert.ok(await store.commit(await ticket(1), [e.issue()]));
			const pending = await ticket(2, 'test-b');
			const revision = store.inventoryRevision(project.key);
			const states: [number, boolean][] = [];
			store.onDidChange(event => {
				if (event.reason !== 'invalidate') { return; }
				const code = directory ? 'sourceInventoryUnavailable' : 'sourceReadFailed';
				states.push([store.getIssues().length, store.coverageErrors(project, [active], [rule()]).some(error => error.code === code)]);
			});
			const work = events['changedFile'](directory ? vscode.Uri.file(path.dirname(uri.fsPath)) : uri, directory);
			try {
				assert.ok(events.isReadingFile(project.key));
				assert.strictEqual(store.inventoryRevision(project.key), revision);
				assert.ok(!await store.commit(pending, []));
			} finally { gate.resolve(); await work; }
			assert.ok(!events.isReadingFile(project.key));
			assert.ok(store.inventoryRevision(project.key) > revision);
			assert.deepStrictEqual(states, [[0, true]]);
			assert.deepStrictEqual(scopes, []);
		});
	}

	test('#129: смена поколения при удалении без уточнения сохраняет цель нового поколения', async () => {
		const { project, source, uri } = await hiddenInput();
		const observed = mock.method(e.store, 'invalidateDescriptor');
		try {
			const removal = events['deleted'](uri);
			try {
				e.store.applySourceScope(project.key, new Set([source.key]));
			} finally { await removal; }
			assert.deepEqual(observed.mock.calls.map(({ arguments: [id, change, mode] }) =>
				[id, change.uncertain, change.current, mode]), [[identity.canonicalFileUri(uri.toString()), true, undefined, 'dependencies']]);
		} finally { observed.mock.restore(); }
	});

	for (const operation of ['create', 'save', 'delete']) {
		test('Дескриптор другого вида сохраняет читателя только при подтверждённой полноте, ' + operation, async () => {
			const { project, ticket } = await hiddenInput();
			const root = await ticket(1);
			const dependencies = [{ ...root.dependencies[0], usages: [{ reason: 'kind' as const, kind: 'Catalog' }] }];
			let complete = true, slices = 0;
			events.dispose();
			events = createEvents(rules, undefined, async () => {
				slices++;
				return { complete, version: dependencies[0].version, list: () => undefined, lookup: () => [] };
			});
			await settle();
			assert.ok(await e.store.commit({ ...root, dependencies }, [e.issue()]));
			assert.ok(await e.store.commit(await e.ticket(1, 'test-b'), [e.issue('text', 'test-b')]));
			for (const name of ['One', 'Two']) {
				const file = vscode.Uri.file(path.join(e.dir, 'Documents', name + '.xml'));
				if (operation === 'delete') { await events['deleted'](file); }
				else { await events['changedFile'](file, operation === 'create'); }
				assert.deepStrictEqual(e.store.getIssues().map(i => i.id).sort(), complete ? ['one', 'text'] : ['text']);
				complete = false;
			}
			assert.strictEqual(slices, 2);
			assert.ok(!events.isReadingFile(project.key));
			if (operation !== 'create') {
				// A Store query can reject after the filesystem operation succeeded. It is not a read failure.
				assert.ok(await e.store.commit({ ...await ticket(2), dependencies }, [e.issue()]));
				const file = vscode.Uri.file(path.join(e.dir, 'Documents', 'Three.xml'));
				const id = identity.canonicalFileUri(file.toString());
				const observe = mock.method(e.store, 'invalidateDescriptor');
				const coverage = mock.method(e.store, 'invalidateFileCoverage');
				const refusal = mock.method(e.store, 'needsInventory', async () => { throw new Error('Store unavailable'); });
				try {
					if (operation === 'delete') { await events['deleted'](file); }
					else { await events['changedFile'](file); }
					assert.equal(refusal.mock.callCount(), 1);
					assert.equal(slices, 2, 'No refinement after refused reader discovery');
					assert.deepEqual(observe.mock.calls.map(({ arguments: [uri, change, mode] }) =>
						[uri, change.kind, change.uncertain, change.current, mode]),
						[[id, 'Document', true, undefined, operation === 'delete' ? 'remove' : 'file']]);
					assert.ok(coverage.mock.callCount() > 0);
					assert.ok(!coverage.mock.calls.some(call => call.arguments[5]?.code === 'sourceReadFailed'));
					assert.deepEqual(e.store.getIssues().map(issue => issue.id), ['text']);
					assert.ok(!events.isReadingFile(project.key));
				} finally { refusal.mock.restore(); coverage.mock.restore(); observe.mock.restore(); }
			}
		});
	}

	for (const enabled of [false, true]) {
		test('Отключённое расширение поставляет общий реквизит, автопроверка ' + enabled, async () => {
			auto = enabled;
			const { project, root, source, version: rootVersion } = await hiddenInput(true);
			const uri = vscode.Uri.file(path.join(source.root, 'CommonAttributes', 'Hidden.xml'));
			const input = { uri: root, version: rootVersion, generation: 0, inventory: true } as const;
			events.dispose();
			events = createEvents(rules, undefined, async () => ({
				version: rootVersion, complete: true, list: () => undefined, lookup: () => [],
			}));
			await settle();
			e.store.applySourceScope(project.key, new Set([source.key]));
			const dependent = async (sequence: number) => (withFacts({ ...await e.ticket(sequence), project, dependencies: [
				{ ...input, usages: [{ reason: 'content' as const, kind: 'CommonAttribute' }] },
			] }));
			scopes.length = 0;
			const gate = deferred<void>();
			fingerprintGate = gate.promise;
			const pending = await dependent(1);
			watcher.fire(uri);
			try {
				assert.ok(events.isReadingFile(project.key));
				assert.ok(!await e.store.commit(pending, []));
			} finally { gate.resolve(); }
			await settle();
			scopes.length = 0;
			assert.ok(await e.store.commit(await dependent(2), [e.issue()]));
			assert.ok(await e.store.commit(withFacts({ ...await e.ticket(2, 'test-b'), project, dependencies: [
				{ ...input, usages: [{ reason: 'kind', kind: 'Catalog' }] },
			] }), [e.issue('independent', 'test-b')]));
			version = 'saved';
			watcher.fire(uri);
			await settle();
			watcher.fire(uri);
			await settle();
			assert.deepStrictEqual(e.store.getIssues().map(issue => issue.id), ['independent']);
			assert.deepStrictEqual(scopes, enabled ? [[e.root, [{ ruleId: 'test-a', targetKey: e.target.targetKey }], e.target.sourceKey]] : []);
		});
	}

	test('Прямой тип в отключённом CFE отзывает только своего читателя при откате и записи', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(60_000);
		const runtime = metadataRuntime(e.root, jar);
		try {
			const { project, source, uri } = await hiddenInput(true);
			await metadataWriter(e.write, 'designer')('Configuration', 'Configuration', 1);
			const write = metadataWriter((file, text) => e.write('Extra/' + file, text?.replace('<MetaDataObject ',
				'<MetaDataObject xmlns:cfg="http://v8.1c.ru/8.1/data/enterprise/current-config" ')), 'designer');
			const own = '<ObjectBelonging>Own</ObjectBelonging>';
			await write('Configuration', 'Configuration', 2,
				'<Catalog>Goods</Catalog><DefinedType>Inner</DefinedType>',
				'<ObjectBelonging>Adopted</ObjectBelonging>');
			await write('Catalog', 'Goods', 3,
				'<Attribute uuid="00000000-0000-4000-8000-000000000006"><Properties><Name>Value</Name>' + own +
				'<Type><v8:TypeSet>cfg:DefinedType.Inner</v8:TypeSet></Type></Properties></Attribute>', own);
			const inner = (type: string) => write('DefinedType', 'Inner', 5, '', own + '<Type><v8:Type>' + type + '</v8:Type></Type>');
			await inner('xs:string');
			const { store } = e;
			const provider = new MetadataSourceProvider(createMockExtensionContext(e.root, e.root), key => store.inventoryRevision(key));
			const bsl = new BslSourceProvider(provider, provider.queryMetadata);
			const engine = callbackEngine();
			events.dispose();
			events = createEvents(rules, undefined, (project, source, revision, known) => provider.inventory.slice(project, source, revision, token, known));
			await settle();
			store.applySourceScope(project.key, new Set([source.key]));
			assert.ok(await store.commit(withFacts({ ...await e.ticket(1, 'test-b'), project }), [e.issue('text', 'test-b')]));
			const run = async (sequence: number, expected: string) => {
				const probe = rule('test-a', { requires: ['metadata.members'],
					async check({ metadata }) {
						const answer = await metadata.members('Catalog.Goods', { select: 'types', names: ['Value'] });
						assert.ok(answer.status === 'ready' && 'fields' in answer);
						const type = answer.fields[0].alternatives[0].member?.type;
						assert.deepStrictEqual(type?.alternatives.map(value => value.name), [expected]);
						return [];
					} });
				const { pairs: [pair] } = await engine.checkTarget(project, e.target, bsl, [probe], { 'test-a': effective },
					token, uri => store.fileGeneration(uri));
				assert.strictEqual(pair.status, 'completed', JSON.stringify(pair.error));
				const direct = pair.dependencies.find(dep => dep.uri === identity.canonicalFileUri(uri.toString()));
				assert.strictEqual(direct?.version, await persistedVersion(uri.toString()));
				const ticket = withFacts({ ...await e.ticket(sequence), project, dependencies: pair.dependencies });
				assert.ok((await store.commitTarget([{ ticket, status: 'completed', issues: [e.issue(expected)] }]))[0].applied);
			};
			await run(1, 'xs:string');
			for (const save of [false, true]) {
				scopes.length = 0;
				dirty.fire({ document: { uri, isDirty: true } } as vscode.TextDocumentChangeEvent);
				assert.deepStrictEqual(store.getIssues().map(issue => issue.id), ['text']);
				if (save) { await inner('xs:decimal'); }
				version = await persistedVersion(uri.toString());
				await events['changedFile'](uri);
				assert.deepStrictEqual(scopes, [[e.root, [{ ruleId: 'test-a', targetKey: e.target.targetKey }], e.target.sourceKey]]);
				await run(save ? 3 : 2, save ? 'xs:decimal' : 'xs:string');
			}
			assert.deepStrictEqual(store.getIssues().map(issue => issue.id).sort(), ['text', 'xs:decimal']);
		} finally {
			runtime.mock.restore();
			await stopMdSparrowResidents();
		}
	});

	test('Внешняя запись корня подтверждает один список у нескольких модулей через S1', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(60_000);
		const { project, store } = e;
		const runtime = metadataRuntime(e.root, jar);
		try {
			const write = metadataWriter(e.write, 'designer');
			const documents = '<Document>Sale</Document>';
			const entry = await write('Configuration', 'Configuration', 1, documents);
			await write('Document', 'Sale', 2);
			const root = vscode.Uri.file(entry);
			const metadata = new MetadataSourceProvider(createMockExtensionContext(e.root, e.root), key => store.inventoryRevision(key));
			const bsl = new BslSourceProvider(metadata);
			const file = await e.write('CommonModules/Second/Ext/Module.bsl');
			const { targets } = await bsl.enumerate(project, { files: [e.target.uri, projects.fileUri(file)] }, token);
			assert.strictEqual(targets.length, 2);
			const engine = callbackEngine();
			const definitions = ['test-a', 'test-b'].map(id => rule(id, { requires: ['metadata.list'], async check({ metadata }) {
				const result = await metadata.list('Document');
				assert.ok(result.status === 'ready' && result.complete);
				assert.deepStrictEqual(result.objects.map(item => item.name), ['Sale']);
				return [];
			} }));
			let slices = 0, reads = 0;
			const read = metadata['readInventory'].bind(metadata);
			metadata['readInventory'] = (...args) => { reads++; return read(...args); };
			events.dispose();
			auto = false;
			const knownRoots: (string | undefined)[] = [];
			events = createEvents(rules, undefined, (project, source, revision, known) => {
				slices++;
				knownRoots.push(known);
				return metadata.inventory.slice(project, source, revision, token, known);
			});
			await settle();
			scopes.length = 0;
			const run = async (target: typeof e.target, sequence: number) => {
				const result = await engine.checkTarget(project, target, bsl, definitions, { 'test-a': effective, 'test-b': effective },
					token, uri => store.fileGeneration(uri));
				const entries = await Promise.all(result.pairs.map(async pair => {
					assert.strictEqual(pair.status, 'completed', JSON.stringify(pair.error));
					assert.ok(pair.projections?.length);
					const ticket = issuedTicket(store, { ...await e.ticket(sequence, pair.ruleId), target, sourceVersion: pair.sourceVersion,
						dependencies: pair.dependencies, projections: pair.projections });
					const issue = e.issue(target.targetKey + pair.ruleId, pair.ruleId);
					return { ticket, status: pair.status, issues: [{ ...issue, targetKey: target.targetKey,
						location: { ...issue.location, uri: target.uri } }] };
				}));
				assert.ok((await store.commitTarget(entries)).every(result => result.applied));
				return entries[0].ticket.projections![0];
			};
			const first = await run(targets[0], 1);
			assert.strictEqual(await run(targets[1], 1), first);
			const before = store.getIssues();
			assert.strictEqual(before.length, 4);
			let publications = 0;
			store.onDidChangeProblems(() => publications++);
			assert.deepStrictEqual([reads, slices], [1, 0]);
			await write('Catalog', 'Cars', 3);
			await write('Configuration', 'Configuration', 1, documents + '<Catalog>Cars</Catalog>');
			version = await persistedVersion(root.toString());
			await events['changedFile'](root);
			assert.deepStrictEqual([reads, slices], [2, 1]);
			assert.deepStrictEqual(knownRoots, [version]);
			assert.strictEqual(store.knownSourceVersion(root.toString()), version);
			assert.deepStrictEqual(await store.changedVersionUris(project.key, () => true), []);
			watcher.fire(root);
			await settle();
			assert.deepStrictEqual(store.getIssues(), before);
			assert.deepStrictEqual([publications, scopes, reads, slices], [0, [], 2, 1]);
			const fresh = await run(targets[0], 2);
			assert.deepStrictEqual(fresh.objects, first.objects);
			assert.deepStrictEqual(store.getIssues(), before);
			assert.deepStrictEqual([publications, reads, slices], [0, 2, 1]);
			const extra = vscode.Uri.file(await write('Document', 'Other', 4));
			version = await persistedVersion(extra.toString());
			const gate = deferred<void>();
			fingerprintGate = gate.promise;
			const pending = events['changedFile'](extra, true);
			const [source] = projects.sourceRoots(project);
			const generation = store.inventoryRevision(project.key);
			const get = mock.method(metadata.inventory, 'get');
			try {
				await metadata.inventory.get(project, source, await persistedVersion(root.toString()), generation, token);
				get.mock.resetCalls();
				const beforeEvent = reads;
				gate.resolve();
				await pending;
				assert.deepStrictEqual([get.mock.callCount(), reads - beforeEvent, slices], [1, 0, 2]);
				assert.equal(knownRoots[1], undefined);
				assert.equal(get.mock.calls[0].arguments[2], undefined);
				assert.deepStrictEqual(store.getIssues(), before);
			} finally { gate.resolve(); get.mock.restore(); }
			store.removeRule('test-a', true);
			store.removeRule('test-b', true);
			const count = reads;
			version = 'another';
			await events['changedFile'](root);
			assert.deepStrictEqual([reads, slices], [count, 2]);
		} finally {
			runtime.mock.restore();
			await stopMdSparrowResidents();
		}
	});

	test('Внешняя обработка получает данные отключённого CF, независимый проект EDT не наблюдается', async () => {
		const processor = { dir: path.join(e.root, 'External'), format: 'designer' as const,
			kind: 'processor' as const, name: 'Reader', file: 'Reader' };
		const editor = { dir: path.join(e.root, 'Other'), format: 'edt' as const, name: 'Other', isExtension: false };
		const project = { ...e.project, layout: { ...e.project.layout, processors: [processor], others: [editor] } };
		projectsNow = [project];
		layoutChanged.fire();
		await settle();
		const roots = projects.sourceRoots(project);
		const enabled = roots.find(source => source.kind === 'processor')!;
		e.store.applySourceScope(project.key, new Set(roots.filter(source => source !== enabled).map(source => source.key)));
		const before = e.store.inventoryRevision(project.key);
		const edt = roots.find(source => source.format === 'edt')!;
		await events['changedFile'](vscode.Uri.file(path.join(edt.root, 'Catalogs', 'Goods', 'Goods.mdo')));
		assert.deepStrictEqual([fingerprints, e.store.inventoryRevision(project.key)], [0, before]);
		await events['changedFile'](vscode.Uri.file(path.join(e.dir, 'Catalogs', 'Goods.xml')));
		assert.deepStrictEqual([fingerprints, e.store.inventoryRevision(project.key)], [1, before + 1]);
	});

	test('Полностью отключённые цели без читателей не требуют отпечатка или ревизии', async () => {
		e.store.applySourceScope(e.project.key, new Set([e.target.sourceKey]));
		const before = e.store.inventoryRevision(e.project.key);
		const uri = vscode.Uri.file(path.join(e.dir, 'Catalogs', 'Cars.xml'));
		created.fire(uri);
		watcher.fire(uri);
		deleted.fire(uri);
		await settle();
		assert.deepStrictEqual([fingerprints, e.store.inventoryRevision(e.project.key), scopes], [0, before, []]);
	});

	test('#53 EDT: изменение только Base-Project и имени базы обновляет поколение раскладки', async () => {
		const edt = (name: string, isExtension = false) => ({ dir: path.join(e.dir, name), format: 'edt' as const, name, isExtension });
		e.project.layout.others.push(edt('A'), edt('B'), edt('Other'));
		e.project.layout.extensions.push(edt('Ext', true), edt('Dependent', true));
		await e.write('Dependent/DT-INF/PROJECT.PMF', 'Base-Project: A');
		const manifest = 'Ext/DT-INF/PROJECT.PMF';
		const uri = vscode.Uri.file(await e.write(manifest, 'Base-Project: A'));
		layoutChanged.fire();
		await settle();
		const { paths } = sourceInputs(e.project);
		const roots = new Map(paths.roots.map(source => [path.basename(path.dirname(source.root)), source]));
		const reads = mock.method(syncFs, 'readFileSync');
		try {
			const compose = () => compositionSources(e.project, roots.get('Ext')!, paths);
			for (const [compute, expected] of [[compose, 1], [compose, 0], [() => edtBindings.edtBindings(e.project, paths), 1]] as const) {
				reads.mock.resetCalls();
				compute();
				const files = reads.mock.calls.map(call => String(call.arguments[0]));
				for (const name of ['A', 'B', 'Other', 'Ext', 'Dependent']) {
					const file = path.join(e.dir, name, name === 'Ext' || name === 'Dependent' ? 'DT-INF/PROJECT.PMF' : '.project');
					assert.equal(files.filter(item => item === file).length, expected);
				}
			}
		} finally { reads.mock.restore(); }
		const commit = async (name: string) => {
			const root = roots.get(name)!;
			const file = await e.write(name + '/src/Module.bsl');
			const target = { ...e.target, uri: projects.fileUri(file), sourceKey: root.key, sourceRoot: root.root,
				targetKey: identity.targetKeyOf(root, 'bsl', file) };
			const dependency = name === 'Dependent' ? 'A' : name;
			const entry = projects.fileUri(dependency === name ? await e.write(name + '/src/Configuration/Configuration.mdo') : path.join(e.dir, dependency, 'src/Configuration/Configuration.mdo'));
			const ticket = issuedTicket(e.store, { ...await e.ticket(), target, sourceVersion: await persistedVersion(target.uri),
				dependencies: [{ uri: entry, generation: e.store.fileGeneration(entry), version: await persistedVersion(entry), inventory: true }] });
			assert.ok(await e.store.commit(ticket, [{ ...e.issue(name), location: { ...e.issue().location, uri: target.uri },
				targetKey: target.targetKey, sourceKey: target.sourceKey }]));
			return ticket;
		};
		const pending = await commit('Ext');
		for (const name of ['A', 'B', 'Other', 'Dependent']) { await commit(name); }
		scopes.length = 0;
		const signature = events.knownProject(e.project.key)!.signature;
		let generation = e.store.projectGeneration(e.project.key);
		const changed = async (event: typeof watcher, file: vscode.Uri, expected = true) => {
			event.fire(file);
			await settle();
			assert.equal(e.store.projectGeneration(e.project.key), generation + Number(expected));
			generation += Number(expected);
		};
		await e.write(manifest, 'Base-Project: B');
		await changed(watcher, uri);
		assert.notEqual(events.knownProject(e.project.key)!.signature, signature);
		assert.deepEqual(e.store.getIssues().map(issue => issue.id), ['Other']);
		assert.equal(await e.store.commit(pending, []), false);
		assert.deepEqual(new Set(scopes[0][1] as string[]), new Set(['A', 'B', 'Ext', 'Dependent'].map(name => roots.get(name)!.key)));
		await changed(watcher, uri, false);
		assert.equal(scopes.length, 1);
		auto = false;
		events.applyRuleSettings(e.root, settings.safeRead(e.root));
		scopes.length = 0;
		await e.write(manifest, 'Base-Project: Missing');
		await changed(watcher, uri);
		assert.deepEqual(e.store.getIssues(), []);
		assert.deepEqual(scopes, []);
		const project = vscode.Uri.file(await e.write('A/.project', '<projectDescription><name>Missing</name></projectDescription>'));
		await changed(created, project);
		await fs.unlink(project.fsPath);
		await changed(deleted, project);
		await fs.unlink(uri.fsPath);
		await changed(deleted, uri, false);
		await e.write(manifest, 'Base-Project: A');
		await changed(created, uri);
		assert.equal(events.knownProject(e.project.key)!.signature, signature);
		assert.deepEqual(scopes, []);
	});

	test('включение источника ждёт свежего статуса, смена раскладки восстанавливает проход при том же наборе путей', async () => {
		events.dispose();
		auto = false;
		const read = settings.safeRead.bind(settings), source = e.target.sourceKey;
		let disabled = [source];
		settings.safeRead = root => ({ ...read(root), checkMode: 'changes', disabledSources: disabled });
		const gate = deferred<void>(), updates = new vscode.EventEmitter<GitStatusResult>();
		const repository = { key: e.project.key, root: e.root }, file = vscode.Uri.parse(e.target.uri).fsPath;
		const snapshot = { repository, head: '1', branch: 'main', paths: new Map([[identity.keyOfPath(file), { path: file, exists: true }]]) };
		const git: CheckModeGit = {
			discover: async () => ({ repositories: [repository], failures: [] }),
			status: async () => { await gate.promise; const result = { state: 'available' as const, snapshot }; updates.fire(result); return result; },
			watch: (_repository, listener) => updates.event(listener), pending: () => false,
			invalidate() {}, dispose: () => updates.dispose(),
		};
		const modes = new CheckModeProjects(git, settings, e.store, queue, () => {});
		try {
			events = createEvents(rules, modes);
			await settle();
			disabled = [];
			configuration.fire({ affectsConfiguration: name =>
				['1c-platform-tools.codeStyle', '1c-platform-tools.codeStyle.projectDisabledSources'].includes(name) });
			assert.deepEqual(scopes, []);
			gate.resolve();
			await modes.waitForBackground({ projectRoot: e.root, mode: 'full' });
			assert.deepEqual(scopes, [[e.root, [source]]]);
			auto = true;
			scopes.length = 0;
			e.project.layout.others.push({ dir: path.join(e.dir, 'Base'), format: 'edt', name: 'Base', isExtension: false });
			e.project.layout.extensions.push({ dir: path.join(e.dir, 'Ext'), format: 'edt', name: 'Ext', isExtension: true });
			projectsNow = [{ ...e.project, excludedRoots: [path.join(e.root, 'new-child')] }];
			layoutChanged.fire();
			await settle();
			await modes.waitForBackground({ projectRoot: projectsNow[0].root, mode: 'full' });
			assert.deepEqual(scopes, [[e.root]]);
			scopes.length = 0;
			const manifest = await e.write('Ext/DT-INF/PROJECT.PMF', 'Base-Project: Base');
			created.fire(vscode.Uri.file(manifest));
			await modes.waitForBackground({ projectRoot: e.root, mode: 'full' });
			assert.deepEqual(scopes, [[e.root]]);
			const revision = e.store.inventoryRevision(e.project.key);
			const xml = vscode.Uri.file(path.join(e.target.sourceRoot, 'restored.xml'));
			await events['changedFile'](xml);
			assert.equal(e.store.inventoryRevision(e.project.key), revision);
			const role = vscode.Uri.file(path.join(e.target.sourceRoot, 'Roles/New.xml'));
			await events['changedFile'](role, true);
			assert.equal(e.store.inventoryRevision(e.project.key), revision + 1);
		} finally { gate.resolve(); modes.dispose(); }
	});
	test('ID-020-08-0027: обычный файл и сохранение в отключённом источнике обновляют Git без запуска линтера', async () => {
		events.dispose();
		auto = false;
		const read = settings.safeRead.bind(settings), sourceKey = e.target.sourceKey;
		settings.safeRead = root => ({ ...read(root), checkMode: 'changes', disabledSources: [sourceKey] });
		const repository = { key: e.project.key, root: e.root }, invalidated: string[] = [];
		const git: CheckModeGit = {
			discover: async () => ({ repositories: [repository], failures: [] }),
			status: async () => ({ state: 'available', snapshot: { repository, head: '1', branch: 'main', paths: new Map() } }),
			watch: () => new vscode.Disposable(() => undefined), pending: () => false,
			invalidate: repo => invalidated.push(repo.key), dispose() {},
		};
		const modes = new CheckModeProjects(git, settings, e.store, queue, () => {});
		try {
			events = createEvents(rules, modes);
			await settle();
			await modes.waitForBackground({ projectRoot: e.root, mode: 'full' });
			const readme = vscode.Uri.file(await e.write('README.txt'));
			await events['changedFile'](readme);
			await events['changedFile'](vscode.Uri.parse(e.target.uri));
			assert.deepStrictEqual(invalidated, [repository.key, repository.key]);
			assert.deepStrictEqual(scopes, []);
			assert.strictEqual(fingerprints, 0);
		} finally { modes.dispose(); }
	});
	test('Сохранение, создание и удаление в отключённом источнике не читают файл, включение планируется один раз', async () => {
		auto = false;
		const sourceKey = e.target.sourceKey, key = e.project.key, uri = vscode.Uri.parse(e.target.uri);
		const read = settings.safeRead.bind(settings);
		let disabled: readonly string[] = [sourceKey];
		settings.safeRead = root => ({ ...read(root), disabledSources: disabled });
		const changeSelection = () => configuration.fire({ affectsConfiguration: name =>
			['1c-platform-tools.codeStyle', '1c-platform-tools.codeStyle.projectDisabledSources'].includes(name) });
		assert.ok(await e.store.commit(await e.ticket(), [e.issue()]));
		changeSelection();
		const revision = e.store.inventoryRevision(key);
		saved.fire({ uri } as vscode.TextDocument);
		created.fire(uri); deleted.fire(uri); metadata.fire([e.dir + '/Configuration.xml']);
		created.fire(vscode.Uri.file(e.dir + '/NewDirectory'));
		await settle();
		assert.strictEqual(e.store.getPairStates({ status: 'all' }).length, 0);
		assert.strictEqual(e.store.inventoryRevision(key), revision);
		assert.strictEqual(fingerprints, 0);
		assert.deepStrictEqual(scopes, []);
		disabled = [];
		changeSelection(); changeSelection();
		assert.deepStrictEqual(scopes, [[e.root, [sourceKey]]]);
		assert.deepStrictEqual(settingsEvents, [key, key]);
	});
	test('зависимые пары повторно проверяют scanOnSave после ожидания Git', async () => {
		assert.ok(await e.store.commit(await e.ticket(), [e.issue()]));
		let release: (() => void) | undefined;
		events['projects'].afterStatus = (_key, _id, schedule) => { release = schedule; };
		events['rescheduleAffected'](e.store.invalidateUri(e.target.uri));
		assert.ok(release);
		auto = false;
		configuration.fire({ affectsConfiguration: name =>
			['1c-platform-tools.codeStyle', '1c-platform-tools.codeStyle.scanOnSave'].includes(name) });
		release();
		assert.deepEqual(scopes, []);
	});
	const withExtension = async () => {
		const file = await e.write('Extra/Module.bsl', 'old');
		const project = { ...e.project, layout: { ...e.project.layout, extensions: [{
			dir: path.dirname(file), name: 'Extra', format: 'designer' as const, isExtension: true,
		}] } };
		projectsNow = [project];
		layoutChanged.fire();
		await settle();
		scopes.length = 0;
		return { project, file, sourceKey: projects.sourceForFile(project, file)!.key };
	};
	for (const fails of [false, true]) {
		test('Смена поколения во время fingerprint сохраняет инвалидацию активной зависимости: ' + (fails ? 'ошибка' : 'успех'), async () => {
			const { project, file, sourceKey } = await withExtension();
			const uri = projects.fileUri(file);
			const ticket = withFacts({ ...await e.ticket(), project, dependencies: [{ uri, version: await persistedVersion(uri), generation: 0 }] });
			assert.ok(await e.store.commit(ticket, [e.issue()]));
			await fs.writeFile(file, 'new contents');
			const gate = deferred<void>();
			fingerprintGate = gate.promise;
			const pending = events['changedFile'](vscode.Uri.file(file));
			assert.strictEqual(fingerprints, 1);
			const state = settings.safeRead(e.root);
			events.applySourceSettings(project.key, { ...state, disabledSources: [sourceKey] }, project);
			events.applySourceSettings(project.key, { ...state, disabledSources: [] }, project);
			const source = projects.sourceForFile(project, file)!;
			const direct = issuedTicket(e.store, { ...ticket, sourceScopeGeneration: undefined, dependencies: [], target: { ...e.target, sourceKey, uri,
				sourceRoot: source.root, targetKey: identity.targetKeyOf(source, 'bsl', file) }, sourceVersion: await persistedVersion(uri) });
			scopes.length = 0;
			unreadable = fails;
			gate.resolve();
			await pending;
			assert.deepStrictEqual(e.store.getIssues(), []);
			assert.deepStrictEqual(scopes, fails ? [] : [[e.root, [{ ruleId: 'test-a', targetKey: e.target.targetKey }], e.target.sourceKey]]);
			assert.strictEqual(e.store.fail(ticket, 'error'), false);
			assert.ok(await e.store.commit(direct, []));
		});
	}
	test('Одновременное снятие scanOnSave и включение источника сохраняет адресный запуск', async () => {
		const { project, sourceKey } = await withExtension();
		events.applySourceSettings(project.key, { ...settings.safeRead(e.root), disabledSources: [sourceKey] }, project);
		auto = false;
		configuration.fire({ affectsConfiguration: () => true });
		assert.deepStrictEqual(pendingSources, [[sourceKey]]);
		assert.deepStrictEqual(scopes, [[e.root, [sourceKey]]]);
	});
	test('Ошибочный выбор очищает проект, после исправления проверяются только разрешённые источники', async () => {
		auto = false;
		assert.ok(await e.store.commit(await e.ticket(), [e.issue()]));
		const valid = settings.safeRead(e.root);
		settings.safeRead = () => ({ sourceError: 'invalid', error: 'invalid' });
		const signal = () => configuration.fire({ affectsConfiguration: name =>
			['1c-platform-tools.codeStyle', '1c-platform-tools.codeStyle.projectDisabledSources'].includes(name) });
		signal();
		assert.deepStrictEqual(e.store.getIssues({ status: 'all' }), []);
		assert.ok(!e.store.sourceScope.snapshot(e.project.key).enabled(e.target.sourceKey));
		settings.safeRead = () => valid;
		signal();
		assert.deepStrictEqual(scopes, [[e.root, [e.target.sourceKey]]]);
	});
	test('Исправление ошибочной области после запуска восстанавливает наблюдение за файлами', async () => {
		events.dispose();
		e.store.removeProject(e.project.key);
		const read = settings.safeRead;
		settings.safeRead = () => ({ error: 'invalid', sourceError: 'invalid' });
		events = createEvents(rules);
		await settle();
		assert.strictEqual(events['projects'].known.get(e.project.key)?.watchers, undefined);
		settings.safeRead = read;
		configuration.fire({ affectsConfiguration: name =>
			['1c-platform-tools.codeStyle', '1c-platform-tools.codeStyle.projectDisabledSources'].includes(name) });
		assert.ok(events['projects'].known.get(e.project.key)?.watchers);
		saved.fire({ uri: vscode.Uri.parse(e.target.uri) } as vscode.TextDocument);
		await settle();
		assert.deepStrictEqual(scopes, [[e.root, [e.target.sourceKey]],
			[e.root, identity.canonicalFileUri(e.target.uri), undefined, ['bsl'], [e.target.sourceKey]]]);
	});
	test('#80: onSave schedules only unclaimed rules and resumes normal scheduling after close', async () => {
		const uri = vscode.Uri.parse(e.target.uri), file = identity.canonicalFileUri(e.target.uri);
		const updates: string[] = [];
		queue.updateBsl = update => {
			updates.push(update.version);
			return new Set(updates.length === 1 ? ['test-a'] : []);
		};
		for (version of ['v11', 'v12']) {
			saved.fire({ uri } as vscode.TextDocument);
			await settle();
		}
		assert.deepStrictEqual(updates, ['v11', 'v12']);
		assert.deepStrictEqual(scopes, [
			[e.root, file, ['test-b'], ['bsl'], [e.target.sourceKey]],
			[e.root, file, undefined, ['bsl'], [e.target.sourceKey]],
		]);
		assert.deepStrictEqual(bslFiles.map(([, , ids, , observed]) => [ids, observed.version, observed.written]),
			[[['test-b'], 'v11', true], [undefined, 'v12', true]]);
	});
	for (const action of ['save', 'revert', 'close'] as const) {
		test('#85: происхождение очистки dirty — ' + action, async () => {
			const uri = vscode.Uri.parse(e.target.uri);
			const changed = { uri, isDirty: true } as vscode.TextDocument;
			const clean = { ...changed, isDirty: false } as vscode.TextDocument;
			dirty.fire({ document: changed } as vscode.TextDocumentChangeEvent);
			const gate = deferred<void>();
			fingerprintGate = gate.promise;
			if (action === 'save') { saved.fire(clean); watcher.fire(uri); }
			else if (action === 'revert') { dirty.fire({ document: clean } as vscode.TextDocumentChangeEvent); }
			else { closed.fire(changed); }
			gate.resolve();
			await settle();
			assert.equal(bslFiles.length, 1);
			const observation = bslFiles[0][4];
			assert.equal(observation.written, action === 'save');
			assert.equal(observation.version, version);
			assert.ok(observation.sequence > 0);
			if (action !== 'save') {
				if (action === 'revert') { saved.fire(clean); }
				else { watcher.fire(uri); }
				await settle();
				assert.equal(bslFiles.length, 1);
				assert.deepStrictEqual(confirmed, [[e.root, identity.canonicalFileUri(e.target.uri), e.target.sourceKey,
					observation.generation, version]]);
			}
			if (action === 'close') {
				const id = identity.canonicalFileUri(e.target.uri);
				assert.ok(!events['dirty'].has(id) && !e.store.isDirtyFile(id));
				dirty.fire({ document: { ...changed } } as vscode.TextDocumentChangeEvent);
				assert.ok(events['dirty'].has(id) && e.store.isDirtyFile(id));
			}
		});
	}
	test('Первичная проверка выполняется один раз и учитывает настройку фоновых проверок', async () => {
		layoutChanged.fire();
		await settle();
		assert.deepStrictEqual(scopes, []);
		events.dispose();
		auto = false;
		events = createEvents(rules);
		await settle();
		assert.deepStrictEqual(scopes, []);
		auto = true;
		configuration.fire({ affectsConfiguration: () => true });
		assert.deepStrictEqual(scopes, [[e.root, undefined, ['test-a', 'test-b']]]);
	});
	test('#97: сохранение только Module.bsl запускает BSL и ровно одну родственную форму', async () => {
		rules.register(rule('new-form-rule', { sourceKinds: ['form'], area: 'forms' }));
		events.applyRuleSettings(e.root, settings.safeRead(e.root));
		await settle();
		scopes.length = 0;
		const content = await e.write('Documents/Test/Forms/Main/Ext/Form.xml');
		const module = await e.write('Documents/Test/Forms/Main/Ext/Form/Module.bsl');
		// A real saved-document event, including the asynchronous sibling-file admission.
		const form = identity.canonicalFileUri(projects.fileUri(content));
		const scheduled = new Promise<void>(resolve => {
			const old = queue.schedule.bind(queue);
			queue.schedule = (...args) => { old(...args); if (args[1] === form) { resolve(); } };
		});
		const document = { uri: vscode.Uri.file(module), isDirty: false } as vscode.TextDocument;
		saved.fire(document);
		await scheduled;
		await settle();
		assert.equal(scopes.filter(args => args[1] === form).length, 1);
		assert.equal(bslFiles.filter(args => args[1] === identity.canonicalFileUri(projects.fileUri(module))).length, 1);
		assert.equal(scopes.some(args => args[1] === form && (args[3] as string[]).includes('metadata')), false);
	});
	test('0057: dirty немедленно скрывает замечания, save и watcher одной версии объединяются', async () => {
		const other = await environment();
		const document = { uri: vscode.Uri.parse(e.target.uri), isDirty: true } as vscode.TextDocument;
		const id = identity.canonicalFileUri(e.target.uri);
		const edit = () => dirty.fire({ document } as vscode.TextDocumentChangeEvent);
		try {
			e.store.setRuleRevisions(other.project.key, { 'test-a': 'r1' });
			assert.ok(await e.store.commit(await other.ticket(), [other.issue('neighbor')]));
			assert.ok(await e.store.commit(await e.ticket(), [e.issue()]));
			const neighbor = e.store.getIssues({ projectKey: other.project.key });
			assert.strictEqual(neighbor.length, 1);
			assert.strictEqual(e.store.getIssues().length, 2);
			const before = e.store.fileGeneration(id);
			edit();
			assert.deepStrictEqual(e.store.getIssues(), neighbor);
			const generation = e.store.fileGeneration(id), revision = e.store.inventoryRevision(e.project.key);
			assert.ok(generation > before);
			for (let repeat = 0; repeat < 3; repeat++) {
				assert.ok(events['dirty'].has(id));
				assert.strictEqual(events['dirty'].get(id), undefined);
				assert.ok(e.store.isDirtyFile(id));
				assert.ok(!events['reads'].has(id));
				edit();
				assert.strictEqual(e.store.fileGeneration(id), generation);
				assert.strictEqual(e.store.inventoryRevision(e.project.key), revision);
				assert.deepStrictEqual(e.store.getIssues(), neighbor);
			}
		} finally { await other.cleanup(); }
		saved.fire({ ...document, isDirty: false } as vscode.TextDocument);
		await settle();
		assert.ok(!events['dirty'].has(id) && !e.store.isDirtyFile(id));
		const count = scopes.length;
		assert.ok(count > 0);
		watcher.fire(document.uri);
		await settle();
		assert.strictEqual(scopes.length, count);
		auto = false;
		configuration.fire({ affectsConfiguration: () => true });
		edit();
		assert.ok(events['dirty'].has(id) && e.store.isDirtyFile(id));
		saved.fire({ ...document, isDirty: false } as vscode.TextDocument);
		await settle();
		assert.strictEqual(scopes.length, count);
		assert.deepStrictEqual(e.store.getIssues({ projectKey: e.project.key }), []);
	});
	test('011-04-0008: первая доставка watcher после частичной проверки планирует соседние пары', async () => {
		const base = await e.ticket(), moduleUri = vscode.Uri.parse(e.target.uri);
		await e.store.commitTarget(['test-a', 'test-b'].map(ruleId => ({
			ticket: { ...base, ruleId }, status: 'completed', issues: [],
		})));
		const dependentFile = await e.write('Dependent.bsl'), dependentUri = projects.fileUri(dependentFile);
		const dependentTarget = { ...e.target, uri: dependentUri,
			targetKey: identity.targetKeyOf({ key: e.target.sourceKey }, 'bsl', dependentFile) };
		await e.store.commitTarget([{ ticket: withFacts({ ...base, target: dependentTarget, sourceVersion: await persistedVersion(dependentUri),
			dependencies: [{ uri: e.target.uri, version: base.sourceVersion, generation: 0 }] }), status: 'completed', issues: [] }]);
		await fs.writeFile(moduleUri.fsPath, 'Внешнее сохранение');
		const fresh = await e.ticket(2);
		version = fresh.sourceVersion;
		await e.store.commitTarget([{ ticket: fresh, status: 'completed', issues: [] }]);
		assert.strictEqual(e.store.getPairStates({ status: 'stale' }).length, 2);
		watcher.fire(moduleUri);
		await settle();
		assert.deepStrictEqual(scopes, [
			[e.root, identity.canonicalFileUri(e.target.uri), undefined, ['bsl'], [e.target.sourceKey]],
			[e.root, [{ ruleId: 'test-a', targetKey: dependentTarget.targetKey }], e.target.sourceKey],
		]);
		watcher.fire(moduleUri);
		await settle();
		assert.strictEqual(scopes.length, 2);
	});
	test('0057: создание и переименование одной версии дают одну проверку, новая версия проверяется заново', async () => {
		const file = vscode.Uri.file(e.dir + '/New.bsl');
		const initial = e.store.inventoryRevision(e.project.key);
		created.fire(file);
		assert.strictEqual(e.store.inventoryRevision(e.project.key), initial + 1);
		renamed.fire({ files: [{ oldUri: vscode.Uri.parse(e.target.uri), newUri: file }] });
		assert.strictEqual(e.store.inventoryRevision(e.project.key), initial + 2);
		await settle();
		assert.strictEqual(scopes.length, 1);
		assert.deepStrictEqual(bslFiles, []);
		deleted.fire(vscode.Uri.parse(e.target.uri));
		created.fire(file);
		watcher.fire(file);
		await settle();
		assert.strictEqual(scopes.length, 1);
		assert.strictEqual(e.store.inventoryRevision(e.project.key), initial + 2);
		version = 'next-version';
		watcher.fire(file);
		await settle();
		assert.strictEqual(scopes.length, 2);
		for (const outside of [e.root + '/outside.bsl', e.dir + '/build/compiled.bsl']) {
			created.fire(vscode.Uri.file(outside));
			deleted.fire(vscode.Uri.file(outside));
		}
		await settle();
		assert.strictEqual(e.store.inventoryRevision(e.project.key), initial + 2);
		assert.strictEqual(scopes.length, 2);
	});
	for (const action of ['save', 'revert', 'close']) {
		test('#73: два читателя уже изменённых JSON ждут очистки последнего файла — ' + action, async () => {
			const { store, project, target } = e;
			const ids = ['test-a', 'test-b'];
			const documents = await Promise.all(['first.json', 'second.json'].map(async name =>
				({ uri: vscode.Uri.file(await e.write(name, '{}')), isDirty: true } as vscode.TextDocument)));
			const uris = documents.map(doc => identity.canonicalFileUri(doc.uri.toString()));
			textDocuments.push(...documents);
			for (const document of documents) { dirty.fire({ document } as vscode.TextDocumentChangeEvent); }
			assert.ok(uris.every(uri => !store.tracksUri(uri)));
			const readers = ids.map(id => rule(id, { check: async ctx => {
				await Promise.all(uris.map(uri => ctx.readRelated(uri)));
				return [];
			} }));
			const base = await e.ticket();
			const inputs = new TargetInputs(project, target, uri => store.fileGeneration(uri), uri => store.retainInput(project.key, uri));
			const docs = mock.getter(vscode.workspace, 'textDocuments', () => textDocuments);
			try {
				const { pairs } = await callbackEngine().checkTarget(project, target, new BslSourceProvider(), readers,
					{ 'test-a': effective, 'test-b': effective }, token, inputs);
				assert.deepStrictEqual(pairs.map(p => p.error?.code), ['dirtySource', 'dirtySource']);
				const inputProof = inputs.proof(base);
				const results = await store.commitTarget(pairs.map(pair => ({ ...pair,
					ticket: { ...base, inputProof, ruleId: pair.ruleId, dependencies: pair.dependencies, sourceVersion: pair.sourceVersion },
				})));
				assert.deepStrictEqual(results.map(row => row.applied), [false, false]);
			} finally { inputs.dispose(); docs.mock.restore(); }
			assert.ok(uris.every(uri => store.tracksUri(uri)));
			assert.deepStrictEqual(scopes, []);
			for (const [index, document] of documents.entries()) {
				textDocuments.shift();
				const clean = { ...document, isDirty: false };
				if (action === 'save') { saved.fire(clean); }
				else if (action === 'close') { closed.fire(clean); }
				else { dirty.fire({ document: clean } as vscode.TextDocumentChangeEvent); }
				await settle();
				assert.ok(!store.tracksUri(uris[index]));
				if (!index) { assert.deepStrictEqual(scopes, []); }
			}
			assert.deepStrictEqual(scopes, [[e.root, ids.map(ruleId => ({ ruleId, targetKey: target.targetKey })), target.sourceKey]]);
		});
	}

	for (const moment of ['before', 'during', 'after', 'target', 'disabled']) {
		test('#73: первая зависимость JSON у двух из пяти правил — ' + moment, async () => {
			const { store, project, target } = e;
			const ids = ['test-a', 'test-b', 'third', 'fourth', 'fifth'];
			for (const id of ids.slice(2)) { rules.register(rule(id)); }
			store.setRuleRevisions(project.key, Object.fromEntries(ids.map(id => [id, 'r1'])));
			auto = moment !== 'disabled';
			configuration.fire({ affectsConfiguration: () => true });
			scopes.length = 0;
			const file = vscode.Uri.file(await e.write('options.json', '{}'));
			const uri = identity.canonicalFileUri(file.toString());
			await events['changedFile'](vscode.Uri.file(await e.write('unused.cmd')));
			assert.deepStrictEqual(scopes, []);
			for (let n = 0; n < 7; n++) { store.invalidateUri(uri); }
			const base = await e.ticket();
			const inputs = new TargetInputs(project, base.target, key => store.fileGeneration(key), key => store.retainInput(project.key, key));
			try {
				inputs.initialFacts();
				if (moment === 'before') { store.invalidateUri(uri); }
				const request = inputs.file(inputs.resolve(uri));
				assert.ok(store.tracksUri(uri));
				assert.equal(request.generation, moment === 'before' ? 8 : 7);
				if (moment === 'during' || moment === 'disabled') { await events['changedFile'](file); }
				const dependency = { uri, version: await request.version, generation: request.generation };
				const inputProof = inputs.proof(base);
				const entries = ids.map((ruleId, index) => ({
					ticket: { ...base, inputProof, ruleId, dependencies: index < 2 ? [dependency] : [] },
					status: 'completed' as const, issues: [e.issue(ruleId, ruleId)],
				}));
				if (moment === 'target') { await events['changedFile'](vscode.Uri.parse(target.uri)); }
				const results = await store.commitTarget(entries);
				assert.deepStrictEqual(results.map(row => row.issues), ids.map((_, i) =>
					Number(moment !== 'target' && (i >= 2 || moment === 'before' || moment === 'after'))));
			} finally { inputs.dispose(); }
			assert.equal(store['freshness']['active'].size, 0);
			if (moment === 'after') { await events['changedFile'](file); }
			if (moment === 'target') { assert.equal(scopes.length, 1); }
			else {
				assert.equal(store.fileGeneration(uri), 8);
				assert.deepStrictEqual(scopes, moment === 'during' || moment === 'after' ?
					[[e.root, ids.slice(0, 2).map(ruleId => ({ ruleId, targetKey: target.targetKey })), target.sourceKey]] : []);
				assert.deepStrictEqual(store.getIssues().map(issue => issue.id).sort(), ids.slice(moment === 'before' ? 0 : 2).sort());
			}
		});
	}

	for (const [scanOnSave, delivered] of [[false, true], [true, true], [true, false]]) {
		test(`ID-041-01-0001: описание появилось до первой публикации, scanOnSave=${scanOnSave}, watcher=${delivered}`, async () => {
			auto = scanOnSave;
			configuration.fire({ affectsConfiguration: () => true });
			const uri = vscode.Uri.file(path.join(e.dir, 'CommonModules/Test.xml'));
			const dependency = { uri: uri.toString(), version: null, generation: e.store.fileGeneration(uri.toString()) };
			const ticket = withFacts({ ...await e.ticket(), dependencies: [dependency] });
			await fs.writeFile(uri.fsPath, '<CommonModule/>');
			if (delivered) { await events['changedFile'](uri, true); }
			scopes.length = 0;
			const result = await e.store.commitTarget([
				{ ticket, status: 'completed', issues: [e.issue()] },
				{ ticket: await e.ticket(1, 'test-b'), status: 'completed', issues: [e.issue('neighbor', 'test-b')] },
			]);
			assert.deepStrictEqual(result.map(pair => [pair.status, pair.applied]),
				[delivered ? ['stale', false] : ['completed', true], ['completed', true]]);
			if (!delivered) {
				await events['changedFile'](uri, true);
				assert.deepStrictEqual(scopes.shift(), [e.root, identity.canonicalFileUri(uri.toString()), undefined, ['metadata'], [e.target.sourceKey]]);
			}
			assert.deepStrictEqual(e.store.getIssues().map(issue => issue.id), ['neighbor']);
			assert.deepStrictEqual(scopes, scanOnSave
				? [[e.root, [{ ruleId: 'test-a', targetKey: e.target.targetKey }], e.target.sourceKey]] : []);
		});
	}
	test('0058: внешняя правка прочитанного JSON скрывает и назначает только зависимую пару', async () => {
		const uri = vscode.Uri.file(await e.write('settings.json', '{}'));
		const dependency = { uri: uri.toString(), version: await persistedVersion(uri.toString()), generation: 0 };
		assert.ok(await e.store.commit(withFacts({ ...await e.ticket(), dependencies: [dependency] }), [e.issue()]));
		assert.ok(await e.store.commit(await e.ticket(2, 'test-b'), [e.issue('neighbor', 'test-b')]));
		watcher.fire(uri);
		await settle();
		assert.deepStrictEqual(e.store.getIssues().map(issue => issue.ruleId), ['test-b']);
		assert.deepStrictEqual(scopes, [[e.root, [{ ruleId: 'test-a', targetKey: e.target.targetKey }], e.target.sourceKey]]);
	});
	test('0058: новая раскладка и неполный список проектов сохраняют независимые замечания', async () => {
		assert.ok(await e.store.commit(await e.ticket(), [e.issue()]));
		projectsNow = [{ ...e.project, layout: { ...e.project.layout, extensions: [{
			dir: e.root + '/extension', name: 'Extension', format: 'designer', isExtension: true,
		}] } }];
		layoutChanged.fire();
		await settle();
		assert.deepStrictEqual(e.store.getIssues().map(issue => issue.id), ['one']);
		complete = false;
		projectsNow = [];
		layoutChanged.fire();
		await settle();
		assert.deepStrictEqual(e.store.getIssues().map(issue => issue.id), ['one']);
		complete = true;
		layoutChanged.fire();
		await settle();
		assert.deepStrictEqual(e.store.getIssues(), []);
	});
	for (const option of ['artifacts.exclude', 'path.out']) {
		test('ID-042-02-0003: новая раскладка учитывает ' + option + ' для результата и пропуска', async () => {
			assert.ok(await e.store.commit(await e.ticket(), [e.issue()]));
			assert.ok(await e.store.deactivatePair(await e.ticket(1, 'test-b')));
			const directory = path.relative(e.root, path.dirname(vscode.Uri.parse(e.target.uri).fsPath));
			const getConfiguration = vscode.workspace.getConfiguration;
			let reads = 0;
			const configRead = mock.method(vscode.workspace, 'getConfiguration', (...args: Parameters<typeof getConfiguration>) => {
				const [section, scope] = args;
				const config = getConfiguration(section, scope);
				if (section !== '1c-platform-tools') { return config; }
				return { ...config, get: (key: string, fallback?: unknown) => {
					if (key !== option) { return config.get(key, fallback); }
					reads++;
					return option === 'path.out' ? directory : [directory];
				} } as vscode.WorkspaceConfiguration;
			});
			try {
				layoutChanged.fire();
				await settle();
				assert.equal(reads, 2); // layoutOptions and one shared directory set
				assert.deepStrictEqual(e.store.getIssues(), []);
				assert.deepStrictEqual(e.store.getPairStates({ status: 'stale' }).map(pair => pair.ruleId), ['test-a']);
				assert.deepStrictEqual(e.store.invalidateUri(e.target.uri).map(pair => pair.ruleId), ['test-a']);
			} finally { configRead.mock.restore(); }
		});
	}
	test('0058: удаление маркера скрывает цели и зависимости ушедшего источника, отказ доступа сохраняет их', async () => {
		auto = false;
		configuration.fire({ affectsConfiguration: () => true });
		const dir = vscode.Uri.joinPath(vscode.Uri.file(e.dir), 'Extra').fsPath;
		const file = await e.write('Extra/Module.bsl');
		const project = { ...e.project, layout: { ...e.project.layout, extensions: [{
			dir, name: 'Extra', format: 'designer' as const, isExtension: true,
		}] } };
		projectsNow = [project];
		layoutChanged.fire();
		await settle();
		const source = projects.sourceForFile(project, file)!;
		const uri = vscode.Uri.file(file).toString();
		const target = { ...e.target, sourceKey: source.key, sourceRoot: dir, uri, targetKey: identity.targetKeyOf(source, 'bsl', file) };
		const sourceVersion = await persistedVersion(uri);
		assert.ok(await e.store.commit(withFacts({ ...await e.ticket(), project, target, sourceVersion }), [{
			...e.issue('extension'), sourceKey: source.key, targetKey: target.targetKey, location: { ...e.issue().location, uri },
		}]));
		assert.ok(await e.store.commit(withFacts({ ...await e.ticket(2), project, dependencies: [{ uri, version: sourceVersion, generation: 0 }] }),
			[e.issue('dependent')]));
		assert.ok(await e.store.commit(withFacts({ ...await e.ticket(3, 'test-b'), project }), [e.issue('independent', 'test-b')]));
		projectsNow = [e.project];
		markerError = 'EACCES';
		layoutChanged.fire();
		await settle();
		assert.deepStrictEqual(e.store.getIssues().map(issue => issue.id).sort(), ['dependent', 'extension', 'independent']);
		markerError = 'ENOENT';
		layoutChanged.fire();
		await settle();
		assert.deepStrictEqual(e.store.getIssues().map(issue => issue.id), ['independent']);
		assert.deepStrictEqual(scopes, []);
	});
	test('0058: внешний перенос каталога порождает один ограниченный обход исходника', async () => {
		const file = await e.write('Imported/Module.bsl');
		const directory = vscode.Uri.joinPath(vscode.Uri.file(file), '..');
		newDirectory = directory.fsPath;
		const before = e.store.inventoryRevision(e.project.key);
		created.fire(directory);
		await settle();
		assert.deepStrictEqual(scopes, [[e.root, e.target.sourceKey]]);
		created.fire(directory);
		await settle();
		assert.strictEqual(scopes.length, 1);
		assert.strictEqual(e.store.inventoryRevision(e.project.key), before + 1);
	});
	test('042-09-0004: удаление каталога с пропуском и пустого корня отличается от постороннего пути', async () => {
		const calls: number[] = [];
		events['rescheduleAffected'] = pairs => { calls.push(pairs.length); };
		assert.ok(await e.store.deactivatePair(await e.ticket()));
		const directory = vscode.Uri.joinPath(vscode.Uri.parse(e.target.uri), '..');
		deleted.fire(vscode.Uri.file(path.join(e.root, 'foreign.txt')));
		assert.deepStrictEqual(calls, []);
		deleted.fire(directory);
		await settle();
		assert.deepStrictEqual(calls, [0]);
		assert.ok(!e.store.tracksUri(e.target.uri));
		deleted.fire(directory);
		await settle();
		assert.deepStrictEqual(calls, [0]);
		deleted.fire(vscode.Uri.file(e.dir));
		await settle();
		assert.deepStrictEqual(calls, [0, 0]);
		assert.deepStrictEqual(scopes, [[e.root, [e.target.sourceKey]], [e.root, [e.target.sourceKey]]]);
	});
	test('#131: пересозданный потомок переживает прежнее удаление каталога, но не следующее', async () => {
		const target = vscode.Uri.parse(e.target.uri), directory = vscode.Uri.joinPath(target, '..');
		assert.ok(await e.store.deactivatePair(await e.ticket()));
		deleted.fire(directory);
		created.fire(target);
		await settle();
		const generation = e.store.fileGeneration(e.target.uri);
		assert.ok(await e.store.commit(await e.ticket(2), [e.issue('recreated')]));
		deleted.fire(directory);
		await settle();
		assert.strictEqual(e.store.fileGeneration(e.target.uri), generation + 1);
		assert.deepStrictEqual(e.store.getIssues(), []);
		deleted.fire(directory);
		await settle();
		assert.strictEqual(e.store.fileGeneration(e.target.uri), generation + 1);

		// A retained reader without a result still consumes the removal, without scheduling a pair.
		const related = vscode.Uri.file(await e.write('Notes/input.json')), parent = vscode.Uri.joinPath(related, '..');
		const release = e.store.retainInput(e.project.key, identity.canonicalFileUri(related.toString()));
		try {
			const first = events['deleted'](parent);
			await Promise.all([first, events['deleted'](parent)]);
			const removed = e.store.fileGeneration(related.toString());
			assert.equal(removed, 1);
			deleted.fire(parent); await settle();
			assert.equal(e.store.fileGeneration(related.toString()), removed);
			created.fire(related); await settle();
			const recreated = e.store.fileGeneration(related.toString());
			deleted.fire(parent); await settle();
			assert.equal(e.store.fileGeneration(related.toString()), recreated + 1);
		} finally { release(); }
	});
	test('#131: ошибка чтения Content.xml отзывает BSL-пару по описанию владельца', async () => {
		const owner = identity.canonicalFileUri(projects.fileUri(await e.write('ExchangePlans/Sync.xml')));
		const side = vscode.Uri.file(await e.write('ExchangePlans/Sync/Ext/Content.xml'));
		const dependency = { uri: owner, version: await persistedVersion(owner), generation: 0 };
		assert.ok(await e.store.commit(withFacts({ ...await e.ticket(), dependencies: [dependency] }), [e.issue()]));
		assert.ok(await e.store.commit(await e.ticket(2, 'test-b'), [e.issue('independent', 'test-b')]));
		Object.assign(events, { modes: { isChanges: () => true, inventoryIncludes: () => true, signal: () => false } });
		unreadable = true;
		await events['changedFile'](side);
		assert.equal(fingerprints, 1);
		assert.deepStrictEqual([side.toString(), owner].map(uri => e.store.fileGeneration(uri)), [1, 1]);
		assert.deepStrictEqual(e.store.getIssues().map(issue => issue.id), ['independent']);
		assert.deepStrictEqual(scopes, []);
		unreadable = false;
		await events['changedFile'](side);
		assert.deepStrictEqual(scopes, [[e.root, e.target.sourceKey, 'metadata'],
			[e.root, [{ ruleId: 'test-a', targetKey: e.target.targetKey }], e.target.sourceKey]]);
	});
	test('0058: та же версия после ошибки чтения повторно назначает зависимую пару', async () => {
		const uri = vscode.Uri.file(await e.write('settings.json', '{}'));
		const sourceVersion = await persistedVersion(uri.toString());
		const commit = async (sequence: number) => e.store.commit(withFacts({ ...await e.ticket(sequence), dependencies: [{
			uri: uri.toString(), version: sourceVersion, generation: e.store.fileGeneration(uri.toString()),
		}] }), [e.issue()]);
		assert.ok(await commit(1));
		watcher.fire(uri);
		await settle();
		assert.ok(await commit(2));
		assert.ok(await e.store.commit(await e.ticket(3, 'test-b'), [e.issue('independent', 'test-b')]));
		scopes.length = 0;
		unreadable = true;
		watcher.fire(uri);
		await settle();
		assert.deepStrictEqual(e.store.getIssues().map(issue => issue.id), ['independent']);
		assert.deepStrictEqual(scopes, []);
		unreadable = false;
		watcher.fire(uri);
		await settle();
		assert.deepStrictEqual(scopes, [[e.root, [{ ruleId: 'test-a', targetKey: e.target.targetKey }], e.target.sourceKey]]);
	});
	for (const invalid of [true, false]) {
		test('0061: отмена только ' + (invalid ? 'некорректного' : 'отключённого') + ' правила', async () => {
			assert.ok(await e.store.commit(await e.ticket(), [e.issue()]));
			assert.ok(await e.store.commit(await e.ticket(2, 'test-b'), [e.issue('neighbor', 'test-b')]));
			const previous = settings.safeRead(e.root).settings!;
			const nextRules = { ...previous.rules };
			if (invalid) { delete nextRules['test-a']; }
			else { nextRules['test-a'] = { ...previous.rules['test-a'], enabled: false, revision: 'disabled' }; }
			settings.safeRead = () => ({ settings: { ...previous, rules: nextRules } });
			const before = resolutions;
			configuration.fire({ affectsConfiguration: () => true });
			assert.deepStrictEqual(e.store.getIssues().map(issue => issue.ruleId), ['test-b']);
			assert.deepStrictEqual(cancelledRules, [['test-a']]);
			assert.deepStrictEqual(scopes, []);
			assert.strictEqual(resolutions, before);
			assert.deepStrictEqual(settingsEvents, [e.project.key]);
		});
	}
	test('Смена опции, ошибка и исправление затрагивают только результаты и проверки соответствующего правила', async () => {
		events.dispose();
		const registry = new RuleRegistry(), ids = ['test-a', 'test-b'];
		for (const id of ids) { registry.register(rule(id, { options: { limit: { type: 'number', default: 3, integer: true } } })); }
		const provider = new SettingsProvider(registry);
		settings = new SettingsProvider(registry);
		const saved = { 'test-a': { options: { limit: 3 } }, 'test-b': { options: { limit: 3 } } };
		settings.safeRead = root => provider.safeRead(root, { get: (key: string, fallback: unknown) => {
			if (key === 'codeStyle.projectRules') { return { [e.project.key]: saved }; }
			if (key === 'codeStyle.scanOnSave') { return auto; }
			return fallback;
		} } as vscode.WorkspaceConfiguration);
		const revision = (id: string) => settings.safeRead(e.root).settings!.rules[id].revision;
		e.store.setRuleRevisions(e.project.key, Object.fromEntries(ids.map(id => [id, revision(id)])));
		const ticket = async (id: string, n: number) => ({ ...await e.ticket(n, id), settingsRevision: revision(id) });
		events = createEvents(registry);
		await settle();
		scopes.length = 0;
		for (const id of ids) { assert.ok(await e.store.commit(await ticket(id, 1), [e.issue(id, id)])); }
		const staleA = await ticket('test-a', 2);
		const changed = () => configuration.fire({ affectsConfiguration: name =>
			['1c-platform-tools.codeStyle', '1c-platform-tools.codeStyle.projectRules', '1c-platform-tools.codeStyle.scanOnSave'].includes(name) });
		saved['test-a'].options.limit = 1.5;
		changed();
		assert.deepEqual(e.store.getIssues().map(issue => issue.ruleId), ['test-b']);
		assert.equal(await e.store.commit(staleA, [e.issue()]), false);
		assert.deepEqual(scopes, []);
		const staleB = await ticket('test-b', 2);
		saved['test-b'].options.limit = 2;
		changed();
		assert.deepEqual(scopes.splice(0), [[e.root, undefined, ['test-b']]]);
		assert.deepEqual(e.store.getIssues(), []);
		assert.equal(await e.store.commit(staleB, []), false);
		assert.ok(await e.store.commit(await ticket('test-b', 3), [e.issue('fresh', 'test-b')]));
		saved['test-a'].options.limit = 10;
		changed();
		assert.deepEqual(scopes.splice(0), [[e.root, undefined, ['test-a']]]);
		auto = false;
		saved['test-b'].options.limit = 0;
		changed();
		assert.deepEqual(scopes, []);
		assert.deepEqual(e.store.getIssues(), []);
		assert.deepEqual(cancelledRules, [['test-a'], ['test-b'], ['test-a'], ['test-b']]);
	});
	test('0064: пустой реестр сообщает об изменении настроек без обнаружения проектов', () => {
		events.dispose();
		const before = resolutions;
		events = createEvents(new RuleRegistry());
		configuration.fire({ affectsConfiguration: () => true });
		assert.deepStrictEqual(settingsEvents, [e.project.key]);
		assert.strictEqual(resolutions, before);
		assert.deepStrictEqual(scopes, []);
	});
	test('Одна смена настроек двух правил планирует один запуск в затронутом проекте', async () => {
		const other = await environment();
		try {
			projectsNow = [e.project, other.project];
			layoutChanged.fire();
			await settle();
			scopes.length = 0;
			const read = settings.safeRead.bind(settings);
			settings.safeRead = root => {
				const state = read(root);
				if (root !== e.root) { return state; }
				const previous = state.settings!;
				return { settings: { ...previous, rules: Object.fromEntries(Object.entries(previous.rules)
					.map(([id, value]) => [id, { ...value, severity: 'hint', revision: 'changed' }])) } };
			};
			configuration.fire({ affectsConfiguration: () => true });
			assert.deepStrictEqual(cancelledRules, [['test-a', 'test-b']]);
			assert.deepStrictEqual(scopes, [[e.root, undefined, ['test-a', 'test-b']]]);
			assert.deepStrictEqual(settingsEvents.sort(), [e.project.key, other.project.key].sort());
		} finally { await other.cleanup(); }
	});
	for (const format of ['designer', 'edt'] as const) {
		test('ID-043: создание, сохранение и удаление файла прав назначают только роль, ' + format, async () => {
			const dir = path.join(e.root, 'extension');
			projectsNow = [{ ...e.project, layout: { ...e.project.layout, extensions: [{ dir, name: 'Test', format, isExtension: true }] } }];
			layoutChanged.fire();
			await settle();
			scopes.length = 0;
			const source = projects.sourceRoots(projectsNow[0]).find(item => item.kind === 'extension')!;
			const rights = vscode.Uri.file(path.join(source.root, 'Roles/Test', format === 'edt' ? 'Rights.rights' : 'Ext/Rights.xml'));
			const role = vscode.Uri.file(path.join(source.root, format === 'edt' ? 'Roles/Test/Test.mdo' : 'Roles/Test.xml'));
			await fs.mkdir(path.dirname(role.fsPath), { recursive: true });
			await fs.mkdir(path.dirname(rights.fsPath), { recursive: true });
			await fs.writeFile(role.fsPath, '<Role/>');
			const uri = identity.canonicalFileUri(role.toString());
			const target = { ...e.target, sourceKey: source.key, sourceRoot: source.root, format, sourceKind: 'metadata' as const,
				objectType: 'Role', name: 'Test', uri, targetKey: identity.targetKeyOf(source, 'metadata', role.fsPath) };
			const { store } = e;
			const base = await e.ticket();
			const { projectKey, ruleId } = base;
			const inventoryGeneration = store.inventoryRevision(projectKey);
			const coverage = () => store.coverageErrors(projectsNow[0], [source], [rule(ruleId, { sourceKinds: ['metadata'] })]);
			store.applyCoverageInventory({ projectKey, projectGeneration: base.projectGeneration, inventoryGeneration,
				sourceKey: source.key, kind: 'metadata', ruleId, sequence: 1, observedAt: store.resultRevision(projectKey),
				sourceGeneration: store.sourceScope.snapshot(projectKey).generation(source.key), ruleEpoch: base.settingsGeneration,
				ruleDefinitionRevision: base.ruleDefinitionRevision, ruleRevision: base.settingsRevision }, true, new Set([uri]));
			assert.deepStrictEqual(coverage(), []);
			let sequence = 1;
			for (const action of ['create', 'save', 'delete']) {
				const absent = action === 'delete';
				if (absent) { await fs.unlink(rights.fsPath); }
				else {
					await fs.writeFile(rights.fsPath, action);
					version = await persistedVersion(rights.toString());
				}
				if (action === 'create') { created.fire(rights); }
				else if (absent) { deleted.fire(rights); }
				else {
					dirty.fire({ document: { uri: rights, isDirty: true } } as vscode.TextDocumentChangeEvent);
					assert.ok(coverage().some(error => error.code === 'dirtySource'));
					saved.fire({ uri: rights } as vscode.TextDocument);
				}
				await settle();
				assert.deepStrictEqual(scopes.splice(0), [[e.root, uri, undefined, ['metadata'], [source.key]]]);
				const ticket = issuedTicket(store, { ...base, project: projectsNow[0], target, sequence: ++sequence,
					sourceScopeGeneration: store.sourceScope.snapshot(projectKey).generation(source.key), sourceVersion: await persistedVersion(uri),
					dependencies: [{ uri: rights.toString(), version: absent ? null : version, generation: store.fileGeneration(rights.toString()) }] });
				assert.ok(await (absent ? store.deactivatePair(ticket) : store.commit(ticket, [])));
				assert.deepStrictEqual(coverage(), [], action);
			}
			created.fire(vscode.Uri.file(path.join(source.root, 'Misc/Roles/Test/Rights.rights')));
			await settle();
			assert.deepStrictEqual(scopes, []);
		});
	}
	test('ID-047: создание описания и прав перепроверяет потребителя состава после сохранения', async () => {
		const { store } = e;
		const source = projects.sourceRoots(e.project)[0];
		const root = vscode.Uri.file(source.entry).toString();
		const file = await e.write('Roles/EditGoods.xml');
		const target = { ...e.target, sourceKind: 'metadata' as const, objectType: 'Role', name: 'EditGoods',
			targetKey: identity.targetKeyOf(source, 'metadata', file), uri: vscode.Uri.file(file).toString() };
		const ticket = issuedTicket(store, { ...await e.ticket(), target, sourceVersion: await persistedVersion(target.uri),
			dependencies: [{ uri: root, generation: store.fileGeneration(root), version: await persistedVersion(root), inventory: true }] });
		assert.ok(await store.commit(ticket, []));
		const rights = vscode.Uri.file(await e.write('Roles/ReadGoods/Ext/Rights.xml'));
		created.fire(rights);
		await settle();
		assert.ok(store.getPairStates().some(pair => pair.targetKey === target.targetKey && !pair.stale));
		scopes.length = 0;
		const uri = vscode.Uri.file(await e.write('Roles/ReadGoods.xml'));
		const gate = deferred<void>();
		fingerprintGate = gate.promise;
		created.fire(uri);
		dirty.fire({ document: { uri, isDirty: true } } as vscode.TextDocumentChangeEvent);
		gate.resolve();
		await settle();
		assert.deepEqual(scopes, []);
		saved.fire({ uri } as vscode.TextDocument);
		await settle();
		assert.ok(scopes.some(scope => Array.isArray(scope[1]) && scope[1][0]?.targetKey === target.targetKey));
	});
	test('0058: штатный metadata-сигнал и watcher ограничены одним source', async () => {
		const uri = vscode.Uri.file(e.dir + '/Configuration.xml');
		metadata.fire([uri.fsPath]);
		await settle();
		assert.strictEqual(scopes.length, 1);
		assert.deepStrictEqual(scopes[0], [e.root, projects.sourceRoots(e.project)[0].key, 'metadata']);
		watcher.fire(uri);
		await settle();
		assert.strictEqual(scopes.length, 1);
		events.dispose();
		metadata.fire([uri.fsPath]);
		watcher.fire(uri);
		await settle();
		assert.strictEqual(scopes.length, 1);
	});
	test('Сохранение нового модуля планирует только его файл, смена корня — один обход источника', async () => {
		const object = vscode.Uri.file(await e.write('CommonModules/New.xml')), root = vscode.Uri.file(e.dir + '/Configuration.xml');
		metadata.fire([object.fsPath]);
		await settle();
		assert.deepStrictEqual(scopes, [[e.root, identity.canonicalFileUri(object.toString()), undefined, ['metadata'], [e.target.sourceKey]]]);
		const rootUri = root.toString();
		const target = { ...e.target, sourceKind: 'metadata' as const, uri: object.toString() };
		const rootVersion = await persistedVersion(rootUri);
		const ticket = issuedTicket(e.store, { ...await e.ticket(), target, sourceVersion: await persistedVersion(target.uri),
			dependencies: [{ uri: rootUri, version: rootVersion, generation: 0 }] });
		assert.ok(await e.store.commit(ticket, [], ['flag']));
		scopes.length = 0;
		version = rootVersion;
		metadata.fire([root.fsPath]);
		await settle();
		assert.deepStrictEqual(scopes, []);
		version = 'updated-root';
		metadata.fire([root.fsPath]);
		await settle();
		assert.deepStrictEqual(scopes, [[e.root, target.sourceKey, 'metadata']]);
		assert.strictEqual(e.store.getPairStates()[0].stale, true);
	});
});
