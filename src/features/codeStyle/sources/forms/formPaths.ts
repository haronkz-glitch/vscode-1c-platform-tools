import * as path from 'node:path';
import { METADATA_TYPES, typeDirectory, objectFile, formContentFileOf, formModuleNextTo, formDescriptorFileOf } from '../../../../shared/objectPaths';
import type { SourceRef } from '../../contracts/targets';
import { metadataTypeByDirectory } from '../project/metadataObjectTypes';
import { sameFile } from '../project/sourcePaths';

const byDirectory = new Map(METADATA_TYPES.map(type => [typeDirectory(type)!.toLowerCase(), type]));
export const formEnabledRoot = (source: SourceRef) => source.kind === 'configuration' || source.kind === 'extension';

/** Walk only the structural directory levels that can contain real forms; never visit BaseForm snapshots. */
export function formDirectory(parts: readonly string[], edt: boolean): boolean {
	const [directory, , section, , ext] = parts;
	if (!directory || !byDirectory.has(directory.toLowerCase())) { return false; }
	const common = directory.toLowerCase() === 'commonforms';
	if (common) { return parts.length <= 2 || !edt && parts.length === 3 && section.toLowerCase() === 'ext'; }
	if (parts.length <= 2) { return true; }
	if (section.toLowerCase() !== 'forms') { return false; }
	return parts.length <= 4 || !edt && parts.length === 5 && ext.toLowerCase() === 'ext';
}

export function contentName(file: string): boolean { return /^(?:Form\.xml|Form\.form)$/i.test(path.basename(file)); }

/** Resolve by source, exact layout and canonical paths, not by the leaf name alone. */
export function formAt(source: SourceRef, file: string) {
	if (!formEnabledRoot(source)) { return; }
	const parts = path.relative(source.root, file).split(path.sep);
	const [directory, owner, , child] = parts;
	const type = byDirectory.get(directory.toLowerCase());
	if (!type || !owner) { return; }
	const common = type === 'ОбщаяФорма';
	if (!common && (parts[2]?.toLowerCase() !== 'forms' || !child)) { return; }
	const name = common ? owner : child;
	const ownerFile = path.join(source.root, objectFile(source.format, type, owner)!);
	const content = formContentFileOf(ownerFile, common ? undefined : name);
	const module = formModuleNextTo(content);
	const role = sameFile(file, content) ? 'content' : sameFile(file, module) ? 'module' : undefined;
	if (!role) { return; }
	const ownerKind = common ? undefined : metadataTypeByDirectory(typeDirectory(type)!);
	const descriptor = common ? ownerFile : formDescriptorFileOf(ownerFile, name) ?? ownerFile;
	return { role, content, module, descriptor, name, ownerFile: common ? undefined : ownerFile,
		ownerFullName: ownerKind && ownerKind + '.' + owner };
}

/** Classification before source resolution is a cheap route hint; formAt is authoritative. */
export function isFormContentPath(file: string): boolean {
	if (!contentName(file)) { return false; }
	const parts = file.split(/[\\/]/);
	const edt = /\.form$/i.test(file);
	if (!edt && parts[parts.length - 2]?.toLowerCase() !== 'ext') { return false; }
	const end = parts.length - (edt ? 1 : 2);
	if (parts[end - 2]?.toLowerCase() === 'commonforms') { return true; }
	return parts[end - 2]?.toLowerCase() === 'forms' && byDirectory.has(parts[end - 4]?.toLowerCase());
}
