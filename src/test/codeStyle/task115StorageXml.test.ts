import * as assert from 'node:assert/strict';
import { readIndexSnapshot, readMasterSnapshot } from '../../features/codeStyle/sources/metadata/metadataStorageXml';

const designerMd = 'http://v8.1c.ru/8.3/MDClasses';
const edtMd = 'http://g5.1c.ru/v8/dt/metadata/mdclass';
const designerIndex = 'http://v8.1c.ru/8.3/xcf/extrnprops';
const edtIndex = 'http://g5.1c.ru/v8/dt/md/aindex';
const uuid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const check = () => {};
const expectedName = 'Цены', names = ['Организация', 'Склад'];
const table = 'InformationRegister.' + expectedName;
type Format = 'designer' | 'edt';

function owner(format: Format, content: string, name = expectedName) {
	return '<?xml version="1.0" encoding="UTF-8"?>' + (format === 'designer' ?
		'<MetaDataObject xmlns="' + designerMd + '" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20">' +
		'<InformationRegister uuid="' + uuid(1) + '"><Properties><Name>' + name + '</Name></Properties>' +
		'<ChildObjects>' + content + '</ChildObjects></InformationRegister></MetaDataObject>' :
		'<mdclass:InformationRegister xmlns:mdclass="' + edtMd + '" uuid="' + uuid(1) + '">' +
		'<name>' + name + '</name>' + content + '</mdclass:InformationRegister>');
}
function dimension(format: Format, name: string, properties = '') {
	return format === 'designer' ?
		'<Dimension uuid="' + uuid(name === names[0] ? 2 : 3) + '"><Properties><Name>' + name + '</Name>' +
		'<Type><v8:Type>xs:string</v8:Type></Type>' + properties + '</Properties></Dimension>' :
		'<dimensions uuid="' + uuid(name === names[0] ? 2 : 3) + '"><name>' + name + '</name>' +
		'<type><types>String</types></type>' + properties + '</dimensions>';
}
function master(format: Format, value: string) {
	const tag = format === 'designer' ? 'Master' : 'master';
	return '<' + tag + '>' + value + '</' + tag + '>';
}
function readMaster(xml: string, format: Format, trusted = false) {
	const value = readMasterSnapshot(xml, format, expectedName, names, trusted, check);
	return value && [...value.entries()];
}

