import * as path from 'node:path';
import { METADATA_TYPES, typeDirectory, objectFile, formContentFileOf, formModuleNextTo, formDescriptorFileOf } from '../../../../shared/objectPaths';
import type { SourceRef } from '../../contracts/targets';
import { keyOfPath } from '../../core/identity';
import { metadataTypeByDirectory } from '../project/metadataObjectTypes';
import type { ResolvedSourcePath } from '../project/sourcePaths';

const byDirectory = new Map(METADATA_TYPES.map(type => [typeDirectory(type)!.toLowerCase(), type]));
export const formEnabledRoot = (source: SourceRef) => source.kind === 'configuration' || source.kind === 'extension';

export type FormDirectoryLevel = 'root' | 'owners' | 'sections' | 'forms' | 'ext' | 'content';

/** Walk only the structural directory levels that can contain real forms; never visit BaseForm snapshots. */
export function formDirectory(level: FormDirectoryLevel, name: string, edt: boolean): FormDirectoryLevel | undefined {
	switch (level) {
		case 'root': {
			const type = byDirectory.get(name.toLowerCase());
			if (!type) { return; }
			return type === 'ОбщаяФорма' ? 'forms' : 'owners';
		}
		case 'owners': return 'sections';
		case 'sections': return name.toLowerCase() === 'forms' ? 'forms' : undefined;
		case 'forms': return edt ? 'content' : 'ext';
		case 'ext': return name.toLowerCase() === 'ext' ? 'content' : undefined;
		case 'content': return;
	}
}

export function contentName(file: string): boolean { return /^(?:Form\.xml|Form\.form)$/i.test(path.basename(file)); }

/** Resolve by source, exact layout and canonical paths, not by the leaf name alone. */
export function formAt(source: SourceRef, ref: string | ResolvedSourcePath) {
	if (!formEnabledRoot(source)) { return; }
	const file = typeof ref === 'string' ? ref : ref.file;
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
	const key = typeof ref === 'string' ? keyOfPath(file) : ref.key;
	const role = key === keyOfPath(content) ? 'content' : key === keyOfPath(module) ? 'module' : undefined;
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
