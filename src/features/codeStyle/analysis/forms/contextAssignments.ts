import type { FormContextAssignmentFact, FormContextProjection } from '../../contracts/form';
import type { MetadataApi, MetadataPropertiesReadResult } from '../../contracts/metadata';
import type { BslAssignmentFact } from '../bsl/assignmentFacts';
import { declareType, typeDescription, typeRecord } from '../metadata/resolveTypes';
import type { MetadataTypeDescription } from '../metadata/valueTypes';
import { assignmentType, dynamicBareNamesPossible, platformFormMember, writeCompatibility } from './platformFormContext';

import { metadataIdentifier, validSelectedTypeDescription } from '../../core/metadata/metadataPropertySelection';

const optionPrimitiveTypes = new Set(['Boolean', 'String', 'Number', 'Date']);

const simpleTypes = new Set(['Array', 'Structure', 'FixedStructure', 'Boolean', 'String', 'Number', 'Date']);

/** Per consumer: resolvers register type dependencies in its own rule and reuse equal descriptions within that call. */
export function createContextAssignmentResolver(metadata: Pick<MetadataApi, 'resolveType' | 'properties'>) {
	const typeCache = new Map<string, Promise<readonly string[] | undefined>>();
	const optionTypes = new Map<string, Promise<{ type?: string; reason?: string }>>();
	const propertyReads = new Map<string, Promise<MetadataPropertiesReadResult>>();
	function properties(kind: string, name: string, path: 'scalars.Location' | 'constant.type') {
		const key = (kind + '.' + name).toLowerCase();
		let promise = propertyReads.get(key);
		if (!promise) {
			promise = metadata.properties(kind + '.' + name, { select: [path] });
			propertyReads.set(key, promise);
		}
		return promise;
	}
	function confirmed(r: MetadataPropertiesReadResult, kind: string, name: string) {
		if (r.status !== 'ready' || !r.complete || r.object.kind.toLowerCase() !== kind.toLowerCase() ||
			r.object.name.toLowerCase() !== name.toLowerCase()) { return false; }
		const provenance = r.provenance ?? r.object.provenance;
		// A complete composed projection may have several UUID-matched sources.
		// A name-only adopted layer is not sufficient evidence of the storage identity.
		return !provenance || provenance.scope === 'sources' && provenance.sources.length > 0 &&
			!provenance.issues.length && !provenance.matchedByName?.length;
	}
	async function readOption(name: string): Promise<{ type?: string; reason?: string }> {
		if (!metadataIdentifier.test(name)) { return { reason: 'Не подтверждено имя функциональной опции.' }; }
		const option = await properties('FunctionalOption', name, 'scalars.Location');
		if (!confirmed(option, 'FunctionalOption', name) || option.status !== 'ready') {
			return { reason: 'Не подтверждена функциональная опция или её хранилище (Location).' };
		}
		const location = option.properties?.scalars?.Location;
		const parts = typeof location === 'string' ? location.split('.') : [];
		if (parts.length !== 2 || parts[0].toLowerCase() !== 'constant' || !metadataIdentifier.test(parts[1])) {
			return { reason: 'Не подтверждено однозначное хранилище функциональной опции в константе (Location).' };
		}
		const storage = await properties('Constant', parts[1], 'constant.type');
		if (!confirmed(storage, 'Constant', parts[1]) || storage.status !== 'ready') {
			return { reason: 'Не подтверждена константа-хранилище функциональной опции.' };
		}
		const raw = typeRecord(storage.properties?.constant).type;
		const description = typeDescription(raw);
		const entries = declareType(description).entries;
		if (!validSelectedTypeDescription(raw) || description.types?.length !== 1 || description.typeIds?.length ||
			description.typeSets?.length || entries.length !== 1 || entries[0].kind !== 'nonReference' ||
			!optionPrimitiveTypes.has(assignmentType(entries[0].canonicalName))) {
			return { reason: 'Не подтверждён одиночный поддерживаемый примитивный тип константы-хранилища.' };
		}
		// declareType has already proved the one primitive; no metadata enumeration or type lookup is needed.
		return { type: assignmentType(entries[0].canonicalName) };
	}
	function optionType(name: string) {
		const key = name.toLowerCase();
		let promise = optionTypes.get(key);
		if (!promise) { promise = readOption(name); optionTypes.set(key, promise); }
		return promise;
	}
	const rootIndexes = new WeakMap<FormContextProjection, Map<string, FormContextProjection['attributes']>>();
	function rootsOf(projection: FormContextProjection, name: string) {
		let index = rootIndexes.get(projection);
		if (!index) {
			index = new Map();
			for (const attribute of projection.attributes) {
				const key = attribute.name.toLowerCase();
				index.set(key, [...index.get(key) ?? [], attribute]);
			}
			rootIndexes.set(projection, index);
		}
		return index.get(name.toLowerCase()) ?? [];
	}
	async function expectedTypes(description?: MetadataTypeDescription): Promise<readonly string[] | undefined> {
		if (!description) { return undefined; }
		const { entries } = declareType(description);
		if (!entries.length || entries.some(x => x.kind === 'broadReference')) { return undefined; }
		if (!entries.some(x => x.kind === 'opaque' || x.part !== 'types')) {
			const names = entries.map(e => assignmentType(e.canonicalName));
			if (entries.some((e, i) => e.kind === 'unrecognized' && !simpleTypes.has(names[i]))) { return undefined; }
			return [...new Set(names)];
		}
		const key = JSON.stringify(description);
		let result = typeCache.get(key);
		if (!result) {
			result = metadata.resolveType(description).then(r => r.status === 'ready' && r.complete && r.type.complete &&
				r.type.alternatives.length ? [...new Set(r.type.alternatives.map(a => assignmentType(a.name)))] : undefined);
			typeCache.set(key, result);
		}
		return result;
	}

	return async (
		candidate: BslAssignmentFact, moduleUri: string, projection?: FormContextProjection, dynamicAttributes = false,
	): Promise<FormContextAssignmentFact> => {
		const { key, name, methodName, context, explicitBinding, rhsType, rhsCertain, range } = candidate;
		const actualType = rhsCertain ? rhsType : undefined;
		const base = {
			key, name, ...(methodName && { methodName }), context, explicitBinding,
			...(actualType && { actualType }), location: { uri: moduleUri, range },
			access: 'unknown' as const, compatibility: 'unknown' as const,
		};
		const unknown = (reason: string): FormContextAssignmentFact => ({ ...base, binding: 'unknown', reason });
		if (explicitBinding !== 'none' && explicitBinding !== 'unknown') { return { ...base, binding: 'local' }; }
		if (context === 'no-context') { return { ...base, binding: 'not-resolved' }; }
		if (context === 'unknown' || explicitBinding === 'unknown') { return unknown('Не удалось определить область видимости присваивания.'); }
		if (!projection?.own || !projection.rootsComplete) { return unknown('Не подтверждён полный состав реквизитов формы.'); }
		const roots = rootsOf(projection, name);
		const member = platformFormMember(name, context, projection.compatibilityMode, projection.mainCertain, projection.main);
		if (roots.length > 1 || (roots.length && member)) { return unknown('Имени соответствуют несколько возможных целей присваивания.'); }
		if (member === 'unknown') { return unknown('Не подтверждена применимость свойства платформы в этой форме и режиме совместимости.'); }
		if (dynamicAttributes && dynamicBareNamesPossible(projection.compatibilityMode)) {
			return unknown('В этом режиме совместимости состав реквизитов мог измениться программно.');
		}
		if (!member && !roots.length) { return { ...base, binding: 'not-resolved' }; }
		const binding = member ? 'platform-property' : 'form-attribute';
		const expected = member ? [member.type] : await expectedTypes(roots[0].types);
		const access = member?.access ?? (expected?.every(t => simpleTypes.has(t)) ? 'read-write' : 'unknown');
		const option = candidate.rhsFunctionalOption && context === 'server' && !actualType && access !== 'read-only'
			? await optionType(candidate.rhsFunctionalOption) : undefined;
		const resolvedType = actualType ?? option?.type;
		const compatibility = writeCompatibility(binding, expected, resolvedType);
		return {
			...base, ...(resolvedType && { actualType: resolvedType }), binding, access, compatibility, memberId: member?.id ?? roots[0].key,
			...(expected && { expectedTypes: expected }),
			...(compatibility === 'unknown' && access !== 'read-only' && { reason: option?.reason ?? 'Не подтверждён тип значения или допустимость его преобразования при записи.' }),
		};
	};
}
