import { compareMetadataMembers, type DeclaredMember } from '../../../analysis/metadata/metadataMembers';
import type { MetadataIncomplete, MetadataMember, MetadataPresenceAlternative, MetadataSelectedMember } from '../../../analysis/metadata/valueTypes';
import { compareText } from '../../../core/stableIdentity';
import type { MetadataMembersReadResult, MetadataMembersSelection } from '../../../contracts/metadata';

export const metadataCompositionIncomplete: MetadataIncomplete = {
	key: 'metadata-composition', reason: 'Не подтверждён действующий состав или описание членов метаданных.',
};
const ambiguousMember: MetadataIncomplete = { key: 'metadata-member-ambiguous', reason: 'Имя или псевдоним относится к нескольким членам.' };
const standardMember: MetadataIncomplete = { key: 'metadata-standard-member', reason: 'Не подтверждена применимость стандартного реквизита.' };

export function indexMembers(fields: readonly DeclaredMember[]) {
	const byName = new Map<string, DeclaredMember | null>();
	for (const field of fields) {
		for (const name of [field.name, ...field.aliases]) {
			const key = name.toLowerCase();
			const previous = byName.get(key);
			if (previous !== field) { byName.set(key, previous === undefined ? field : null); }
		}
	}
	return { fields, byName };
}

export async function projectMembers(fields: readonly DeclaredMember[] | ReturnType<typeof indexMembers>, complete: boolean,
	selection: MetadataMembersSelection | undefined, resolve: (field: DeclaredMember) => Promise<MetadataMember>,
	conflicts: readonly string[] | ReadonlySet<string> = [], additional: readonly DeclaredMember[] = []):
	Promise<MetadataMembersReadResult> {
	const declared = 'byName' in fields ? fields : indexMembers(fields);
	const ambiguous = 'has' in conflicts ? conflicts : new Set(conflicts);
	const extra = additional.length ? indexMembers(additional).byName : undefined;
	const match = (name: string): { presence: MetadataPresenceAlternative; field?: DeclaredMember } => {
		const key = name.toLowerCase();
		const field = declared.byName.get(key);
		const supplement = extra?.get(key);
		if (ambiguous.has(key) || field === null || supplement === null || field && supplement && field !== supplement) {
			return { presence: { state: 'unknown', incomplete: ambiguousMember } };
		}
		const known = field ?? supplement;
		if (!known) { return { presence: complete ? { state: 'absent' } : { state: 'unknown', incomplete: metadataCompositionIncomplete } }; }
		if (known.availability === 'unknown') {
			return { presence: { state: 'unknown', incomplete: known.kind === 'standardAttribute' ? standardMember : metadataCompositionIncomplete } };
		}
		return { field: known, presence: { state: 'present' } };
	};
	if (!selection || selection.select === 'names') {
		const names = new Set([...declared.byName.keys(), ...(extra?.keys() ?? []), ...ambiguous]);
		const unresolvedNames = [...names].sort(compareText).flatMap(name => {
			const { incomplete } = match(name).presence;
			return incomplete ? [{ name, incomplete }] : [];
		});
		const fields = extra ? [...additional, ...declared.fields] : declared.fields;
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
