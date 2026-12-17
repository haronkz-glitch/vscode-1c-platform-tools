import { memberResolution, unknownMember } from '../analysis/metadata/resolveTypes';
import type { MetadataMemberAlternative, MetadataSelectedMember, MetadataTypedAlternative,
	MetadataTypeAlternative, MetadataValueType } from '../analysis/metadata/valueTypes';
import { createCache } from '../cache/cache';
import { knownMemberNames, ownerFact } from '../core/metadata/memberFacts';
import { SourceDataError } from '../core/sourceError';
import { compareText } from '../core/stableIdentity';
import type { MetadataMembersReadResult, MetadataMembersResult, MetadataMembersSelection } from '../contracts/metadata';
import type { MetadataObjectRef } from '../contracts/targets';

type Ready = Extract<MetadataMembersReadResult, { status: 'ready' }>;
type Selection = Exclude<MetadataMembersSelection, { select: 'names' }>;
type Selected = MetadataSelectedMember<MetadataTypedAlternative>;
type Schema = { alternative: MetadataTypeAlternative; schema?: Ready };
type Read = (ref: MetadataObjectRef, section?: string, selection?: MetadataMembersSelection) => Promise<MetadataMembersReadResult>;

const applicable = (alternative: MetadataTypeAlternative): boolean =>
	alternative.kind === 'object' || alternative.kind === 'reference' || alternative.kind === 'table' || alternative.kind === 'row';

function scoped({ alternative, schema }: Schema, name: string): MetadataMemberAlternative {
	return applicable(alternative) ? { alternative, ...ownerFact(schema, name) } : { alternative, state: 'not-applicable' };
}

function selectedResult(selection: Selection, fields: readonly Selected[], incomplete?: Ready['incomplete']): MetadataMembersReadResult {
	const details = { status: 'ready' as const, complete: fields.every(field => field.complete) && !incomplete, ...(incomplete && { incomplete }) };
	return selection.select === 'presence' ? { ...details, select: 'presence', fields } : { ...details, select: 'types', fields };
}

function ownerKey(ref: MetadataObjectRef, section?: string): string {
	return JSON.stringify([typeof ref === 'string' ? ref.toLowerCase() : [ref.sourceKey, ref.targetKey, ref.view], section?.toLowerCase()]);
}

export function scopedMembers(read: Read) {
	const requests = createCache<string, Promise<MetadataMembersReadResult>>();
	const selected = createCache<string, Map<string, Promise<MetadataMembersReadResult>>>(() => new Map());
	const fullSchemas = new Map<string, Extract<MetadataMembersResult, { status: 'ready' }>>();
	const readOwner: Read = async (ref, section, selection) => {
		const owner = ownerKey(ref, section);
		const scope = owner + (selection?.select ?? '');
		const full = fullSchemas.get(owner);
		if (full && selection?.select === 'names') {
			const { complete, incomplete } = full;
			return { status: 'ready', select: 'names', names: knownMemberNames(full), complete, ...(incomplete && { incomplete }) };
		}
		if (!selection || selection.select === 'names') {
			return await requests.getOrCompute(scope, () => read(ref, section, selection).then(result => {
				if (result.status === 'ready' && 'members' in result) { fullSchemas.set(owner, result); }
				return result;
			}));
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
		const cache = selected.getOrCompute(scope);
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
		planOne(type: MetadataValueType, name: string) {
			const [alternative] = type.alternatives;
			if (type.alternatives.length !== 1 || !applicable(alternative) || !alternative.object) { return undefined; }
			const { object, section } = alternative;
			const owner = ownerKey(object, section);
			if (fullSchemas.has(owner)) { return { local: true } as const; }
			const field = name.toLowerCase();
			const pending = selected.peek(owner + 'types')?.get(field);
			if (pending) { return { local: true, pending } as const; }
			return { local: false, object, section, selection: { select: 'types', names: [field] } } as const;
		},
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
