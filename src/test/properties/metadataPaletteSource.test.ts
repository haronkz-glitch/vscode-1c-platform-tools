import * as assert from 'node:assert';
import * as vscode from 'vscode';
import { metadataChildPaletteTarget } from '../../features/codeStyle/presentation/metadataPaletteAdapter';
import type { MetadataTreeDataProvider } from '../../features/metadata/metadataTreeView';
import { registerMetadataPaletteSource } from '../../features/properties/metadataPaletteSource';
import { PropertyPaletteViewProvider } from '../../features/properties/propertyPaletteView';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';

suite('палитра свойств: смена проекта', () => {
	test('адрес выделенного реквизита различает проект, объект и табличную часть', () => {
		const owner = { projectKey: 'project', sourceKey: 'source', targetKey: 'catalog', uri: 'file:///project/catalog.xml' };
		const child = { nodeKind: 'tabularAttribute', name: 'Товар', tabularSectionName: 'Строки' };
		const first = metadataChildPaletteTarget(owner, child);
		assert.strictEqual(first, metadataChildPaletteTarget(owner, child));
		assert.deepStrictEqual(first, { ...owner, propertyKey: 'tabularSections["строки"].attributes["товар"].type' });
		const second = metadataChildPaletteTarget(owner, { ...child, tabularSectionName: 'Дополнительные' });
		assert.notStrictEqual(first?.propertyKey, second?.propertyKey);
		assert.strictEqual(metadataChildPaletteTarget(undefined, child), undefined);
	});

	test('смена проекта гасит свойства любого источника', () => {
		const context = createMockExtensionContext();
		const palette = new PropertyPaletteViewProvider(context.extensionUri);
		const selection = new vscode.EventEmitter<vscode.TreeViewSelectionChangeEvent<vscode.TreeItem>>();
		const projectChanges = new vscode.EventEmitter<unknown>();
		const { disposables } = registerMetadataPaletteSource({
			context,
			metadataTreeProvider: {} as MetadataTreeDataProvider,
			metadataTreeView: { selection: [], onDidChangeSelection: selection.event } as unknown as vscode.TreeView<vscode.TreeItem>,
			propertyPaletteProvider: palette,
			projectChanges: projectChanges.event,
		});
		try {
			palette.show('C:/ws/src/cf/Catalogs/Валюты/Forms/ФормаЭлемента/Ext/Form.xml', { title: 'Наименование', groups: [] });
			assert.ok(palette.owner);

			projectChanges.fire(undefined);

			assert.strictEqual(palette.owner, undefined);
		} finally {
			for (const disposable of disposables) {
				disposable.dispose();
			}
			selection.dispose();
			projectChanges.dispose();
		}
	});

	test('гашение по источнику не трогает чужие свойства', () => {
		const palette = new PropertyPaletteViewProvider(createMockExtensionContext().extensionUri);
		palette.show('форма', { title: 'Наименование', groups: [] });

		palette.clear('metadataTree');
		assert.strictEqual(palette.owner, 'форма');

		palette.reset();
		assert.strictEqual(palette.owner, undefined);
	});
});
