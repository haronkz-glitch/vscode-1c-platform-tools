import * as path from 'node:path';
import { formatOfFile, objectDirectoryOf } from '../../../../../shared/objectPaths';

export function roleRightsFileOf(objectFile: string): string {
	const directory = objectDirectoryOf(objectFile);
	return formatOfFile(objectFile) === 'edt'
		? path.join(directory, 'Rights.rights')
		: path.join(directory, 'Ext', 'Rights.xml');
}
