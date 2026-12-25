import type { MetadataTypeDescription } from '../../analysis/metadata/valueTypes';

const typeNamePattern = /^[\p{L}\p{N}_-]+(?::[\p{L}\p{N}_-]+)?(?:\.[\p{L}\p{M}\p{N}_-]+)*$/u;
export function validTypeDescription(description: unknown): description is MetadataTypeDescription {
	if (!description || typeof description !== 'object' || Array.isArray(description)) { return false; }
	return Object.entries(description).every(([key, value]) => {
		switch (key) {
			case 'types': case 'typeSets': case 'typeIds':
				return value === undefined || Array.isArray(value) && [...value].every(name => typeof name === 'string' && typeNamePattern.test(name));
			case 'stringQualifiers': case 'numberQualifiers': case 'dateQualifiers':
				return value === undefined || value !== null && typeof value === 'object' && !Array.isArray(value) &&
					Object.values(value).every(entry => entry === undefined || typeof entry === 'string' ||
						typeof entry === 'number' && Number.isFinite(entry));
			default: return false;
		}
	});
}
