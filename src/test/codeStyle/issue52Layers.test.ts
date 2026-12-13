import * as assert from 'node:assert/strict';
import { declaredMembers } from '../../features/codeStyle/analysis/metadata/metadataMembers';
import type { QueryTableSchema } from '../../features/codeStyle/analysis/sdbl/queryTableSchema';
import type { MetadataGroup } from '../../features/codeStyle/sources/metadata/composition/metadataComposition';
import { effectiveProperties, publicProperties } from '../../features/codeStyle/sources/metadata/composition/metadataEffectiveProperties';
import { composeQueryTables } from '../../features/codeStyle/sources/metadata/queries/queryMetadataComposition';

const text = { types: ['xs:string'] };
const number = { types: ['xs:decimal'] };
const added = { name: 'Added', type: number, objectBelonging: 'Own' };

function group(kind: string, ...descriptions: Record<string, unknown>[]): MetadataGroup {
	const name = 'Test';
	const fullName = kind + '.' + name;
	const layers = descriptions.map((description, index) => {
		const sourceKey = 'source' + index;
		const targetKey = sourceKey + '/' + fullName;
		const object = { sourceKey, targetKey, uri: 'file:///' + targetKey, name, kind, fullName, displayName: fullName };
		const target = { ...object, projectKey: 'project', sourceRoot: sourceKey, format: 'designer' as const, sourceKind: 'metadata' as const };
		return { item: { object, target }, version: '1', properties: { kind, internalName: name, ...description } };
	});
	return { object: layers[0].item.object, layers, complete: true, ownerStatus: 'known',
		provenance: { scope: 'sources', sources: layers.map(layer => layer.item.object), issues: [] } };
}

suite('Code Style #52: состав штатных DTO', () => {
	test('Один слой сохраняет исходные свойства с отдельными служебными коллекциями', () => {
		const catalog = group('Catalog', { catalog: { codeLength: 9 } });
		const first = effectiveProperties(catalog);
		const second = effectiveProperties(catalog);
		assert.notEqual(first, second);
		assert.equal(first.properties, catalog.layers[0].properties);
		assert.equal(second.properties, catalog.layers[0].properties);
		for (const key of ['origins', 'conflicts', 'changedTypes', 'members'] as const) {
			assert.notEqual(first[key], second[key]);
		}
	});

	test('Два одинаковых изменения длины кода добавляют поле, заимствование без оригинала не добавляет общий реквизит', async () => {
		const extended = { catalog: { codeLength: 9, propertyStates: { codeLength: 'Extended' } } };
		const catalog = group('Catalog', { catalog: { codeLength: 0 } }, extended, extended);
		const common = group('CommonAttribute', { commonAttribute: { autoUse: 'USE', type: text } });
		const tables = await composeQueryTables(catalog.layers[0].item, async ({ object: owner }) => [{
			owner, name: owner.fullName, object: owner.fullName, objectKind: owner.kind, parameters: [], complete: true,
			kind: 'main', fields: owner === catalog.object ? [] : [{ name: 'Код', nameEn: 'Code', kind: 'standard' }],
		}], catalog, new Map([[common.object.fullName.toLowerCase(), { ...common, ownerStatus: 'missing', complete: false }]]));
		assert.deepEqual(tables?.[0].fields.map(field => field.name), ['Код']);
		assert.equal(tables?.[0].complete, false);
	});

	test('Переопределение стандартного поля, расширение типа, строки заимствованной части и общий реквизит', async () => {
		const catalog = group('Catalog', {
			catalog: { codeLength: 9 }, attributes: [{ name: 'Value', type: text }],
			tabularSections: [{ name: 'Rows', attributes: [{ name: 'Base', type: text }] }],
		}, {
			catalog: { codeLength: 0, propertyStates: { codeLength: 'Extended' } },
			attributes: [{ name: 'Value', type: number, objectBelonging: 'Adopted', propertyStates: { type: 'MultiState' } }],
			tabularSections: [{ name: 'Rows', objectBelonging: 'Adopted', attributes: [added] }],
		});
		const common = group('CommonAttribute', {
			commonAttribute: { autoUse: 'DONT_USE', type: text },
			contentMembers: [{ ref: catalog.object.fullName, mode: 'USE' }],
		});
		const merged = effectiveProperties(catalog);
		assert.equal(effectiveProperties(catalog), merged);
		const copy = effectiveProperties({ ...catalog });
		assert.notEqual(copy, merged);
		assert.deepEqual(copy, merged);
		assert.equal(merged.conflicts.size, 0);
		assert.equal(publicProperties(catalog, true).origins.get('rows.added'), catalog.layers[1].item.object);
		assert.deepEqual(declaredMembers(merged.properties, 'Rows').fields.map(field => field.name), ['Base', 'Added']);
		const tables = await composeQueryTables(catalog.layers[0].item, async ({ object: owner }): Promise<QueryTableSchema[]> => {
			const base = owner === catalog.object;
			const table = { owner, object: owner.fullName, objectKind: owner.kind, parameters: [], complete: true };
			return [
				{ ...table, name: owner.fullName, kind: 'main', fields: base ? [
					{ name: 'Код', nameEn: 'Code', kind: 'standard' }, { name: 'Value', kind: 'attribute', type: text },
				] : [{ name: 'Value', kind: 'attribute', type: number }] },
				{ ...table, name: owner.fullName + '.Rows', kind: 'tabularSection',
					fields: [{ name: base ? 'Base' : 'Added', kind: 'attribute' }] },
			];
		}, catalog, new Map([[common.object.fullName.toLowerCase(), common]]));
		assert.ok(tables?.[0].complete);
		assert.deepEqual(tables[0].fields.map(field => field.name), ['Value', 'Test']);
		assert.deepEqual(tables[0].fields[0].type?.types, ['xs:string', 'xs:decimal']);
		assert.deepEqual(tables[0].nestedTables?.[0].fields.map(field => field.name), ['Base', 'Added']);
	});

	test('Регистр сохраняет измерение и новый ресурс при спорном режиме записи в обоих порядках', () => {
		const first = { register: { writeMode: 'INDEPENDENT' }, propertyStates: { writeMode: 'Extended' }, resources: [added] };
		const second = { register: { writeMode: 'RECORDER_SUBORDINATE' }, propertyStates: { writeMode: 'Extended' } };
		for (const layers of [[first, second], [second, first]]) {
			const register = group('InformationRegister', { dimensions: [{ name: 'Base', type: text }] }, ...layers);
			const merged = effectiveProperties(register);
			assert.ok(merged.conflicts.has('register.writeMode'));
			assert.equal(merged.properties.register?.writeMode, undefined);
			assert.deepEqual(declaredMembers(merged.properties).fields.map(field => field.name).sort(), ['Added', 'Base']);
		}
	});
});
