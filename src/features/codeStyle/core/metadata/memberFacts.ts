import { matchMember, unknownMember } from '../../analysis/metadata/resolveTypes';
import type { MetadataTypedAlternative } from '../../analysis/metadata/valueTypes';
import type { MetadataMembersReadResult, MetadataMembersResult } from '../../contracts/metadata';

export function ownerFact(schema: Extract<MetadataMembersReadResult, { status: 'ready' }> | undefined, name: string): MetadataTypedAlternative {
	if (schema && 'select' in schema && schema.select !== 'names') {
		const fact = schema.fields.find(field => field.name === name)?.alternatives[0];
		return fact ?? { state: 'unknown', incomplete: schema.incomplete ?? unknownMember };
	}
	if (schema && 'members' in schema) {
		const unresolved = schema.unresolvedNames?.find(field => field.name === name);
		if (unresolved) { return { state: 'unknown', incomplete: unresolved.incomplete }; }
		const member = matchMember(schema.members, name);
		if (member) { return { member, state: 'present' }; }
		if ((schema.complete || schema.absenceComplete) && member === undefined) { return { state: 'absent' }; }
	}
	return { state: 'unknown', incomplete: schema?.incomplete ?? unknownMember };
}

export function knownMemberNames(schema: Extract<MetadataMembersResult, { status: 'ready' }>): readonly string[] {
	const unresolved = new Set(schema.unresolvedNames?.map(({ name }) => name));
	return schema.members.flatMap(({ name }) => unresolved.has(name.toLowerCase()) ? [] : [name]);
}
