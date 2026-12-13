import * as path from 'node:path';
import { objectFile, objectFileInDirectory, roleRightsFileOf } from '../../../../shared/objectPaths';
import { metadataTypeByDirectory } from '../../../metadata/metadataObjectPaths';
import type { SourceRef } from '../../contracts/targets';
import { sameFile } from './projectSource';

export function roleRightsOwner(source: SourceRef, file: string): string | undefined {
	if (source.kind !== 'configuration' && source.kind !== 'extension') { return; }
	const parts = path.relative(source.root, file).split(path.sep);
	if (parts.length !== (source.format === 'edt' ? 3 : 4) || parts[0].toLowerCase() !== 'roles') { return; }
	const description = path.join(source.root, objectFile(source.format, 'Роль', parts[1])!);
	return sameFile(roleRightsFileOf(description), file) ? description : undefined;
}

export function isMetadataFile(file: string): boolean {
	return /\.(xml|mdo)$|(?:^|[\\/])Roles[\\/][^\\/]+[\\/]Rights\.rights$/i.test(file);
}

export function isInventoryDescriptor(source: SourceRef, file: string): boolean {
	if (source.kind !== 'configuration' && source.kind !== 'extension') { return false; }
	if (sameFile(source.entry, file)) { return true; }
	const [directory] = path.relative(source.root, file).split(path.sep);
	if (!metadataTypeByDirectory(directory)) { return false; }
	const name = path.basename(file, path.extname(file));
	return sameFile(path.join(source.root, objectFileInDirectory(source.format, directory, name)), file);
}
