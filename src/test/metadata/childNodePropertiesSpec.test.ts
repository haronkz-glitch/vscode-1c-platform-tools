import * as assert from 'node:assert';
import {
	applyChildNodeEdits,
	childNodeDtoList,
	childNodeKindLabel,
	childNodeTabs,
	findChildNode,
	findTabularAttribute,
} from '../../features/properties/childNodePropertiesSpec';
import { paletteGroupsFromSpec } from '../../features/properties/propertyPaletteSpec';

const objectDto = {
	kind: 'catalog',
	internalName: 'Валюты',
	attributes: [
		{ name: 'НаименованиеПолное', synonym: 'Наименование валюты', comment: '', type: { types: ['xs:string'] } },
		{ name: 'Наценка', synonym: 'Наценка', comment: 'процент', type: { types: ['xs:decimal'] } },
	],
	tabularSections: [{ name: 'Представления', synonym: 'Представления', comment: '' }],
};

suite('Свойства узлов состава объекта', () => {
	test('вид узла определяет список DTO и подпись', () => {
		assert.strictEqual(childNodeDtoList('attribute'), 'attributes');
		assert.strictEqual(childNodeDtoList('tabularSection'), 'tabularSections');
		assert.strictEqual(childNodeDtoList('value'), 'enumValues');
		assert.strictEqual(childNodeDtoList('form'), undefined, 'у формы своих свойств в DTO объекта нет');
		assert.strictEqual(childNodeKindLabel('attribute'), 'Реквизит');
		assert.strictEqual(childNodeKindLabel('tabularAttribute'), 'Реквизит табличной части');
	});

	test('перерасчёт, таблица и куб описаны своими файлами: правки в палитре у них нет', () => {
		for (const kind of ['recalculation', 'table', 'cube']) {
			assert.strictEqual(childNodeDtoList(kind), undefined, kind);
		}
		assert.strictEqual(childNodeDtoList('command'), 'commands', 'команда лежит в составе целиком');
		const fields = childNodeTabs(false).flatMap((tab) => tab.groups.flatMap((group) => group.fields));
		assert.deepStrictEqual(
			fields.map((field) => [field.path, field.readonly]),
			[['name', true]],
			'видно только имя'
		);
	});

	test('узел находится по имени, один тип идёт значением для списка', () => {
		const node = findChildNode(objectDto, 'attributes', 'Наценка');

		assert.strictEqual(node?.synonym, 'Наценка');
		assert.strictEqual(node?.comment, 'процент');
		assert.strictEqual(node?.typeSingle, 'xs:decimal', 'тип правится списком, значение идёт как в XML');
	});

	test('нет такого узла - нет и свойств', () => {
		assert.strictEqual(findChildNode(objectDto, 'attributes', 'Нету'), undefined);
		assert.strictEqual(findChildNode(objectDto, 'dimensions', 'Наценка'), undefined);
	});

	test('правятся синоним, комментарий и тип, имя только показывается', () => {
		const node = findChildNode(objectDto, 'attributes', 'Наценка');
		const options = [{ value: 'xs:decimal', label: 'Число' }, { value: 'xs:string', label: 'Строка' }];
		const rows = new Map(
			paletteGroupsFromSpec(childNodeTabs(true, node, options), node).flatMap((g) => g.rows).map((r) => [r.key, r])
		);

		assert.strictEqual(rows.get('synonym')?.readonly, false);
		assert.strictEqual(rows.get('comment')?.readonly, false);
		assert.strictEqual(rows.get('name')?.readonly, true, 'переименование - отдельная операция');
		assert.strictEqual(rows.get('typeSingle')?.readonly, false, 'тип выбирается списком');
		assert.strictEqual(rows.get('typeSingle')?.kind, 'select');
	});

	test('у нередактируемого вида все строки только для чтения', () => {
		const rows = paletteGroupsFromSpec(childNodeTabs(false), { name: 'ФормаСписка' }).flatMap((g) => g.rows);

		assert.ok(rows.length > 0, 'имя всё равно показывается');
		assert.ok(rows.every((row) => row.readonly === true));
	});

	test('правка узла ложится в DTO объекта, остальное не трогается', () => {
		const next = applyChildNodeEdits(objectDto, 'attributes', 'Наценка', {
			synonym: 'Наценка на курс',
			comment: '',
			name: 'ДругоеИмя',
		}) as typeof objectDto;

		assert.strictEqual(next.attributes[1].synonym, 'Наценка на курс');
		assert.strictEqual(next.attributes[1].comment, '');
		assert.strictEqual(next.attributes[1].name, 'Наценка', 'имя через палитру не меняется');
		assert.strictEqual(next.attributes[0].synonym, 'Наименование валюты', 'соседний реквизит не тронут');
		assert.strictEqual(objectDto.attributes[1].synonym, 'Наценка', 'исходный DTO не меняется');
	});

	test('пропавший узел даёт пустой результат, а не порчу DTO', () => {
		assert.strictEqual(applyChildNodeEdits(objectDto, 'attributes', 'Нету', { synonym: 'X' }), undefined);
		assert.strictEqual(applyChildNodeEdits(objectDto, 'enumValues', 'Наценка', { synonym: 'X' }), undefined);
	});

	test('множество типов видно в поле «Тип» и не выдаётся за редактируемый одиночный тип', () => {
		const dto = {
			attributes: [
				{ name: 'Получатель', type: { types: [], typeSets: ['cfg:AnyIBRef'] } },
				{ name: 'Значение', type: { types: ['xs:string', 'cfg:CatalogRef.Валюты'], typeSets: ['cfg:CatalogRef'] } },
			],
		};
		for (const [name, text] of [['Получатель', 'AnyIBRef'], ['Значение', 'Строка, Справочник: Валюты, CatalogRef']]) {
			const node = findChildNode(dto, 'attributes', name, { CatalogRef: 'Справочник' });
			assert.strictEqual(node?.typeSingle, undefined);
			assert.strictEqual(node?.typeText, text);
			const rows = paletteGroupsFromSpec(childNodeTabs(true, node), node).flatMap(group => group.rows);
			assert.strictEqual(rows.find(row => row.key === 'typeText')?.readonly, true);
		}
	});

	test('правка другого свойства сохраняет типы, множества, идентификаторы и квалификаторы', () => {
		const type = {
			types: ['xs:string', 'xs:boolean'],
			typeSets: ['cfg:AnyIBRef'],
			typeIds: ['opaque'],
			stringQualifiers: { length: 45, allowedLength: 'VARIABLE' },
		};
		const dto = { attributes: [{ name: 'Значение', synonym: '', type }] };
		const next = applyChildNodeEdits(dto, 'attributes', 'Значение', {
			synonym: 'Новое значение',
		}) as typeof dto;
		assert.strictEqual(next.attributes[0].synonym, 'Новое значение');
		assert.deepStrictEqual(next.attributes[0].type, type);
	});

	test('#87: устаревшая длина пропускается для составного и одиночного нестрокового типа', () => {
		for (const type of [
			{ types: ['xs:string', 'xs:boolean'], typeSets: ['cfg:AnyIBRef'], typeIds: ['opaque'],
				stringQualifiers: { length: 45, allowedLength: 'VARIABLE' } },
			{ types: ['xs:decimal'], numberQualifiers: { digits: 10, fractionDigits: 2 } },
		]) {
			const dto = { attributes: [{ name: 'Значение', synonym: 'Было', type }] };
			const skipped: (readonly string[])[] = [];
			const save = (edits: Record<string, string>) => applyChildNodeEdits(dto, 'attributes', 'Значение', edits,
				fields => skipped.push(fields));
			assert.deepStrictEqual(save({ synonym: 'Стало', typeLength: '20' }),
				{ attributes: [{ name: 'Значение', synonym: 'Стало', type }] });
			assert.strictEqual(save({ typeLength: '20' }), dto);
			assert.deepStrictEqual(skipped, [['typeLength'], ['typeLength']]);
			assert.strictEqual(dto.attributes[0].synonym, 'Было');
		}
	});

	test('палитра читает тип реквизита из выбранной табличной части', () => {
		const dto = {
			tabularSections: [['Товары', 'cfg:AnyIBRef'], ['Услуги', 'cfg:CatalogRef']].map(([name, typeSet]) => ({
				name, attributes: [{ name: 'Объект', synonym: '', type: { types: [], typeSets: [typeSet] } }],
			})),
		};
		assert.strictEqual(findTabularAttribute(dto, 'Товары', 'Объект')?.typeText, 'AnyIBRef');
		assert.strictEqual(findTabularAttribute(dto, 'Услуги', 'Объект')?.typeText, 'CatalogRef');
	});
});
