import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { MetadataLeafTreeItem, MetadataTreeDataProvider } from '../../features/metadata/metadataTreeView';
import { composeBadgeSvg, type ThemedIcon } from '../../features/metadata/objectBelonging';
import { metadataPresentation, savedPropertyDiagnostics } from '../../features/codeStyle/presentation/metadataPresentation';
import { prepareMetadataPropertiesAdapter } from '../../features/codeStyle/presentation/metadataPropertiesAdapter';
import { getCodeStyleService, registerCodeStyleFeature } from '../../features/codeStyle/registerCodeStyleFeature';
import type { IssueStore } from '../../features/codeStyle/core/issueStore';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import { targetKeyOf } from '../../features/codeStyle/core/identity';
import { sourceRoots } from '../../features/codeStyle/sources/projectSource';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { environment, token } from './helpers';
import { buildCommonModuleEditTabs } from '../../features/metadata/metadataObjectEditSpec';
import { paletteGroupsFromSpec } from '../../features/properties/propertyPaletteSpec';
import { registerMetadataPaletteSource } from '../../features/properties/metadataPaletteSource';
import { PropertyPaletteViewProvider } from '../../features/properties/propertyPaletteView';
import { loadPropertyWebviewHtml } from '../../features/properties/propertyWebviewHtml';
import { metadataFileVersion, notifyMetadataFilesChanged, watchMetadataFile } from '../../features/metadata/metadataFileChanges';