/** Representative native Designer/EDT sidecar shapes (MDClasses 8.3.27 exports). */
function sidecar(format: Format, rows: string, version = '2.20') {
	return '<?xml version="1.0" encoding="UTF-8"?>' + (format === 'designer' ?
		'<AdditionalIndexes xmlns="' + designerIndex + '" version="' + version + '">' + rows + '</AdditionalIndexes>' :
		'<aindex:AdditionalIndexes xmlns:aindex="' + edtIndex + '">' + rows + '</aindex:AdditionalIndexes>');
}
function index(format: Format, name: string, id: number, keys: readonly string[] = names,
	included: readonly string[] = ['Номенклатура'], source = table) {
	return format === 'designer' ?
		'<AdditionalIndex id="' + uuid(id) + '"><Name>' + name + '</Name><Table>' + source + '</Table>' +
		'<IndexedFields>' + keys.map(key => '<Field>' + key + '</Field>').join('') + '</IndexedFields>' +
		'<AdditionalFields>' + included.map(key => '<Field>' + key + '</Field>').join('') +
		'</AdditionalFields></AdditionalIndex>' :
		'<indexes><id>' + uuid(id) + '</id><name>' + name + '</name><table>' + source + '</table>' +
		keys.map(key => '<indexedFields><path>' + key + '</path></indexedFields>').join('') +
		included.map(key => '<additionalFields><path>' + key + '</path></additionalFields>').join('') + '</indexes>';
}
const formats = ['designer', 'edt'] as const;
suite('Code Style #115 C8: строгие owner XML и sidecar snapshots', () => {
	for (const format of formats) {
		test(format + ': точный Master, default, MainFilter и порядок деклараций', () => {
			const first = dimension(format, names[0], master(format, 'false') +
				(format === 'designer' ? '<MainFilter>true</MainFilter>' : '<mainFilter>true</mainFilter>'));
			const second = dimension(format, names[1], master(format, 'true'));
			const absent = dimension(format, names[1]);
			const resource = (format === 'designer' ?
				'<Resource><Properties><Name>Склад</Name><Master>true</Master></Properties></Resource>' :
				'<resources><name>Склад</name><master>true</master></resources>');
			assert.deepEqual(readMaster(owner(format, first + resource + second), format), [['организация', false], ['склад', true]]);
			assert.deepEqual(readMaster(owner(format, first + resource + absent), format), [['организация', false]]);
			assert.deepEqual(readMaster(owner(format, first + resource + absent), format, true),
				format === 'edt' ? [['организация', false], ['склад', false]] : [['организация', false]]);
			assert.equal(readMaster(owner(format, second + first), format), undefined);
			assert.equal(readMaster(owner(format, first + first), format), undefined);
			assert.equal(readMaster(owner(format, first + second, 'Другой'), format), undefined);
		});
		test(format + ': чужие namespace, вложенные и дублируемые Master не подтверждают поле', () => {
			const tag = format === 'designer' ? 'Master' : 'master';
			const first = dimension(format, names[0], master(format, 'false'));
			const invalid = [
				'<'+tag+' xmlns="urn:foreign">true</'+tag+'>',
				'<fake><'+tag+'>true</'+tag+'></fake>',
				master(format, 'true') + master(format, 'false'),
				master(format, 'unknown'),
				'<'+tag+'><value>true</value></'+tag+'>',
			];
			for (const field of invalid) {
				assert.deepEqual(readMaster(owner(format, first + dimension(format, names[1], field)), format, true), [['организация', false]]);
			}
			const valid = owner(format, first + dimension(format, names[1]));
			assert.equal(readMaster(valid.replace(format === 'designer' ? designerMd : edtMd, 'urn:foreign'), format, true), undefined);
			assert.equal(readMaster(valid.replace('uuid="' + uuid(3) + '"', 'xmlns="urn:foreign" uuid="' + uuid(3) + '"'), format, true), undefined);
			assert.equal(readMaster(valid + '<other/>', format, true), undefined);
			assert.equal(readMaster(valid.replace('<?xml version="1.0" encoding="UTF-8"?>', '<!DOCTYPE test>'), format, true), undefined);
		});
		test(format + ': ordered keys / included, пустой валидный набор, raw qualified source', () => {
			const row1 = index(format, 'Первый', 10);
			const row2 = index(format, 'Второй', 11, ['Склад', 'Организация'], ['Период'], table + '.НеизвестнаяТаблица');
			const result = readIndexSnapshot(sidecar(format, row1 + row2), format, check);
			assert.deepEqual(result, { complete: true, declarations: [
				{ name: 'Первый', table, indexedFields: names, additionalFields: ['Номенклатура'] },
				{ name: 'Второй', table: table + '.НеизвестнаяТаблица', indexedFields: ['Склад', 'Организация'], additionalFields: ['Период'] },
			] });
			assert.ok(Object.isFrozen(result.declarations));
			assert.ok(Object.isFrozen(result.declarations[0].indexedFields));
			assert.deepEqual(readIndexSnapshot(sidecar(format, ''), format, check), { complete: true, declarations: [] });
			const complex = readIndexSnapshot(sidecar(format, index(format, 'Путь', 12, ['Склад.Владелец'])), format, check);
			assert.equal(complex.complete, false);
			assert.deepEqual(complex.declarations[0].indexedFields, ['Склад.Владелец']);
		});
		test(format + ': невалидные строки не скрывают независимые доказанные декларации', () => {
			const good = index(format, 'Правильный', 10);
			const invalid = [
				index(format, 'Неправильный', 11, []),
				index(format, 'Неправильный', 11, ['Склад', 'СКЛАД']),
				index(format, 'Неправильный', 11, ['Склад'], ['склад']),
				index(format, 'Неправильный', 11).replace(uuid(11), 'not-a-uuid'),
				index(format, 'Неправильный', 11).replace(format === 'designer' ? '<Field>' : '<path>',
					format === 'designer' ? '<Field xmlns="urn:foreign">' : '<path xmlns="urn:foreign">'),
				index(format, 'Неправильный', 11).replace(format === 'designer' ? '<Name>' : '<name>',
					format === 'designer' ? '<Name>Дубль</Name><Name>' : '<name>Дубль</name><name>'),
				index(format, 'Неправильный', 11).replace(format === 'designer' ? '<IndexedFields>' : '<indexedFields>',
					format === 'designer' ? '<IndexedFields><Unexpected/>' : '<indexedFields><Unexpected/>'),
			];
			for (const row of invalid) {
				const result = readIndexSnapshot(sidecar(format, good + row), format, check);
				assert.equal(result.complete, false);
				assert.deepEqual(result.declarations.map(found => found.name), ['Правильный']);
			}
			for (const duplicate of [index(format, 'правильный', 11), index(format, 'ИноеИмя', 10)]) {
				const result = readIndexSnapshot(sidecar(format, good + duplicate + index(format, 'Независимый', 12)), format, check);
				assert.equal(result.complete, false);
				assert.deepEqual(result.declarations.map(found => found.name), ['Независимый']);
			}
		});
		test(format + ': ошибочный документ, неизвестная версия и отмена', () => {
			const valid = sidecar(format, index(format, 'Индекс', 10));
			const wrong = [
				valid + '<extra/>',
				valid.replace(format === 'designer' ? designerIndex : edtIndex, 'urn:foreign'),
				valid.replace('<?xml version="1.0" encoding="UTF-8"?>', '<!DOCTYPE test>'),
				valid.slice(0, -10),
			];
			if (format === 'designer') {
				wrong.push(valid.replace(' version="2.20"', ''), valid.replace(' version="2.20"', ' version="2.99"'));
				assert.equal(readIndexSnapshot(sidecar(format, '', '2.19'), format, check).complete, true);
			}
			for (const xml of wrong) {
				assert.deepEqual(readIndexSnapshot(xml, format, check), { complete: false, declarations: [] });
			}
			const cancelled = new Error('cancelled');
			let ticks = 0;
			const interrupt = () => { if (++ticks > 4) { throw cancelled; } };
			assert.throws(() => readIndexSnapshot(valid, format, interrupt), error => error === cancelled);
			ticks = 0;
			assert.throws(() => readMasterSnapshot(owner(format, dimension(format, names[0]) + dimension(format, names[1])),
				format, expectedName, names, true, interrupt), error => error === cancelled);
		});
	}
});
