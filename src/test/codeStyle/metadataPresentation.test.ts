import * as assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import * as path from 'node:path';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { WorkspaceProjects } from '../../shared/workspaceProjects';
import { MetadataLeafTreeItem, MetadataMdGroupTreeItem, MetadataObjectNodeTreeItem, MetadataObjectSectionTreeItem,
	MetadataTreeDataProvider } from '../../features/metadata/metadataTreeView';
import { type ThemedIcon } from '../../features/metadata/objectBelonging';
import { composeMetadataBadge } from '../../features/codeStyle/presentation/metadataBadge';
import { metadataPresentation, MetadataTreePresentation, onMetadataPresentationChange, savedPropertyDiagnostics } from '../../features/codeStyle/presentation/metadataPresentation';
import { metadataChildPaletteTarget, metadataPaletteDiagnostics } from '../../features/codeStyle/presentation/metadataPaletteAdapter';
import { prepareMetadataPropertiesAdapter } from '../../features/codeStyle/presentation/metadataPropertiesAdapter';
import { getCodeStyleService, registerCodeStyleFeature } from '../../features/codeStyle/registerCodeStyleFeature';
import type { IssueStore } from '../../features/codeStyle/core/issueStore';
import type { RuleRegistry } from '../../features/codeStyle/core/ruleCatalog/ruleRegistry';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { canonicalFileUri, keyOfPath, projectKeyOf, targetKeyOf } from '../../features/codeStyle/core/identity';
import { storedFieldTypeKey } from '../../features/codeStyle/core/metadata/metadataPropertyKeys';
import { sourceRoots } from '../../features/codeStyle/sources/project/projectSource';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { withFacts, issuedTicket, environment, rule, token, deferred, within } from './helpers';
import { buildCommonModuleEditTabs } from '../../features/metadata/metadataObjectEditSpec';
import { paletteGroupsFromSpec } from '../../features/properties/propertyPaletteSpec';
import { registerMetadataPaletteSource } from '../../features/properties/metadataPaletteSource';
import { PropertyPaletteViewProvider, type PropertyPaletteState } from '../../features/properties/propertyPaletteView';
import { loadPropertyWebviewHtml } from '../../features/properties/propertyWebviewHtml';
import { metadataFileVersion, notifyMetadataFilesChanged, watchMetadataFile } from '../../features/metadata/metadataFileChanges';
import { ensureMdSparrowRuntime } from '../../features/metadata/mdSparrowBootstrap';
import { runMdSparrowParamsRead } from '../../features/metadata/mdSparrowParams';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';

const registerPresentationFixture = (context: vscode.ExtensionContext, publishToProblems?: boolean) =>
	registerCodeStyleFeature(context, publishToProblems, new WorkerPool(fixturePath('../../../out/codeStyle/worker.js')));

