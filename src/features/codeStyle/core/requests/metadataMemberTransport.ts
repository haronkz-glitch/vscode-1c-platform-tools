import type { KnownBatch } from './knownBatch';
import { compareMetadataMembers } from '../../analysis/metadata/metadataMembers';
import type { MetadataMember, MetadataSelectedMember, MetadataTypedAlternative } from '../../analysis/metadata/valueTypes';
import { knownMemberNames, ownerFact } from '../metadata/memberFacts';
import { compareText, stableHash } from '../stableIdentity';
import type { RequestSource, SourceRequest, SourceValue } from './targetData';
import type { MetadataMembersResult } from '../../contracts/metadata';

type Field = MetadataSelectedMember<MetadataTypedAlternative>;
type Full = Extract<MetadataMembersResult, { status: 'ready' }>;
type Scope = { full?: Full; types: Map<string, Field>; presence: Map<string, Field> };

function memberKey(member: MetadataMember): string {
	return stableHash(member.owner?.sourceKey ?? '', member.owner?.targetKey ?? '', member.originObject?.targetKey ?? member.origin, member.kind,
		member.name.toLowerCase(), ...member.aliases.map(alias => alias.toLowerCase()).sort(compareText));
}

function fieldOfFull(full: Full, name: string, presence: boolean): Field {
	const { member, ...fact } = ownerFact(full, name);
	return { name, alternatives: [!presence && member ? { ...fact, member } : fact],
		complete: fact.state !== 'unknown' && (presence || member?.type.complete !== false) };
}

export function metadataMemberTransport(source: RequestSource) {
	const scopes = new Map<string, Scope>();
	return async (id: string, request: SourceRequest, batch?: KnownBatch): Promise<SourceValue> => {
		if (request.kind !== 'readMetadataMembers') { return source(id, request); }
		const { object, selection, section } = request;
		const send = (item: typeof request) => batch ? batch.add(item) : source(id, item);
		const key = JSON.stringify([typeof object === 'string' ? object.toLowerCase() : [object.sourceKey, object.targetKey, object.view], section?.toLowerCase()]);
		let scope = scopes.get(key);
		if (!scope) { scopes.set(key, scope = { types: new Map(), presence: new Map() }); }
		if (selection?.select === 'names') {
			const full = scope.full;
			const result = await send(full ? { ...request, knownNames: true } : request);
			return full && 'select' in result && result.select === 'names' ? { ...result, names: knownMemberNames(full) } : result;
		}
		const knownFields = new Map<string, Field>();
		const knownMembers = new Map<string, MetadataMember>();
		if (selection) {
			for (const name of selection.names) {
				const prior = scope[selection.select].get(name);
				const typed = scope.types.get(name);
				if (prior) { knownFields.set(name, prior); }
				else if (scope.full) { knownFields.set(name, fieldOfFull(scope.full, name, selection.select === 'presence')); }
				else if (selection.select === 'presence' && typed) {
					const [fact] = typed.alternatives;
					const { state, incomplete } = fact;
					knownFields.set(name, { name, alternatives: [{ state, ...(incomplete && { incomplete }) }], complete: state !== 'unknown' });
				}
			}
		} else {
			for (const field of scope.types.values()) {
				const member = field.alternatives[0]?.member;
				if (member) { knownMembers.set(memberKey(member), member); }
			}
		}
		const delta = knownFields.size ? { knownNames: [...knownFields.keys()].sort(compareText) } :
			knownMembers.size ? { knownMembers: [...knownMembers.keys()].sort(compareText) } : {};
		const result = await send({ ...request, ...delta });
		if (!('status' in result) || result.status !== 'ready') { return result; }
		if (selection && 'select' in result && result.select === selection.select && 'fields' in result) {
			const fields = [...knownFields.values(), ...result.fields].sort((a, b) => compareText(a.name, b.name));
			for (const field of fields) { scope[selection.select].set(field.name, field); }
			return { ...result, fields };
		}
		if (!selection && 'members' in result) {
			const members = [...knownMembers.values(), ...result.members].sort(compareMetadataMembers);
			return scope.full = { ...result, members };
		}
		return result;
	};
}

export function omittedKnownMembers(request: Extract<SourceRequest, { kind: 'readMetadataMembers' }>, result: SourceValue): SourceValue {
	if (!('status' in result) || result.status !== 'ready') { return result; }
	if (Array.isArray(request.knownNames) && 'fields' in result && 'select' in result) {
		const known = new Set(request.knownNames);
		return { ...result, fields: result.fields.filter(field => !known.has(field.name)) };
	}
	if (request.knownNames === true && 'select' in result && result.select === 'names') { return { ...result, names: [] }; }
	if (request.knownMembers?.length && 'members' in result) {
		const known = new Set(request.knownMembers);
		return { ...result, members: result.members.filter(member => !known.has(memberKey(member))) };
	}
	return result;
}
