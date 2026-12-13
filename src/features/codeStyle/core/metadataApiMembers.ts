import { matchMember, memberResolution, unknownMember } from '../analysis/metadata/resolveTypes';
import type { MetadataMemberAlternative, MetadataSelectedMember, MetadataTypedAlternative,
	MetadataTypeAlternative, MetadataValueType } from '../analysis/metadata/valueTypes';
import { SourceDataError } from './sourceError';
import { compareText } from './stableIdentity';
import type { MetadataMembersReadResult, MetadataMembersResult, MetadataMembersSelection, MetadataObjectRef } from './types';

type Ready = Extract<MetadataMembersReadResult, { status: 'ready' }>;
type Selection = Exclude<MetadataMembersSelection, { select: 'names' }>;
type Selected = MetadataSelectedMember<MetadataTypedAlternative>;
type Schema = { alternative: MetadataTypeAlternative; schema?: Ready };
type Read = (ref: MetadataObjectRef, section?: string, selection?: MetadataMembersSelection) => Promise<MetadataMembersReadResult>;

const applicable = (alternative: MetadataTypeAlternative): boolean =>
	alternative.kind === 'object' || alternative.kind === 'reference' || alternative.kind === 'table' || alternative.kind === 'row';

export function ownerFact(schema: Ready | undefined, name: string): MetadataTypedAlternative {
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

function scoped({ alternative, schema }: Schema, name: string): MetadataMemberAlternative {
	return applicable(alternative) ? { alternative, ...ownerFact(schema, name) } : { alternative, state: 'not-applicable' };
}

function selectedResult(selection: Selection, fields: readonly Selected[], incomplete?: Ready['incomplete']): MetadataMembersReadResult {
	const details = { status: 'ready' as const, complete: fields.every(field => field.complete) && !incomplete, ...(incomplete && { incomplete }) };
	return selection.select === 'presence' ? { ...details, select: 'presence', fields } : { ...details, select: 'types', fields };
}

export function knownMemberNames(schema: Extract<MetadataMembersResult, { status: 'ready' }>): readonly string[] {
	const unresolved = new Set(schema.unresolvedNames?.map(({ name }) => name));
	return schema.members.flatMap(({ name }) => unresolved.has(name.toLowerCase()) ? [] : [name]);
}

export function scopedMembers(read: Read) {
	const requests = new Map<string, Promise<MetadataMembersReadResult>>();
	const selected = new Map<string, Map<string, Promise<MetadataMembersReadResult>>>();
	const fullSchemas = new Map<string, Extract<MetadataMembersResult, { status: 'ready' }>>();
	const readOwner: Read = async (ref, section, selection) => {
		const owner = JSON.stringify([typeof ref === 'string' ? ref.toLowerCase() : [ref.sourceKey, ref.targetKey, ref.view], section?.toLowerCase()]);
		const scope = owner + (selection?.select ?? '');
		const full = fullSchemas.get(owner);
		if (full && selection?.select === 'names') {
			const { complete, incomplete } = full;
			return { status: 'ready', select: 'names', names: knownMemberNames(full), complete, ...(incomplete && { incomplete }) };
		}
		if (!selection || selection.select === 'names') {
			let pending = requests.get(scope);
			if (!pending) {
				pending = read(ref, section, selection).then(result => {
					if (result.status === 'ready' && 'members' in result) { fullSchemas.set(owner, result); }
					return result;
				});
				requests.set(scope, pending);
			}
			return await pending;
		}
		const names = [...new Set(selection.names.map(name => name.toLowerCase()))].sort(compareText);
		if (full) {
			const fields = names.map(name => {
				const { member, ...presence } = ownerFact(full, name);
				const fact: MetadataTypedAlternative = selection.select === 'types' && member ? { ...presence, member } : presence;
				return { name, alternatives: [fact], complete: fact.state !== 'unknown' && (fact.member?.type.complete ?? true) };
			});
			return selectedFieldsResult(selection, fields);
		}
		let cache = selected.get(scope);
		if (!cache) { selected.set(scope, cache = new Map()); }
		const missing = names.filter(name => !cache.has(name));
		if (missing.length) {
			const pending = read(ref, section, { ...selection, names: missing });
			for (const name of missing) { cache.set(name, pending); }
		}
		const groups = await Promise.all(new Set(names.map(name => cache.get(name)!)));
		const unavailable = groups.find(group => group.status === 'skipped');
		if (unavailable?.status === 'skipped') { return unavailable; }
		const facts = new Map(groups.flatMap(group => group.status === 'ready' && 'select' in group && group.select === selection.select ?
			group.fields.map(field => [field.name, field] as const) : []));
		const fields = names.map(name => {
			const field = facts.get(name);
			if (!field) { throw new SourceDataError('sourceReadFailed', 'Ответ метаданных не содержит запрошенный факт.'); }
			return field as Selected;
		});
		return selectedFieldsResult(selection, fields);
	};

	const schemas = async (type: MetadataValueType, selection?: MetadataMembersSelection) => Promise.all(
		[...type.alternatives].sort((a, b) => compareText(a.key, b.key)).map(async alternative => {
			const { object, section } = alternative;
			const schema = object && applicable(alternative) ? await readOwner(object, section, selection) : undefined;
			return { alternative, schema: schema?.status === 'ready' ? schema : undefined };
		}),
	);
	const full = (type: MetadataValueType, results: Awaited<ReturnType<typeof schemas>>, legacy: boolean): MetadataMembersResult => {
		const names = new Map<string, string>();
		for (const { schema } of results) {
			if (!schema || !('members' in schema)) { continue; }
			const unresolved = new Set(schema.unresolvedNames?.map(({ name }) => name));
			for (const { name, aliases } of schema.members) {
				const key = name.toLowerCase();
				if (!names.has(key)) { names.set(key, name); }
				if (unresolved.has(key)) {
					for (const alias of aliases) { if (!names.has(alias.toLowerCase())) { names.set(alias.toLowerCase(), alias); } }
				}
			}
			for (const { name } of schema.unresolvedNames ?? []) {
				if (!names.has(name)) { names.set(name, name); }
			}
		}
		const coverage = [...names.values()].sort(compareText).map(name => resolveMember(type, name, results));
		if (legacy && coverage.some(field => field.present.length > 1)) {
			return { status: 'skipped', reason: 'Обновите правило для 0.9.40-rev9 и используйте coverage или выборку types для одноимённых членов составного типа.' };
		}
		const complete = type.complete && results.every(({ alternative, schema }) => !applicable(alternative) || schema?.complete);
		return { status: 'ready', complete, coverage,
			members: [...new Set(coverage.flatMap(field => field.present.length === 1 ? [field.present[0].member!] : []))],
			...(!complete && { incomplete: type.incomplete[0] ?? results.find(result => result.schema?.incomplete)?.schema?.incomplete ?? unknownMember }) };
	};
	return {
		readOwner,
		async readType(type: MetadataValueType, selection: MetadataMembersSelection | undefined, legacy: boolean): Promise<MetadataMembersReadResult> {
			if (selection && selection.select !== 'names' && !selection.names.length) { return selectedResult(selection, []); }
			const results = await schemas(type, selection);
			if (!selection) { return full(type, results, legacy); }
			if (selection.select === 'names') {
				const names = new Map<string, string>();
				for (const { schema } of results) {
					if (!schema || !('select' in schema) || schema.select !== 'names') { continue; }
					for (const name of schema.names) { if (!names.has(name.toLowerCase())) { names.set(name.toLowerCase(), name); } }
				}
				const complete = type.complete && results.every(({ alternative, schema }) => !applicable(alternative) || schema?.complete);
				return { status: 'ready', select: 'names', names: [...names.values()].sort(compareText), complete,
					...(!complete && { incomplete: type.incomplete[0] ?? results.find(result => result.schema?.incomplete)?.schema?.incomplete ?? unknownMember }) };
			}
			const fields = [...new Set(selection.names.map(name => name.toLowerCase()))].sort(compareText).map(name => {
				const alternatives = results.map(result => scoped(result, name));
				return { name, alternatives, complete: type.complete && alternatives.every(entry => entry.state !== 'unknown' &&
					(entry.member?.type.complete ?? true)) };
			});
			const first = fields.flatMap(field => field.alternatives).find(value => value.state === 'unknown' || value.member?.type.complete === false);
			return selectedResult(selection, fields, type.incomplete[0] ?? first?.incomplete ?? first?.member?.type.incomplete[0]);
		},
		async readOne(type: MetadataValueType, name: string) {
			return resolveMember(type, name, await schemas(type, { select: 'types', names: [name] }));
		},
	};
}

function selectedFieldsResult(selection: Selection, fields: readonly Selected[]) {
	const first = fields.find(field => !field.complete)?.alternatives[0];
	return selectedResult(selection, fields, first?.incomplete ?? first?.member?.type.incomplete[0]);
}

function resolveMember(type: MetadataValueType, name: string, results: readonly Schema[]) {
	const facts = results.map(result => scoped(result, name.toLowerCase()));
	return memberResolution(name, type, facts);
}
