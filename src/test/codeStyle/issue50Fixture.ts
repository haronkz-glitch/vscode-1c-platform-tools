import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import type { Environment } from './helpers';
import { queryLiteral } from './queryNameFixture';

export const issue50Configuration = fixturePath('codeStyle', 'task35-platform', 'cf');
export const issue50Register = 'РегистрНакопления.ОстаткиТоваров';

export async function configurationWithSecondDocument(directory: string) {
	await fs.cp(issue50Configuration, directory, { recursive: true });
	const configuration = path.join(directory, 'Configuration.xml');
	const xml = await fs.readFile(configuration, 'utf8');
	await fs.writeFile(configuration, xml.replace('<Document>Поставка</Document>',
		'<Document>Поставка</Document><Document>Возврат</Document>'));
	const file = path.join(directory, 'Documents', 'Возврат.xml');
	const link = async (posting: boolean) => fs.writeFile(file, '<?xml version="1.0" encoding="UTF-8"?>' +
		'<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" ' +
		'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="2.20">' +
		'<Document uuid="e4bb0be3-1578-4d92-b737-0fdac25edf38"><Properties><Name>Возврат</Name>' +
		'<NumberType>String</NumberType><NumberLength>9</NumberLength>' +
		`<RegisterRecords>${posting ? '<xr:Item xsi:type="xr:MDObjectRef">AccumulationRegister.ОстаткиТоваров</xr:Item>' : ''}</RegisterRecords>` +
		'</Properties><ChildObjects/></Document></MetaDataObject>');
	await link(false);
	return { file, link };
}

const registerQuery = `ВЫБРАТЬ Движения.Регистратор.Дата, Движения.Регистратор.Дата ИЗ ${issue50Register} КАК Движения`;
const text = `Процедура Тест()
	Товар = Справочники.Номенклатура.СоздатьЭлемент();
	Поставщик = Товар.Поставщик.Код;
	А = ${queryLiteral('ВЫБРАТЬ Н.Код, Н.Наименование ПОМЕСТИТЬ ВТ ИЗ Справочник.Номенклатура КАК Н;\n' +
		'ВЫБРАТЬ ВТ.Код ИЗ ВТ ГДЕ ВТ.Код = &Код ИЛИ ВТ.Код = &ДругойКод')};
	Б = ${queryLiteral(`ВЫБРАТЬ Ост.Номенклатура ИЗ ${issue50Register}.Остатки() КАК Ост ГДЕ Ост.Номенклатура = &Товар`)};
	В = ${queryLiteral('ВЫБРАТЬ Н.Код ИЗ Справочник.Номенклатура КАК Н, Справочник.Номенклатура КАК М ГДЕ Код = &Код')};
	Г = ${queryLiteral(registerQuery)};
КонецПроцедуры`;

export async function bslTarget(e: Environment) {
	await fs.cp(issue50Configuration, e.dir, { recursive: true });
	const catalog = path.join(e.dir, 'Catalogs', 'Номенклатура.xml');
	const xml = await fs.readFile(catalog, 'utf8');
	const extra = [
		['ОбобщеннаяСсылка', '<v8:Type>cfg:CatalogRef</v8:Type>'],
		['СсылкаИлиСтрока', '<v8:Type>cfg:CatalogRef.Номенклатура</v8:Type><v8:Type>xs:string</v8:Type>'],
		['НеизвестныйТип', '<v8:TypeSet>cfg:DefinedType.Неизвестный</v8:TypeSet>'],
	].map(([name, type], i) =>
		`<Attribute uuid="b3133ee1-ec62-46bc-aa51-7ba98e1f000${i + 1}"><Properties><Name>${name}</Name>` +
		`<Type>${type}</Type></Properties></Attribute>`).join('');
	await fs.writeFile(catalog, xml.replace(/<\/ChildObjects>(\s*<\/Catalog>)/u, extra + '</ChildObjects>$1'));
	return e.write('CommonModules/ПроверкиЗапросов/Ext/Module.bsl', text);
}
