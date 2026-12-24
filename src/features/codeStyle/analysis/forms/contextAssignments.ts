import type { FormContextAssignmentFact, FormContextProjection } from '../../contracts/form';
import type { MetadataApi } from '../../contracts/metadata';
import type { BslAssignmentFact } from '../bsl/assignmentFacts';
import { declareType } from '../metadata/resolveTypes';
import type { MetadataTypeDescription } from '../metadata/valueTypes';
import { assignmentType, dynamicBareNamesPossible, platformFormMember, writeCompatibility } from './platformFormContext';

const simpleTypes = new Set(['Array', 'Structure', 'FixedStructure', 'Boolean', 'String', 'Number', 'Date']);

/** Per consumer: resolvers register type dependencies in its own rule and reuse equal descriptions within that call. */
export function createContextAssignmentResolver(metadata: Pick<MetadataApi, 'resolveType'>) {
	const typeCache = new Map<string, Promise<readonly string[] | undefined>>();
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
		const compatibility = writeCompatibility(binding, expected, actualType);
		return {
			...base, binding, access, compatibility, memberId: member?.id ?? roots[0].key,
			...(expected && { expectedTypes: expected }),
			...(compatibility === 'unknown' && access !== 'read-only' && { reason: 'Не подтверждён тип значения или допустимость его преобразования при записи.' }),
		};
	};
}
