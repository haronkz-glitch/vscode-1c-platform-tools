import {
	formFields,
	formFilters,
	type FormPartSelection,
	type FormSection,
	type FormSelection,
} from '../../contracts/form';

export function objectMap(x: unknown): x is Record<string, unknown> {
	if (!x || typeof x !== 'object' || Array.isArray(x)) {
		return false;
	}
	const proto = Object.getPrototypeOf(x);
	return proto === null || Object.getPrototypeOf(proto) === null;
}
const own = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);
const bad = (): never => {
	throw new TypeError('Недопустимый отбор сведений формы.');
};
function keys(x: Record<string, unknown>, allowed: readonly string[]): void {
	if (Reflect.ownKeys(x).some((k) => typeof k !== 'string' || !allowed.includes(k))) {
		bad();
	}
}
function strings(x: unknown, allowed?: readonly string[], fold = false): string[] {
	if (!Array.isArray(x) || [...x].some((s) => typeof s !== 'string' || (allowed && !allowed.includes(s)))) {
		return bad();
	}
	const seen = new Set<string>();
	return x.filter((s) => {
		const k = fold ? s.toLowerCase() : s;
		if (seen.has(k)) {
			return false;
		}
		seen.add(k);
		return true;
	});
}
const defaultSections = ['items', 'attributes', 'commands', 'parameters', 'events', 'formProperties', 'bindings', 'dataPaths'] as const;
const enums: Readonly<Record<string, readonly string[] | undefined>> = {
	kinds: ['localCommand', 'action', 'event'],
	contexts: ['client', 'server', 'client-server-context', 'no-context', 'unknown'],
	bindings: ['form-attribute', 'platform-property', 'local', 'not-resolved', 'unknown'],
	accessModes: ['read-only', 'read-write', 'unknown'],
	compatibilities: ['compatible', 'incompatible', 'unknown'],
};
export function normalizeFormSelection(x: unknown): FormSelection {
	if (x === undefined) {
		return { select: defaultSections.map((section) => ({ section })) };
	}
	if (!objectMap(x) || !Array.isArray(x.select)) {
		return bad();
	}
	keys(x, ['select']);
	return {
		select: [...x.select].map((part: unknown): FormPartSelection => {
			if (!objectMap(part) || typeof part.section !== 'string' || !own(formFields, part.section)) {
				return bad();
			}
			keys(part, ['section', 'fields', 'filter']);
			const section = part.section as FormSection;
			const fields = part.fields === undefined ? undefined : strings(part.fields, formFields[section]);
			let filter: Record<string, readonly string[]> | undefined;
			if (part.filter !== undefined) {
				if (!objectMap(part.filter)) {
					return bad();
				}
				keys(part.filter, formFilters[section]);
				filter = {};
				for (const [key, value] of Object.entries(part.filter)) {
					if (
						key === 'propertyNames' &&
						fields &&
						!fields.includes('properties') &&
						!fields.includes('structuredProperties')
					) {
						return bad();
					}
					filter[key] = strings(
						value,
						enums[key],
						!['keys', 'ownerKeys', 'parentKeys', 'kinds'].includes(key),
					);
				}
			}
			return { section, ...(fields && { fields }), ...(filter && { filter }) } as FormPartSelection;
		}),
	};
}
export function partNeedsRead(part: FormPartSelection): boolean {
	return !Object.entries(part.filter ?? {}).some(
		([k, v]) => k !== 'propertyNames' && (v as readonly string[]).length === 0,
	);
}
export function selectionNeedsRead(s: FormSelection): boolean {
	return s.select.some(partNeedsRead);
}
