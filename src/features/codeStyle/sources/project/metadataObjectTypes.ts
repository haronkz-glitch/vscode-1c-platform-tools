import { metadataObjectDirectory } from '../../../metadata/metadataObjectPaths';
import { METADATA_OBJECT_NON_EXPANDABLE_TYPES, METADATA_OBJECT_SECTION_SOURCES_BY_TYPE } from '../../../metadata/metadataObjectSectionProfiles';

const objectTypes = [
	...Object.keys(METADATA_OBJECT_SECTION_SOURCES_BY_TYPE),
	...METADATA_OBJECT_NON_EXPANDABLE_TYPES,
	'Interface', 'WSReference', 'PaletteColor',
];

const directoryName = (name: string) => process.platform === 'win32' ? name.toLowerCase() : name;
const directories = new Map([[directoryName('Subsystems'), 'Subsystem']]);
for (const type of objectTypes) {
	const directory = metadataObjectDirectory(type);
	if (directory) { directories.set(directoryName(directory), type); }
}
const knownTypes = new Set(directories.values());

export function metadataTypeByDirectory(directory: string): string | undefined {
	return directories.get(directoryName(directory));
}

export function isMetadataObjectType(type: string): boolean {
	return knownTypes.has(type);
}
