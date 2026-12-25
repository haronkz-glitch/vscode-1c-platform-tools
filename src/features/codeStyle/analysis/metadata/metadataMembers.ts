import { hasAdoptedProperties } from '../../sources/metadata/isAdopted';
import { compareText } from '../../core/stableIdentity';
import type { MetadataObjectIdentity } from '../../contracts/targets';
import { typeDescription, typeRecord } from './resolveTypes';
import type { MetadataMember, MetadataMemberKind, MetadataTypeDescription } from './valueTypes';

export const memberCollections = {
	attributes: 'attribute',
	addressingAttributes: 'addressingAttribute',
	dimensions: 'dimension',
	resources: 'resource',
	accountingFlags: 'accountingFlag',
	tabularSections: 'table',
} as const satisfies Record<string, MetadataMemberKind>;

interface MemberDeclaration<T> {
	readonly name: string;
	readonly kind: MetadataMemberKind;
	readonly aliases: readonly string[];
	readonly description: T;
}

export interface DeclaredMember extends MemberDeclaration<() => MetadataTypeDescription> {
	readonly originObject?: MetadataObjectIdentity;
	readonly availability?: 'unknown';
	readonly compositions?: unknown;
}

type NamedMember = Pick<MetadataMember, 'name' | 'kind' | 'aliases' | 'originObject'>;
export function compareMetadataMembers(a: NamedMember, b: NamedMember): number {
	return compareText(a.name, b.name) || compareText(a.kind, b.kind) ||
		compareText(a.originObject?.targetKey ?? '', b.originObject?.targetKey ?? '') ||
		compareText(a.aliases.join('\0'), b.aliases.join('\0'));
}

interface MemberReader<T> {
	readonly local?: boolean;
	readonly record?: typeof typeRecord;
	readonly accept?: (node: Readonly<Record<string, unknown>>) => boolean;
	readonly name?: (value: unknown) => string | undefined;
	readonly description: (value: unknown, name: string) => T;
}

export function memberNodes(value: unknown, read = typeRecord, local = false): Readonly<Record<string, unknown>>[] {
	return Array.isArray(value) ? value.map(read).filter(node => local || !hasAdoptedProperties(node, node.scalars)) : [];
}

export function ownMember(node: Readonly<Record<string, unknown>>): boolean {
	const belonging = node.objectBelonging ?? typeRecord(node.scalars).ObjectBelonging;
	return typeof belonging === 'string' && /^(own|native)$/iu.test(belonging);
}

export function declaredMembers(value: unknown, section?: string, scope?: 'own' | 'local'):
	{ readonly fields: DeclaredMember[]; readonly complete: boolean; readonly sectionNode?: Readonly<Record<string, unknown>> } {
	const dto = typeRecord(value);
	const structural = (value: unknown): boolean => value === undefined || Array.isArray(value) && value.every(entry => {
		const name = typeRecord(entry).name;
		return typeof name === 'string' && name.trim().length > 0;
	});
	const reader = { description: (value: unknown) => () => typeDescription(value), accept: scope === 'own' ? ownMember : undefined,
		local: scope === 'local' };
	if (section !== undefined) {
		const tables = memberNodes(dto.tabularSections, typeRecord, reader.local).filter(table =>
			typeof table.name === 'string' && table.name.toLowerCase() === section.toLowerCase());
		if (tables.length !== 1) { return { fields: [], complete: false }; }
		const [table] = tables;
		const matching = memberNodes(dto.tabularSections, typeRecord, true).filter(node =>
			typeof node.name === 'string' && node.name.toLowerCase() === section.toLowerCase());
		return { ...(matching.length === 1 && { sectionNode: table }), fields: members(table.attributes, 'tableField', reader.accept && ownMember(table) ? { ...reader, accept: undefined } : reader),
			complete: structural(dto.tabularSections) && structural(table.attributes) };
	}
	const collections = Object.keys(memberCollections) as (keyof typeof memberCollections)[];
	return { fields: collections.flatMap(key => members(dto[key], memberCollections[key], reader)),
		complete: collections.every(key => structural(dto[key])) };
}

export function memberCollection(value: unknown, key: keyof typeof memberCollections, reader: MemberReader<MetadataTypeDescription>):
	MemberDeclaration<MetadataTypeDescription>[] {
	return members(value, memberCollections[key], reader);
}

function members<T>(value: unknown, kind: MetadataMemberKind, reader: MemberReader<T>): MemberDeclaration<T>[] {
	const readName = reader.name ?? (value => typeof value === 'string' && value.trim() ? value : undefined);
	return memberNodes(value, reader.record, reader.local).flatMap(node => {
		if (reader.accept && !reader.accept(node)) { return []; }
		const name = readName(node.name);
		return name ? [{ name, kind, aliases: [], description: reader.description(node.type, name) }] : [];
	});
}