suite('Code Style: отображение результатов', () => {
	test('0025: открытый объект получает первую применимую проверку без перестроения дерева', async () => {
		const env = await environment();
		const context = { ...createMockExtensionContext(env.root, fixturePath('..', '..', '..')),
			globalStorageUri: vscode.Uri.file(path.join(env.root, 'storage')) };
		const registration = registerPresentationFixture(context);
		const service = getCodeStyleService()!;
		const tree = new MetadataTreeDataProvider(context);
		const { store, rules } = service as unknown as { store: IssueStore; rules: RuleRegistry };
		const id = 'dynamic-role';
		try {
			const uri = vscode.Uri.file(await env.write('Roles/Test.xml', '<Role/>'));
			const leaf = new MetadataLeafTreeItem('main', 'roles', undefined, 'Role', 'Test', path.relative(env.root, uri.fsPath),
				undefined, env.root, context.extensionUri, undefined, env.dir);
			assert.equal(service.mayCheckMetadataObject('Role'), false);
			assert.equal(tree.getTreeItem(leaf), leaf);
			const target = leaf.presentationTarget!;
			const def = rule(id, { sourceKinds: ['metadata'], showSuccessBadge: true, supportsMetadataObjectType: type => type === 'Role' });
			service.addUserRule(def);
			const descriptor = { ...env.target, ...target, sourceKind: 'metadata' as const, objectType: 'Role' };
			const settingsRevision = service.getSettings(env.root)!.rules[id].revision;
			store.setRuleRevisions(env.project.key, { [id]: settingsRevision });
			const coverageEvents: number[] = [];
			const notifications: ReadonlySet<string>[] = [];
			for (let i = 0; i < 2; i++) {
				context.subscriptions.push(onMetadataPresentationChange(uris => {
					if (uris?.has(target.uri)) { notifications.push(uris); }
				}));
			}
			context.subscriptions.push(service.onDidChangeIssues(change => {
				if (change.uris.includes(canonicalFileUri(target.uri))) { coverageEvents.push(change.issueBuckets.length); }
			}));
			assert.ok(await store.commit(issuedTicket(store, { ...await env.ticket(1, id), target: descriptor, settingsRevision,
				sourceVersion: await persistedVersion(target.uri), ruleDefinitionRevision: rules.revisionOf(id)! }), [], ['name']));
			assert.deepEqual(coverageEvents, [0]);
			assert.deepEqual(notifications, [new Set([target.uri]), new Set([target.uri])]);
			assert.notStrictEqual(notifications[0], notifications[1]);
			assert.notEqual(tree.getTreeItem(leaf).iconPath, leaf.iconPath);
			await service.updateUserRule({ ...def, supportsMetadataObjectType: () => { throw new Error('Ошибка предиката'); } });
			assert.equal(tree.getTreeItem(leaf), leaf);
			service.removeUserRule(id);
			assert.equal(tree.getTreeItem(leaf), leaf);
		} finally {
			service.removeUserRule(id);
			for (const subscription of context.subscriptions) { subscription.dispose(); }
			store.removeProject(env.project.key);
			registration.dispose();
			await env.cleanup();
		}
	});
	test('0025: свёрнутый документ и его вложенные строки получают только актуальные замечания своего владельца', async () => {
		const env = await environment();
		const context = { ...createMockExtensionContext(env.root, fixturePath('..', '..', '..')),
			globalStorageUri: vscode.Uri.file(path.join(env.root, 'storage')) };
		const registration = registerPresentationFixture(context, true);
		const service = getCodeStyleService()!;
		const { store, rules } = service as unknown as { store: IssueStore; rules: RuleRegistry };
		const tree = new MetadataTreeDataProvider(context);
		const uri = vscode.Uri.file(await env.write('Documents/Test.xml', '<Document/>'));
		const ruleIds = ['db-object-anyref-type', 'db-object-ref-non-ref-type'];
		const settings = service.getSettings(env.root)!;
		const target = { ...env.target, uri: uri.toString(), objectType: 'Document', sourceKind: 'metadata' as const,
			targetKey: targetKeyOf(sourceRoots(env.project)[0], 'metadata', uri.fsPath) };
		const object = new MetadataLeafTreeItem('main', 'documents', undefined, 'Document', 'Test',
			path.relative(env.root, uri.fsPath), undefined, env.root, context.extensionUri, undefined, env.dir);
		const key = storedFieldTypeKey('attributes', 'Склад', 'Товары');
		try {
			const version = await persistedVersion(target.uri);
			store.setRuleRevisions(env.project.key, Object.fromEntries(ruleIds.map(id => [id, settings.rules[id].revision])));
			assert.equal(tree.getTreeItem(object), object);
			const field = new MetadataObjectNodeTreeItem('b', 'tabularAttribute', 'Склад', 'Склад', false, context.extensionUri, object, 'Товары');
			const pair = [object, field];
			const pending: Parameters<MetadataTreePresentation['decorate']>[0][] = [];
			const deferred = new MetadataTreePresentation(context, item => pending.push(item));
			const immediate: vscode.TreeItem[] = [];
			const sync = new MetadataTreePresentation(context, item => immediate.push(sync.decorate(item)));
			const reads = mock.method(service, 'metadataSlice');
			try {
				for (const item of pair) { assert.equal(deferred.decorate(item), item); }
				assert.equal(reads.mock.callCount(), 1);
				store['emitter'].fire({ reason: 'settings', uris: [target.uri], projectKeys: ['other'], ruleIds: [], issueBuckets: [] });
				assert.equal(pending.length, 0);
				reads.mock.resetCalls();
				for (const item of pair) { deferred.decorate(item); }
				assert.equal(reads.mock.callCount(), 0);
				deferred.clearRenderedItems();
				for (const item of pair) { deferred.decorate(item); }
				assert.equal(reads.mock.callCount(), 1);
				for (const item of pair) { sync.decorate(item); }
			} finally { reads.mock.restore(); }
			for (const ruleId of ruleIds) {
				const issue = { ...env.issue(ruleId, ruleId), ...target, area: 'metadata' as const, category: 'performance' as const,
					location: { ...env.issue().location, uri: target.uri }, propertyFindings: [{ propertyKey: key, message: ruleId }] };
				const ticket = issuedTicket(store, { sequence: 1, runId: 'nested', ruleId, project: env.project, projectKey: env.project.key,
					ruleDefinitionRevision: rules.revisionOf(ruleId)!,
					target, settingsRevision: settings.rules[ruleId].revision, sourceVersion: version, area: issue.area,
					category: issue.category, severity: issue.severity, cancellation: token });
				assert.ok(await store.commit(ticket, [issue], [key]));
				assert.deepEqual(pending, pair);
				assert.equal(immediate.length, 2);
				const refreshed = mock.method(service, 'metadataSlice');
				try {
					const rendered = pending.map(item => deferred.decorate(item));
					assert.equal(refreshed.mock.callCount(), 1);
					for (const item of [...rendered, ...immediate]) { assert.ok(String(item.tooltip).includes(ruleId)); }
				} finally { refreshed.mock.restore(); }
				pending.length = immediate.length = 0;
			}
			deferred.clearRenderedItems();
			sync.clearRenderedItems();
			const badged = (item: vscode.TreeItem) => {
				const decorated = tree.getTreeItem(item);
				assert.notEqual(decorated.iconPath, item.iconPath);
				for (const id of ruleIds) { assert.ok(String(decorated.tooltip).includes(id)); }
			};
			badged(object);
			const reassigned = new MetadataLeafTreeItem('extension', 'documents', undefined, 'Document', 'Test',
				path.relative(env.root, uri.fsPath), undefined, env.root, context.extensionUri, undefined, env.dir);
			assert.equal(reassigned.presentationTarget!.uri, object.presentationTarget!.uri);
			assert.notEqual(reassigned.presentationTarget!.sourceKey, object.presentationTarget!.sourceKey);
			assert.notEqual(reassigned.presentationTarget!.targetKey, object.presentationTarget!.targetKey);
			assert.equal(tree.getTreeItem(reassigned), reassigned);
			assert.deepEqual(savedPropertyDiagnostics(reassigned.presentationTarget!, version), {});
			const problems = () => vscode.languages.getDiagnostics(uri).filter(d => d.source === '1C Code Style');
			assert.deepEqual(problems().map(d => d.code).sort(), ruleIds);
			const section = new MetadataObjectSectionTreeItem('ts', 'tabularSections', 'Табличные части', true, context.extensionUri, object);
			const table = new MetadataObjectNodeTreeItem('a', 'tabularSection', 'Товары', 'Товары', true, context.extensionUri, object);
			for (const item of [section, table, field]) { badged(item); }
			const row = { nodeKind: 'tabularAttribute', name: field.name, tabularSectionName: field.tabularSectionName };
			const child = metadataChildPaletteTarget(object.presentationTarget, row)!;
			assert.equal(metadataChildPaletteTarget(object.presentationTarget, row), child);
			assert.equal(child.propertyKey, key);
			assert.equal(child.targetKey, object.presentationTarget!.targetKey);
			const second = metadataChildPaletteTarget(reassigned.presentationTarget, { ...row })!;
			assert.equal(second.targetKey, reassigned.presentationTarget!.targetKey);
			assert.equal(metadataChildPaletteTarget(undefined, row), undefined);
			row.nodeKind = 'unknown';
			assert.equal(metadataChildPaletteTarget(object.presentationTarget, row), undefined);
			row.nodeKind = 'tabularAttribute';
			row.tabularSectionName = undefined;
			assert.equal(metadataChildPaletteTarget(object.presentationTarget, row), undefined);
			assert.equal(metadataPaletteDiagnostics(child, version).fields.typeSingle.state, 'warning');
			assert.deepEqual(metadataPaletteDiagnostics(child, 'stale').fields, {});
			const other = new MetadataObjectNodeTreeItem('c', 'tabularAttribute', 'Склад', 'Склад', false, context.extensionUri, object, 'Услуги');
			assert.equal(tree.getTreeItem(other), other);
			const group = new MetadataMdGroupTreeItem('main', 'documents', 'Документы', '', true, false, undefined, env.dir);
			assert.equal(tree.getTreeItem(group), group);
			for (const ruleId of ruleIds) {
				const ticket = issuedTicket(store, { sequence: 2, runId: 'corrected', ruleId, project: env.project, projectKey: env.project.key,
					ruleDefinitionRevision: rules.revisionOf(ruleId)!,
					target, settingsRevision: settings.rules[ruleId].revision, sourceVersion: version, area: 'metadata',
					category: 'performance', severity: 'warning', cancellation: token });
				assert.ok(await store.commit(ticket, [], [key]));
			}
			assert.equal(metadataPresentation(object.presentationTarget!).fields[key].state, 'valid');
			for (const item of [object, section, table, field]) { assert.equal(tree.getTreeItem(item), item); }
			const added = rule('dynamic-metadata', { sourceKinds: ['metadata'], showSuccessBadge: true });
			try {
				service.addUserRule(added);
				assert.equal(metadataPresentation(object.presentationTarget!).state, 'neutral');
				const revision = service.getSettings(env.root)!.rules[added.id].revision;
				store.setRuleRevisions(env.project.key, { [added.id]: revision });
				const ticket = issuedTicket(store, { sequence: 3, runId: 'dynamic', ruleId: added.id, project: env.project,
					projectKey: env.project.key, ruleDefinitionRevision: rules.revisionOf(added.id)!, target,
					settingsRevision: revision, sourceVersion: version, area: added.area, category: added.category,
					severity: added.defaultSeverity, cancellation: token });
				assert.ok(await store.commit(ticket, [], [key]));
				assert.notEqual(tree.getTreeItem(object).iconPath, object.iconPath);
				assert.equal(tree.getTreeItem(field), field);
				service.addUserRule({ ...added, id: 'unchecked-metadata' });
				assert.equal(tree.getTreeItem(object), object);
				service.removeUserRule('unchecked-metadata');
				assert.notEqual(tree.getTreeItem(object).iconPath, object.iconPath);
				const issue = { ...env.issue('Старая ошибка', added.id), ...target,
					location: { ...env.issue().location, uri: target.uri }, propertyFindings: [{ propertyKey: key, message: 'Старая ошибка' }] };
				assert.ok(await store.commit(withFacts({ ...ticket, sequence: 4 }), [issue], [key]));
				assert.match(String(tree.getTreeItem(field).tooltip), /Старая ошибка/);
				const broken = () => { throw new Error('Ошибка отбора'); };
				service.addUserRule({ ...added, id: 'aaa-broken', supportsMetadataObjectType: broken, supportsTarget: broken });
				assert.match(String(tree.getTreeItem(field).tooltip), /Старая ошибка/);
				service.removeUserRule('aaa-broken');
				await service.updateUserRule(added);
				assert.equal(tree.getTreeItem(field), field);
				assert.equal(tree.getTreeItem(object), object);
				service.removeUserRule(added.id);
				assert.equal(metadataPresentation(object.presentationTarget!).state, 'valid');
				assert.equal(tree.getTreeItem(field), field);
			} finally {
				service.removeUserRule(added.id);
				service.removeUserRule('unchecked-metadata');
				service.removeUserRule('aaa-broken');
			}
			store.invalidateUri(target.uri);
			assert.deepEqual(problems(), []);
			for (const item of [object, section, table, field]) { assert.equal(tree.getTreeItem(item), item); }
		} finally {
			for (const subscription of context.subscriptions) { subscription.dispose(); }
			store.removeProject(env.project.key);
			registration.dispose();
			await env.cleanup();
		}
	});
	const verifyMetadataPresentation = async (publishToProblems = false) => {
		const env = await environment();
		const extensionRoot = fixturePath('..', '..', '..');
		const context = {
			...createMockExtensionContext(env.root, extensionRoot),
			globalStorageUri: vscode.Uri.file(path.join(env.root, 'storage')),
		};
		const registration = registerPresentationFixture(context, publishToProblems);
		const service = getCodeStyleService()!;
		const { store, rules } = service as unknown as { store: IssueStore; rules: RuleRegistry };
		const tree = new MetadataTreeDataProvider(context);
		const uri = vscode.Uri.file(await env.write('CommonModules/Test.xml', '<CommonModule/>'));
		const leaf = (file: vscode.Uri, belonging?: string) => new MetadataLeafTreeItem('main', 'modules', undefined,
			'CommonModule', 'Test', path.relative(env.root, file.fsPath), belonging, env.root,
			context.extensionUri, undefined, env.dir, undefined, 'locked');
		const module = leaf(uri);
		const other = leaf(vscode.Uri.file(path.join(env.root, 'extension', 'CommonModules', 'Test.xml')));
		const adopted = leaf(uri, 'ADOPTED');
		const target = module.presentationTarget!;
		const palette = new PropertyPaletteViewProvider(context.extensionUri);
		const selection = new vscode.EventEmitter<vscode.TreeViewSelectionChangeEvent<vscode.TreeItem>>();
		const paletteSubscriptions = registerMetadataPaletteSource({
			context, metadataTreeProvider: tree, propertyPaletteProvider: palette,
			metadataTreeView: { selection: [], onDidChangeSelection: selection.event } as unknown as vscode.TreeView<vscode.TreeItem>,
		});
		const fields = ['commonModule.server', 'commonModule.serverCall', 'commonModule.returnValuesReuse'];
		const ruleId = 'common-module-type';
		const settings = service.getSettings(env.root)!.rules[ruleId];
		const source = sourceRoots(env.project)[0];
		const descriptor = { ...env.target, uri: uri.toString(), objectType: 'CommonModule', sourceKind: 'metadata' as const,
			targetKey: targetKeyOf(source, 'metadata', uri.fsPath) };
		const ticket = async (sequence: number) => issuedTicket(store, { sequence, ruleId, runId: 'presentation-' + sequence,
			ruleDefinitionRevision: rules.revisionOf(ruleId)!,
			project: env.project, projectKey: env.project.key, target: descriptor, settingsRevision: settings.revision,
			area: 'metadata', category: 'metadata', severity: 'error', sourceVersion: await persistedVersion(uri.toString()),
			cancellation: token });
		const events: unknown[] = [];
		const listen = tree.onDidChangeTreeData(item => events.push(item));
		const problems = () => vscode.languages.getDiagnostics(uri).filter(diagnostic => diagnostic.source === '1C Code Style');
		const tabInput = new vscode.EventEmitter<unknown>();
		const tabClosed = new vscode.EventEmitter<void>();
		const tabMessages: unknown[] = [];
		const tab = {
			onDidDispose: tabClosed.event,
			webview: {
				onDidReceiveMessage: tabInput.event,
				postMessage: (message: unknown) => { tabMessages.push(message); return Promise.resolve(true); },
			},
		} as unknown as vscode.WebviewPanel;
		const tabDiagnostics = prepareMetadataPropertiesAdapter(target, uri.fsPath)!;
		const readTab = () => tabDiagnostics.read(() => metadataFileVersion(uri.fsPath), content => content);
		await readTab();
		tabDiagnostics.attach(tab);
		const tabMessage = () => tabMessages.at(-1);
		try {
			store.setRuleRevisions(env.project.key, { [ruleId]: settings.revision });
			tabInput.fire({ type: 'ready' });
			assert.deepEqual(tabMessage(), { type: 'propertyDiagnostics', fields: {} });
			palette.show('metadataTree', { title: 'Test', groups: [], diagnostics: {
				target, version: await persistedVersion(uri.toString()), fields: {},
			} });
			if (!publishToProblems) {
				const nested = projectKeyOf(env.dir);
				const notify = (projectKey: string, file = target.uri) =>
					store['emitter'].fire({ reason: 'settings', uris: [file], projectKeys: [projectKey], ruleIds: [], issueBuckets: [] });
				const update = mock.method(palette, 'updateDiagnostics');
				const projects = mock.method(WorkspaceProjects.prototype, 'snapshotNow', () => ({
					complete: true, candidates: [], projects: [env.root, env.dir].map(root => ({
						root, name: path.basename(root), folder: env.root, subProject: root === env.dir,
					})),
				}));
				try {
					notify(nested, env.target.uri);
					assert.equal(projects.mock.callCount(), 0);
					notify(target.projectKey);
					assert.deepEqual([update.mock.callCount(), tabMessages.length], [0, 1]);
					notify(nested);
					assert.deepEqual([update.mock.callCount(), tabMessages.length], [1, 2]);
				} finally {
					projects.mock.restore();
					update.mock.restore();
				}
			}
			assert.equal(palette.visible, false);
			assert.equal(tree.getTreeItem(module).iconPath, module.iconPath);
			assert.equal(tree.getTreeItem(other).iconPath, other.iconPath);
			assert.equal(tree.getTreeItem(adopted), adopted);
			assert.deepEqual(problems(), []);
			const wrong = { ...env.issue('bad', ruleId), ...descriptor, area: 'metadata' as const, category: 'metadata' as const,
				location: { ...env.issue().location, uri: uri.toString() }, severity: 'error' as const,
				profileLabel: 'серверный',
				propertyDifferences: [{ propertyKey: fields[1], actual: true, expected: false, message: 'Вызов сервера: Да → Нет' }] };
			assert.ok(await store.commit(await ticket(1), [wrong], fields));
			assert.deepEqual(events, [module]);
			assert.deepEqual(problems().map(diagnostic => [diagnostic.code, diagnostic.message]),
				publishToProblems ? [[ruleId, wrong.message]] : []);
			assert.equal(metadataPresentation(other.presentationTarget!).state, 'neutral');
			assert.equal(metadataPresentation({ ...target, projectKey: target.projectKey + '-другой' }).state, 'neutral');
			const invalid = metadataPresentation(target);
			assert.deepEqual(savedPropertyDiagnostics(target, 'previous-save'), {});
			assert.deepEqual(savedPropertyDiagnostics(target, invalid.sourceVersion), invalid.fields);
			assert.equal(invalid.state, 'error');
			assert.deepEqual(Object.keys(invalid.fields), fields);
			assert.equal(invalid.fields[fields[0]].state, 'valid');
			assert.equal(invalid.fields[fields[1]].tooltip,
				'Предполагаемый тип модуля — серверный.\nСейчас «Да». Для этого типа ожидается «Нет».');
			assert.equal(invalid.fields[fields[1]].state, 'error');
			assert.equal(invalid.fields[fields[2]].state, 'valid');
			assert.equal(invalid.fields['commonModule.client'], undefined);
			assert.deepEqual(palette.diagnostics?.fields, invalid.fields);
			assert.deepEqual(tabMessage(), { type: 'propertyDiagnostics', fields: invalid.fields });
			const item = tree.getTreeItem(module);
			assert.ok(String(item.tooltip).includes(String(module.tooltip)));
			assert.ok(String(item.tooltip).includes(wrong.message));
			assert.equal(item.command, module.command);
			for (const theme of ['light', 'dark'] as const) {
				const original = await fs.readFile((module.iconPath as ThemedIcon)[theme].fsPath, 'utf8');
				const file = (item.iconPath as ThemedIcon)[theme].fsPath;
				assert.ok(file.startsWith(context.globalStorageUri.fsPath));
				assert.equal(await fs.readFile(file, 'utf8'), composeMetadataBadge(original, 'error', theme));
			}
			await fs.writeFile(uri.fsPath, '<CommonModule corrected="true"/>');
			store.invalidateUri(uri.toString());
			assert.equal(tree.getTreeItem(module), module);
			assert.deepEqual(metadataPresentation(target).fields, {});
			assert.deepEqual(palette.diagnostics?.fields, {});
			assert.equal(problems().length, 0);
			assert.ok(await store.commit(await ticket(2), [], fields));
			const valid = metadataPresentation(target);
			const cleanIcon = tree.getTreeItem(module).iconPath as ThemedIcon;
			for (const theme of ['light', 'dark'] as const) {
				const original = await fs.readFile((module.iconPath as ThemedIcon)[theme].fsPath, 'utf8');
				assert.equal(await fs.readFile(cleanIcon[theme].fsPath, 'utf8'), composeMetadataBadge(original, 'valid', theme));
			}
			assert.equal(valid.fields[fields[1]].state, 'valid');
			assert.deepEqual(problems(), []);
			assert.deepEqual(tabMessage(), { type: 'propertyDiagnostics', fields: {} });
			await readTab();
			assert.deepEqual(tabMessage(), { type: 'propertyDiagnostics', fields: valid.fields });
			// Штатный хеш прочитан до параллельной правки, даже если новые байты уже проверены.
			await tabDiagnostics.read(async () => {
				const content = await metadataFileVersion(uri.fsPath);
				await fs.appendFile(uri.fsPath, '\n');
				assert.ok(await store.commit(await ticket(3), [], fields));
				return content;
			}, content => content);
			assert.deepEqual(tabMessage(), { type: 'propertyDiagnostics', fields: {} });
			const stat = fs.stat;
			const invalidStat = mock.method(fs, 'stat', async (...args: Parameters<typeof stat>) => {
				if (keyOfPath(String(args[0])) === keyOfPath(uri.fsPath)) { throw new Error('Нет доступа к ревизии'); }
				return stat(...args);
			});
			try {
				assert.equal(await readTab(), await metadataFileVersion(uri.fsPath));
				assert.deepEqual(tabMessage(), { type: 'propertyDiagnostics', fields: {} });
			} finally { invalidStat.mock.restore(); }
			await readTab();
			assert.deepEqual(tabMessage(), { type: 'propertyDiagnostics', fields: valid.fields });
			let observed = deferred<void>();
			const watch = watchMetadataFile(uri.fsPath, await metadataFileVersion(uri.fsPath), 10, async (read, contentOf) => {
				const value = await tabDiagnostics.check(read, contentOf);
				observed.resolve();
				return value;
			});
			let externalChanges = 0;
			watch.onDidChange(() => externalChanges++);
			try {
				await fs.utimes(uri.fsPath, new Date(), new Date(Date.now() + 2000));
				assert.ok(await store.commit(await ticket(4), [], fields));
				notifyMetadataFilesChanged([uri.fsPath]);
				await within(observed.promise);
				assert.equal(externalChanges, 0);
				assert.deepEqual(tabMessage(), { type: 'propertyDiagnostics', fields: valid.fields });
				observed = deferred<void>();
				await fs.appendFile(uri.fsPath, '<!-- external modification -->');
				assert.ok(await store.commit(await ticket(5), [], fields));
				notifyMetadataFilesChanged([uri.fsPath]);
				await within(observed.promise);
				assert.equal(externalChanges, 1);
				assert.deepEqual(tabMessage(), { type: 'propertyDiagnostics', fields: {} });
			} finally { watch.dispose(); }
			tabMessages.length = 0;
			tabClosed.fire();
			tabInput.fire({ type: 'ready' });
			store.removeUri(uri.toString());
			await readTab();
			assert.deepEqual(tabMessages, []);
			assert.equal(tree.getTreeItem(module).iconPath, module.iconPath);
			assert.deepEqual(metadataPresentation(target).fields, {});
			assert.deepEqual(problems(), []);
		} finally {
			tabClosed.fire();
			tabInput.dispose();
			tabClosed.dispose();
			for (const subscription of paletteSubscriptions) { subscription.dispose(); }
			selection.dispose();
			listen.dispose();
			for (const subscription of context.subscriptions) { subscription.dispose(); }
			store.removeProject(env.project.key);
			registration.dispose();
			await env.cleanup();
		}
	};

	test('дерево, поля и Problems обновляются при сохранении и инвалидации одного модуля', () => verifyMetadataPresentation(true));
	test('дерево и поля обновляются при сохранении и инвалидации модуля при выключенной публикации', () => verifyMetadataPresentation());

	test('#87: палитра записывает только применимые правки реквизита в XML', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(30_000);
		const env = await environment();
		const context = { ...createMockExtensionContext(env.root, fixturePath('..', '..', '..')),
			globalStorageUri: vscode.Uri.file(path.join(env.root, 'storage')) };
		const config = { 'components.path.metadataJar': jar, 'components.path.java': process.env.MD_SPARROW_JAVA ?? 'java' };
		const original = vscode.workspace.getConfiguration;
		const settings = mock.method(vscode.workspace, 'getConfiguration', (...args: Parameters<typeof original>) => {
			const actual = original(...args);
			return args[0] === '1c-platform-tools' ? { ...actual, get: (key: keyof typeof config, fallback?: unknown) =>
				config[key] ?? actual.get(key, fallback) } : actual;
		});
		const warnings = mock.method(vscode.window, 'showWarningMessage', async () => undefined);
		const xml = await fs.readFile(fixturePath('codeStyle', 'stored-field-types', 'task.xml'), 'utf8');
		const qualified = '<v8:Type>xs:string</v8:Type><v8:StringQualifiers><v8:Length>30</v8:Length>' +
			'<v8:AllowedLength>Variable</v8:AllowedLength></v8:StringQualifiers>';
		const initial = '<v8:Type>xs:boolean</v8:Type><v8:TypeSet>cfg:CatalogRef</v8:TypeSet>';
		const file = await env.write('Tasks/Поручение.xml', xml.replace(initial, qualified));
		const registration = registerPresentationFixture(context);
		const owner = new MetadataLeafTreeItem('main', 'tasks', undefined, 'Task', 'Поручение',
			path.relative(env.root, file), undefined, env.root, context.extensionUri, undefined, env.dir);
		const item = new MetadataObjectNodeTreeItem('attribute', 'attribute', 'Основание', 'Основание', false, context.extensionUri, owner);
		const neutralOwner = new MetadataLeafTreeItem('main', 'tasks', undefined, 'Task', 'Поручение',
			path.relative(env.root, file), 'ADOPTED', env.root, context.extensionUri, undefined, env.dir);
		let selected = new MetadataObjectNodeTreeItem('neutral', 'attribute', 'Основание', 'Основание', false, context.extensionUri, neutralOwner);
		const selection = new vscode.EventEmitter<vscode.TreeViewSelectionChangeEvent<vscode.TreeItem>>();
		const visibility = new vscode.EventEmitter<void>();
		const closed = new vscode.EventEmitter<void>();
		const projectChanges = new vscode.EventEmitter<unknown>();
		const incoming = new vscode.EventEmitter<unknown>();
		const outgoing = new vscode.EventEmitter<{
			type: string; ok?: boolean; error?: string; editable?: boolean; state?: PropertyPaletteState;
		}>();
		const palette = new PropertyPaletteViewProvider(context.extensionUri);
		const tree = new MetadataTreeDataProvider(context);
		const subscriptions = registerMetadataPaletteSource({
			context, metadataTreeProvider: tree, propertyPaletteProvider: palette,
			metadataTreeView: { get selection() { return [selected]; }, onDidChangeSelection: selection.event } as unknown as vscode.TreeView<vscode.TreeItem>,
			projectChanges: projectChanges.event,
		});
		const next = (type: string) => new Promise<Parameters<typeof outgoing.fire>[0]>((resolve, reject) => {
			const timer = setTimeout(() => { hook.dispose(); reject(new Error('Палитра не прислала ' + type)); }, 10_000);
			const hook = outgoing.event(message => {
				if (message.type !== type || (type === 'state' && message.editable !== true)) { return; }
				clearTimeout(timer);
				hook.dispose();
				resolve(message);
			});
		});
		const write = (edits: Record<string, string>) => {
			const response = next('applied');
			incoming.fire({ type: 'apply', edits });
			return response;
		};
		const ready = () => next('state');
		const select = async (leaf: typeof selected) => {
			const response = ready();
			selected = leaf;
			selection.fire({ selection: [selected] });
			return (await response).state!;
		};
		const preview = async () => {
			const response = next('rebuilt');
			incoming.fire({ type: 'preview', edits: { synonym: 'Предпросмотр' } });
			return (await response).state!;
		};
		const view = {
			visible: true, onDidChangeVisibility: visibility.event, onDidDispose: closed.event,
			webview: { asWebviewUri: (uri: vscode.Uri) => uri, cspSource: 'test-resource:',
				onDidReceiveMessage: incoming.event, postMessage: outgoing.fire.bind(outgoing) },
		};
		try {
			assert.ok(owner.presentationTarget);
			assert.equal(neutralOwner.presentationTarget, undefined);
			const expectedVersion = await persistedVersion(owner.presentationTarget.uri);
			const opened = ready();
			await palette.resolveWebviewView(view as unknown as vscode.WebviewView);
			assert.equal((await opened).state?.diagnostics, undefined);
			const stat = mock.method(fs, 'stat');
			try {
				const hit = await select(item);
				assert.equal(hit.diagnostics?.version, expectedVersion);
				assert.equal((await preview()).diagnostics?.version, expectedVersion);
				assert.equal(stat.mock.calls.filter(call => keyOfPath(String(call.arguments[0])) === keyOfPath(file) && call.arguments[1]?.bigint).length, 6,
					'на попадании и предпросмотре штатные ключи DTO, подписей и ссылочных типов');
			} finally { stat.mock.restore(); }
			const service = getCodeStyleService()!;
			const { store, rules } = service as unknown as { store: IssueStore; rules: RuleRegistry };
			const ruleId = 'db-object-anyref-type';
			const settingsRevision = service.getSettings(env.root)!.rules[ruleId].revision;
			const diagnosticTarget = metadataChildPaletteTarget(owner.presentationTarget, item)!;
			const propertyKey = diagnosticTarget.propertyKey!;
			await fs.utimes(file, new Date(), new Date(Date.now() + 2000));
			const colorVersion = await persistedVersion(owner.presentationTarget.uri);
			const target = { ...env.target, ...diagnosticTarget, sourceKind: 'metadata' as const };
			store.setRuleRevisions(env.project.key, { [ruleId]: settingsRevision });
			const issue = { ...env.issue('color', ruleId), ...target, area: 'metadata' as const, category: 'performance' as const,
				severity: 'error' as const, location: { ...env.issue().location, uri: target.uri },
				propertyFindings: [{ propertyKey, message: 'Неверный тип' }] };
			assert.ok(await store.commit(issuedTicket(store, { ...await env.ticket(1, ruleId), target, settingsRevision,
				sourceVersion: colorVersion, area: issue.area, category: issue.category, severity: issue.severity,
				ruleDefinitionRevision: rules.revisionOf(ruleId)! }), [issue], [propertyKey]));
			const miss = (await select(item)).diagnostics;
			assert.equal(miss?.version, colorVersion);
			assert.equal(miss?.fields.typeSingle.state, 'error');
			assert.deepEqual((await select(item)).diagnostics, miss);
			assert.deepEqual((await preview()).diagnostics, miss);
			const originalStat = fs.stat;
			const failingStat = mock.method(fs, 'stat', async (...args: Parameters<typeof originalStat>) => {
				if (keyOfPath(String(args[0])) === keyOfPath(file) && args[1]?.bigint) { throw new Error('Нет файловой ревизии'); }
				return originalStat(...args);
			});
			try {
				const fallback = await select(item);
				assert.equal(fallback.diagnostics?.version, undefined);
				assert.deepEqual(fallback.diagnostics?.fields, {});
				assert.equal((await preview()).diagnostics?.version, undefined);
			} finally { failingStat.mock.restore(); }
			await fs.writeFile(file, xml.replace(initial, qualified).replace('Основание', 'Внешнее'));
			// Штатный ключ уже снят, а содержимое успело измениться до возврата DTO.
			let changedDuringRead = false;
			const racingStat = mock.method(fs, 'stat', async (...args: Parameters<typeof originalStat>) => {
				const revision = await originalStat(...args);
				if (!changedDuringRead && keyOfPath(String(args[0])) === keyOfPath(file) && args[1]?.bigint) {
					changedDuringRead = true;
					await fs.writeFile(file, xml.replace(initial, qualified));
				}
				return revision;
			});
			try {
				const racing = await select(item);
				assert.ok(changedDuringRead);
				assert.equal(racing.diagnostics?.version, undefined);
				assert.deepEqual(racing.diagnostics?.fields, {});
			} finally { racingStat.mock.restore(); }
			assert.equal((await select(item)).diagnostics?.version, await persistedVersion(owner.presentationTarget.uri));
			const typeId = '<v8:TypeId>92fb25e9-5b34-4411-b876-cd83fa55a6e0</v8:TypeId>';
			await fs.writeFile(file, xml.replace(initial, initial + typeId + qualified));
			const runtime = await ensureMdSparrowRuntime(context);
			const read = async () => {
				const result = await runMdSparrowParamsRead(runtime,
					{ op: 'cf-md-object-get', objectXml: file, schemaVersion: 'V2_21' }, { cwd: env.dir });
				assert.equal(result.exitCode, 0, result.stderr);
				return (JSON.parse(result.stdout) as { attributes: { name: string; synonym: string; type: unknown }[] })
					.attributes.find(attribute => attribute.name === 'Основание')!;
			};
			const before = await read();
			assert.deepEqual(before.type, {
				types: ['xs:boolean', 'xs:string'],
				typeSets: ['cfg:CatalogRef'],
				typeIds: ['92fb25e9-5b34-4411-b876-cd83fa55a6e0'],
				stringQualifiers: { length: '30', allowedLength: 'VARIABLE' },
			});
			const bytes = await fs.readFile(file);
			const version = await persistedVersion(vscode.Uri.file(file).toString());
			const skipped = await write({ typeLength: '40' });
			assert.equal(skipped.ok, false);
			assert.match(skipped.error ?? '', /Пропущены.*Длина/);
			assert.deepEqual(await fs.readFile(file), bytes);
			assert.equal(await persistedVersion(vscode.Uri.file(file).toString()), version);
			const applied = await write({ synonym: 'Новый синоним', typeLength: '40' });
			assert.equal(applied.ok, true);
			assert.equal(applied.state?.diagnostics?.version, await persistedVersion(owner.presentationTarget.uri));
			assert.notEqual(applied.state?.diagnostics?.version, version);
			assert.match(String(warnings.mock.calls[0]?.arguments[0]), /Пропущены.*Длина/);
			assert.deepEqual(await read(), { ...before, synonym: 'Новый синоним' });
			assert.equal((await write({ synonym: 'Только синоним' })).ok, true);
			assert.deepEqual(await read(), { ...before, synonym: 'Только синоним' });
			assert.equal(warnings.mock.callCount(), 1);
			const oldVersion = palette.diagnostics?.version;
			assert.ok(oldVersion);
			view.visible = false;
			visibility.fire();
			const saved = await fs.readFile(file, 'utf8');
			await fs.writeFile(file, saved.replace('Только синоним', 'Изменено вне палитры'));
			const reopening = ready();
			view.visible = true;
			visibility.fire();
			const reopened = await reopening;
			assert.notEqual(reopened.state?.diagnostics?.version, oldVersion);
			assert.equal(reopened.state?.groups.flatMap(group => group.rows).find(row => row.key === 'synonym')?.value, 'Изменено вне палитры');
			const fixedTime = new Date('2025-11-12T10:00:00.000Z');
			await fs.utimes(file, fixedTime, fixedTime);
			const baseline = await select(item);
			assert.equal(baseline.diagnostics?.version, await persistedVersion(owner.presentationTarget.uri));
			const baselineStat = await fs.stat(file);
			const content = await fs.readFile(file, 'utf8');
			await fs.writeFile(file, content.replace('Изменено вне палитры', 'Обновлено из палитры'));
			await fs.utimes(file, fixedTime, fixedTime);
			const rewrittenStat = await fs.stat(file);
			assert.equal(rewrittenStat.size, baselineStat.size);
			assert.equal(rewrittenStat.mtimeMs, baselineStat.mtimeMs);
			const rewrittenVersion = await persistedVersion(owner.presentationTarget.uri);
			assert.notEqual(rewrittenVersion, baseline.diagnostics?.version);
			const rewritten = await select(item);
			const synonym = rewritten.groups.flatMap(group => group.rows).find(row => row.key === 'synonym')?.value;
			if (synonym === 'Изменено вне палитры') {
				assert.notEqual(rewritten.diagnostics?.version, rewrittenVersion, 'старая DTO не получает ревизию изменённого файла');
			} else {
				assert.equal(synonym, 'Обновлено из палитры');
			}
		} finally {
			closed.fire();
			for (const disposable of [closed, selection, visibility, projectChanges, incoming, outgoing, ...subscriptions, registration]) {
				disposable.dispose();
			}
			for (const disposable of context.subscriptions) { disposable.dispose(); }
			settings.mock.restore();
			warnings.mock.restore();
			await stopMdSparrowResidents('now');
			await env.cleanup();
		}
	});

	test('возврат к скрытой палитре сразу снимает устаревший цвет', async () => {
		const palette = new PropertyPaletteViewProvider(vscode.Uri.file(fixturePath('..', '..', '..')));
		const visibility = new vscode.EventEmitter<void>();
		const closed = new vscode.EventEmitter<void>();
		const messages: unknown[] = [];
		const view = { visible: true, onDidChangeVisibility: visibility.event, onDidDispose: closed.event,
			webview: { asWebviewUri: (uri: vscode.Uri) => uri, cspSource: 'test-resource:',
				onDidReceiveMessage: () => undefined, postMessage: (message: unknown) => { messages.push(message); } } };
		try {
			await palette.resolveWebviewView(view as unknown as vscode.WebviewView);
			const target = { projectKey: 'project', sourceKey: 'source', targetKey: 'module', uri: 'file:///module.xml' };
			palette.show('metadataTree', { title: 'Test', groups: [], diagnostics: {
				target, fields: { 'commonModule.server': { state: 'error', tooltip: 'Сервер: Нет → Да' } },
			} });
			view.visible = false;
			visibility.fire();
			messages.length = 0;
			palette.updateDiagnostics(target, {});
			assert.deepEqual(messages, []);
			view.visible = true;
			visibility.fire();
			assert.deepEqual(messages, [{type: 'propertyDiagnostics', target, fields: {}}]);
		} finally {
			closed.fire();
			visibility.dispose();
			closed.dispose();
		}
	});

	for (const palette of [false, true]) {
		test(`#87: ${palette ? 'палитра' : 'вкладка'} показывает диагностику, сохраняя значения и черновик`, async function () {
			this.timeout(20000);
			const extensionUri = vscode.Uri.file(fixturePath('..', '..', '..'));
			const panel = vscode.window.createWebviewPanel('testMetadataDiagnostics', 'Тест свойств', vscode.ViewColumn.Active, {
				enableScripts: true,
				localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'resources', 'webview')],
			});
			try {
				const tabs = buildCommonModuleEditTabs().map(tab => ({ ...tab, groups: tab.groups.map(group => ({ ...group,
					fields: group.fields.map(field => !palette && field.path === 'commonModule.server' ? { ...field, readonly: true } : field),
				})) }));
				const props = { internalName: 'Test', comment: '', commonModule: { server: true, serverCall: false,
					global: false, client: false, returnValuesReuse: 'DONT_USE' } };
				const target = { projectKey: 'project', uri: 'file:///one/Test.xml' };
				const state = (dto: typeof props) => ({ title: 'Test', groups: paletteGroupsFromSpec(tabs, dto), diagnostics: { target, fields: {} } });
				const model = { tabs: tabs.map(tab => ({ ...tab, render: 'edit' })), editable: { tabs, props }, objectType: 'CommonModule' };
				const html = await loadPropertyWebviewHtml(panel.webview, extensionUri, palette ? 'property-palette.html' : 'metadata-object.html', {
					INITIAL_JSON: JSON.stringify(model), KIND_LABEL: 'Общий модуль', OBJECT_NAME: 'Test',
				});
				// Share the single VS Code bridge between the production renderer and the assertions.
				const setup = `const testBridge = acquireVsCodeApi();
					const messages = [];
					globalThis.acquireVsCodeApi = () => ({ ...testBridge, postMessage(message) {
						messages.push(message);
						testBridge.postMessage(message);
					} });`;
				const script = `
					try {
						const send = data => window.dispatchEvent(new MessageEvent('message', { data }));
						const ensure = (ok, msg) => { if (!ok) throw new Error(msg); };
						const target = ${JSON.stringify(target)};
						const state = ${JSON.stringify(state(props))};
						const props = ${JSON.stringify(props)};
						const palette = ${palette};
						if (palette) send({ type: 'state', state, editable: true });
						const attr = palette ? 'data-property-key' : 'data-path';
						const control = key => document.querySelector('[' + attr + '="' + key + '"]');
						const server = control('commonModule.server');
						const empty = control('commonModule.serverCall');
						ensure(!empty.disabled, 'проверяемый флажок редактируется');
						const global = control('commonModule.global');
						const reuse = control('commonModule.returnValuesReuse');
						const comment = control('comment');
						const client = control('commonModule.client');
						const good = { state:'valid', tooltip:'Проверено' }, bad = { state:'error', tooltip:'Да → Нет' };
						const issueTitle = bad.tooltip + '\\nПодробнее в панели «1С: Code Style» → «Ошибки».';
						const fields = {'commonModule.server': good, 'commonModule.serverCall': bad, 'commonModule.global': good, 'commonModule.returnValuesReuse': bad};
						comment.focus();
						comment.value = 'Несохранённая правка';
						comment.dispatchEvent(new Event(palette ? 'change' : 'input'));
						send({type:'propertyDiagnostics', target, fields});
						ensure(server.checked && server.dataset.codeStyle === 'valid', 'отмеченный флажок');
						if (!palette) ensure(server.disabled && getComputedStyle(server).boxShadow !== 'none', 'контур отмеченного недоступного флажка');
						ensure(!empty.checked && empty.dataset.codeStyle === 'error' && empty.title === issueTitle, 'пустой неверный флажок');
						const label = empty.closest('.edit-row')?.querySelector('.edit-label');
						if (!palette) ensure(label?.title === issueTitle, 'пояснение на названии свойства');
						ensure(!global.checked && global.dataset.codeStyle === 'valid', 'пустой верный флажок');
						ensure(getComputedStyle(empty).boxShadow !== 'none', 'контур пустого флажка');
						ensure(reuse.tagName === 'SELECT' && reuse.dataset.codeStyle === 'error'
							&& getComputedStyle(reuse).borderTopColor === getComputedStyle(empty).accentColor, 'рамка списка');
						ensure(!client.dataset.codeStyle && !comment.dataset.codeStyle, 'поля вне правила');
						send({type:'propertyDiagnostics', target, fields:{}});
						ensure(!empty.dataset.codeStyle && !empty.title, 'исходное оформление');
						if (!palette) ensure(label?.title === 'commonModule.serverCall', 'исходная подсказка названия свойства');
						fields['commonModule.global'] = bad;
						send({type:'propertyDiagnostics', target, fields});
						ensure(!global.checked && global.dataset.codeStyle === 'error', 'цвет не меняет флажок');
						ensure(reuse.value === 'DONT_USE' && reuse.dataset.codeStyle === 'error', 'цвет не меняет значение списка');
						ensure(control('comment') === comment && document.activeElement === comment && comment.value === 'Несохранённая правка', 'черновик и фокус');
						reuse.focus();
						ensure(getComputedStyle(reuse).outlineStyle !== 'none', 'видимый фокус списка');
						reuse.value = 'DURING_REQUEST';
						reuse.dispatchEvent(new Event('change'));
						const edited = control('commonModule.returnValuesReuse');
						ensure(!edited.dataset.codeStyle && !edited.title, 'изменённое поле');
						edited.value = 'DONT_USE';
						edited.dispatchEvent(new Event('change'));
						ensure(control('commonModule.returnValuesReuse').title === issueTitle, 'возврат к сохранённому значению');
						control('commonModule.serverCall').click();
						ensure(control('commonModule.serverCall').checked && !control('commonModule.serverCall').dataset.codeStyle,
							'изменённый флаг вне сохранённого результата');
						send({ type: 'saveRequested' });
						const write = messages.findLast(message => message.type === (palette ? 'apply' : 'save'));
						ensure(palette ? write?.edits['commonModule.serverCall'] === 'true' : write?.payload.commonModule.serverCall === true,
							'неверный флаг передан в штатное сохранение');
						if (palette) {
							send({type:'propertyDiagnostics', target:{...target, uri:'file:///two/Test.xml'}, fields:{}});
							ensure(global.dataset.codeStyle === 'error', 'чужой объект');
							send({type:'state', state, editable:false});
							send({type:'propertyDiagnostics', target, fields});
							const locked = control('commonModule.serverCall');
							ensure(locked.tagName === 'DIV' && locked.dataset.codeStyle === 'error' && locked.textContent === 'Нет'
								&& getComputedStyle(locked).boxShadow !== 'none', 'контур значения только для чтения');
						} else {
							send({ type: 'saved', ok: false, error: 'проверка черновика' });
							messages.length = 0;
							send({ type: 'externalChange' });
							send({ type: 'propertyDiagnostics', fields });
							ensure(control('comment').value === 'Несохранённая правка', 'внешняя правка оставляет черновик');
							ensure(!document.getElementById('externalChange').classList.contains('hidden'), 'предупреждение о конфликте');
							ensure(!control('commonModule.global').dataset.codeStyle && !messages.length,
								'устаревшие поля остаются без цвета и без фонового чтения');
							send({ type: 'modelUpdated', props });
							messages.length = 0;
							send({ type: 'externalChange' });
							ensure(messages.map(message => message.type).join(',') === 'reload', 'чистая карточка перечитана штатно');
						}
						testBridge.postMessage({ result:'ok' });
					} catch (e) { testBridge.postMessage({ result: String(e.stack || e) }); }
				`;
				const done = new Promise<string>(resolve => panel.webview.onDidReceiveMessage(msg => {
					if (msg.result) { resolve(msg.result); }
				}));
				panel.webview.html = html
					.replace('script-src ', "script-src 'nonce-test' ")
					.replace('</head>', () => `<script nonce="test">${setup}</script></head>`)
					.replace('</body>', () => `<script nonce="test">${script}</script></body>`);
				assert.equal(await done, 'ok');
			} finally {
				panel.dispose();
			}
		});
	}
});
