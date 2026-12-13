import { compareMetadataMembers, type DeclaredMember } from '../../../analysis/metadata/metadataMembers';
import type { MetadataIncomplete, MetadataMember, MetadataPresenceAlternative, MetadataSelectedMember } from '../../../analysis/metadata/valueTypes';
import { compareText } from '../../../core/stableIdentity';
import type { MetadataMembersReadResult, MetadataMembersSelection } from '../../../contracts/metadata';

export const metadataCompositionIncomplete: MetadataIncomplete = {
	key: 'metadata-composition', reason: 'Не подтверждён действующий состав или описание членов метаданных.',
};
const ambiguousMember: MetadataIncomplete = { key: 'metadata-member-ambiguous', reason: 'Имя или псевдоним относится к нескольким членам.' };
const standardMember: MetadataIncomplete = { key: 'metadata-standard-member', reason: 'Не подтверждена применимость стандартного реквизита.' };

export async function projectMembers(fields: readonly DeclaredMember[], complete: boolean, selection: MetadataMembersSelection | undefined,
	resolve: (field: DeclaredMember) => Promise<MetadataMember>, conflicts: readonly string[] = []): Promise<MetadataMembersReadResult> {
	const byName = new Map<string, Set<DeclaredMember>>();
	for (const field of fields) {
		for (const name of [field.name, ...field.aliases]) {
			const key = name.toLowerCase();
			let matches = byName.get(key);
			if (!matches) { byName.set(key, matches = new Set()); }
			matches.add(field);
		}
	}
	for (const name of conflicts) { byName.set(name, new Set()); }
	const match = (name: string): { presence: MetadataPresenceAlternative; field?: DeclaredMember } => {
		const matches = byName.get(name.toLowerCase());
		if (!matches) { return { presence: complete ? { state: 'absent' } : { state: 'unknown', incomplete: metadataCompositionIncomplete } }; }
		if (matches.size !== 1) { return { presence: { state: 'unknown', incomplete: ambiguousMember } }; }
		const [field] = matches;
		if (field.availability === 'unknown') {
			return { presence: { state: 'unknown', incomplete: field.kind === 'standardAttribute' ? standardMember : metadataCompositionIncomplete } };
		}
		return { field, presence: { state: 'present' } };
	};
	if (!selection || selection.select === 'names') {
		const unresolvedNames = [...byName.keys()].sort(compareText).flatMap(name => {
			const { incomplete } = match(name).presence;
			return incomplete ? [{ name, incomplete }] : [];
		});
		const present = fields.filter(field => [field.name, ...field.aliases].some(name => match(name).field === field))
			.sort(compareMetadataMembers);
		const incomplete = !complete ? metadataCompositionIncomplete : unresolvedNames[0]?.incomplete;
		const status = { status: 'ready' as const, complete: !incomplete, ...(incomplete && { incomplete }) };
		return selection ? { ...status, select: 'names', names: present.flatMap(field => match(field.name).field === field ? [field.name] : []) } :
			{ ...status, members: await Promise.all(present.map(resolve)), ...(unresolvedNames.length && { unresolvedNames }),
				...(complete && incomplete && { absenceComplete: true }) };
	}
	const names = [...new Set(selection.names.map(name => name.toLowerCase()))].sort(compareText);
	const selected = await Promise.all(names.map(async name => {
		const { field, presence } = match(name);
		const member = selection.select === 'types' && field ? await resolve(field) : undefined;
		return { name, alternatives: [{ ...presence, ...(member && { member }) }],
			complete: presence.state !== 'unknown' && (member?.type.complete ?? true) };
	}));
	const incomplete = selected.find(field => !field.complete)?.alternatives[0];
	const reason = incomplete?.incomplete ?? incomplete?.member?.type.incomplete[0];
	const status = { status: 'ready' as const, complete: selected.every(field => field.complete), ...(reason && { incomplete: reason }) };
	return selection.select === 'presence' ? { ...status, select: 'presence', fields: selected satisfies MetadataSelectedMember[] } :
		{ ...status, select: 'types', fields: selected };
}