suite('Code Style: отображение результатов', () => {
	test('дерево, поля и Problems обновляются при сохранении и инвалидации одного модуля', async () => {
		const env = await environment();
		const extensionRoot = fixturePath('..', '..', '..');
		const context = {
			...createMockExtensionContext(env.root, extensionRoot),
			globalStorageUri: vscode.Uri.file(path.join(env.root, 'storage')),
		};
		const registration = registerCodeStyleFeature(context);
		const service = getCodeStyleService()!;
		const { store } = service as unknown as { store: IssueStore };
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
		const ticket = async (sequence: number) => store.ticket({ sequence, ruleId, runId: 'presentation-' + sequence,
			project: env.project, projectKey: env.project.key, target: descriptor, settingsRevision: settings.revision,
			area: 'metadata', category: 'metadata', severity: 'error', sourceVersion: await persistedVersion(uri.toString()),
			cancellation: token });
		const events: unknown[] = [];
		const listen = tree.onDidChangeTreeData(item => events.push(item));
		const problems = () => vscode.languages.getDiagnostics(uri).filter(diagnostic => diagnostic.code === ruleId);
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
		const tabDiagnostics = (await prepareMetadataPropertiesAdapter(env.root, uri.fsPath, 'CommonModule'))!.attach(tab);
		const tabMessage = () => tabMessages.at(-1);
		try {
			store.setRuleRevisions(env.project.key, { [ruleId]: settings.revision });
			tabInput.fire({ type: 'ready' });
			assert.deepEqual(tabMessage(), { type: 'propertyDiagnostics', fields: {} });
			palette.show('metadataTree', { title: 'Test', groups: [], diagnostics: {
				target, version: await persistedVersion(uri.toString()), fields: {},
			} });
			assert.equal(palette.visible, false);
			assert.equal(tree.getTreeItem(module).iconPath, module.iconPath);
			assert.equal(tree.getTreeItem(other).iconPath, other.iconPath);
			assert.equal(tree.getTreeItem(adopted), adopted);
			const wrong = { ...env.issue('bad', ruleId), ...descriptor, area: 'metadata' as const, category: 'metadata' as const,
				location: { ...env.issue().location, uri: uri.toString() }, severity: 'error' as const,
				propertyDifferences: [{ propertyKey: fields[1], actual: true, expected: false, message: 'Вызов сервера: Да → Нет' }] };
			assert.ok(await store.commit(await ticket(1), [wrong], fields));
			assert.deepEqual(events, [module]);
			assert.equal(problems().length, 1);
			assert.equal(metadataPresentation(other.presentationTarget!).state, 'neutral');
			assert.equal(metadataPresentation({ ...target, projectKey: target.projectKey + '-другой' }).state, 'neutral');
			const invalid = metadataPresentation(target);
			assert.deepEqual(savedPropertyDiagnostics(target, 'previous-save'), {});
			assert.deepEqual(savedPropertyDiagnostics(target, invalid.sourceVersion), invalid.fields);
			assert.equal(invalid.state, 'invalid');
			assert.deepEqual(Object.keys(invalid.fields), fields);
			assert.equal(invalid.fields[fields[0]].state, 'valid');
			assert.match(invalid.fields[fields[1]].tooltip, /Да → Нет/);
			assert.equal(invalid.fields[fields[1]].state, 'invalid');
			assert.equal(invalid.fields[fields[2]].state, 'valid');
			assert.equal(invalid.fields['commonModule.client'], undefined);
			assert.deepEqual(palette.diagnostics?.fields, invalid.fields);
			assert.deepEqual(tabMessage(), { type: 'propertyDiagnostics', fields: invalid.fields });
			for (const state of ['invalid', 'valid'] as const) {
				if (state === 'valid') {
					await fs.writeFile(uri.fsPath, '<CommonModule corrected="true"/>');
					store.invalidateUri(uri.toString());
					assert.equal(tree.getTreeItem(module).iconPath, module.iconPath);
					assert.deepEqual(metadataPresentation(target).fields, {});
					assert.deepEqual(palette.diagnostics?.fields, {});
					assert.equal(problems().length, 0);
					assert.ok(await store.commit(await ticket(2), [], fields));
					const valid = metadataPresentation(target);
					assert.equal(valid.fields[fields[1]].state, 'valid');
					assert.deepEqual(tabMessage(), { type: 'propertyDiagnostics', fields: {} });
					tabDiagnostics.onReadVersion(valid.sourceVersion!);
					assert.deepEqual(tabMessage(), { type: 'propertyDiagnostics', fields: valid.fields });
				}
				const item = tree.getTreeItem(module);
				assert.ok(String(item.tooltip).includes(String(module.tooltip)));
				assert.ok(String(item.tooltip).includes(state === 'valid' ? 'проверены' : wrong.message));
				assert.equal(item.command, module.command);
				for (const theme of ['light', 'dark'] as const) {
					const sourceSvg = await fs.readFile(path.join(extensionRoot, 'resources', 'metadata-tree-icons',
						theme === 'dark' ? 'dark' : '', 'commonModule.svg'), 'utf8');
					const file = (item.iconPath as ThemedIcon)[theme].fsPath;
					const tinted = await fs.readFile(path.join(context.globalStorageUri.fsPath, 'metadata-tree-icons',
						'code-style', theme, `commonModule-${state}.svg`), 'utf8');
					assert.notEqual(tinted, sourceSvg);
					assert.equal(tinted.replace(/fill="[^"]+"/, 'fill="COLOR"'), sourceSvg.replace(/fill="[^"]+"/, 'fill="COLOR"'));
					assert.equal(await fs.readFile(file, 'utf8'), composeBadgeSvg(tinted, ['support', 'locked'], theme));
				}
			}
			tabMessages.length = 0;
			tabClosed.fire();
			tabInput.fire({ type: 'ready' });
			store.removeUri(uri.toString());
			tabDiagnostics.onReadVersion(tabDiagnostics.revisions.known);
			assert.deepEqual(tabMessages, []);
			assert.equal(tree.getTreeItem(module).iconPath, module.iconPath);
			assert.deepEqual(metadataPresentation(target).fields, {});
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
	});

	test('возврат к скрытой палитре сразу снимает устаревший цвет, сохраняя строки и черновик', async () => {
		const palette = new PropertyPaletteViewProvider(vscode.Uri.file(fixturePath('..', '..', '..')));
		const visibility = new vscode.EventEmitter<void>();
		const closed = new vscode.EventEmitter<void>();
		const messages: unknown[] = [];
		const view = { visible: true, onDidChangeVisibility: visibility.event, onDidDispose: closed.event,
			webview: { asWebviewUri: (uri: vscode.Uri) => uri, cspSource: 'test-resource:',
				onDidReceiveMessage: () => undefined, postMessage: (message: unknown) => { messages.push(message); } } };
		try {
			await palette.resolveWebviewView(view as unknown as vscode.WebviewView);
			const target = { projectKey: 'project', uri: 'file:///module.xml' };
			palette.show('metadataTree', { title: 'Test', groups: [], diagnostics: {
				target, fields: { 'commonModule.server': { state: 'invalid', tooltip: 'Сервер: Нет → Да' } },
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

	test('смена времени и запись тех же байтов обновляют цвета без перечитывания и предупреждения о конфликте', async () => {
		const env = await environment();
		const file = await env.write('CommonModules/Test.xml', '<CommonModule/>');
		const before = await metadataFileVersion(file, true);
		let received: (revision: string) => void = () => undefined;
		const watch = watchMetadataFile(file, await metadataFileVersion(file), 10, {
			known: before, onIdenticalContent: version => received(version),
		});
		let contentChanges = 0;
		watch.onDidChange(() => contentChanges++);
		try {
			for (const save of [
				() => fs.utimes(file, new Date(), new Date(Date.now() + 2000)),
				() => fs.writeFile(file, '<CommonModule/>'),
			]) {
				const updated = new Promise<string>(resolve => { received = resolve; });
				await save();
				notifyMetadataFilesChanged([file]);
				const after = await updated;
				assert.notEqual(after, before);
				assert.equal(after, await persistedVersion(vscode.Uri.file(file).toString()));
				assert.equal(contentChanges, 0);
			}
			const changed = new Promise<void>(resolve => watch.onDidChange(resolve));
			await fs.writeFile(file, '<CommonModule changed="true"/>');
			notifyMetadataFilesChanged([file]);
			await changed;
			assert.equal(contentChanges, 1);
			assert.equal(await watch.remember(), await persistedVersion(vscode.Uri.file(file).toString()));
		} finally {
			watch.dispose();
			await env.cleanup();
		}
	});

	for (const palette of [false, true]) {
		test(`${palette ? 'палитра' : 'вкладка'}: нативные контролы, синхронизация записи, фокус и черновик`, async function () {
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
				const saved = { ...props, commonModule: { ...props.commonModule, global: true, returnValuesReuse: 'DURING_REQUEST' } };
				const target = { projectKey: 'project', uri: 'file:///one/Test.xml' };
				const state = (dto: typeof props) => ({ title: 'Test', groups: paletteGroupsFromSpec(tabs, dto), diagnostics: { target, fields: {} } });
				const model = { tabs: tabs.map(tab => ({ ...tab, render: 'edit' })), editable: { tabs, props }, objectType: 'CommonModule' };
				const html = await loadPropertyWebviewHtml(panel.webview, extensionUri, palette ? 'property-palette.html' : 'metadata-object.html', {
					INITIAL_JSON: JSON.stringify(model), KIND_LABEL: 'Общий модуль', OBJECT_NAME: 'Test',
				});
				// Share the single VS Code bridge between the production renderer and the assertions.
				const setup = 'const testBridge = acquireVsCodeApi(); globalThis.acquireVsCodeApi = () => testBridge;';
				const script = `
					try {
						const send = data => window.dispatchEvent(new MessageEvent('message', { data }));
						const ensure = (ok, msg) => { if (!ok) throw new Error(msg); };
						const target = ${JSON.stringify(target)};
						const state = ${JSON.stringify(state(props))};
						const saved = ${JSON.stringify(saved)};
						const savedState = ${JSON.stringify(state(saved))};
						const palette = ${palette};
						if (palette) send({ type: 'state', state, editable: true });
						const attr = palette ? 'data-property-key' : 'data-path';
						const control = key => document.querySelector('[' + attr + '="' + key + '"]');
						const server = control('commonModule.server');
						const empty = control('commonModule.serverCall');
						const global = control('commonModule.global');
						const reuse = control('commonModule.returnValuesReuse');
						const comment = control('comment');
						const client = control('commonModule.client');
						const good = { state:'valid', tooltip:'Проверено' }, bad = { state:'invalid', tooltip:'Да → Нет' };
						const fields = {'commonModule.server': good, 'commonModule.serverCall': bad, 'commonModule.global': good, 'commonModule.returnValuesReuse': bad};
						comment.focus();
						comment.value = 'Несохранённая правка';
						comment.dispatchEvent(new Event(palette ? 'change' : 'input'));
						send({type:'propertyDiagnostics', target, fields});
						ensure(server.checked && server.dataset.codeStyle === 'valid', 'отмеченный флажок');
						if (!palette) ensure(server.disabled && getComputedStyle(server).boxShadow !== 'none', 'контур отмеченного недоступного флажка');
						ensure(!empty.checked && empty.dataset.codeStyle === 'invalid' && empty.title === bad.tooltip, 'пустой неверный флажок');
						ensure(!global.checked && global.dataset.codeStyle === 'valid', 'пустой верный флажок');
						ensure(getComputedStyle(empty).boxShadow !== 'none', 'контур пустого флажка');
						ensure(reuse.tagName === 'SELECT' && reuse.dataset.codeStyle === 'invalid'
							&& getComputedStyle(reuse).borderTopColor === getComputedStyle(empty).accentColor, 'рамка списка');
						ensure(!client.dataset.codeStyle && !comment.dataset.codeStyle, 'поля вне правила');
						send({type:'propertyDiagnostics', target, fields:{}});
						ensure(!empty.dataset.codeStyle && !empty.title, 'исходное оформление');
						if (palette) send({type:'savedFieldValues', state: savedState});
						else send({type:'savedFieldValues', props:saved});
						fields['commonModule.global'] = bad;
						send({type:'propertyDiagnostics', target, fields});
						ensure(global.checked && global.dataset.codeStyle === 'invalid', 'сохранённый флажок');
						ensure(reuse.value === 'DURING_REQUEST' && reuse.dataset.codeStyle === 'invalid', 'сохранённый список');
						ensure(control('comment') === comment && document.activeElement === comment && comment.value === 'Несохранённая правка', 'черновик и фокус');
						reuse.focus();
						ensure(getComputedStyle(reuse).outlineOffset === '3px', 'контур фокуса списка');
						reuse.value = 'DONT_USE';
						reuse.dispatchEvent(new Event('change'));
						const edited = control('commonModule.returnValuesReuse');
						ensure(!edited.dataset.codeStyle && !edited.title, 'изменённое поле');
						edited.value = 'DURING_REQUEST';
						edited.dispatchEvent(new Event('change'));
						ensure(control('commonModule.returnValuesReuse').title === bad.tooltip, 'возврат к сохранённому значению');
						if (palette) {
							send({type:'propertyDiagnostics', target:{...target, uri:'file:///two/Test.xml'}, fields:{}});
							ensure(global.dataset.codeStyle === 'invalid', 'чужой объект');
							send({type:'state', state, editable:false});
							send({type:'propertyDiagnostics', target, fields});
							const locked = control('commonModule.serverCall');
							ensure(locked.tagName === 'DIV' && locked.dataset.codeStyle === 'invalid' && locked.textContent === 'Нет'
								&& getComputedStyle(locked).boxShadow !== 'none', 'контур значения только для чтения');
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
