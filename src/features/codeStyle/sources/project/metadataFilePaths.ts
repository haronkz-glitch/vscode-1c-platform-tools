import * as path from 'node:path';
import { objectFile } from '../../../../shared/objectPaths';
import { objectFileInDirectory } from './objectFileInDirectory';
import { roleRightsFileOf } from '../metadata/rights/roleRightsPath';
import { metadataTypeByDirectory } from './metadataObjectTypes';
import { compositionSources } from './sourceOwnership';
import type { ProjectRef, SourceRef } from '../../contracts/targets';
import { targetKeyOf, canonicalFileUri } from '../../core/identity';
import type { InventoryChange } from '../../contracts/inputs';
import { fileUri, sameFile, type PreparedProjectSources } from './projectSource';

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

export function visibleInput(project: ProjectRef, paths: PreparedProjectSources, source: SourceRef, enabled: (key: string) => boolean) {
	if (enabled(source.key)) { return true; }
	return paths.roots.some(target => {
		if (!enabled(target.key) || target.format !== source.format) { return false; }
		const { roots, unconfirmedSources } = compositionSources(project, target, paths);
		return roots.some(root => root.key === source.key) || unconfirmedSources.has(source.key) ||
			!roots.some(root => root.kind === 'configuration') && source.kind === 'configuration';
	});
}

export function inventoryChange(source: SourceRef, file: string): InventoryChange | undefined {
	if (!isInventoryDescriptor(source, file) || sameFile(source.entry, file)) { return; }
	const kind = metadataTypeByDirectory(path.relative(source.root, file).split(path.sep)[0])!;
	const name = path.basename(file, path.extname(file));
	return { projectKey: source.projectKey, root: canonicalFileUri(fileUri(source.entry)), kind,
		name: (kind + '.' + name).toLowerCase(), key: targetKeyOf(source, 'metadata', file) };
}

export function isInventoryDirectory(source: SourceRef, file: string): boolean {
	const parts = path.relative(source.root, file).split(path.sep);
	return !!metadataTypeByDirectory(parts[0]) && (parts.length === 1 || source.format === 'edt' && parts.length === 2);
}

export function isInventoryDescriptor(source: SourceRef, file: string): boolean {
	if (source.kind !== 'configuration' && source.kind !== 'extension') { return false; }
	if (sameFile(source.entry, file)) { return true; }
	const [directory] = path.relative(source.root, file).split(path.sep);
	if (!metadataTypeByDirectory(directory)) { return false; }
	const name = path.basename(file, path.extname(file));
	return sameFile(path.join(source.root, objectFileInDirectory(source.format, directory, name)), file);
}
