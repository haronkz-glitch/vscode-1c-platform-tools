import { callbackEngine } from './callbackEngine';
import { builtinRules } from '../../features/codeStyle/rules/registerRules';
import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { getEnvironmentData, setEnvironmentData } from 'node:worker_threads';
import { observePageCosts, pageCost, pageCosts, pageCounters } from './mcpPageCounters';
import { createRequire } from 'node:module';
import { mock } from 'node:test';
import { CodeStyleService } from '../../features/codeStyle/service';
import type { CheckModeGit } from '../../features/codeStyle/core/checkModeProjects';
import type { GitStatusResult } from '../../features/codeStyle/git/gitStatus';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { CodeStyleEngine, createConfigurationCache } from '../../features/codeStyle/execution/engine';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { IssueStore } from '../../features/codeStyle/core/issueStore';
import { RuleRegistry } from '../../features/codeStyle/core/ruleCatalog/ruleRegistry';
import { ScanPlanner } from '../../features/codeStyle/core/scanPlanner';
import { ScanScheduler } from '../../features/codeStyle/core/scheduler';
import { SettingsProvider } from '../../features/codeStyle/core/settings';
import { CodeStyleProblemsPublisher } from '../../features/codeStyle/presentation/problemsPublisher';
import { IssuesTreeProvider } from '../../features/codeStyle/presentation/issuesTreeProvider';
import { childrenOfKind } from './issuesTreeHarness';
import { verifyFlowImports } from './flowRules113Import.test';
import { verifyTask115Imports } from './task115Import.test';
import { messageProviderMetadata } from './task119Fixtures';
import { verifyTask119Import } from './task119Import.test';
import { verifyCallLoopImports } from './callLoopRules111Import.test';
import { verifyComplexBlockCommentsImport } from './complexBlockComments109Import.test';
import { verifySidecarWorkspace } from './task131SidecarWorkspace';
import { inventorySaveCiOptIn, verifyInventorySave } from './task129Workspace';
import { verifyCompositeRuleWorkspace } from './issue50Workspace';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { SourceRegistry } from '../../features/codeStyle/sources/sourceRegistry';
import { getCodeStyleService, registerCodeStyleFeature } from '../../features/codeStyle/registerCodeStyleFeature';
import { onMetadataPresentationChange, savedPropertyDiagnostics } from '../../features/codeStyle/presentation/metadataPresentation';
import { MetadataLeafTreeItem } from '../../features/metadata/metadataTreeView';
import { UserRuleLoader } from '../../features/codeStyle/userRules/userRuleLoader';
import { UserRuleStorage } from '../../features/codeStyle/userRules/userRuleStorage';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { canonicalFileUri, projectKeyOf, targetKeyOf } from '../../features/codeStyle/core/identity';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import { initWorkspaceProjects, listCandidates, refreshProjects } from '../../shared/workspaceProjects';
import { sameOrUnder } from '../../shared/projectLayout';
import { notifyProjectLayoutChanged, onDidInvalidateProjectLayout, registerProjectLayoutWatch } from '../../shared/projectLayoutWatch';
import type { CheckModeState, RuleSettingsPatch, ScanResult } from '../../features/codeStyle/core/types';
import type { Issue, RangeDto } from '../../features/codeStyle/contracts/diagnostics';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { cleanupTestWorkspace, createTestWorkspace } from '../fixtures/helpers/testWorkspace';
import { deferred, effective, environment, finishCleanups, rule, token, readClientFlags, within } from './helpers';
import { changeTestFolders, globalSettings, setTestFolders } from './workspaceFixture';
import { withWorkspaceImport } from './workspaceImportFixture';
import { verifyStoreProfiles } from './storeProfiles127';
import { queryLiteral, rangeText } from './queryNameFixture';
import { observeBsl, saveAndObserveBsl, verifyBslBatchOperations } from './bslBatchOperations';
import { fixtureGitProvider, git, initGit, task20Project } from './task20Fixtures';
import { metadataRuntime } from './roleRightsFormats';

function folderUri(name: string): vscode.Uri {
	const folder = vscode.workspace.workspaceFolders?.find(item => item.name === name);
	assert.ok(folder, 'В тестовой рабочей области отсутствует папка ' + name);
	return folder.uri;
}

async function waitForTree<T>(tree: IssuesTreeProvider, read: () => T, matches: (value: T) => boolean): Promise<T> {
	const ready = deferred<T>();
	const check = () => {
		const value = read();
		if (matches(value)) { ready.resolve(value); }
	};
	const sub = tree.onDidChangeTreeData(check);
	try { check(); return await within(ready.promise); }
	finally { sub.dispose(); }
}

