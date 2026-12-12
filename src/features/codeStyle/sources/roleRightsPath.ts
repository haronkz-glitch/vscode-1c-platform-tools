import * as path from 'node:path';
import { objectFile, roleRightsFileOf } from '../../../shared/objectPaths';
import type { SourceRef } from '../core/types';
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
