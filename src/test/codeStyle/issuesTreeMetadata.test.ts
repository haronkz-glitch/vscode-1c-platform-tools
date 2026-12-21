import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { createIssueFileClassifier } from '../../features/codeStyle/presentation/issueFileMetadata';
import { resolveBslPathFromMetadata } from '../../features/diagnostics/metadataPathResolver';
import { commandModuleFileOf, configurationModuleFile, formModuleFileOf, nestedSubsystemFileOf, objectFile } from '../../shared/objectPaths';
import { withFacts, issuedTicket, environment } from './helpers';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import { childrenOfKind, nextTreeEvent, treeHarness } from './issuesTreeHarness';

suite('Code Style: классификация файлов метаданных', () => {
	test('источники расширения и внешней обработки не смешиваются с конфигурацией', async () => {
		const env = await environment();
		try {
			const extension = { dir: path.join(env.dir, 'extensions', 'Integration'), format: 'designer' as const,
				name: 'Интеграция', isExtension: true };
			const external = { dir: path.join(env.root, 'external'), format: 'designer' as const,
				kind: 'processor' as const, name: 'ИмяОбработки', file: 'ДругойФайл' };
			const layout = { ...env.project.layout, extensions: [extension], processors: [external] };
			let reads = 0;
			const project = { ...env.project, get layout() { reads++; return layout; } };
			const classify = createIssueFileClassifier();
			const relative = 'Documents/Заказ/Ext/ObjectModule.bsl';
			const main = classify(vscode.Uri.file(path.join(env.dir, relative)).toString(), { project });
			const prepared = reads;
			assert.ok(prepared > 0);
			const uri = vscode.Uri.file(path.join(extension.dir, relative)).toString();
			const ext = classify(uri, { project });
			assert.equal(reads, prepared);
			assert.equal(createIssueFileClassifier()(uri, { project })?.ownerKey, ext?.ownerKey);
			assert.ok(reads > prepared);
			const updated = { ...env.project, layout: { ...layout, extensions: [{ ...extension, name: 'Новое' }] } };
			assert.equal(classify(uri, { project: updated })?.sourceDescription, 'Расширение: Новое');
			assert.ok(classify(env.target.uri, { project, target: env.target }));
			for (const target of [{ ...env.target, sourceRoot: extension.dir }, { ...env.target, format: 'edt' as const }]) {
				assert.equal(classify(env.target.uri, { project, target }), undefined);
			}
			assert.equal(main?.objectLabel, ext?.objectLabel);
			assert.notEqual(main?.ownerKey, ext?.ownerKey);
			assert.equal(main?.sourceDescription, 'Основная конфигурация');
			assert.equal(ext?.sourceDescription, 'Расширение: Интеграция');
			const extModule = classify(vscode.Uri.file(path.join(extension.dir, 'Ext/SessionModule.bsl')).toString(), { project });
			assert.equal(extModule?.objectLabel, 'Расширение.Интеграция');
			const descriptor = classify(vscode.Uri.file(path.join(external.dir, 'ДругойФайл.xml')).toString(), { project });
			const module = classify(vscode.Uri.file(path.join(external.dir, 'ДругойФайл/Ext/ObjectModule.bsl')).toString(), { project });
			assert.equal(descriptor?.objectLabel, 'ВнешняяОбработка.ИмяОбработки');
			assert.equal(descriptor?.ownerKey, module?.ownerKey);
			assert.equal(module?.kind, 'module');
		} finally { await env.cleanup(); }
	});

	test('раскладки EDT и конфигуратора, виды объектов и неизвестные файлы', async () => {
		const env = await environment();
		try {
			for (const format of ['designer', 'edt'] as const) {
				const configuration = { ...env.project.layout.configuration!, format };
				const project = { ...env.project, layout: { ...env.project.layout, configuration } };
				const root = format === 'edt' ? path.join(configuration.dir, 'src') : configuration.dir;
				const classify = createIssueFileClassifier();
				const fromPath = (relative: string) => classify(vscode.Uri.file(path.join(root, relative)).toString(), { project });
				const examples = [
					['Документ.Заказ.МодульОбъекта', 'Документ.Заказ', 'module'],
					['Документ.Заказ.МодульМенеджера', 'Документ.Заказ', 'module'],
					['Справочник.Файлы.Форма.ФормаЭлемента.Форма', 'Справочник.Файлы', 'form'],
					['ОбщийМодуль.РаботаСФайлами.Модуль', 'ОбщийМодуль.РаботаСФайлами', 'module'],
					['ОбщаяФорма.Настройки.Форма', 'ОбщаяФорма.Настройки', 'module'],
					['ОбщаяКоманда.Открыть.Модуль', 'ОбщаяКоманда.Открыть', 'module'],
					['HTTPСервис.Биллинг.Модуль', 'HTTPСервис.Биллинг', 'module'],
					['WebСервис.Обмен.Модуль', 'WebСервис.Обмен', 'module'],
					['РегистрСведений.Курсы.МодульНабораЗаписей', 'РегистрСведений.Курсы', 'module'],
					['Константа.Настройка.МодульЗначения', 'Константа.Настройка', 'module'],
				] as const;
				for (const [metadata, owner, kind] of examples) {
					const relative = resolveBslPathFromMetadata(metadata, format);
					assert.ok(relative, metadata);
					const result = fromPath(relative);
					assert.equal(result?.objectLabel, owner, `${format}: ${metadata}`);
					assert.equal(result?.kind, kind, `${format}: ${metadata}`);
					assert.ok(result?.sourceDescription, `${format}: ${metadata}`);
				}
				const description = fromPath(objectFile(format, 'Документ', 'Заказ')!);
				assert.equal(description?.objectLabel, 'Документ.Заказ');
				assert.equal(description?.kind, 'description');
				const entry = path.join(root, objectFile(format, 'Документ', 'Заказ')!);
				for (const [file, kind, icon] of [
					[formModuleFileOf(entry, 'Список'), 'form', 'form.svg'],
					[commandModuleFileOf(entry, 'Открыть'), 'command', 'command.svg'],
				] as const) {
					const uri = vscode.Uri.file(file);
					const dotted = uri.with({ path: uri.path.replace(/\/(Forms|Commands)\//i, '/./$1/') });
					assert.notEqual(dotted.path, uri.path);
					const regular = classify(uri.toString(), { project });
					assert.equal(regular?.kind, kind);
					assert.equal(regular?.icon, icon);
					assert.deepEqual(classify(dotted.toString(), { project }), regular);
				}
				const subsystem = path.join(root, objectFile(format, 'Подсистема', 'Анкеты')!);
				const nested = nestedSubsystemFileOf(subsystem, 'Респонденты');
				assert.equal(classify(vscode.Uri.file(nested).toString(), { project })?.objectLabel, 'Подсистема.Респонденты');
				for (const module of ['ManagedApplicationModule.bsl', 'OrdinaryApplicationModule.bsl', 'SessionModule.bsl', 'ExternalConnectionModule.bsl']) {
					const file = configurationModuleFile(root, format, module);
					const result = classify(vscode.Uri.file(file).toString(), { project });
					assert.equal(result?.objectLabel, 'Конфигурация.Test', `${format}: ${module}`);
				}
				assert.equal(fromPath('Unknown/Module.bsl'), undefined);
			}
		} finally { await env.cleanup(); }
	});
});


suite('Code Style: дерево объектов метаданных', () => {
	test('038-10-0001: изменение суммы у скрытого и видимого объекта сохраняет модуль и кэш описания', async () => {
		const env = await environment();
		const { provider, calls, dispose } = treeHarness(env.store, env.root);
		try {
			const description = vscode.Uri.file(await env.write('CommonModules/Test.xml')).toString();
			const other = vscode.Uri.file(await env.write('Other.bsl')).toString();
			const at = (id: string, uri: string) => ({ ...env.issue(id), location: { ...env.issue().location, uri } });
			const ticket = await env.ticket();
			const xml = withFacts({ ...ticket, target: { ...ticket.target, targetKey: 'xml', uri: description },
				sourceVersion: await persistedVersion(description) });
			const commit = async (sequence: number, extra: string) => {
				assert.ok(await env.store.commit(withFacts({ ...ticket, sequence }), [env.issue(), at('extra', extra), at('other', other)]));
			};
			let classifications = 0;
			const classify = provider['classifyFile'];
			provider['classifyFile'] = (...args) => { classifications++; return classify(...args); };
			const initial = nextTreeEvent(provider);
			await commit(1, other);
			const group = childrenOfKind(provider, 'group').find(node => node.count)!;
			const [rule] = childrenOfKind(provider, 'rule', group);
			const [module, neighbor] = childrenOfKind(provider, 'file', rule);
			const owner = module.owner!;
			const moduleId = module.id, ownerId = owner.id;
			assert.deepEqual(await initial, [group]);
			assert.equal(owner.count, 1);
			const hidden = nextTreeEvent(provider);
			await commit(2, env.target.uri);
			assert.deepEqual(await hidden, [module, neighbor]);
			assert.deepEqual([owner.count, module.count, classifications], [2, 2, 2]);
			const added = nextTreeEvent(provider);
			assert.ok(await env.store.commit(xml, [at('description', description)]));
			assert.deepEqual(await added, [group]);
			assert.equal(provider.getChildren(rule)[0], owner);
			assert.equal(owner.count, 3);
			const leaf = provider.getChildren(owner)[1];
			const item = provider.getTreeItem(leaf);
			const visible = nextTreeEvent(provider);
			await commit(3, other);
			assert.deepEqual(await visible, [owner, neighbor]);
			assert.deepEqual([owner.count, module.count, rule.count], [2, 1, 4]);
			assert.equal(provider.getTreeItem(provider.getChildren(owner)[1]), item);
			const replaced = nextTreeEvent(provider);
			assert.ok(await env.store.commit(withFacts({ ...xml, sequence: 4 }), [at('changed', description)]));
			assert.deepEqual(await replaced, [owner]);
			assert.equal(provider.getChildren(owner)[1].id, 'issue:changed');
			const removed = nextTreeEvent(provider);
			assert.ok(await env.store.commit(withFacts({ ...xml, sequence: 5 }), []));
			assert.deepEqual(await removed, [group]);
			assert.equal(provider.getChildren(rule)[0], module);
			assert.deepEqual([module.id, owner.id, owner.count], [moduleId, ownerId, 1]);
			assert.deepEqual([calls.lists, classifications], [1, 3]);
		} finally { dispose(); await env.cleanup(); }
	});

	test('переименование источника обновляет владельца двух модулей с прежним id', async () => {
		const env = await environment();
		const { provider, dispose } = treeHarness(env.store, env.root);
		try {
			const targets = await Promise.all(['SessionModule.bsl', 'OrdinaryApplicationModule.bsl'].map(async (name, i) => ({
				...env.target, targetKey: 'config-' + i, uri: vscode.Uri.file(await env.write('Ext/' + name)).toString(),
			})));
			const commit = async (i: number, sequence: number, renamed: boolean) => {
				const target = targets[i];
				const project = renamed ? { ...env.project, layout: { ...env.project.layout,
					configuration: { ...env.project.layout.configuration!, name: 'НовоеИмя' } } } : env.project;
				const ticket = issuedTicket(env.store, { ...await env.ticket(sequence), project, target, sourceVersion: await persistedVersion(target.uri) });
				const issue = { ...env.issue('config-' + i), targetKey: target.targetKey, location: { ...env.issue().location, uri: target.uri } };
				assert.ok(await env.store.commit(ticket, [issue]));
			};
			await commit(0, 1, false);
			await commit(1, 2, false);
			const group = childrenOfKind(provider, 'group').find(item => item.count)!;
			const [rule] = childrenOfKind(provider, 'rule', group);
			const [owner] = childrenOfKind(provider, 'object', rule);
			assert.equal(owner.metadata.objectLabel, 'Конфигурация.Test');
			await commit(0, 3, true);
			const [updated] = childrenOfKind(provider, 'object', rule);
			assert.equal(updated.id, owner.id);
			assert.equal(updated.metadata.objectLabel, 'Конфигурация.НовоеИмя');
			assert.equal(provider.getTreeItem(updated).label, 'Конфигурация.НовоеИмя (2)');
			assert.equal(updated.count, 2);
		} finally { dispose(); await env.cleanup(); }
	});

	test('один объект объединяет описание и модули, сортировка и ленивые листья', async () => {
		const env = await environment();
		const { provider, calls, dispose } = treeHarness(env.store, env.root);
		try {
			const paths = [
				'Documents/Заказ/Forms/ФормаСписка/Ext/Form/Module.bsl',
				'Documents/Заказ/Commands/Открыть/Ext/CommandModule.bsl',
				'Documents/Заказ/Ext/ManagerModule.bsl',
				'Documents/Заказ/Ext/ObjectModule.bsl',
				'Documents/Заказ.xml',
				'Catalogs/Валюты/Ext/ManagerModule.bsl',
				'Unknown/Other.bsl',
			];
			for (const [i, relative] of paths.entries()) {
				const uri = vscode.Uri.file(await env.write(relative)).toString();
				const target = { ...env.target, uri: i === 5 ? env.target.uri : uri, targetKey: 'target-' + i };
				const ticket = issuedTicket(env.store, { ...await env.ticket(i + 1), target, sourceVersion: await persistedVersion(target.uri) });
				const issue = { ...env.issue('issue-' + i), targetKey: target.targetKey, location: { ...env.issue().location, uri },
					...(i === 5 && { relatedLocations: [{ ...env.issue().location, uri: env.target.uri }] }) };
				assert.ok(await env.store.commit(ticket, [issue]));
			}
			const group = childrenOfKind(provider, 'group').find(item => item.count)!;
			const [rule] = childrenOfKind(provider, 'rule', group);
			assert.equal(calls.lists, 0);
			const children = provider.getChildren(rule);
			assert.deepEqual(children.map(item => item.kind), ['object', 'object', 'file']);
			assert.deepEqual(children.map(item => item.kind === 'object' ? item.metadata.objectLabel : 'unknown'),
				['Документ.Заказ', 'Справочник.Валюты', 'unknown']);
			const [document, catalog] = children;
			assert.equal(document.kind, 'object');
			assert.equal(catalog.kind, 'object');
			if (document.kind !== 'object' || catalog.kind !== 'object') { return; }
			assert.deepEqual([rule.count, document.count, catalog.count], [7, 5, 1]);
			assert.ok(provider.getTreeItem(document).description);
			assert.ok(provider.getTreeItem(catalog).description);
			assert.equal(calls.leaves, 0);
			const entries = provider.getChildren(document);
			assert.deepEqual(entries.map(item => item.kind).sort(), ['file', 'file', 'file', 'file', 'issue']);
			assert.equal(calls.leaves, 1);
			const modules = entries.filter(item => item.kind === 'file');
			assert.deepEqual(modules.map(item => item.metadata?.label),
				['Модуль объекта', 'Модуль менеджера', 'Команда.Открыть', 'Форма.ФормаСписка']);
			assert.equal(provider.getChildren(catalog).length, 1);
			assert.equal(calls.leaves, 1);
			provider.getChildren(modules[0]);
			assert.equal(calls.leaves, 2);
			provider.collapse(document);
			const before = { ...calls };
			const descriptionUri = vscode.Uri.file(path.join(env.dir, 'Documents/Заказ.xml')).toString();
			const target = { ...env.target, uri: descriptionUri, targetKey: 'target-4' };
			const ticket = issuedTicket(env.store, { ...await env.ticket(10), target, sourceVersion: await persistedVersion(descriptionUri) });
			const direct = (id: string) => ({ ...env.issue(id), targetKey: target.targetKey,
				location: { ...env.issue().location, uri: descriptionUri } });
			assert.ok(await env.store.commit(ticket, [direct('new-1'), direct('new-2')]));
			const refreshed = provider.getChildren(document);
			assert.equal(document.count, 6);
			assert.equal(provider.getChildren(rule)[1], catalog);
			assert.deepEqual(refreshed.filter(item => item.kind === 'issue').map(item => item.issue.id), ['new-1', 'new-2']);
			assert.equal(calls.lists, before.lists);
			assert.equal(calls.leaves, before.leaves + 1);
		} finally { dispose(); await env.cleanup(); }
	});
});