suite('Code Style: интеграция в рабочей области VS Code', () => {
	let workspace: { readonly file: string; readonly bytes: Buffer } | undefined;
	let storage: string | undefined;
	const contextFor = (root: string) => {
		assert.ok(storage);
		const uri = vscode.Uri.file(path.join(storage, 'globalStorage'));
		return { ...createMockExtensionContext(root), globalStorageUri: uri, globalStoragePath: uri.fsPath,
			storageUri: uri, storagePath: uri.fsPath };
	};
	const bindRule = async (definition: ReturnType<typeof rule>, body: string) => {
		assert.ok(storage);
		const script = `module.exports = { ...${JSON.stringify(definition)}, async check(ctx) { ${body} } };`;
		const file = path.join(storage, randomUUID() + '.cjs');
		await fs.writeFile(file, script);
		return { kind: 'module' as const, path: file, fingerprint: createHash('sha256').update(script).digest('hex') };
	};
	const findingBody = (message: string, end = 1) => `return [{ message: ${message}, location: { uri: ctx.target.uri,
		range: { start: { line: 0, character: 0 }, end: { line: 0, character: ${end} } } } }];`;
	const localMetadataPool = () => new WorkerPool(fixturePath('../../../out/codeStyle/worker.js'));
	suiteSetup(async () => {
		storage = await createTestWorkspace({ template: 'empty-project' });
		const uri = vscode.workspace.workspaceFile;
		if (uri?.scheme === 'file') { workspace = { file: uri.fsPath, bytes: await fs.readFile(uri.fsPath) }; }
	});
	suiteTeardown(async () => {
		try {
			if (workspace) { await fs.writeFile(workspace.file, workspace.bytes); }
		} finally {
			await stopMdSparrowResidents();
			if (storage) { await cleanupTestWorkspace(storage); }
		}
	});

	test('#129 T6: сохранение XML заимствованного документа и BSL в режиме changes', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		const hosted = !jar && await inventorySaveCiOptIn();
		if (!jar && !hosted) { this.skip(); }
		this.timeout(120_000);
		await verifyInventorySave(jar, hosted);
	});

	test('#131 A1: сохранение и удаление Content.xml обновляют принятую BSL-пару без полного сканирования', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		const hosted = !jar && await inventorySaveCiOptIn();
		if (!jar && !hosted) { this.skip(); }
		this.timeout(120_000);
		await verifySidecarWorkspace(jar, hosted);
	});

	test('ID-050-05-0002: BSL, метаданные, установленное правило, дерево, MCP и Problems', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(120_000);
		await verifyCompositeRuleWorkspace(jar);
	});

	test('#97 A2/A5: настоящее назначение form проходит Data → Dispatcher → Compute → Store без BSL bind', async function () {
		this.timeout(25_000);
		const folder = folderUri('standalone'), root = folder.fsPath, id = 'form-permit-probe';
		const name = 'Probe' + randomUUID().replace(/-/g, '');
		const formDir = path.join(root, 'CommonForms', name);
		const file = vscode.Uri.file(path.join(formDir, 'Ext', 'Form.xml'));
		const temporary = await createTestWorkspace({ template: 'empty-project' });
		const storage = vscode.Uri.file(temporary), cfg = vscode.workspace.getConfiguration('1c-platform-tools');
		const key = 'codeStyle.scanOnSave', previous = cfg.inspect(key)?.globalValue;
		const context = { ...contextFor(root), globalStorageUri: storage, globalStoragePath: temporary };
		const pool = new WorkerPool(fixturePath('../../../out/codeStyle/worker.js'), 1, undefined,
			fixturePath('../../../out/codeStyle/dispatcher.js'));
		let service: CodeStyleService | undefined, loader: UserRuleLoader | undefined;
		try {
			await cfg.update(key, false, vscode.ConfigurationTarget.Global);
			await fs.mkdir(path.dirname(file.fsPath), { recursive: true });
			await fs.copyFile(fixturePath('codeStyle/task97/designer/Form.xml'), file.fsPath);
			await listCandidates();
			service = new CodeStyleService(context, pool);
			await service['events']['projects'].ready;
			// A delayed create event for the fixture can invalidate the explicit scan after publication.
			service['events'].knownProject(projectKeyOf(root))!.watchers?.dispose();
			loader = new UserRuleLoader(new UserRuleStorage(storage), service);
			assert.equal((await loader.importScript(vscode.Uri.file(fixturePath('codeStyle/task97/form-permit-probe.cjs')))).status, 'added');
			await pool.start();
			await pool.storeClient!.ready();
			const compute = pool['slots'][0].instance?.worker;
			assert.ok(compute && pool.dispatcher && pool.data, 'Проверяем штатную рабочую схему, не один локальный runner.');
			const toHost: string[] = [];
			compute.on('message', msg => toHost.push(msg.type));
			const scan = await service.scanFiles(root, [file.toString()], [id]);
			assert.equal(scan.status, 'completed', JSON.stringify(scan.errors));
			const published = await service.getIssues({ uri: file.toString(), ruleId: id });
			assert.deepEqual(published.issues.map(i => [i.ruleId, i.sourceKind, i.message]), [[id, 'form', 'form accepted']]);
			assert.ok(!toHost.some(type => type === 'result' || type === 'started'), 'Результат не проходит через Host.');
		} finally {
			loader?.dispose();
			if (service) { await service.dispose(); } else { await pool.dispose(); }
			await cfg.update(key, previous, vscode.ConfigurationTarget.Global);
			await fs.rm(formDir, { recursive: true, force: true });
			await cleanupTestWorkspace(temporary);
		}
	});

	test('#97 A1/A5/A6: привязки и пути данных обновляются после сохранения формы и модуля', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); return; }
		this.timeout(30_000);
		const root = await createTestWorkspace({ template: 'empty-project' });
		const folder = vscode.Uri.file(root);
		const index = vscode.workspace.workspaceFolders!.length;
		const key = projectKeyOf(root);
		const dir = path.join(root, 'CommonForms', 'Editor');
		const form = vscode.Uri.file(path.join(dir, 'Ext', 'Form.xml'));
		const module = vscode.Uri.file(path.join(dir, 'Ext', 'Form', 'Module.bsl'));
		const bindingId = 'form-command-handler-binding';
		const pathId = 'form-data-path-missing-member';
		const ids = [bindingId, pathId];
		const config = vscode.workspace.getConfiguration('1c-platform-tools');
		const scanOnSave = 'codeStyle.scanOnSave';
		const projectRules = 'codeStyle.projectRules';
		const previous = config.inspect(scanOnSave)?.globalValue;
		const previousRules = config.inspect(projectRules)?.globalValue;
		// A delayed form event in standalone can start a JAR installation and stop the shared Data reader.
		const runtime = metadataRuntime(root, jar, folderUri('standalone').fsPath);
		let added = false, service: CodeStyleService | undefined;
		const failures: unknown[] = [];
		try {
			await config.update(scanOnSave, true, vscode.ConfigurationTarget.Global);
			await fs.mkdir(path.dirname(module.fsPath), { recursive: true });
			const header = '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.21">';
			await fs.writeFile(path.join(root, 'Configuration.xml'), header +
				'<Configuration><Properties><Name>Forms97</Name></Properties><ChildObjects><CommonForm>Editor</CommonForm>' +
				'</ChildObjects></Configuration></MetaDataObject>');
			await fs.writeFile(dir + '.xml', header + '<CommonForm uuid="' + randomUUID() +
				'"><Properties><Name>Editor</Name><FormType>Managed</FormType></Properties></CommonForm></MetaDataObject>');
			const good = await fs.readFile(fixturePath('codeStyle', 'task97', 'designer', 'Form.xml'), 'utf8');
			const bad = good.replace('<DataPath>Title</DataPath>', '<DataPath>DeletedTitle</DataPath>');
			await fs.writeFile(form.fsPath, bad);
			await setTestFolders(index, 0, { uri: folder });
			added = true;
			await refreshProjects();
			const current = service = new CodeStyleService(contextFor(root));
			await current['events']['projects'].ready;
			current['events'].knownProject(key)?.watchers?.dispose();
			await current.updateRuleSelection(root, [{
				ruleIds: builtinRules.map(rule => rule.id).filter(id => !ids.includes(id)), enabled: false,
			}]);
			// Не даём стартовому проходу scanOnSave вытеснить результат первой явной проверки.
			current['scheduler'].cancelProject(key, true);
			const read = async (expected: readonly string[]) => {
				const snapshot = await current.readIssueSnapshot(key);
				assert.equal(snapshot.status, 'ready', JSON.stringify(snapshot));
				const result = await current.getIssues({ uri: form.toString() });
				assert.ok(result.issues.every(issue => issue.sourceKind === 'form' &&
					canonicalFileUri(issue.location.uri) === canonicalFileUri(form.toString())), JSON.stringify(result.issues));
				assert.deepEqual(result.issues.map(issue => issue.ruleId).sort(), [...expected].sort(), JSON.stringify(result.issues));
				return result;
			};
			for (const selected of [[bindingId], [pathId], ids]) {
				const scan = await current.scanProject(root, selected);
				const includesPaths = selected.includes(pathId);
				assert.equal(scan.status, includesPaths ? 'partial' : 'completed', JSON.stringify(scan));
				assert.deepEqual(scan.errors, []);
				assert.deepEqual(scan.pairs.map(pair => pair.ruleId).sort(), [...selected].sort(), JSON.stringify(scan));
				if (includesPaths) {
					const unchecked = scan.pairs.find(pair => pair.ruleId === pathId)?.unchecked;
					assert.deepEqual(unchecked?.map(reason => reason.code), ['form-fact-unknown', 'form-fact-unknown']);
				}
			}
			await read([bindingId, bindingId, pathId]);
			const save = async (file: vscode.Uri, contents: string, created = false) => {
				await fs.writeFile(file.fsPath, contents);
				await current['events']['changedFile'](file, created, true);
			};
			await save(form, good);
			await read([bindingId, bindingId]);
			await save(form, bad);
			await read([bindingId, bindingId, pathId]);
			const handlers = 'Procedure WhenOpened()\nEndProcedure\nProcedure DoSave()\nEndProcedure\n';
			await save(module, handlers, true);
			await read([pathId]);
			for (const enabled of [false, true, false, true]) {
				await current.updateRuleSelection(root, [{ ruleIds: ids, enabled }]);
			}
			await current.updateRuleSelection(root, [{ ruleIds: [bindingId], enabled: false }]);
			const rules = current.getSettings(root)?.rules;
			assert.deepEqual(ids.map(id => rules?.[id]?.enabled), [false, true]);
			await read([pathId]);
			await save(module, handlers + 'ИзменитьРеквизиты(Новый Массив);\n');
			const dynamic = await read([]);
			assert.deepEqual(dynamic.pairStates.map(pair => pair.ruleId), [pathId]);
			assert.ok(dynamic.pairStates[0]?.unchecked?.some(reason => reason.code === 'form-fact-unknown' &&
				reason.propertyKeys?.some(property => property.endsWith(':DeletedTitle'))));
			await save(module, handlers);
			await read([pathId]);
			const stateId='form-element-state-management';
			const loader=new UserRuleLoader(new UserRuleStorage(vscode.Uri.file(path.join(root,'task148-rules'))),current);
			try {
				assert.equal((await loader.importScript(vscode.Uri.file(fixturePath('../../../user-rules',stateId+'.js')))).status,'added');
				await current.updateRuleSelection(root,[{ruleIds:[bindingId,pathId],enabled:false},{ruleIds:[stateId],enabled:true}]);
				const card=good.replace('<Attribute name="Title" id="1"><Type><v8:Type>xs:string</v8:Type></Type>',
					'<Attribute name="Title" id="1"><Type><v8:Type>xs:string</v8:Type></Type><MainAttribute>true</MainAttribute>');
				assert.notEqual(card,good);
				await save(form,card);
				await save(module,handlers.replace('Procedure WhenOpened()','Procedure WhenOpened()\nItems.TitleInput.Visible=True;'));
				const ready=await current.readIssueSnapshot(key);
				assert.equal(ready.status,'ready',JSON.stringify(ready));
				const found=await current.getIssues({uri:module.toString()});
				assert.deepEqual(found.issues.map(i=>[i.ruleId,i.sourceKind,i.location.range]),[[stateId,'form',
					{start:{line:1,character:0},end:{line:1,character:24}}]]);
				await save(module,handlers);
				const snapshot=await current.readIssueSnapshot(key);
				assert.equal(snapshot.status,'ready',JSON.stringify(snapshot));
				const healed=await current.getIssues({uri:module.toString()});
				assert.deepEqual(healed.issues.map(i=>i.ruleId),[]);
			} finally { current.removeUserRule(stateId);loader.dispose(); }
			await fs.unlink(form.fsPath);
			await current['events']['deleted'](form);
			await read([]);
		} catch (error) { failures.push(error); }
		finally {
			await finishCleanups(failures, [
				() => service?.dispose(),
				async () => {
					if (!added) { return; }
					await changeTestFolders(index, 1, [], within);
					// Удаляем временную конфигурацию и из списка кандидатов Code Style.
					await refreshProjects();
				},
				() => runtime.mock.restore(),
				() => config.update(projectRules, previousRules, vscode.ConfigurationTarget.Global),
				() => config.update(scanOnSave, previous, vscode.ConfigurationTarget.Global),
				() => cleanupTestWorkspace(root),
			]);
		}
	});

	test('#94 A1: вычислитель декодирует следующую цель через Host, пока Store ждёт предыдущую', async function () {
		this.timeout(20_000);
		const folder = folderUri('standalone'), root = folder.fsPath;
		const name = 'store-queue-' + randomUUID();
		const files = Array.from({ length: 13 }, (_, index) =>
			vscode.Uri.joinPath(folder, name + '-' + String(index).padStart(2, '0') + '.bsl'));
		const uris = files.map(file => canonicalFileUri(file.toString()));
		const storage = await createTestWorkspace({ template: 'empty-project' });
		const globalStorageUri = vscode.Uri.file(storage);
		const context = { ...contextFor(root), globalStorageUri, globalStoragePath: storage };
		const cfg = vscode.workspace.getConfiguration('1c-platform-tools');
		const key = 'codeStyle.scanOnSave', previous = cfg.inspect(key)?.globalValue;
		const projectCfg = vscode.workspace.getConfiguration('1c-platform-tools', folder);
		const limit = 'codeStyle.maxConcurrency', previousLimit = projectCfg.inspect(limit)?.workspaceFolderValue;
		const id = 'block-blank-lines';
		const program = ['Procedure Process()', '    A();', '    B();', '    C();', '    D();', 'EndProcedure', ''].join('\n');
		const pool = new WorkerPool(fixturePath('../../../out/codeStyle/worker.js'), 1, undefined,
			fixturePath('../../../out/codeStyle/dispatcher.js'));
		let service: CodeStyleService | undefined, loader: UserRuleLoader | undefined;
		try {
			await cfg.update(key, false, vscode.ConfigurationTarget.Global);
			await projectCfg.update(limit, 12, vscode.ConfigurationTarget.WorkspaceFolder);
			await Promise.all(files.map((file, index) => fs.writeFile(file.fsPath, (index === 1 ? '' : '\uFEFF') + program, { flag: 'wx' })));
			await listCandidates();
			const current = service = new CodeStyleService(context, pool);
			await current['events']['projects'].ready;
			current['events'].knownProject(projectKeyOf(root))?.watchers?.dispose();
			for (const file of files) { await observeBsl(current, file, true); }
			loader = new UserRuleLoader(new UserRuleStorage(globalStorageUri), current);
			assert.equal((await loader.importScript(vscode.Uri.file(fixturePath('../../../user-rules', id + '.js')))).status, 'added');
			assert.equal(current.getSettings(root)?.maxConcurrency, 12);
			await pool.start();
			await pool.storeClient!.ready();
			const store = pool.storeClient!.worker;
			const compute = pool['slots'][0].instance?.worker;
			const dispatcher = pool.dispatcher;
			assert.ok(store && compute && dispatcher);
			const toHost: string[] = [];
			compute.on('message', msg => toHost.push(msg.type));
			const savedPosts: Parameters<typeof store.postMessage>[] = [];
			const send = store.postMessage.bind(store);
			const full = deferred<void>(), lastAdmitted = deferred<void>(), decodedNext = deferred<void>();
			const admissions: number[] = [];
			let beforeRelease: number | undefined;
			dispatcher['thread']!.on('message', msg => {
				if (msg.type !== 'activate' && msg.type !== 'admit') { return; }
				admissions.push(msg.operationId);
				if (beforeRelease !== undefined && admissions.length > beforeRelease) { lastAdmitted.resolve(); }
			});
			let firstOperation: number | undefined, firstRegistration: Parameters<typeof store.postMessage> | undefined;
			let firstSent = false;
			const suppress = mock.method(store, 'postMessage', (...args: Parameters<typeof store.postMessage>) => {
				const [msg] = args;
				if (msg.type === 'register') {
					if (canonicalFileUri(msg.task.target.uri) === uris[0]) {
						firstOperation = msg.operationId;
						firstRegistration = args;
					}
					savedPosts.push(args);
					if (savedPosts.length === 12) { full.resolve(); }
					return;
				}
				return send(...args);
			});
			const delayed: Parameters<typeof store.emit>[] = [];
			const emit = store.emit.bind(store);
			const holdHost = mock.method(store, 'emit', (...args: Parameters<typeof store.emit>) => {
				const [event, msg] = args;
				if (event === 'message' && (msg.type === 'change' ||
					msg.type === 'settled' && msg.operationId === firstOperation)) {
					delayed.push(args);
					return true;
				}
				return emit(...args);
			});
			const decode = vscode.workspace.decode.bind(vscode.workspace);
			const decodeSpy = mock.method(vscode.workspace, 'decode', (...args: Parameters<typeof decode>) => {
				if (args[1]?.uri && canonicalFileUri(args[1].uri.toString()) === uris[1]) {
					assert.ok(firstRegistration, 'A должно быть зарегистрировано перед декодированием Б');
					decodedNext.resolve();
				}
				return decode(...args);
			});
			const scan = current.scanFiles(root, files.map(file => file.toString()), [id]);
			try {
				await within(Promise.race([full.promise, scan.then(result => {
					throw new Error('Проверка завершилась до заполнения окна: ' + JSON.stringify({ status: result.status, errors: result.errors }));
				})])).catch(error => { throw new Error('Допуск 12 целей, зарегистрировано: ' + savedPosts.length, { cause: error }); });
				await within(decodedNext.promise).catch(error => { throw new Error('Декодирование второй цели', { cause: error }); });
				assert.equal(await dispatcher.authorize({ type: 'authorizeHost', operationId: Number.MAX_SAFE_INTEGER,
					requestId: 1, ruleId: id, generation: 0, workerInstanceId: 0, taskId: 0 }), false);
				assert.equal(savedPosts.length, 12);
				assert.equal(new Set(savedPosts.map(([msg]) => msg.operationId)).size, 12);
				assert.ok(savedPosts.every(([msg]) => admissions.includes(msg.operationId)));
				assert.deepEqual((await current.getIssues({ uri: uris[0], ruleId: id })).issues, []);
				assert.equal(toHost.filter(type => type === 'sourceRequest').length, 1);
				assert.ok(!toHost.some(type => type === 'started' || type === 'result'));
				assert.ok(firstRegistration);
				beforeRelease = admissions.length;
				send(...firstRegistration);
				firstSent = true;
				try { await within(lastAdmitted.promise); }
				catch (error) {
					const currentIssues = (await current.getIssues({ uri: uris[0], ruleId: id })).issues.length;
					throw new Error('Допуск 13-й цели после Store terminal. ' +
						JSON.stringify({ admitted: admissions.length, registered: savedPosts.length, messages: delayed.map(([, msg]) => msg.type),
							currentIssues }), { cause: error });
				}
				assert.equal((await current.getIssues({ uri: uris[0], ruleId: id })).issues.length, 2);
				assert.equal(delayed.filter(([, msg]) => msg.type === 'settled' && msg.operationId === firstOperation).length, 1);
			} finally {
				suppress.mock.restore();
				holdHost.mock.restore();
				decodeSpy.mock.restore();
				for (const args of delayed) { emit(...args); }
				for (const args of savedPosts) { if (!firstSent || args !== firstRegistration) { send(...args); } }
				await scan.catch(() => undefined);
			}
			const result = await scan;
			assert.equal(result.status, 'completed', JSON.stringify({ errors: result.errors, pairs: result.pairs }));
			assert.equal(result.pairs.length, 13);
			assert.equal(result.issues, 26);
			assert.ok(!toHost.some(type => type === 'started' || type === 'result'));
		} finally {
			await loader?.dispose();
			if (service) { await service.dispose(); } else { await pool.dispose(); }
			await cfg.update(key, previous, vscode.ConfigurationTarget.Global);
			await projectCfg.update(limit, previousLimit, vscode.ConfigurationTarget.WorkspaceFolder);
			await Promise.all(files.map(file => fs.rm(file.fsPath, { force: true })));
			await cleanupTestWorkspace(storage);
		}
	});

	test('#94 A4: после отказа Store новый результат приходит по новым портам без смены соседних потоков', async function () {
		this.timeout(35_000);
		const folder = folderUri('standalone'), root = folder.fsPath, projectKey = projectKeyOf(root);
		const file = vscode.Uri.joinPath(folder, 'store-restart-' + randomUUID() + '.bsl');
		const uri = canonicalFileUri(file.toString());
		const storage = await createTestWorkspace({ template: 'empty-project' });
		const globalStorageUri = vscode.Uri.file(storage);
		const context = { ...contextFor(root), globalStorageUri, globalStoragePath: storage };
		const id = 'block-blank-lines';
		const cfg = vscode.workspace.getConfiguration('1c-platform-tools');
		const key = 'codeStyle.scanOnSave', rules = 'codeStyle.projectRules';
		const previous = cfg.inspect(key)?.globalValue;
		const previousRules = cfg.inspect(rules)?.globalValue;
		const program = ['Procedure Process()', '    A();', '    B();', '    C();', '    D();', 'EndProcedure', ''].join('\n');
		const diagnostics = () => vscode.languages.getDiagnostics(file).filter(issue => issue.code === id);
		const waitForDiagnostics = async (count: number) => {
			if (diagnostics().length === count) { return; }
			const reached = deferred<void>();
			const sub = vscode.languages.onDidChangeDiagnostics(event => {
				if (event.uris.some(changed => canonicalFileUri(changed.toString()) === uri) && diagnostics().length === count) { reached.resolve(); }
			});
			try { await within(reached.promise); }
			catch (error) { throw new Error('Problems: ожидалось ' + count + ', получено ' + diagnostics().length, { cause: error }); }
			finally { sub.dispose(); }
		};
		let service: CodeStyleService | undefined;
		let loader: UserRuleLoader | undefined;
		let tree: IssuesTreeProvider | undefined;
		const counts = pageCounters();
		const previousCounts = getEnvironmentData('code-style-page-counts');
		try {
			await cfg.update(key, false, vscode.ConfigurationTarget.Global);
			await fs.writeFile(file.fsPath, program, { flag: 'wx' });
			await listCandidates();
			setEnvironmentData('code-style-page-counts', counts.buffer);
			const measuredPool = new WorkerPool(path.join(__dirname, 'mcpPageStore.node.js'), undefined, undefined,
				vscode.Uri.joinPath(context.extensionUri, 'out', 'codeStyle', 'dispatcher.js').fsPath);
			const current = service = new CodeStyleService(context, measuredPool, true);
			await current['events']['projects'].ready;
			current['events'].knownProject(projectKey)?.watchers?.dispose();
			await observeBsl(current, file, true);
			loader = new UserRuleLoader(new UserRuleStorage(globalStorageUri), current);
			const script = vscode.Uri.file(fixturePath('../../../user-rules', id + '.js'));
			assert.equal((await loader.importScript(script)).status, 'added');
			// Включение scanOnSave запускает все активные правила проекта до проверки перезапуска Store.
			await current.updateRuleSelection(root, [{ ruleIds: builtinRules.map(rule => rule.id), enabled: false }]);
			await current.updateRuleSettings(root, [{ ruleId: id, patch: { severity: 'hint' } }]);
			const configured = deferred<void>();
			const usesSave = () => current['events'].knownProject(projectKey)?.settings?.scanOnSave;
			const configuration = current.onDidChangeSettings(event => {
				if (event.projectKey === projectKey && usesSave()) { configured.resolve(); }
			});
			try {
				await cfg.update(key, true, vscode.ConfigurationTarget.Global);
				if (!usesSave()) { await within(configured.promise); }
			} finally { configuration.dispose(); }
			const deadline = Date.now() + 10_000;
			while (current['scheduler'].hasWork(projectKey) && Date.now() < deadline) {
				await new Promise(resolve => setTimeout(resolve, 20));
			}
			assert.equal(current['scheduler'].hasWork(projectKey), false, 'Автоматическая проверка настроек не завершилась');
			const initial = await current.scanProject(root, [id]);
			assert.equal(initial.status, 'completed', 'Исходная проверка: ' + JSON.stringify(initial.errors));
			assert.ok(initial.actualTargets.length > 1);
			const issues = async () => (await current.getIssues({ projectKey, ruleId: id, uri })).issues;
			const page = (cursor?: string, detail = 'brief') => current.dispatch('listIssues', {
				action: 'listIssues', detail, filters: { ruleIds: [id] }, limit: 1, ...(cursor && { cursor }),
			}, root);
			const fullPage = await page();
			assert.ok(fullPage.success, JSON.stringify(fullPage.error));
			const { nextCursor } = fullPage.data as { nextCursor: string };
			assert.ok(nextCursor);
			assert.equal((await page(nextCursor, 'full')).error?.code, 'cursorMismatch');
			assert.equal((await page('malformed')).error?.code, 'invalidCursor');
			const fullBefore = Atomics.load(counts, pageCost.controlIssue);
			const pairBefore = Atomics.load(counts, pageCost.controlPair);
			assert.equal((await issues()).length, 2);
			assert.ok(Atomics.load(counts, pageCost.controlIssue) >= fullBefore + 2, 'Счётчик видит выдачу полных замечаний');
			assert.ok(Atomics.load(counts, pageCost.controlPair) > pairBefore, 'Счётчик видит выдачу полных пар');
			assert.deepEqual(pageCosts(counts), { page: 1, coverage: 1, revision: 1, other: 0, fullIssue: 0, fullPair: 0,
				issueOrder: 1, pairOrder: 1, messages: 1, pairRows: 0 });
			const continuation = await page(nextCursor);
			assert.equal(continuation.success, true);
			assert.equal((continuation.data as { items: unknown[] }).items.length, 1);
			assert.deepEqual(pageCosts(counts), { page: 2, coverage: 2, revision: 2, other: 0, fullIssue: 0, fullPair: 0,
				issueOrder: 1, pairOrder: 1, messages: 2, pairRows: 0 }, 'Продолжение не разворачивает и не перебирает весь набор');
			await waitForDiagnostics(2);
			const panel = tree = new IssuesTreeProvider(current, context.extensionUri, 'severity');
			await waitForTree(panel, () => panel.total, total => total > 0 && total === initial.issues);

			const pool = current['pool'];
			const store = pool.storeClient;
			const failed = store?.worker, generation = store?.storeGeneration;
			const dispatcher = pool.dispatcher?.['thread'], data = current['data']?.['worker'];
			const computers = pool['slots'].map(slot => slot.instance?.worker);
			assert.ok(store && failed && dispatcher && data && computers.length && computers.every(Boolean));
			await failed.terminate();
			await store.ready();
			assert.notEqual(store.worker, failed);
			assert.ok(store.storeGeneration > generation!);
			assert.equal(pool.dispatcher?.['thread'], dispatcher);
			assert.equal(current['data']?.['worker'], data);
			assert.deepEqual(pool['slots'].map(slot => slot.instance?.worker), computers);
			assert.deepEqual(await issues(), []);
			await waitForDiagnostics(0);
			await waitForTree(panel, () => panel.total, total => total === 0);
			assert.equal((await page(nextCursor)).error?.code, 'staleCursor');
			assert.equal((await page()).error?.code, 'resultsUnavailable');
			const groups = (await current.getIssueTreeSummary('severity')).groups;
			assert.ok(groups.every(group => group.count === 0));

			const saved = deferred<ScanResult>();
			const changed = current.onDidChangeScanState(scan => {
				if (scan.projectKey === projectKey && scan.requested.mode === 'partial' && scan.pairs.length) { saved.resolve(scan); }
			});
			try {
				const document = await vscode.workspace.openTextDocument(file);
				const edit = new vscode.WorkspaceEdit();
				edit.replace(file, new vscode.Range(0, 0, 0, 'Procedure Process()'.length), 'Procedure ProcessAfterRestart()');
				assert.ok(await vscode.workspace.applyEdit(edit));
				assert.ok(await document.save());
				const result = await within(saved.promise).catch(error => { throw new Error('Проверка по сохранению после рестарта', { cause: error }); });
				assert.equal(result.status, 'completed', 'Проверка после восстановления: ' + JSON.stringify(result.errors));
				assert.equal(result.actualTargets.length, 1);
			} finally { changed.dispose(); }
			assert.deepEqual((await issues()).map(issue => issue.severity), ['hint', 'hint']);
			assert.equal((await page(nextCursor)).error?.code, 'staleCursor');
			assert.equal((await page()).error?.code, 'resultsUnavailable');
		} finally {
			setEnvironmentData('code-style-page-counts', previousCounts);
			tree?.dispose();
			await loader?.dispose();
			await service?.dispose();
			await cfg.update(key, previous, vscode.ConfigurationTarget.Global);
			await cfg.update(rules, previousRules, vscode.ConfigurationTarget.Global);
			await fs.rm(file.fsPath, { force: true });
			await cleanupTestWorkspace(storage);
		}
	});

	for (const [format, delayed] of [['designer', false], ['edt', false], ['designer', true]] as const) {
		test(`#86: пропуск наблюдения за поддержкой, ${format}, ожидающее чтение ${delayed}`, async function () {
			this.timeout(20_000);
			const projects = await Promise.all([environment(), environment()]);
			const [a, b] = projects;
			const folders = projects.map(project => ({ uri: vscode.Uri.file(project.root) }));
			const index = vscode.workspace.workspaceFolders!.length;
			const updateFolders = async (remove: number, ...added: typeof folders) => {
				await changeTestFolders(index, remove, added, within);
				await refreshProjects();
			};
			const { write: configure, restore } = globalSettings(['codeStyle.scanOnSave', 'codeStyle.projectRules', 'codeStyle.projectCheckModes']);
			const failures: unknown[] = [];
			const entered = deferred<void>(), release = deferred<void>();
			const pending: Promise<unknown>[] = [];
			let service: CodeStyleService | undefined;
			let foldersAdded = false;
			try {
				if (format === 'edt') {
					await fs.unlink(path.join(a.dir, 'Configuration.xml'));
					await a.write('src/Configuration/Configuration.mdo', '<Configuration/>');
				}
				const files = await Promise.all(projects.map((fixture, i) => fixture.write(
					i === 0 && format === 'edt' ? 'src/Catalogs/Lookup/Lookup.mdo' : 'Catalogs/Lookup.xml', '<Catalog/>')));
				const support = await Promise.all(projects.map((fixture, i) => fixture.write(i === 0 && format === 'edt'
					? 'src/Configuration/Configuration.distr' : 'Ext/ParentConfigurations.bin', '1')));
				await configure('codeStyle.scanOnSave', false);
				await configure('codeStyle.projectCheckModes', {});
				await updateFolders(0, ...folders);
				foldersAdded = true;
				const current = service = new CodeStyleService(contextFor(a.root), localMetadataPool());
				const events = current['events'];
				// All files existed before the service started. VS Code can deliver their creation events late.
				const changedFile = events['changedFile'].bind(events);
				events['changedFile'] = async (uri, created, written) => {
					if (created && projects.some(project => sameOrUnder(uri.fsPath, project.root))) { return; }
					return changedFile(uri, created, written);
				};
				const activeRule = 'common-module-type';
				const rules = Object.fromEntries(current.listRules().map(({ id }) => [id, { enabled: id === activeRule }]));
				await configure('codeStyle.projectRules', { [a.project.key]: rules, [b.project.key]: rules });
				await events['projects'].ready;
				const known = projects.map(({ project }) => events.knownProject(project.key)!);
				assert.ok(known.every(entry => entry?.watchers && !entry.gitMarkers));
				assert.equal((await current.getCheckModeState(a.root)).mode, 'all');
				const provider = current['sources'].get('metadata');
				assert.ok(provider instanceof MetadataSourceProvider);
				provider.reads.environment = async () => ({ runtime: { java: 'java', jarPath: 'test.jar', javaVersion: 25 },
					stamp: 1, support: true, current() {} });
				const physical = [0, 0];
				provider.reads.read = async (_runtime, root) => {
					const i = projectKeyOf(root) === a.project.key ? 0 : 1;
					const result = await fs.readFile(support[i], 'utf8');
					if (++physical[i] === 1 && i === 0 && delayed) { entered.resolve(); await release.promise; }
					return { exitCode: 0, stderr: '', stdout: JSON.stringify({ kind: 'Catalog', internalName: 'Lookup', comment: result }) };
				};
				const targets = await Promise.all(known.map(async ({ paths }, i) => {
					const source = paths.sourceForFile(files[i]);
					assert.equal(source?.format, i === 0 ? format : 'designer');
					assert.ok(source);
					const uri = vscode.Uri.file(files[i]).toString();
					return { ...projects[i].target, uri, sourceKind: 'metadata' as const, objectType: 'Catalog', name: 'Lookup',
						sourceKey: source.key, sourceRoot: source.root, format: source.format,
						targetKey: targetKeyOf(source, 'metadata', files[i]), metadata: { objectFile: files[i], configurationFile: source.entry,
							targetVersion: await persistedVersion(uri), schemaVersion: 'V2_17' } };
				}));
				const read = async (i: number) => (await provider.read(known[i].project, targets[i], token)).dto?.comment;
				assert.equal(await read(1), '1');
				assert.equal(await read(1), '1');
				const priorWatch = known[0].watchers;
				const otherWatch = known[1].watchers;
				let old: Promise<void> | undefined;
				if (delayed) {
					old = assert.rejects(read(0), { code: 'staleSource' });
					pending.push(old);
					void old.catch(() => {});
					await within(entered.promise);
				} else {
					assert.equal(await read(0), '1');
					await current.updateRuleSettings(a.root, [{ ruleId: activeRule, patch: { severity: 'hint' } }]);
					assert.equal(events.knownProject(a.project.key)?.watchers, priorWatch);
					assert.equal(await read(0), '1');
				}
				assert.deepEqual(physical, [1, 1]);
				await current.updateRuleSettings(a.root, [{ ruleId: activeRule, patch: { enabled: false } }]);
				assert.equal(events.knownProject(a.project.key)?.watchers, undefined);
				assert.equal(events.knownProject(a.project.key)?.gitMarkers, undefined);
				await fs.writeFile(support[0], '2');
				await current.updateRuleSettings(a.root, [{ ruleId: activeRule, patch: { enabled: true } }]);
				assert.ok(events.knownProject(a.project.key)?.watchers);
				assert.notEqual(events.knownProject(a.project.key)?.watchers, priorWatch);
				assert.equal(events.knownProject(b.project.key)?.watchers, otherWatch);
				let fresh: unknown;
				for (let attempt = 0; attempt < 3; attempt++) {
					try { fresh = await within(read(0)); break; }
					catch (error) {
						if ((error as { code?: string }).code !== 'staleSource' || attempt === 2) { throw error; }
					}
				}
				assert.equal(fresh, '2');
				const refreshedReads = physical[0];
				release.resolve();
				await old;
				assert.equal(await read(0), '2');
				assert.equal(await read(1), '1');
				assert.ok(refreshedReads >= 2 && refreshedReads <= 4);
				assert.deepEqual(physical, [refreshedReads, 1]);
			} catch (error) { failures.push(error); }
			finally {
				await finishCleanups(failures, [
					() => release.resolve(),
					() => Promise.allSettled(pending),
					() => service?.dispose(),
					restore,
					() => foldersAdded ? updateFolders(folders.length) : undefined,
					...projects.map(project => () => project.cleanup()),
				]);
			}
		});
	}

	test('#87: правило окрашивает сохранённое значение при scanOnSave, без сканирования при выключении', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(25_000);
		const root = await createTestWorkspace({ template: 'empty-project' });
		const folder = vscode.Uri.file(root), key = projectKeyOf(root);
		const index = vscode.workspace.workspaceFolders!.length;
		const name = 'General';
		const file = vscode.Uri.joinPath(folder, 'CommonModules', name + '.xml');
		const config = vscode.Uri.joinPath(folder, 'Configuration.xml');
		const uuid = randomUUID();
		const xml = (serverCall: boolean) =>
			'<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><CommonModule uuid="' + uuid + '">' +
			'<Properties><Name>' + name + '</Name><Server>true</Server><ClientOrdinaryApplication>true</ClientOrdinaryApplication>' +
			'<ExternalConnection>true</ExternalConnection><ServerCall>' + serverCall + '</ServerCall>' +
			'<ReturnValuesReuse>DontUse</ReturnValuesReuse></Properties></CommonModule></MetaDataObject>';
		const context = contextFor(root);
		const { write: set, restore } = globalSettings(['codeStyle.projectRules', 'codeStyle.scanOnSave']);
		const failures: unknown[] = [];
		const runtime = metadataRuntime(root, jar);
		let added = false, registration: vscode.Disposable | undefined, listen: vscode.Disposable | undefined;
		try {
			await fs.copyFile(fixturePath('workspace-templates', 'minimal-1c-project', 'packagedef'), path.join(root, 'packagedef'));
			await fs.mkdir(path.dirname(file.fsPath), { recursive: true });
			await fs.writeFile(file.fsPath, xml(false));
			await fs.writeFile(config.fsPath, '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20">' +
				'<Configuration><Properties><Name>ScanOnSave</Name><ScriptVariant>English</ScriptVariant></Properties>' +
				'<ChildObjects><CommonModule>' + name + '</CommonModule></ChildObjects></Configuration></MetaDataObject>');
			await setTestFolders(index, 0, { uri: folder });
			added = true;
			await set('codeStyle.projectRules', { [key]: { 'db-object-anyref-type': { enabled: false }, 'db-object-ref-non-ref-type': { enabled: false } } });
			await set('codeStyle.scanOnSave', true);
			await refreshProjects();
			registration = registerCodeStyleFeature(context);
			const service = getCodeStyleService()!;
			const target = new MetadataLeafTreeItem('main', 'modules', undefined, 'CommonModule', name,
				path.relative(root, file.fsPath), undefined, root, context.extensionUri, config.fsPath, root).presentationTarget;
			assert.ok(target);
			const state = async (expected?: 'valid' | 'error') => {
				const version = await persistedVersion(file.toString());
				const getState = () => savedPropertyDiagnostics(target, version)['commonModule.serverCall']?.state;
				if (expected === undefined || getState() === expected) { return getState(); }
				const arrived = deferred<void>();
				const sub = onMetadataPresentationChange(uris => {
					if ((!uris || uris.has(target.uri)) && getState() === expected) { arrived.resolve(); }
				});
				try {
					if (getState() !== expected) { await within(arrived.promise); }
					return getState();
				} catch (error) {
					const slice = await service.metadataSlice(target);
					throw new Error('Состояние свойств ожидалось ' + expected + ': ' + JSON.stringify(slice), { cause: error });
				} finally { sub.dispose(); }
			};
			const read = async () => {
				const result = await service.readIssueSnapshot(key);
				assert.equal(result.status, 'ready', JSON.stringify(result));
			};
			// При scanOnSave регистрация проекта уже запускает начальную проверку.
			await service['events']['projects'].ready;
			await read();
			const baseline = await service.scanProject(root);
			assert.equal(baseline.status, 'completed', JSON.stringify(baseline));
			assert.equal(await state('valid'), 'valid');
			await saveAndObserveBsl(service, file, xml(true));
			await read();
			assert.equal(await state('error'), 'error');
			await saveAndObserveBsl(service, file, xml(false));
			await read();
			assert.equal(await state('valid'), 'valid');
			await set('codeStyle.scanOnSave', false);
			let scans = 0;
			listen = service.onDidChangeScanState(scan => { if (scan.projectKey === key) { scans++; } });
			await saveAndObserveBsl(service, file, xml(true));
			assert.equal((await service.readIssueSnapshot(key)).status, 'error');
			assert.equal(await state(), undefined);
			assert.equal(scans, 0);
		} catch (error) { failures.push(error); }
		finally {
			await finishCleanups(failures, [
				() => listen?.dispose(),
				() => registration?.dispose(),
				restore,
				() => runtime.mock.restore(),
				() => stopMdSparrowResidents('now'),
				() => added ? setTestFolders(index, 1) : undefined,
				() => cleanupTestWorkspace(root),
			]);
		}
	});

	test('#87: MCP ждёт только затронутый проект при добавлении, перемещении и удалении выгрузки', async function () {
		this.timeout(45_000);
		const [a, b] = await Promise.all([environment(), environment()]);
		const folders = [a, b].map(project => ({ uri: vscode.Uri.file(project.root) }));
		const index = vscode.workspace.workspaceFolders!.length;
		const { write: set, restore } = globalSettings(['codeStyle.projectRules', 'codeStyle.scanOnSave']);
		const failures: unknown[] = [];
		const context = contextFor(a.root);
		let workspaceProjects: vscode.Disposable | undefined, service: CodeStyleService | undefined;
		const id = 'layout-refresh-r87';
		// Mocha's outer timeout does not cancel promises; reserve time for dispose and folder cleanup.
		const deadline = Date.now() + 35_000;
		const invalidated: string[][] = [];
		const wait = async <T>(step: string, operation: Promise<T>): Promise<T> => {
			let timer: NodeJS.Timeout | undefined;
			try {
				return await Promise.race([operation, new Promise<never>((_, reject) => {
					timer = setTimeout(() => {
						const states = [a, b].map(({ project: { key } }) => ({
							key, refreshing: service?.['events'].isRefreshing(key), reading: service?.['events'].isReadingFile(key),
							working: service?.['scheduler'].hasWork(key), scope: service?.['events'].knownProject(key)?.paths.roots.map(source => source.root),
						}));
						reject(new Error(step + ': ' + JSON.stringify({ invalidated, states })));
					}, Math.max(1, deadline - Date.now()));
				})]);
			} finally { clearTimeout(timer); }
		};
		const ready = async (key: string, step = key) => {
			const result = await wait('Готовность ' + step, service!.readIssueSnapshot(key));
			assert.equal(result.status, 'ready', JSON.stringify(result));
			return result;
		};
		const extra = vscode.Uri.file(path.join(a.root, 'extra'));
		const renamed = vscode.Uri.file(path.join(a.root, 'renamed'));
		const marker = vscode.Uri.joinPath(extra, 'Configuration.xml');
		const relative = 'CommonModules/Added/Ext/Module.bsl';
		const module = vscode.Uri.joinPath(extra, relative);
		try {
			for (const fixture of [a, b]) {
				await fs.copyFile(fixturePath('workspace-templates', 'minimal-1c-project', 'packagedef'),
					path.join(fixture.root, 'packagedef'));
			}
			await fs.mkdir(path.dirname(module.fsPath), { recursive: true });
			await fs.writeFile(module.fsPath, '// Additional configuration\n');
			await wait('Добавление папок', setTestFolders(index, 0, ...folders));
			registerProjectLayoutWatch(context);
			workspaceProjects = initWorkspaceProjects(context);
			await wait('Первичное обнаружение проектов', refreshProjects());
			service = new CodeStyleService(context);
			const definition = rule(id);
			service.addUserRule(definition, await bindRule(definition,
				findingBody("require('node:path').basename(require('node:url').fileURLToPath(ctx.target.uri))")));
			const disabled = Object.fromEntries(service.listRules().filter(rule => rule.id !== id).map(rule => [rule.id, { enabled: false }]));
			await set('codeStyle.projectRules', { [a.project.key]: disabled, [b.project.key]: disabled });
			await wait('Инициализация событий', service['events']['projects'].ready ?? Promise.resolve());
			for (const fixture of [a, b]) {
				await wait('Наблюдение BSL ' + fixture.root, observeBsl(service, vscode.Uri.parse(fixture.target.uri), true));
			}
			await set('codeStyle.scanOnSave', true);
			for (const fixture of [a, b]) {
				const result: ScanResult = await wait('Первичная проверка ' + fixture.root, service.scanProject(fixture.root));
				assert.equal(result.status, 'completed', JSON.stringify({ errors: result.errors, pairs: result.pairs }));
			}
			const unaffected = await ready(b.project.key);
			const expected = (paths: readonly string[]) => paths.map(file => projectKeyOf(file)).sort();
			const apply = async (action: (edit: vscode.WorkspaceEdit) => void) => {
				const edit = new vscode.WorkspaceEdit();
				action(edit);
				assert.ok(await vscode.workspace.applyEdit(edit));
			};
			const steps = [
				{ first: marker.fsPath, change: () => fs.copyFile(path.join(a.dir, 'Configuration.xml'), marker.fsPath), file: module },
				{ first: extra.fsPath, movedTo: renamed.fsPath, change: () => apply(edit => edit.renameFile(extra, renamed)), file: vscode.Uri.joinPath(renamed, relative) },
				{ first: renamed.fsPath, change: () => apply(edit => edit.deleteFile(renamed, { recursive: true })), file: undefined },
			];
			for (const { first, movedTo, change, file } of steps) {
				invalidated.length = 0;
				const before = await ready(a.project.key, 'до изменения ' + first);
				const signaled = deferred<{
					affected: Promise<boolean>;
					other: Promise<boolean>;
					next: ReturnType<typeof ready>;
				}>();
				const signal = onDidInvalidateProjectLayout(paths => {
					// A native watcher can invalidate a removed directory through its contained marker,
					// before the VS Code rename/delete event for the directory itself.
					invalidated.push(paths ? [...paths] : []);
					if (!paths?.some(changed => sameOrUnder(changed, first) ||
						(movedTo !== undefined && sameOrUnder(changed, movedTo)))) { return; }
					signal.dispose();
					const stillCurrent = (key: string, revision: string) =>
						service!.readIssueSnapshot(key, revision).then(result => result.status === 'ready');
					const reads = {
						affected: stillCurrent(a.project.key, before.snapshot.revision),
						other: stillCurrent(b.project.key, unaffected.snapshot.revision), next: ready(a.project.key, 'после изменения ' + first),
					};
					// These three reads start together. Attach failure handlers before waiting for the edit to finish.
					for (const result of Object.values(reads)) { void result.catch(() => {}); }
					signaled.resolve(reads);
				});
				try {
					await wait('Изменение ' + first, change());
					const { affected, other, next } = await wait('Событие раскладки ' + first, signaled.promise);
					assert.equal(await wait('Отзыв курсора A ' + first, affected), false, first);
					assert.equal(await wait('Курсор B ' + first, other), true, first);
					const result = await next;
					assert.notEqual(result.snapshot.revision, before.snapshot.revision);
					const issues: readonly Issue[] = (await wait('Замечания A ' + first, service!.getIssues({ projectKey: a.project.key }))).issues;
					assert.deepEqual(expected(issues.map(issue => vscode.Uri.parse(issue.location.uri).fsPath)),
						expected([vscode.Uri.parse(a.target.uri).fsPath, ...(file ? [file.fsPath] : [])]));
					assert.equal((await ready(b.project.key, 'неизменённый B ' + first)).snapshot.revision, unaffected.snapshot.revision);
				} finally { signal.dispose(); }
			}
		} catch (error) { failures.push(error); }
		finally {
			await finishCleanups(failures, [
				() => service?.dispose(),
				() => workspaceProjects?.dispose(),
				...context.subscriptions.map(subscription => () => subscription.dispose()),
				restore,
				async () => {
					// The folder event itself may have timed out after the operation was applied.
					const keys = new Set(folders.map(({ uri }) => projectKeyOf(uri.fsPath)));
					const current = vscode.workspace.workspaceFolders ?? [];
					const indices = current.flatMap((folder, position) => keys.has(projectKeyOf(folder.uri.fsPath)) ? [position] : []);
					await finishCleanups([], indices.reverse().map(position => () => changeTestFolders(position, 1, [], within)));
				},
				() => a.cleanup(),
				() => b.cleanup(),
			]);
		}
	});

	test('ID-023-04-0006/0007/0009/0010/0011/0012: жизненный цикл актуальной выдачи', async function () {
		this.timeout(45_000);
		const folder = folderUri('standalone'), otherFolder = folderUri('minimal-1c-project');
		const root = folder.fsPath, other = otherFolder.fsPath, key = projectKeyOf(root), otherKey = projectKeyOf(other);
		const suffix = randomUUID();
		const file = vscode.Uri.joinPath(folder, 'task23-check-' + suffix + '.bsl');
		const skip = vscode.Uri.joinPath(folder, 'task23-skip-' + suffix + '.bsl');
		const missing = vscode.Uri.joinPath(folder, 'task23-missing-' + suffix + '.bsl');
		const related = vscode.Uri.joinPath(folder, 'task23-related-' + suffix + '.txt');
		const { write: save, restore } = globalSettings(['codeStyle.scanOnSave', 'codeStyle.projectRules', 'codeStyle.projectDisabledSources', 'codeStyle.projectCheckModes', 'codeStyle.enabled']);
		const failures: unknown[] = [];
		const id = 'task23-snapshot-probe';
		const overrides = Object.fromEntries(builtinRules.map(rule => [rule.id, { enabled: false }]));
		let gate: { entered: ReturnType<typeof deferred<void>>; continue: ReturnType<typeof deferred<void>> } | undefined;
		let service: CodeStyleService | undefined;
		let scans: vscode.Disposable | undefined;
		const context = contextFor(root);
		const definition = rule(id, { requires: ['read', 'readRelated'] });
		const binding = await bindRule(definition, `
			const name = require('node:path').basename(require('node:url').fileURLToPath(ctx.target.uri));
			if (name === ${JSON.stringify(path.basename(skip.fsPath))}) {
				if ((await ctx.read()).text.includes('Changed()')) { throw Error('Task 23: ошибка необслуженной цели'); }
				const dependency = await ctx.readRelated(${JSON.stringify(related.toString())});
				if (!dependency.text.includes('apply')) { return { status: 'skipped' }; }
			} else if (name !== ${JSON.stringify(path.basename(file.fsPath))}) { return []; }
			${findingBody("'Нарушение ' + name")}
		`);
		const read = (rootKey = key, revision?: string) => service!.readIssueSnapshot(rootKey, revision);
		const ready = async (rootKey = key, revision?: string) => {
			const result = await read(rootKey, revision);
			assert.equal(result.status, 'ready', JSON.stringify(result));
			const { issues } = await service!.getIssues({ projectKey: rootKey }, { includeScans: false });
			return { ...result.snapshot, issues };
		};
		const code = async (rootKey = key, revision?: string) => {
			const result = await read(rootKey, revision);
			assert.equal(result.status, 'error', JSON.stringify(result));
			return result.code;
		};
		try {
			await save('codeStyle.scanOnSave', false);
			await save('codeStyle.projectRules', { [key]: overrides, [otherKey]: overrides });
			await save('codeStyle.projectDisabledSources', {});
			await save('codeStyle.projectCheckModes', {});
			await save('codeStyle.enabled', true);
			await Promise.all([
				...[file, skip].map(uri => fs.writeFile(uri.fsPath, 'Procedure Test()\nEndProcedure\n')),
				fs.writeFile(related.fsPath, 'skip'),
			]);
			await listCandidates();
			service = new CodeStyleService(context);
			service.addUserRule(definition, binding);
			const pool = service['pool'];
			const submit = pool.submit.bind(pool);
			pool.submit = async (...args) => {
				if (gate) { gate.entered.resolve(); await gate.continue.promise; }
				return submit(...args);
			};
			const states: ScanResult[] = [];
			scans = service.onDidChangeScanState(result => { states.push(result); });
			const initial = await service.dispatch('listIssues', { action: 'listIssues', filters: { sourceKeys: ['unconfirmed'] } }, root);
			assert.equal(initial.error?.code, 'resultsUnavailable');
			assert.equal(states.length, 0);
			// The service starts after creation; also deliver the reader's first dependency before the baseline.
			const release = service['store'].retainInput(key, canonicalFileUri(related.toString()));
			try { await Promise.all([file, skip, related].map(uri => observeBsl(service!, uri, true))); }
			finally { release(); }
			const partial = await service.scanFiles(root, [file.toString()]);
			assert.equal(partial.status, 'completed', JSON.stringify(partial));
			assert.equal(await code(), 'resultsUnavailable');
			const full = await service.scanProject(root);
			assert.equal(full.status, 'completed', JSON.stringify(full));
			const baseline = await ready();
			assert.equal(baseline.issues.length, 1);
			await service['events']['changedFile'](skip, true);
			assert.equal((await ready()).revision, baseline.revision);
			assert.equal((await service.scanProject(other)).status, 'noApplicableRules');
			assert.equal((await ready(otherKey)).issues.length, 0);
			assert.equal((await ready()).revision, baseline.revision);

			for (let index = 0; index < 102; index++) {
				const processed = await service.scanFiles(root, [file.toString()], [id]);
				assert.equal(processed.status, 'completed');
			}
			assert.ok(!(await service.getScanState({ projectKey: key })).scans.some(scan => scan.requested.mode === 'full'));
			assert.deepEqual((await ready()).issues.map(issue => issue.id), baseline.issues.map(issue => issue.id));

			await save('codeStyle.scanOnSave', true);
			const current = await ready();
			await ready(otherKey);
			const before = states.length;
			const unchanged = { action: 'setRules', changes: [{ ruleIds: [id], enabled: true }] };
			assert.equal((await service.dispatch('setRules', unchanged, root)).success, true);
			const observed = await ready();
			await service['events']['changedFile'](file);
			notifyProjectLayoutChanged({ projects: false }, [file.fsPath]);
			assert.equal((await ready()).revision, observed.revision);
			assert.deepEqual(states.slice(before).filter(state => state.projectKey === key), []);
			assert.equal(current.revision, observed.revision);

			const dependency = await vscode.workspace.openTextDocument(related);
			const editRelated = new vscode.WorkspaceEdit();
			editRelated.insert(related, new vscode.Position(0, 0), 'apply\n');
			assert.ok(await vscode.workspace.applyEdit(editRelated));
			assert.equal(dependency.isDirty, true);
			assert.equal((await read()).status, 'error');
			assert.ok(await dependency.save());
			await service['events']['changedFile'](related);
			assert.equal((await ready()).issues.length, 2);

			await save('codeStyle.projectRules', { [key]: { ...overrides, [id]: { severity: 'hint' } }, [otherKey]: overrides });
			assert.equal((await ready()).issues[0].severity, 'hint');
			assert.equal((await service.dispatch('setRules', { action: 'setRules',
				changes: [{ ruleIds: [id], enabled: false }] }, root)).success, true);
			const disabledRule = await ready();
			assert.deepEqual(disabledRule.issues, []);
			// Change the semantic revision so re-enabling requires a fresh Worker result.
			await save('codeStyle.projectRules', { [key]: { ...overrides, [id]: { enabled: false, severity: 'error' } }, [otherKey]: overrides });
			const disabledRevision = (await ready()).revision;
			gate = { entered: deferred(), continue: deferred() };
			assert.equal((await service.dispatch('setRules', unchanged, root)).success, true);
			let finished = false;
			const waiting = ready().then(result => { finished = true; return result; });
			await within(gate.entered.promise);
			const page = service.dispatch('listIssues', { action: 'listIssues', limit: 1 }, root);
			assert.equal(await code(key, disabledRevision), 'staleCursor');
			assert.equal(finished, false);
			assert.equal((await service.dispatch('setRules', unchanged, root)).success, true);
			gate.continue.resolve();
			const updated = await waiting;
			assert.equal(updated.issues[0].severity, 'error');
			const answer = await page;
			assert.equal(answer.success, true, JSON.stringify(answer.error));
			assert.equal(answer.incomplete, false);
			assert.equal((answer.data as { total: number }).total, updated.issues.length);
			gate = undefined;
			const refreshed = await ready();

			await saveAndObserveBsl(service, skip, 'Procedure Changed()\nEndProcedure\n');
			const errored = await read();
			assert.equal(errored.status, 'error', JSON.stringify(errored));
			assert.match(errored.message, /ошибка необслуженной цели/);
			assert.equal(await code(key, refreshed.revision), 'staleCursor');
			assert.equal((await service.scanFiles(root, [file.toString()], [id])).status, 'completed');
			assert.equal((await read()).status, 'error');
			await saveAndObserveBsl(service, skip, 'Procedure Recovered()\nEndProcedure\n');
			assert.equal((await ready()).issues.length, 2);

			await service['events']['changedFile'](missing);
			assert.equal(await code(), 'sourceReadFailed');
			await saveAndObserveBsl(service, missing, 'Procedure Created()\nEndProcedure\n', true);
			assert.equal((await ready()).issues.length, 2);

			const document = await vscode.workspace.openTextDocument(file);
			const dirty = new vscode.WorkspaceEdit();
			dirty.insert(file, new vscode.Position(0, 0), '// Изменение\n');
			assert.ok(await vscode.workspace.applyEdit(dirty));
			assert.equal(document.isDirty, true);
			const unsaved = await read();
			assert.equal(unsaved.status, 'error', JSON.stringify(unsaved));
			assert.match(unsaved.message, /сохран/i);
			assert.ok(await document.save());
			await service['events']['changedFile'](file);
			assert.equal((await ready()).issues.length, 2);

			const edit = new vscode.WorkspaceEdit();
			edit.deleteFile(skip);
			assert.ok(await vscode.workspace.applyEdit(edit));
			await service['events']['deleted'](skip);
			const deleted = await ready();
			assert.equal(deleted.issues.length, 1);
			const { sources } = await service.getSourceSettingsState(root);
			const sourceChanges = { action: 'setSources', changes: sources.map(source => ({ sourceKeys: [source.sourceKey], enabled: false })) };
			assert.equal((await service.dispatch('setSources', sourceChanges, root)).success, true);
			assert.deepEqual((await ready()).issues, []);
			assert.equal(await code(key, deleted.revision), 'staleCursor');
			await save('codeStyle.projectRules', { [key]: { [id]: { severity: 'invalid-severity' } }, [otherKey]: overrides });
			assert.equal(await code(), 'invalidSettings');
			await save('codeStyle.projectRules', { [key]: overrides, [otherKey]: overrides });
			await save('codeStyle.enabled', false);
			assert.deepEqual((await ready()).issues, []);
			const disabled = (await ready()).revision;
			await service.dispose();
			service = new CodeStyleService(context);
			assert.equal(await code(key, disabled), 'staleCursor');
		} catch (error) { failures.push(error); }
		finally {
			await finishCleanups(failures, [
				() => gate?.continue.resolve(),
				() => scans?.dispose(),
				() => service?.dispose(),
				restore,
				...[file, skip, missing, related].map(uri => () => fs.rm(uri.fsPath, { force: true })),
			]);
		}
	});

	for (const scanOnSave of [false, true]) {
		test('ID-042-03-0001/10-0002: появление XML для двух правил БСП в панели и MCP, scanOnSave=' + scanOnSave, async function () {
			this.timeout(15_000);
			const folder = folderUri('standalone'), root = folder.fsPath, key = projectKeyOf(root);
			const name = 'Late' + randomUUID().replaceAll('-', '');
			const moduleDir = vscode.Uri.joinPath(folder, 'CommonModules', name);
			const file = vscode.Uri.joinPath(moduleDir, 'Ext', 'Module.bsl');
			const xml = vscode.Uri.joinPath(folder, 'CommonModules', name + '.xml');
			const neighbor = vscode.Uri.joinPath(folder, 'CommonModules', name + 'Neighbor', 'Ext', 'Module.bsl');
			const neighborXml = vscode.Uri.joinPath(folder, 'CommonModules', name + 'Neighbor.xml');
			const ids = ['bsp-reuse', 'bsp-predefined-values'];
			const cfg = vscode.workspace.getConfiguration('1c-platform-tools');
			const rules = 'codeStyle.projectRules', auto = 'codeStyle.scanOnSave';
			const previous = cfg.inspect(rules)?.globalValue, previousAuto = cfg.inspect(auto)?.globalValue;
			const storage = await createTestWorkspace({ template: 'empty-project' });
			const context = contextFor(root);
			const supplied: string[] = [];
			let service: CodeStyleService | undefined, loader: UserRuleLoader | undefined, tree: IssuesTreeProvider | undefined;
			try {
				await cfg.update(auto, scanOnSave, vscode.ConfigurationTarget.Global);
				await cfg.update(rules, { [key]: {
					...Object.fromEntries(builtinRules.map(rule => [rule.id, { enabled: false }])),
					[ids[1]]: { severity: 'hint' },
				} }, vscode.ConfigurationTarget.Global);
				await listCandidates();
				service = new CodeStyleService(context, localMetadataPool());
				const source = service['sources'].get('bsl')!;
				source.readCommonModuleFlags = readClientFlags;
				source.readMetadataProperties = await messageProviderMetadata('designer',async (relative,text='')=>{
					const destination = path.join(root,relative);
					await fs.mkdir(path.dirname(destination),{recursive:true});
					await fs.writeFile(destination,text,{flag:'wx'});
					supplied.push(destination);
					return destination;
				});
				loader = new UserRuleLoader(new UserRuleStorage(vscode.Uri.file(storage)), service);
				for (const id of ids) {
					const script = vscode.Uri.file(fixturePath('../../../user-rules', id + '.js'));
					assert.equal((await loader.importScript(script)).status, 'added');
				}
				await service['events']['projects'].ready;
				// Deliver creation explicitly so delayed native events from other tests cannot invalidate the full scan.
				service['events'].knownProject(key)!.watchers?.dispose();
				await fs.mkdir(path.dirname(file.fsPath), { recursive: true });
				await fs.writeFile(file.fsPath, 'Message("😀"); Message("hello");\nPredefinedValue("Catalog.X.Default");');
				await fs.mkdir(path.dirname(neighbor.fsPath), { recursive:true });
				await fs.writeFile(neighbor.fsPath, 'Message("neighbor"); Message("again");');
				await fs.writeFile(neighborXml.fsPath,'<CommonModule/>');
				const full = await service.scanProject(root);
				assert.equal(full.status, 'partial', JSON.stringify(full.errors));
				const unchecked=full.pairs.filter(pair=>pair.unchecked?.length);
				assert.deepEqual(unchecked.map(pair=>pair.ruleId),[ids[1]]);
				const initial = (await service.getIssues({ projectKey: key })).issues;
				assert.equal(initial.length, 2);
				const other = initial.filter(issue => canonicalFileUri(issue.location.uri) === canonicalFileUri(neighbor.toString()));
				assert.equal(other.length,2);
				const targetKey = unchecked[0].targetKey;
				const page = (cursor?: string) => service!.dispatch('listIssues', {
					action: 'listIssues', detail: 'full', filters: { ruleIds: ids }, limit: 1, ...(cursor && { cursor }),
				}, root);
				const counts = pageCounters();
				const phase = new AsyncLocalStorage<boolean>();
				const restoreCounts = observePageCosts(counts, () => phase.getStore() === true);
				let nextCursor: string;
				try {
					const control = await service.getIssues({ projectKey: key }, { includeScans: false });
					assert.equal(control.issues.length, 2);
					assert.ok(counts[pageCost.controlIssue] >= 2);
					assert.ok(control.pairStates.filter(pair => pair.status === 'completed' && !pair.stale).length > 1);
					assert.ok(counts[pageCost.controlPair] >= control.pairStates.length);
					const first = await phase.run(true, () => page());
					assert.equal(first.success, true, JSON.stringify(first.error));
					assert.equal(counts[pageCost.pairRows], 1);
					nextCursor = (first.data as { nextCursor: string }).nextCursor;
					assert.ok(nextCursor);
					const second = await phase.run(true, () => page(nextCursor));
					assert.equal(second.success, true);
					assert.equal((second.data as { items: unknown[] }).items.length, 1);
					// Local readiness does a final isCurrent check after each projection.
					assert.deepEqual(pageCosts(counts), { page: 2, coverage: 4, revision: 4, other: 0, fullIssue: 0, fullPair: 0,
						issueOrder: 1, pairOrder: 1, messages: 2, pairRows: 1 });

					const missing = await phase.run(true, () => service!.dispatch('getIssueDetails', {
						action: 'getIssueDetails', issueIds: ['erased-b', 'erased-a'],
					}, root));
					assert.equal(missing.success, true, JSON.stringify(missing.error));
					assert.equal(missing.incomplete, false);
					assert.deepEqual(missing.data, { status: 'ready', projectKey: key, checkMode: 'all',
						total: 0, items: [], rules: {}, hasMore: false, notFoundIds: ['erased-a', 'erased-b'] });
					assert.equal(counts[pageCost.pairOrder], 1);
					assert.equal(counts[pageCost.pairRows], 1);

					const reasons = await phase.run(true, () => service!.dispatch('listIssues', {
						action: 'listIssues', filters: { ruleIds: [ids[1]] },
					}, root));
					assert.equal(reasons.success, true, JSON.stringify(reasons.error));
					assert.equal(reasons.incomplete, true);
					assert.deepEqual(reasons.data, { status: 'ready', projectKey: key, checkMode: 'all',
						total: 0, items: [], rules: {}, hasMore: false, uncheckedTotal: 1, unchecked: [{
							ruleId: ids[1], targetKey, sourceKey: unchecked[0].sourceKey, code: 'common-module-flags',
							reason: 'Не подтверждены контексты выполнения общего модуля.',
						}] });
					assert.equal(counts[pageCost.pairOrder], 2);
					assert.equal(counts[pageCost.pairRows], 2);
				} finally { restoreCounts(); }
				tree = new IssuesTreeProvider(service, context.extensionUri, 'severity');
				const panel = () => tree!.getChildren().flatMap(group => tree!.getChildren(group))
					.flatMap(rule => tree!.getChildren(rule)).flatMap(file => childrenOfKind(tree!, 'issue', file)).map(node => node.issue);
				assert.equal(panel().length, initial.length);
				const runs = new Map<string, ScanResult>();
				service.onDidChangeScanState(scan => { if (scan.projectKey === key) { runs.set(scan.runId, scan); } });
				await saveAndObserveBsl(service, xml,
					'<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><CommonModule uuid="' + randomUUID() + '">' +
						'<Properties><Name>' + name + '</Name><ClientManagedApplication>true</ClientManagedApplication>' +
						'<Server>false</Server><ExternalConnection>false</ExternalConnection><ClientOrdinaryApplication>false</ClientOrdinaryApplication>' +
						'</Properties></CommonModule></MetaDataObject>', true);
				assert.equal((await page(nextCursor)).error?.code, 'staleCursor');
				if (!scanOnSave) {
					assert.deepEqual(panel(), other);
					assert.equal((await page()).error?.code, 'resultsUnavailable');
					assert.equal(runs.size, 0);
					const repeat = await service.scan({ projectRoot: root, mode: 'partial', targetKeys: [targetKey], ruleIds: ids });
					assert.equal(repeat.status, 'completed', JSON.stringify(repeat.errors));
				}
				const snapshot = await service.readLocalIssueSnapshot(key);
				assert.equal(snapshot.status, 'ready', JSON.stringify(snapshot));
				assert.equal(snapshot.snapshot.targets.size, 2);
				const current = snapshot.snapshot.issues;
				assert.deepEqual(current.filter(issue => other.some(prior=>prior.id===issue.id)), other);
				assert.deepEqual(current.filter(issue => issue.ruleId === ids[1]).map(issue => issue.severity), ['hint']);
				assert.equal(current.length, 5);
				const visible = panel();
				assert.equal(visible.length, current.length);
				assert.deepEqual(new Set(visible), new Set(current));
				const expected = current.filter(issue => issue.targetKey === targetKey).sort((a, b) =>
					a.location.range.start.line - b.location.range.start.line || a.location.range.start.character - b.location.range.start.character);
				assert.deepEqual(expected.map(issue => issue.ruleId), [ids[0], ids[0], ids[1]]);
				assert.equal(expected[1].location.range.start.character, 'Message("😀"); '.length);
				let cursor: string | undefined;
				for (const issue of [...expected, ...other]) {
					const result = await page(cursor);
					assert.equal(result.success, true, JSON.stringify(result.error));
					const { items, nextCursor } = result.data as {
						items: { issueId: string; message: string; range: { start: { column: number } } }[];
						nextCursor?: string;
					};
					assert.deepEqual(items.map(item => [item.issueId, item.message, item.range.start.column]),
						[[issue.id, issue.message, issue.location.range.start.character + 1]]);
					cursor = nextCursor;
				}
				assert.equal(cursor, undefined);
				assert.equal(runs.size, 1);
				const [run] = runs.values();
				assert.equal(run.requested.mode, 'partial');
				assert.deepEqual(run.pairs.map(pair => [pair.targetKey, pair.ruleId, pair.status]),
					[[targetKey, ids[1], 'completed'], [targetKey, ids[0], 'completed']]);
			} finally {
				tree?.dispose();
				loader?.dispose();
				await service?.dispose();
				await cfg.update(rules, previous, vscode.ConfigurationTarget.Global);
				await cfg.update(auto, previousAuto, vscode.ConfigurationTarget.Global);
				await fs.rm(moduleDir.fsPath, { recursive: true, force: true });
				await fs.rm(xml.fsPath, { force: true });
				await fs.rm(path.dirname(path.dirname(neighbor.fsPath)), {recursive:true,force:true});
				await fs.rm(neighborXml.fsPath,{force:true});
				for (const location of supplied) { await fs.rm(location,{force:true}); }
				await cleanupTestWorkspace(storage);
			}
		});
	}

	test('ID-023-04-0008/0010: режим Git без панели обрабатывает переход, ошибку, восстановление и commit', async function () {
		this.timeout(30_000);
		const root = folderUri('standalone').fsPath, other = folderUri('minimal-1c-project').fsPath;
		const key = projectKeyOf(root), modes = 'codeStyle.projectCheckModes', auto = 'codeStyle.scanOnSave';
		const cfg = vscode.workspace.getConfiguration('1c-platform-tools');
		const previous = cfg.inspect(modes)?.globalValue, previousAuto = cfg.inspect(auto)?.globalValue;
		const isolation = ['codeStyle.enabled', 'codeStyle.rules', 'codeStyle.projectRules', 'codeStyle.projectDisabledSources', 'codeStyle.categories'];
		const previousIsolation = isolation.map(name => cfg.inspect(name)?.globalValue);
		const repository = { key, root }, updates = new vscode.EventEmitter<GitStatusResult>();
		const clean: GitStatusResult = { state: 'available', snapshot: { repository, head: '1', branch: 'main', paths: new Map() } };
		const unavailable = { state: 'unavailable', reason: 'Git недоступен' } as const;
		let status: GitStatusResult = clean, available = false, reads = 0;
		const gate = deferred<void>();
		let pauseStatus = true;
		const git: CheckModeGit = {
			discover: async () => ({ repositories: available ? [repository] : [],
				failures: available ? [] : [{ path: root, reason: unavailable.reason }] }),
			status: async () => {
				reads++;
				if (pauseStatus) { await gate.promise; }
				updates.fire(status);
				return status;
			},
			watch: (_repo, listener) => updates.event(listener), pending: () => false, invalidate() {}, dispose() {},
		};
		let service: CodeStyleService | undefined;
		try {
			for (const [index, value] of [true, {}, {}, {}, {}].entries()) {
				await cfg.update(isolation[index], value, vscode.ConfigurationTarget.Global);
			}
			await cfg.update(auto, false, vscode.ConfigurationTarget.Global);
			await cfg.update(modes, {}, vscode.ConfigurationTarget.Global);
			await listCandidates();
			service = new CodeStyleService(contextFor(root), undefined, undefined, git);
			assert.equal((await service.getCheckModeState(root)).mode, 'all');
			await service.updateCheckMode(root, 'changes');
			await service['modes'].waitForBackground({ projectRoot: root, mode: 'full' });
			assert.equal((await service.getCheckModeState(root)).reason, unavailable.reason);
			assert.equal(reads, 0);
			const unavailableRead = await service.readIssueSnapshot(key);
			assert.equal(unavailableRead.status, 'error');
			assert.match(unavailableRead.message, /Git недоступен/);
			await service.updateCheckMode(root, 'all');
			available = true;
			await service.updateCheckMode(root, 'changes');
			let settled = false;
			const read = service.readIssueSnapshot(key).then(answer => { settled = true; return answer; });
			await new Promise(resolve => setTimeout(resolve, 70));
			assert.equal(settled, false);
			pauseStatus = false;
			gate.resolve();
			const confirmed = await read;
			assert.equal(confirmed.status, 'ready', JSON.stringify(confirmed));
			assert.deepEqual((await service.getIssues({ projectKey: key })).issues, []);
			await service['modes'].waitForBackground({ projectRoot: root, mode: 'full' });
			assert.equal((await service.getCheckModeState(root)).clean, true);
			const before = reads;
			await service.updateCheckMode(root, 'changes');
			assert.equal(reads, before);
			assert.equal((await service.readIssueSnapshot(key, confirmed.snapshot.revision)).status, 'ready');
			status = { state: 'available', snapshot: { ...clean.snapshot, branch: 'feature', head: '2' } };
			updates.fire(status);
			const stale = await service.readIssueSnapshot(key, confirmed.snapshot.revision);
			assert.equal(stale.status, 'error', JSON.stringify(stale));
			assert.equal(stale.code, 'staleCursor');
			const scope = { projectKey: key };
			assert.equal((await service.getScanState(scope)).complete, true);
			status = { state: 'error', reason: 'тайм-аут Git' };
			updates.fire(status);
			assert.equal((await service.getScanState(scope)).complete, false);
			assert.equal((await service.getScanState(scope)).errors[0]?.message, 'тайм-аут Git');
			assert.equal((await service.getCheckModeState(root)).mode, 'changes');
			status = clean;
			updates.fire(status);
			assert.equal((await service.getScanState(scope)).complete, true);
			assert.equal((await service.getCheckModeState(other)).mode, 'all');
			await service.dispose();
			await assert.rejects(service.updateCheckMode(root, 'all'), /завершил/);
			service = new CodeStyleService(contextFor(root), undefined, undefined, git);
			available = false;
			await service.getCheckModeState(root);
			await service['modes'].waitForBackground({ projectRoot: root, mode: 'full' });
			assert.equal((await service.getCheckModeState(root)).gitState, 'error');
			await service.updateCheckMode(root, 'all');
			assert.equal((await service.getCheckModeState(root)).mode, 'all');
			await cfg.update(modes, { [key]: 'changes' }, vscode.ConfigurationTarget.Global);
			await service.getCheckModeState(root);
			await service['modes'].waitForBackground({ projectRoot: root, mode: 'full' });
			assert.equal((await service.getCheckModeState(root)).reason, unavailable.reason);
			await assert.rejects(service.updateCheckMode(root + '-unknown', 'all'), /Проект/);
		} finally {
			gate.resolve();
			await service?.dispose();
			updates.dispose();
			await cfg.update(modes, previous, vscode.ConfigurationTarget.Global);
			await cfg.update(auto, previousAuto, vscode.ConfigurationTarget.Global);
			for (const [index, value] of previousIsolation.entries()) {
				await cfg.update(isolation[index], value, vscode.ConfigurationTarget.Global);
			}
		}
	});
	test('ID-020-08-0015: выбор источника через сервис и settings.json действует до следующего запуска без открытой панели', async function () {
		this.timeout(30_000);
		const root = folderUri('standalone').fsPath, other = folderUri('minimal-1c-project').fsPath;
		const cfg = vscode.workspace.getConfiguration('1c-platform-tools');
		const key = 'codeStyle.projectDisabledSources', previous = cfg.inspect(key)?.globalValue;
		const auto = cfg.inspect('codeStyle.scanOnSave')?.globalValue;
		const master = cfg.inspect('codeStyle.enabled')?.globalValue;
		const context = contextFor(root);
		let service: CodeStyleService | undefined;
		const subscriptions: vscode.Disposable[] = [];
		let timer: NodeJS.Timeout | undefined;
		try {
			await cfg.update('codeStyle.scanOnSave', false, vscode.ConfigurationTarget.Global);
			await cfg.update(key, {}, vscode.ConfigurationTarget.Global);
			await listCandidates();
			service = new CodeStyleService(context);
			const { sources: [primary], projectKey } = await service.getSourceSettingsState(root);
			assert.ok(primary.primary && primary.enabled);
			const before = await service.getSourceSettingsState(other);
			await assert.rejects(service.updateSourceSettings(other, [{ sourceKey: primary.sourceKey, enabled: false }]),
				(error: Error) => error.message.includes('Неизвестный источник Code Style') && error.message.includes(primary.sourceKey));
			await assert.rejects(service.getSourceSettingsState(root + '-missing'), /Проект отсутствует среди известных проектов и кандидатов/);
			assert.deepEqual(cfg.inspect(key)?.globalValue, {});
			assert.deepEqual(await service.getSourceSettingsState(other), before);
			const events: string[] = [];
			service.onDidChangeSettings(event => events.push(event.projectKey), undefined, subscriptions);
			const change = [{ sourceKey: primary.sourceKey, enabled: false }];
			await service.updateSourceSettings(root, change);
			await service.updateSourceSettings(root, change);
			assert.deepEqual(await service.getSourceSettingsState(other), before);
			assert.deepEqual(events, [projectKey]);
			assert.deepEqual(cfg.inspect(key)?.globalValue, { [projectKey]: [primary.sourceKey] });
			await service.dispose();
			await assert.rejects(service.updateSourceSettings(root, []), /завершил/);
			await assert.rejects(service.getSourceSettingsState(root), /завершил/);
			service = new CodeStyleService(context);
			assert.equal((await service.getSourceSettingsState(root)).sources[0].enabled, false);
			const empty = await service.scanProject(root);
			assert.equal(empty.status, 'noApplicableRules');
			assert.deepEqual(empty.inventorySources, []);
			await cfg.update('codeStyle.enabled', false, vscode.ConfigurationTarget.Global);
			const refreshed = deferred<void>();
			service.onDidChangeSettings(event => { if (event.projectKey === projectKey) { refreshed.resolve(); } }, undefined, subscriptions);
			await cfg.update(key, {}, vscode.ConfigurationTarget.Global);
			await Promise.race([refreshed.promise, new Promise<void>((_, reject) => {
				timer = setTimeout(() => reject(new Error('Сервис не сообщил об изменении источников в settings.json.')), 5000);
			})]);
			assert.equal((await service.getSourceSettingsState(root)).sources[0].enabled, true);
		} finally {
			clearTimeout(timer);
			for (const sub of subscriptions) { sub.dispose(); }
			await service?.dispose();
			await cfg.update(key, previous, vscode.ConfigurationTarget.Global);
			await cfg.update('codeStyle.enabled', master, vscode.ConfigurationTarget.Global);
			await cfg.update('codeStyle.scanOnSave', auto, vscode.ConfigurationTarget.Global);
		}
	});
	test('ID-023-04-0008 / ID-020-08-0011/0026/0032/0034: Весовая, частичный Git, область проверки, замена скрипта и входные байты', async function () {
		this.timeout(40_000);
		const f = await task20Project();
		const workspaceFile = vscode.workspace.workspaceFile;
		assert.ok(workspaceFile?.scheme === 'file');
		const workspaceBytes = await fs.readFile(workspaceFile.fsPath);
		const { write: save, restore } = globalSettings(['codeStyle.projectCheckModes', 'codeStyle.projectDisabledSources', 'codeStyle.projectRules', 'codeStyle.scanOnSave']);
		const failures: unknown[] = [];
		const parent = projectKeyOf(f.parent), standalone = projectKeyOf(f.standalone);
		const extra = f.extras[0], broken = f.extras[1];
		const id = 'task20-workspace-script', neighbor = 'task20-neighbor';
		const enabled = { [id]: { enabled: true }, [neighbor]: { enabled: true } };
		const runnerLog = path.join(f.directory, 'runner.jsonl');
		const sources = [f.primary, ...f.extensions, ...f.extras, f.standalone];
		const touched = sources.flatMap(root => [f.marker(root), f.module(root)]);
		const folders = [f.parent, f.standalone].map(root => ({ uri: vscode.Uri.file(root) }));
		const index = vscode.workspace.workspaceFolders!.length;
		const setFolders = async (remove: number, ...added: typeof folders) => {
			await setTestFolders(index, remove, ...added);
			await refreshProjects();
		};
		let added = false, service: CodeStyleService | undefined, loader: UserRuleLoader | undefined;
		const enabledChecks = async () => (await fs.readFile(runnerLog, 'utf8')).trim().split('\n').map(row => {
			const [version, projectKey, uri] = JSON.parse(row) as [string, string, string];
			return [version, projectKey, canonicalFileUri(uri)];
		});
		const writeScript = async (version: string) => {
			const uri = vscode.Uri.file(path.join(f.directory, version + '.js'));
			const definition = rule(id, { title: version, defaultEnabled: false });
			await fs.writeFile(uri.fsPath, `module.exports = {
				...${JSON.stringify(definition)}, check({project, target}) {
					require('node:fs').appendFileSync(${JSON.stringify(runnerLog)}, JSON.stringify([${JSON.stringify(version)}, project.key, target.uri]) + '\\n');
					return [{message: ${JSON.stringify(version)}, location: {uri: target.uri,
						range: {start: {line: 0, character: 0}, end: {line: 0, character: 1}}}}];
				} };`);
			return uri;
		};
		const awaitScan = (predicate: (result: ScanResult) => boolean) => {
			const completed = deferred<ScanResult>();
			const sub = service!.onDidChangeScanState(result => {
				if (result.status !== 'queued' && result.status !== 'running' && predicate(result)) { completed.resolve(result); }
			});
			return { promise: completed.promise, dispose: () => sub.dispose() };
		};
		const awaitMode = (predicate: (state: CheckModeState) => boolean) => {
			const changed = deferred<CheckModeState>();
			const sub = service!.onDidChangeSettings(event => {
				if (event.projectKey === parent) {
					void service!.getCheckModeState(f.parent).then(state => { if (predicate(state)) { changed.resolve(state); } });
				}
			});
			return { promise: changed.promise, dispose: () => sub.dispose() };
		};
		try {
			await Promise.all([f.primary, extra].map(initGit));
			await fs.writeFile(path.join(broken, '.git'), 'invalid gitfile');
			await git(extra, 'add', '.');
			await git(extra, 'commit', '-m', 'baseline');
			await fs.appendFile(f.module(extra), '\n// Незакоммиченный модуль.\n');
			const bytes = await Promise.all(touched.map(file => fs.readFile(file)));
			await save('codeStyle.scanOnSave', false);
			await save('codeStyle.projectCheckModes', { [parent]: 'changes' });
			await save('codeStyle.projectDisabledSources', {});
			await save('codeStyle.projectRules', { [parent]: enabled, [standalone]: enabled });
			await setFolders(0, ...folders);
			added = true;
			const context = { ...createMockExtensionContext(f.directory, f.directory), extensionUri: createMockExtensionContext().extensionUri };
			service = new CodeStyleService(context, undefined, undefined, await fixtureGitProvider(f.directory));
			loader = new UserRuleLoader(new UserRuleStorage(context.globalStorageUri), service);
			const version1 = await writeScript('old'), version2 = await writeScript('new');
			assert.equal((await loader.importScript(version1)).status, 'added');
			const neighborRule = rule(neighbor, { defaultEnabled: false });
			const neighborLog = path.join(f.directory, 'neighbor.log');
			service.addUserRule(neighborRule, await bindRule(neighborRule, `
				require('node:fs').appendFileSync(${JSON.stringify(neighborLog)}, '1');
				${findingBody("'Соседнее правило'")}
			`));
			const initial = await service.scanProject(f.parent, [id, neighbor]);
			assert.equal(initial.status, 'partial', JSON.stringify(initial.errors));
			assert.equal((await service.getCheckModeState(f.parent)).gitState, 'partial');
			const partial = await service.readIssueSnapshot(parent);
			assert.equal(partial.status, 'error');
			assert.ok(partial.errors?.some(error => error.repositoryRoot || error.path));
			assert.deepEqual(new Set((await enabledChecks()).map(row => row[2])),
				new Set([f.primary, extra].map(root => canonicalFileUri(vscode.Uri.file(f.module(root)).toString()))));
			assert.equal((await service.scanProject(f.standalone, [id, neighbor])).status, 'completed');
			const otherIssue = (await service.getIssues({ projectKey: standalone, ruleId: neighbor })).issues;
			assert.equal(otherIssue.length, 1);
			const before = await service.getSourceSettingsState(f.parent);
			const chosen = before.sources.find(source => source.entry === f.marker(extra)) ??
				before.sources.find(source => projectKeyOf(source.root) === projectKeyOf(extra));
			assert.ok(chosen);
			await service.updateSourceSettings(f.parent, before.sources.map(source => ({ sourceKey: source.sourceKey, enabled: false })));
			assert.deepEqual((await service.getIssues({ projectKey: parent })).issues, []);
			const noSources = await service.readIssueSnapshot(parent);
			assert.equal(noSources.status, 'ready', JSON.stringify(noSources));
			assert.equal((await service.scanProject(f.parent, [id, neighbor])).status, 'noApplicableRules');
			const reenabled = awaitScan(scan => scan.projectKey === parent && !!scan.requested.sourceKeys?.includes(chosen.sourceKey));
			try {
				await service.updateSourceSettings(f.parent, [{ sourceKey: chosen.sourceKey, enabled: true }]);
				assert.equal((await reenabled.promise).status, 'completed');
			} finally { reenabled.dispose(); }
			const counts = await fs.readFile(neighborLog, 'utf8');
			assert.ok(counts.length > 0);
			await fs.writeFile(runnerLog, '');
			const changed = (scan: ScanResult) => scan.requested.ruleIds?.length === 1 && scan.requested.ruleIds[0] === id;
			const a = awaitScan(scan => scan.projectKey === parent && changed(scan));
			const b = awaitScan(scan => scan.projectKey === standalone && changed(scan));
			try {
				assert.equal((await loader.importScript(version2, async () => true)).status, 'updated');
				assert.deepEqual((await Promise.all([a.promise, b.promise])).map(item => item.status), ['completed', 'completed']);
			} finally { a.dispose(); b.dispose(); }
			assert.deepEqual((await enabledChecks()).sort(), [[parent, extra], [standalone, f.standalone]].map(([key, root]) =>
				['new', key, canonicalFileUri(vscode.Uri.file(f.module(root)).toString())]).sort());
			assert.equal(await fs.readFile(neighborLog, 'utf8'), counts);
			assert.deepEqual((await service.getIssues({ projectKey: standalone, ruleId: neighbor })).issues, otherIssue);
			const transfer = path.join(f.directory, 'git-to-move'), extension = f.extensions[2], extensionKey = projectKeyOf(extension);
			await fs.mkdir(transfer);
			await initGit(transfer);
			const inTemp = path.join(transfer, 'worktree-gitfile'), inProject = path.join(extension, '.git');
			await fs.writeFile(inTemp, 'gitdir: ' + path.join(transfer, '.git').replace(/\\/g, '/') + '\n');
			const movedIn = awaitMode(state => state.repositories.some(repo => repo.repositoryKey === extensionKey && repo.state === 'available'));
			try {
				await fs.rename(inTemp, inProject);
				assert.equal((await movedIn.promise).gitState, 'partial');
			} finally { movedIn.dispose(); }
			const movedOut = awaitMode(state => !state.repositories.some(repo => repo.repositoryKey === extensionKey));
			try {
				await fs.rename(inProject, inTemp);
				assert.equal((await movedOut.promise).gitState, 'partial');
			} finally { movedOut.dispose(); }
			assert.deepEqual(await Promise.all(touched.map(file => fs.readFile(file))), bytes);
		} catch (error) { failures.push(error); }
		finally {
			await finishCleanups(failures, [
				() => loader?.dispose(),
				() => service?.dispose(),
				() => added ? setFolders(folders.length) : undefined,
				async () => {
					if (added) {
						const currentBytes = await fs.readFile(workspaceFile.fsPath);
						if (!currentBytes.equals(workspaceBytes)) {
							assert.deepEqual(JSON.parse(currentBytes.toString()), JSON.parse(workspaceBytes.toString()));
							await fs.writeFile(workspaceFile.fsPath, workspaceBytes);
						}
					}
				},
				restore,
				() => f.cleanup(),
			]);
		}
	});
	test('импортированное правило использует настройки двух проектов и публикует штатную диагностику', async () => {
		const folder = folderUri('standalone');
		const other = folderUri('minimal-1c-project');
		const file = vscode.Uri.joinPath(folder, 'CommonModules', 'Пример', 'Ext', 'Module.bsl');
		const cfg = vscode.workspace.getConfiguration('1c-platform-tools');
		const key = 'codeStyle.projectRules';
		const previous = cfg.inspect(key)?.globalValue;
		const auto = cfg.inspect('codeStyle.scanOnSave')?.globalValue;
		const id = 'test-imported-script';
		const overrides = {
			[projectKeyOf(folder.fsPath)]: { [id]: { severity: 'hint', category: 'reliability' } },
			[projectKeyOf(other.fsPath)]: { [id]: { enabled: false, severity: 'error' } },
		};
		const temp = await createTestWorkspace({ template: 'empty-project' });
		const root = vscode.Uri.file(temp);
		const globalStorageUri = vscode.Uri.joinPath(root, 'globalStorage');
		const context = { ...contextFor(folder.fsPath), globalStorageUri, globalStoragePath: globalStorageUri.fsPath };
		let service: CodeStyleService | undefined;
		let loader: UserRuleLoader | undefined;
		try {
			await cfg.update('codeStyle.scanOnSave', false, vscode.ConfigurationTarget.Global);
			await cfg.update(key, overrides, vscode.ConfigurationTarget.Global);
			await listCandidates();
			service = new CodeStyleService(context, undefined, true);
			loader = new UserRuleLoader(new UserRuleStorage(context.globalStorageUri), service);
			const source = vscode.Uri.joinPath(root, 'Внешняя проверка.js');
			await fs.copyFile(fixturePath('codeStyle', 'user-rule.cjs'), source.fsPath);
			const scans: string[] = [];
			service.onDidChangeScanState(event => scans.push(event.runId));
			await loader.importScript(source);
			assert.deepEqual(scans, []);
			assert.deepEqual((await service.getIssues({ ruleId: id })).issues, []);
			assert.deepEqual(cfg.inspect(key)?.globalValue, overrides);
			const definitions = service.listRules().filter(rule => rule.id === id);
			assert.deepEqual(definitions.map(rule => [rule.origin, rule.defaultSeverity]), [['user', 'warning']]);
			const enabled = service.getSettings(folder.fsPath)?.rules[id];
			const disabled = service.getSettings(other.fsPath)?.rules[id];
			assert.equal(enabled?.enabled, true);
			assert.equal(enabled?.severity, 'hint');
			assert.equal(enabled?.category, 'reliability');
			assert.equal(disabled?.enabled, false);
			assert.equal(disabled?.severity, 'error');
			const skipped = await service.scan({ projectRoot: other.fsPath, mode: 'full', ruleIds: [id] });
			assert.equal(skipped.status, 'noApplicableRules');
			const scanned = await service.scan({ projectRoot: folder.fsPath, mode: 'partial', files: [file.toString()], ruleIds: [id] });
			assert.equal(scanned.status, 'completed', JSON.stringify(scanned.errors));
			const issues = (await service.getIssues({ ruleId: id })).issues;
			assert.deepEqual(issues.map(issue => [issue.message, issue.severity, issue.category]), [['hint: 1', 'hint', 'reliability']]);
			const diagnostics = vscode.languages.getDiagnostics(file).filter(diagnostic => diagnostic.code === id);
			assert.deepEqual(diagnostics.map(diagnostic => [diagnostic.message, diagnostic.severity]), [['hint: 1', vscode.DiagnosticSeverity.Hint]]);
		} finally {
			loader?.dispose();
			service?.dispose();
			await cfg.update(key, previous, vscode.ConfigurationTarget.Global);
			await cfg.update('codeStyle.scanOnSave', auto, vscode.ConfigurationTarget.Global);
			await cleanupTestWorkspace(temp);
		}
	});

	const verifyFolderEncodings = async () => {
		const encodings = ['windows1251', 'windows1252'];
		const projects = await Promise.all(encodings.map(() => environment()));
		const folders = projects.map(project => ({ uri: vscode.Uri.file(project.root) }));
		const index = vscode.workspace.workspaceFolders!.length;
		const updateFolders = (remove: number, ...added: typeof folders) => setTestFolders(index, remove, ...added);
		const pool = new WorkerPool(vscode.Uri.joinPath(createMockExtensionContext().extensionUri, 'out', 'codeStyle', 'worker.js').fsPath, 1);
		const engine = new CodeStyleEngine();
		const provider = new BslSourceProvider();
		const definition = rule('encoding-probe', { requires: ['read'], check: () => assert.fail('Ожидалось правило Worker') });
		let added = false;
		try {
			for (const [i, { uri }] of folders.entries()) {
				const settings = vscode.Uri.joinPath(uri, '.vscode');
				await fs.mkdir(settings.fsPath, { recursive: true });
				await fs.writeFile(vscode.Uri.joinPath(settings, 'settings.json').fsPath, JSON.stringify({
					'files.encoding': encodings[i], 'files.autoGuessEncoding': false,
				}));
			}
			await updateFolders(0, ...folders);
			added = true;
			const script = `module.exports = { ...${JSON.stringify(definition)}, async check(ctx) {
				const { text } = await ctx.read();
				return [{ message: text, location: { uri: ctx.target.uri,
					range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } } }];
			} };`;
			const scriptPath = await projects[0].write('encoding-probe.cjs', script);
			const bindings = new Map([[definition.id, { id: definition.id, kind: 'module' as const, definitionRevision: 1,
				path: scriptPath, fingerprint: createHash('sha256').update(script).digest('hex') }]]);
			await pool.start();
			const messages: string[] = [];
			for (const { project, target } of projects) {
				await fs.writeFile(vscode.Uri.parse(target.uri).fsPath, new Uint8Array([0xc0]));
				const { targets: [fresh] } = await provider.enumerate(project, { files: [target.uri] }, token);
				const result = await engine.checkTarget(project, fresh, provider, [definition], { [definition.id]: effective },
					token, () => 0, () => token, createConfigurationCache(), { runId: 'encoding', pool, bindings, dispatch: (_token, start) => start() });
				assert.equal(result.pairs[0]?.status, 'completed', JSON.stringify(result.pairs[0]?.error));
				messages.push(result.pairs[0].issues[0].message);
			}
			assert.deepEqual(messages, ['А', 'À']);
		} finally {
			await pool.dispose();
			if (added) { await updateFolders(folders.length); }
			await Promise.all(projects.map(({ root, store }) => {
				store.dispose();
				return fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
			}));
		}
	};
	const encodingWorkspace = process.env.CODE_STYLE_TASK15_ENCODING_WORKSPACE;
	if (encodingWorkspace && vscode.workspace.workspaceFile?.fsPath === vscode.Uri.file(encodingWorkspace).fsPath) {
		test('Fallback Worker использует кодировку папки исходного BSL-файла', verifyFolderEncodings);
	}

	test('#127: независимое правило API 3 и постраничный клиент Store', () => verifyStoreProfiles(folderUri('standalone')));

	test('#126: два независимых скрипта BSL и SDBL в одном проходе Worker', async () => {
		const folder = folderUri('standalone');
		const file = vscode.Uri.joinPath(folder, 'independent-' + randomUUID() + '.bsl');
		const uri = canonicalFileUri(file.toString());
		const ids = ['test-inline-else', 'test-repeated-destroy'];
		await withWorkspaceImport({ root: folder.fsPath }, async ({ root, current, loader, known, start }) => {
			for (const id of ids) {
				const source = vscode.Uri.file(fixturePath('codeStyle', id.slice('test-'.length) + '.cjs'));
				const imported = await loader.importScript(source);
				assert.equal(imported.status, 'added');
				assert.equal(imported.ruleId, id);
				known.watchers?.dispose();
			}
			await start();
			const check = async (lines: string[], create: boolean) => {
				const text = ['Процедура Тест()', ...lines, 'КонецПроцедуры'].join('\n');
				await saveAndObserveBsl(current, file, text, create);
				const result = await current.scanFiles(root, [file.toString()], ids);
				assert.equal(result.status, 'completed', JSON.stringify(result.errors));
				assert.deepEqual(result.pairs.map(pair => [pair.ruleId, pair.status]), ids.map(id => [id, 'completed']));
				const { issues } = await current.getIssues({ uri });
				return issues.map(({ ruleId, location: { uri, range } }) => [ruleId, uri, range.start.line, range.start.character,
					range.end.line, range.end.character, rangeText(text, range)]);
			};
			const create = 'ВЫБРАТЬ 1 КАК Код ПОМЕСТИТЬ ВТ_Список', drop = 'УНИЧТОЖИТЬ ВТ_Список';
			assert.deepEqual(await check([
				'Если А Тогда Действие(); Иначе Б(); КонецЕсли;',
				'Ошибка = "ВЫБРАТЬ (";',
				'А = ' + queryLiteral([create, drop, 'УНИЧТОЖИТЬ вт_Список'].join(';\n')) + ';',
				'Б = ' + queryLiteral('SELECT 1 AS Code INTO TempTable; DROP TempTable;\nDROP tempTable') + ';',
			], true), [
				[ids[0], uri, 1, 25, 1, 30, 'Иначе'],
				[ids[1], uri, 5, 13, 5, 22, 'вт_Список'],
				[ids[1], uri, 7, 7, 7, 16, 'tempTable'],
			]);
			assert.deepEqual(await check([
				'Если А Тогда Действие(); Иначе', 'Б();', 'КонецЕсли;',
				'Если А Тогда Действие(); Иначе', 'КонецЕсли;',
				'А = ' + queryLiteral([create, drop, create, drop].join('; ')) + ';',
				'Б = ' + queryLiteral('ВЫБРАТЬ 1; ' + drop) + ';',
			], false), []);
		}, { afterSettings: () => fs.rm(file.fsPath, { force: true }) });
	});

	test('block-blank-lines: импорт, проблемы, настройки, повторная проверка, замена и восстановление', async () => {
		const file = fixturePath('..', '..', '..', 'user-rules', 'block-blank-lines.js');
		await verifyBlockBlankLines(await fs.readFile(file, 'utf8'));
	}).timeout(10000);

	test('ID-039-07-0002: импорт, настройки и восстановление тестового правила API 3', async () => {
		const probe = rule('block-blank-lines', { requires: ['bsl.bodies'], prefetch: ['target'], options: { maxCompactLines: {
			type: 'number', title: 'Максимум непустых строк компактного блока',
			description: 'До указанного числа непустых строк включительно пустые строки по краям тела не нужны; при большем числе обязательны.',
			default: 3, min: 1, integer: true,
		} } });
		await verifyBlockBlankLines(`module.exports = { ...${JSON.stringify(probe)}, async check(ctx) {
			const model = await ctx.bsl.bodies({ filter: { hasSpacing: true } });
			if (model.status === 'skipped') { return { status: 'skipped' }; }
			const limit = ctx.settings.options.maxCompactLines;
			return model.records.flatMap(({ body, spacing: { nonBlankLines } }) => {
				const headerEndRange = body.headerEnd.range, boundaryRange = body.boundary.range;
				if (nonBlankLines <= limit || nonBlankLines !== boundaryRange.start.line - headerEndRange.end.line - 1) { return []; }
				return [headerEndRange, boundaryRange].map(range => ({
					message: 'Тестовый блок, порог — ' + limit + '.', location: { uri: model.uri, range },
				}));
			});
		} };`, true);
	}).timeout(10000);

	async function verifyBlockBlankLines(script: string, migrate = false) {
		const folder = folderUri('standalone');
		const projectRoot = folder.fsPath;
		const otherRoot = folderUri('minimal-1c-project').fsPath;
		const filename = `block-blank-lines-${randomUUID()}.bsl`;
		const file = vscode.Uri.joinPath(folder, filename);
		const otherFile = vscode.Uri.joinPath(folder, 'CommonModules', 'Пример', 'Ext', 'Module.bsl');
		const header = 'Процедура ОбработкаДанных()';
		const footer = 'КонецПроцедуры';
		const body = ['    Действие1();', '    Действие2();', '    Действие3();', '    Действие4();'];
		const invalid = [header, ...body, footer, ''].join('\n');
		const corrected = [header, '', ...body, '', footer, ''].join('\n');
		const importDir = vscode.Uri.file(await createTestWorkspace({ template: 'empty-project' }));
		const source = vscode.Uri.joinPath(importDir, 'block-blank-lines.js');
		const globalStorageUri = vscode.Uri.joinPath(importDir, 'globalStorage');
		const context = { ...contextFor(projectRoot), globalStorageUri, globalStoragePath: globalStorageUri.fsPath };
		const storage = new UserRuleStorage(context.globalStorageUri);
		const cfg = vscode.workspace.getConfiguration('1c-platform-tools');
		const key = 'codeStyle.projectRules';
		const previous = cfg.inspect(key)?.globalValue;
		const auto = cfg.inspect('codeStyle.scanOnSave')?.globalValue;
		const id = 'block-blank-lines';
		const neighbor = 'block-blank-lines-neighbor';
		const ranges = [[0, header.length - 1, 0, header.length], [5, 0, 5, footer.length]];
		const coordinates = ({ start, end }: RangeDto) => [start.line, start.character, end.line, end.character];
		const scan = async (service: CodeStyleService, uri = file, ruleId = id) => {
			const bytes = await fs.readFile(uri.fsPath);
			const result = await service.scan({ projectRoot, mode: 'partial', files: [uri.toString()], ruleIds: [ruleId] });
			assert.deepEqual(await fs.readFile(uri.fsPath), bytes);
			return result;
		};
		const assertIssues = async (service: CodeStyleService, severity?: 'warning' | 'hint', maxCompactLines = 3) => {
			const uri = canonicalFileUri(file.toString());
			const issues = (await service.getIssues({ ruleId: id })).issues;
			assert.deepEqual(issues.map(issue => [issue.ruleId, issue.severity, issue.location.uri, coordinates(issue.location.range)]),
				severity ? ranges.map(range => [id, severity, uri, range]) : []);
			for (const issue of issues) { assert.ok(issue.message.endsWith(`порог — ${maxCompactLines}.`)); }
			const diagnostics = vscode.languages.getDiagnostics(file).filter(diagnostic => diagnostic.code === id);
			const diagnosticSeverity = severity === 'hint' ? vscode.DiagnosticSeverity.Hint : vscode.DiagnosticSeverity.Warning;
			assert.deepEqual(diagnostics.map(diagnostic => [diagnostic.source, diagnostic.severity, coordinates(diagnostic.range), diagnostic.message]),
				issues.map(issue => ['1C Code Style', diagnosticSeverity, coordinates(issue.location.range), issue.message]));
		};
		const old = path.join(storage.directory.fsPath, 'old.cjs');
		const oldMarker = path.join(importDir.fsPath, 'old-check');
		const legacy = script + '\nmodule.exports.apiVersion = 2; module.exports.version = "0.9.0"; ' +
			'module.exports.check = () => require("node:fs").writeFileSync(' + JSON.stringify(oldMarker) + ', "unexpected");';
		const neighborRule = rule(neighbor);
		const neighborCopy = path.join(storage.directory.fsPath, 'neighbor.cjs');
		let service: CodeStyleService | undefined;
		let loader: UserRuleLoader | undefined;
		let tree: IssuesTreeProvider | undefined;
		const failures: unknown[] = [];
		try {
			const neighborBinding = await bindRule(neighborRule, findingBody("'Соседнее замечание'", 8));
			await cfg.update('codeStyle.scanOnSave', false, vscode.ConfigurationTarget.Global);
			if (migrate) {
				await fs.mkdir(storage.directory.fsPath, { recursive: true });
				await fs.writeFile(old, legacy);
				await fs.copyFile(neighborBinding.path, neighborCopy);
				await cfg.update(key, {
					[projectKeyOf(otherRoot)]: { [id]: { enabled: false, options: { maxCompactLines: 9 } } },
				}, vscode.ConfigurationTarget.Global);
			}
			await listCandidates();
			service = new CodeStyleService(context, undefined, true);
			loader = new UserRuleLoader(storage, service);
			assert.equal(service.listRules().some(rule => rule.id === id), false);
			await fs.writeFile(source.fsPath, script);
			const definition = createRequire(__filename)(source.fsPath);
			assert.equal(definition.apiVersion, 3);
			if (migrate) {
				const restored = await loader.restore();
				assert.equal(restored.loaded, 1);
				assert.equal(restored.errors.length, 1);
				assert.match(restored.errors[0], /old\.cjs.*block-blank-lines.*API 3/);
				assert.equal(service.listRules().filter(r => r.id === neighbor).length, 1);
				assert.equal(service.listRules().some(r => r.id === id), false);
				await service['events']['projects'].ready;
				// Сохранения доставляет saveAndObserveBsl. Запоздалые события соседних тестов меняют состав источников.
				service['events'].knownProject(projectKeyOf(projectRoot))!.watchers?.dispose();
				await service['pool'].start();
				await service['pool'].storeClient?.ready();
				await saveAndObserveBsl(service, file, invalid, true);
				await assertIssues(service);
			}
			const runs = new Map<string, ScanResult>();
			const changes: unknown[] = [];
			const completed = deferred<void>();
			const subscriptions = vscode.Disposable.from(
				service.onDidChangeRules(event => changes.push([event.kind, event.ruleIds])),
				service.onDidChangeScanState(result => {
					runs.set(result.runId, result);
					const ids = result.requested.ruleIds;
					if (result.projectKey === projectKeyOf(projectRoot) && result.status === 'completed' &&
						ids?.length === 1 && ids[0] === id) { completed.resolve(); }
				}),
			);
			try {
				const loaded = await loader.importScript(source, async info => {
					assert.equal(migrate, true);
					assert.deepEqual([info.inactive, info.ruleId, info.previousVersion, info.version], [true, id, '0.9.0', '1.0.0']);
					return true;
				});
				assert.equal(loaded.status, migrate ? 'updated' : 'added');
				assert.equal(loaded.ruleId, id);
				if (migrate) {
					await within(completed.promise).catch(cause => {
						throw new Error('Не завершилась проверка после замены: ' + JSON.stringify([...runs.values()]), { cause });
					});
					await assertIssues(service, 'warning');
					assert.equal(service.getSettings(otherRoot)?.rules[id].enabled, false);
					assert.deepEqual(service.getSettings(otherRoot)?.rules[id].options, { maxCompactLines: 9 });
					assert.equal(await fs.readFile(source.fsPath, 'utf8'), script);
				} else { await assertIssues(service); }
				assert.deepEqual(changes, [[migrate ? 'updated' : 'added', [id]]]);
				assert.deepEqual([...runs.values()].map(run => [run.projectKey, run.requested.ruleIds, run.status]),
					migrate ? [[projectKeyOf(projectRoot), [id], 'completed']] : []);
			} finally { subscriptions.dispose(); }
			const imported = service.listRules().find(rule => rule.id === id);
			assert.equal(imported?.origin, 'user');
			assert.deepEqual(Object.keys(imported?.options ?? {}), ['maxCompactLines']);
			assert.deepEqual(imported?.options?.maxCompactLines, {
				type: 'number', title: 'Максимум непустых строк компактного блока',
				description: 'До указанного числа непустых строк включительно пустые строки по краям тела не нужны; при большем числе обязательны.',
				default: 3, min: 1, integer: true,
			});
			assert.deepEqual(service.getSettings(projectRoot)?.rules[id].options, { maxCompactLines: 3 });

			if (!migrate) { service.addUserRule(neighborRule, neighborBinding); }
			const other = await scan(service, otherFile, neighbor);
			assert.equal(other.status, 'completed', JSON.stringify(other.errors));
			const [otherIssue] = (await service.getIssues({ ruleId: neighbor })).issues;
			assert.ok(otherIssue);
			if (!migrate) {
				await service['events']['projects'].ready;
				await saveAndObserveBsl(service, file, invalid, true);
			}
			const first = await scan(service);
			assert.equal(first.status, 'completed', JSON.stringify(first.errors));
			await assertIssues(service, 'warning');
			tree = new IssuesTreeProvider(service, context.extensionUri, 'severity');
			const openedTree = tree;
			const leaves = await waitForTree(openedTree, () => openedTree.getChildren().flatMap(group => openedTree.getChildren(group))
				.filter(node => node.kind === 'rule' && node.ruleId === id).flatMap(node => openedTree.getChildren(node))
				.flatMap(file => childrenOfKind(openedTree, 'issue', file)), result => result.length === ranges.length);
			assert.deepEqual(leaves.map(node => coordinates(node.issue.location.range)), ranges);

			await saveAndObserveBsl(service, file, corrected);
			const second = await scan(service);
			assert.equal(second.status, 'completed', JSON.stringify(second.errors));
			await assertIssues(service);
			assert.deepEqual((await service.getIssues({ ruleId: neighbor })).issues, [otherIssue]);
			assert.equal(vscode.languages.getDiagnostics(otherFile).find(diagnostic => diagnostic.code === neighbor)?.message, otherIssue.message);

			const update = async (current: CodeStyleService, patch: RuleSettingsPatch, root = projectRoot) => {
				const updated = deferred<void>();
				const sub = current.onDidChangeSettings(event => { if (event.projectKey === projectKeyOf(root)) { updated.resolve(); } });
				try {
					await current.updateRuleSettings(root, [{ ruleId: id, patch }]);
					await within(updated.promise).catch(cause => {
						throw new Error('Не получено изменение настроек ' + root + ' ' + JSON.stringify(patch), { cause });
					});
				} finally { sub.dispose(); }
			};
			await saveAndObserveBsl(service, file, invalid);
			await update(service, { enabled: false });
			const disabled = await scan(service);
			assert.equal(disabled.status, 'noApplicableRules');
			assert.deepEqual(disabled.pairs, []);
			await assertIssues(service);

			await update(service, { enabled: true, severity: 'hint', options: { maxCompactLines: 2 } });
			await update(service, { options: { maxCompactLines: 10 } }, otherRoot);
			assert.deepEqual(service.getSettings(projectRoot)?.rules[id].options, { maxCompactLines: 2 });
			assert.deepEqual(service.getSettings(otherRoot)?.rules[id].options, { maxCompactLines: 10 });
			const changed = await scan(service);
			assert.equal(changed.status, 'completed', JSON.stringify(changed.errors));
			await assertIssues(service, 'hint', 2);
			const [original] = (await storage.list()).filter(uri => uri.fsPath !== neighborCopy);
			const replacement = await loader.importScript(source, async ({ ruleId, previousVersion, version }) => {
				assert.deepEqual([ruleId, previousVersion, version], [id, definition.version, definition.version]);
				return true;
			});
			assert.equal(replacement.status, 'updated');
			const copies = (await storage.list()).filter(uri => uri.fsPath !== neighborCopy);
			assert.equal(copies.length, 1);
			assert.notEqual(copies[0].fsPath, original.fsPath);
			await fs.unlink(source.fsPath);
			tree.dispose();
			tree = undefined;
			loader.dispose();
			await service.dispose();

			service = new CodeStyleService(context, undefined, true);
			loader = new UserRuleLoader(storage, service);
			assert.deepEqual(await loader.restore(), { loaded: migrate ? 2 : 1, errors: [] });
			if (migrate) {
				assert.equal(service.listRules().filter(r => r.id === id).length, 1);
				assert.equal(service['rules'].get(id)?.apiVersion, 3);
				assert.equal(service.listRules().filter(r => r.id === neighbor).length, 1);
				assert.equal(service.getSettings(otherRoot)?.rules[id].enabled, false);
				assert.equal(await fs.readFile(old + '.replacing', 'utf8'), legacy);
				assert.deepEqual(await fs.readFile(neighborCopy), await fs.readFile(neighborBinding.path));
				await assert.rejects(fs.stat(oldMarker), { code: 'ENOENT' });
			}
			assert.equal(service.listRules().find(rule => rule.id === id)?.origin, 'user');
			assert.deepEqual(service.getSettings(projectRoot)?.rules[id].options, { maxCompactLines: 2 });
			assert.deepEqual(service.getSettings(otherRoot)?.rules[id].options, { maxCompactLines: 10 });
			// The new watcher can still receive the save that was observed by the previous service.
			await service['events']['projects'].ready;
			await observeBsl(service, file);
			const restored = await scan(service);
			assert.equal(restored.status, 'completed', JSON.stringify(restored));
			await assertIssues(service, 'hint', 2);
			await verifyBslBatchOperations(service, projectRoot, file, bindRule);
		} catch (error) { failures.push(error); }
		finally {
			await finishCleanups(failures, [
				() => tree?.dispose(), () => loader?.dispose(), () => service?.dispose(),
				() => cfg.update(key, previous, vscode.ConfigurationTarget.Global),
				() => cfg.update('codeStyle.scanOnSave', auto, vscode.ConfigurationTarget.Global),
				() => fs.rm(file.fsPath, { force: true }), () => cleanupTestWorkspace(importDir.fsPath),
			]);
		}
	}

	test('Сервис сохраняет настройки без панели и обновляет замечания и Problems изменённого правила', async () => {
		const folder = folderUri('standalone'), other = folderUri('minimal-1c-project').fsPath;
		const file = vscode.Uri.joinPath(folder, 'CommonModules', 'Пример', 'Ext', 'Module.bsl');
		const cfg = vscode.workspace.getConfiguration('1c-platform-tools');
		const key = 'codeStyle.projectRules', previous = cfg.inspect(key)?.globalValue;
		const auto = cfg.inspect('codeStyle.scanOnSave')?.globalValue;
		const id = 'workspace-settings-test', neighbor = 'workspace-settings-neighbor';
		const dotted = projectKeyOf(other + '.11');
		const preserved = { tojson: { severity: 'error' } };
		const definition = (ruleId: string) => rule(ruleId, { options: {
			constructor: { type: 'number' as const, default: 2 }, tojson: { type: 'string', default: 'test' },
		} });
		let service: CodeStyleService | undefined;
		try {
			await cfg.update('codeStyle.scanOnSave', false, vscode.ConfigurationTarget.Global);
			await cfg.update(key, { [dotted]: preserved, [projectKeyOf(folder.fsPath)]: { tojson: { enabled: false } } }, vscode.ConfigurationTarget.Global);
			await listCandidates();
			const context = contextFor(folder.fsPath);
			service = new CodeStyleService(context, undefined, true);
			const definitions = [definition(id), definition(neighbor), definition('tojson')];
			const bindings = await Promise.all(definitions.map(async item =>
				[item.id, await bindRule(item, findingBody('ctx.settings.category'))] as const));
			service.addUserRules(definitions, new Map(bindings));
			assert.equal(service.getSettings(folder.fsPath)!.rules.tojson?.enabled, false);
			const scan = () => service!.scanFiles(folder.fsPath, [file.toString()], [id, neighbor]);
			assert.equal((await scan()).status, 'completed');
			const states: string[] = [];
			service.onDidChangeScanState(event => states.push(event.runId));
			const update = async (patch: RuleSettingsPatch) => {
				const updated = deferred<void>();
				const sub = service!.onDidChangeSettings(event => { if (event.projectKey === projectKeyOf(folder.fsPath)) { updated.resolve(); } });
				try {
					await service!.updateRuleSettings(folder.fsPath, [{ ruleId: id, patch }]);
					await updated.promise;
				} finally { sub.dispose(); }
			};
			const classification = { area: 'queries', category: 'reliability', severity: 'hint' } as const;
			await update({ ...classification, options: { constructor: 0, tojson: '' } });
			assert.deepEqual(service.getSettings(folder.fsPath)!.rules[id].options, { constructor: 0, tojson: '' });
			const stored = vscode.workspace.getConfiguration('1c-platform-tools').inspect<Record<string, unknown>>(key)?.globalValue;
			assert.deepEqual(stored?.[dotted], preserved);
			assert.equal(service.getSettings(folder.fsPath)!.rules.tojson?.enabled, false);
			assert.deepEqual(states, []);
			assert.deepEqual((await service.getIssues()).issues.map(i => i.ruleId), [neighbor]);
			assert.equal(service.getSettings(other)!.rules[id].category, 'style');
			const result = await scan();
			assert.deepEqual(result.selectedRules?.find(r => r.id === id), { id, ...classification, sourceKinds: ['bsl'] });
			const filtered = await service.getIssues(classification);
			assert.deepEqual(filtered.pairStates.map(pair => pair.ruleId), [id]);
			assert.deepEqual(filtered.issues.map(issue => issue.message), ['reliability']);
			assert.equal(vscode.languages.getDiagnostics(file).find(d => d.code === id)?.severity, vscode.DiagnosticSeverity.Hint);
			states.length = 0;
			await update({ enabled: false });
			assert.deepEqual(states, []);
			assert.deepEqual((await service.getIssues()).issues.map(i => i.ruleId), [neighbor]);
			assert.deepEqual(vscode.languages.getDiagnostics(file).filter(d => d.code === id || d.code === neighbor).map(d => d.code), [neighbor]);
			service.dispose();
			service = new CodeStyleService(context, undefined, true);
			service.addUserRule(definition(id));
			assert.equal(service.getSettingsState(folder.fsPath).settings?.rules[id].severity, 'hint');
			assert.deepEqual(service.getSettings(folder.fsPath)!.rules[id].options, { constructor: 0, tojson: '' });
			assert.equal(service.getSettings(folder.fsPath)!.rules[id].configuredEnabled, false);
			assert.equal(service.getSettings(other)!.rules[id].severity, 'warning');
		} finally {
			service?.dispose();
			await cfg.update(key, previous, vscode.ConfigurationTarget.Global);
			await cfg.update('codeStyle.scanOnSave', auto, vscode.ConfigurationTarget.Global);
		}
	});
	const verifyRuleLifecycle = async (publishToProblems = false) => {
		const root = folderUri('standalone').fsPath;
		const file = vscode.Uri.joinPath(folderUri('standalone'), 'CommonModules', 'Пример', 'Ext', 'Module.bsl');
		const bytes = await fs.readFile(file.fsPath);
		const context = contextFor(root);
		const service = publishToProblems ? new CodeStyleService(context, undefined, true) : new CodeStyleService(context);
		const tree = new IssuesTreeProvider(service, context.extensionUri, 'severity');
		const id = 'workspace-dynamic';
		const definition = rule(id);
		const binding = (message: string) => bindRule(definition, findingBody(JSON.stringify(message)));
		const problems = () => vscode.languages.getDiagnostics(file).filter(d => d.source === '1C Code Style');
		const events: Promise<unknown>[] = [];
		const pool = service['pool'];
		const submit = pool.submit.bind(pool);
		pool.submit = async (...args) => {
			await events.at(-1);
			return submit(...args);
		};
		service.onDidChangeRules(event => {
			const registered = service.listRules().some(rule => rule.id === id), problemCount = problems().length;
			events.push(service.getIssues({ ruleId: id }).then(({ pairStates }) =>
				[event.kind, [...event.ruleIds], registered, pairStates.length, problemCount]));
		});
		const verify = async (messages: string[]) => {
			assert.deepEqual((await service.getIssues({ ruleId: id })).issues.map(i => i.message), messages);
			const expected = publishToProblems ? messages : [];
			const reached = () => {
				const diagnostics = problems();
				return diagnostics.length === expected.length && diagnostics.every((item, index) => item.message === expected[index]);
			};
			if (!reached()) {
				const refreshed = deferred<void>();
				const sub = vscode.languages.onDidChangeDiagnostics(event => {
					if (event.uris.some(uri => canonicalFileUri(uri.toString()) === canonicalFileUri(file.toString())) && reached()) {
						refreshed.resolve();
					}
				});
				try { if (!reached()) { await within(refreshed.promise); } }
				finally { sub.dispose(); }
			}
			assert.deepEqual(problems().map(d => [d.code, d.message]), publishToProblems ? messages.map(message => [id, message]) : []);
			const leaves = await waitForTree(tree, () => tree.getChildren().flatMap(group => tree.getChildren(group))
				.flatMap(node => tree.getChildren(node)).flatMap(file => childrenOfKind(tree, 'issue', file)),
			result => tree.total === messages.length && result.length === messages.length);
			assert.deepEqual(leaves.map(leaf => leaf.issue.message), messages);
		};
		try {
			await verify([]);
			service.addUserRule(definition, await binding('До замены'));
			await events.at(-1);
			const first = await service.scanFiles(root, [file.toString()], [id]);
			assert.equal(first.status, 'completed', JSON.stringify(first.errors));
			await verify(['До замены']);
			const checked = deferred<void>();
			const sub = service.onDidChangeScanState(result => {
				if (result.projectKey === projectKeyOf(root) && result.status === 'completed' && result.requested.ruleIds?.includes(id)) {
					checked.resolve();
				}
			});
			try {
				await service.updateUserRule(definition, await binding('После замены'));
				await within(checked.promise);
			} finally { sub.dispose(); }
			await verify(['После замены']);
			assert.ok(service.removeUserRule(id));
			await verify([]);
			assert.deepEqual(await Promise.all(events),
				[['added', [id], true, 0, 0], ['updated', [id], true, 0, 0], ['removed', [id], false, 0, 0]]);
			assert.deepEqual(await fs.readFile(file.fsPath), bytes);
		} finally { tree.dispose(); await service.dispose(); }
	};
	test('0027: полный цикл определения через сервис, Store и Problems', () => verifyRuleLifecycle(true));
	test('0027: полный цикл определения в дереве Code Style при выключенной публикации', () => verifyRuleLifecycle());
	test('0052: настройка папки перекрывает общую настройку только в этой папке', () => {
		const settings = new SettingsProvider(new RuleRegistry());
		assert.equal(settings.read(folderUri('standalone').fsPath).maxConcurrency, 2);
		assert.equal(settings.read(folderUri('minimal-1c-project').fsPath).maxConcurrency, 3);
	});

	for (const outcome of ['успех', 'ошибка', 'отмена']) {
		test('0041: результат нового запуска остаётся в Problems, когда старый завершился: ' + outcome, async () => {
			const folder = folderUri('standalone');
			const file = vscode.Uri.joinPath(folder, 'CommonModules', 'Пример', 'Ext', 'Module.bsl');
			const projectRoot = folder.fsPath;
			const started = deferred<void>();
			const finishOld = deferred<void>();
			let calls = 0;
			const rules = new RuleRegistry();
			rules.register(rule('race-test', { check: async context => {
				const first = ++calls === 1;
				if (first) {
					started.resolve();
					await finishOld.promise;
					if (outcome === 'ошибка') { throw new Error('Ошибка старого запуска'); }
				}
				return [{
					message: first ? 'Старое замечание' : 'Новое замечание',
					location: { uri: context.target.uri, range: {
						start: { line: 0, character: 0 }, end: { line: 0, character: 1 },
					} },
				}];
			} }));
			const sources = new SourceRegistry();
			sources.register(new BslSourceProvider());
			const store = new IssueStore();
			const settings = new SettingsProvider(rules);
			const planner = new ScanPlanner(rules, sources, settings, callbackEngine(), store);
			const scheduler = new ScanScheduler(planner, rules, store);
			const publisher = new CodeStyleProblemsPublisher(store);
			const old = scheduler.run({ projectRoot, mode: 'full' });
			try {
				await Promise.race([started.promise, old.then(result => {
					throw new Error('Полный обход не дошёл до правила: ' + JSON.stringify(result));
				})]);
				const fresh = await scheduler.run({ projectRoot, mode: 'partial', files: [file.toString()] });
				assert.equal(fresh.status, 'completed', JSON.stringify(fresh.errors));
				if (outcome === 'отмена') { scheduler.cancelProject(projectKeyOf(projectRoot)); }
				finishOld.resolve();
				await old;
				assert.deepEqual(store.getIssues().map(issue => issue.message), ['Новое замечание']);
				const diagnostics = vscode.languages.getDiagnostics(file).filter(d => d.code === 'race-test');
				assert.deepEqual(diagnostics.map(d => d.message), ['Новое замечание']);
			} finally {
				finishOld.resolve();
				await old;
				scheduler.dispose();
				publisher.dispose();
				store.dispose();
			}
		});
	}

	test('#109 D1: импорт скрипта, Compute, Store и listIssues после обновлений', async function () {
		this.timeout(35_000);
		await verifyComplexBlockCommentsImport(folderUri('standalone'));
	});
	for (const format of ['designer', 'edt'] as const) {
		test('#111 D1 ' + format + ': импорт → Compute → Store → listIssues, без дублей BSL формы', async function () {
			this.timeout(90_000);
			await verifyCallLoopImports(setTestFolders, format);
		});
	}
	for (const format of ['designer', 'edt'] as const) {
		test('#113 D1 ' + format + ' и #122 D1: импорт четырёх правил → Compute/Data → Store → listIssues', async function () {
			this.timeout(180_000);
			await verifyFlowImports(setTestFolders, format);
		});
	}
	test('#115 D2 A/B: независимый импорт, Compute/Store, settings и сохранение', async function () {
		this.timeout(90_000);
		await verifyTask115Imports(setTestFolders);
	});
	for (const format of ['designer','edt'] as const) {
		test('#115 C8/C9 '+format+': genuine pinned JAR, Data/Compute/Store, sidecar и сохранение', async function () {
			const hosted = format === 'edt' && !process.env.MD_SPARROW_JAR && await inventorySaveCiOptIn();
			if (!process.env.MD_SPARROW_JAR && !hosted) { this.skip(); }
			this.timeout(180_000);
			await verifyTask115Imports(setTestFolders,format,hosted);
		});
	}

	for (const format of ['designer','edt'] as const) {
		test('#119 B4'+(format==='designer'?'/PD1':'')+' '+format+': настоящий MD-Sparrow, импорт → Compute/Data → Store', async function () {
			const jar=process.env.MD_SPARROW_JAR;
			if(!jar){ this.skip(); return; }
			this.timeout(180_000);
			await verifyTask119Import(setTestFolders,format,jar);
		});
	}

});
