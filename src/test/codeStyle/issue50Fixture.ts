import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fixturePath } from '../fixtures/helpers/fixturePath';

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
