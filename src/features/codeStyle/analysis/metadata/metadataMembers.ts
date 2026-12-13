import { hasAdoptedProperties } from '../../../metadata/isAdopted';
import type { MetadataObjectIdentity } from '../../core/types';
import { typeDescription, typeRecord } from './resolveTypes';
import type { MetadataMemberKind, MetadataTypeDescription } from './valueTypes';

export const memberCollections = {
	attributes: 'attribute',
	addressingAttributes: 'addressingAttribute',
	dimensions: 'dimension',
	resources: 'resource',
	accountingFlags: 'accountingFlag',
	tabularSections: 'table',
} as const satisfies Record<string, MetadataMemberKind>;

export interface DeclaredMember {
	readonly name: string;
	readonly kind: MetadataMemberKind;
	readonly aliases: readonly string[];
	readonly description: MetadataTypeDescription;
	readonly originObject?: MetadataObjectIdentity;
}

interface MemberReader {
	readonly record?: typeof typeRecord;
	readonly name?: (value: unknown) => string | undefined;
	readonly description?: (value: unknown, name: string) => MetadataTypeDescription;
}

export function memberNodes(value: unknown, read = typeRecord): Readonly<Record<string, unknown>>[] {
	return Array.isArray(value) ? value.map(read).filter(node => !hasAdoptedProperties(node, node.scalars)) : [];
}

export function declaredMembers(value: unknown, section?: string, includeAdoptedSection = false): DeclaredMember[] {
	const dto = typeRecord(value);
	if (section !== undefined) {
		const tables = (includeAdoptedSection && Array.isArray(dto.tabularSections) ? dto.tabularSections.map(typeRecord) :
			memberNodes(dto.tabularSections)).filter(table =>
			typeof table.name === 'string' && table.name.toLowerCase() === section.toLowerCase());
		return tables.length === 1 ? members(tables[0].attributes, 'tableField') : [];
	}
	return (Object.keys(memberCollections) as (keyof typeof memberCollections)[]).flatMap(key => memberCollection(dto[key], key));
}

export function memberCollection(value: unknown, key: keyof typeof memberCollections, reader?: MemberReader): DeclaredMember[] {
	return members(value, memberCollections[key], reader);
}

function members(value: unknown, kind: MetadataMemberKind, reader: MemberReader = {}): DeclaredMember[] {
	const readName = reader.name ?? (value => typeof value === 'string' && value.trim() ? value : undefined);
	const readDescription = reader.description ?? typeDescription;
	return memberNodes(value, reader.record).flatMap(node => {
		const name = readName(node.name);
		return name ? [{ name, kind, aliases: [], description: readDescription(node.type, name) }] : [];
	});
}
