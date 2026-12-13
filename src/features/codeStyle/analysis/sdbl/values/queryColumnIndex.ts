import type { QueryColumnDetail, QueryColumns } from '../resolution/sourceResolutionTypes';

type Details = readonly QueryColumnDetail[];
type ByName = { names: Map<string, QueryColumnDetail>; aliases: Map<string, QueryColumnDetail> };
const byName = new WeakMap<Details, ByName>();
const byPosition = new WeakMap<Details, Map<number, QueryColumnDetail>>();

export function findColumnDetail(columns: QueryColumns | undefined, name: string, canonicalOnly = false): QueryColumnDetail | undefined {
	const details = columns?.details;
	if (!details) { return undefined; }
	let index = byName.get(details);
	if (!index) {
		const names = new Map<string, QueryColumnDetail>(), aliases = new Map<string, QueryColumnDetail>();
		for (const column of details) {
			const key = column.name.toLowerCase(), alias = column.nameEn?.toLowerCase();
			if (!names.has(key)) { names.set(key, column); }
			if (alias !== undefined && !aliases.has(alias)) { aliases.set(alias, column); }
		}
		index = { names, aliases };
		byName.set(details, index);
	}
	return index.names.get(name) ?? (canonicalOnly ? undefined : index.aliases.get(name));
}

export function columnAt(columns: QueryColumns, position: number): QueryColumnDetail | undefined {
	const { details } = columns;
	if (!details) { return undefined; }
	let index = byPosition.get(details);
	if (!index) {
		index = new Map();
		for (const column of details) {
			const key = column.position;
			if (key !== undefined && !index.has(key)) { index.set(key, column); }
		}
		byPosition.set(details, index);
	}
	return index.get(position);
}
