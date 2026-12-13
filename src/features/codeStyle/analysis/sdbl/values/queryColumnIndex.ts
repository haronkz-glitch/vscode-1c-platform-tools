import { createWeakCache } from '../../../cache/cache';
import type { QueryColumnDetail, QueryColumns } from '../resolution/sourceResolutionTypes';

type Details = readonly QueryColumnDetail[];
const byName = createWeakCache((details: Details) => {
	const names = new Map<string, QueryColumnDetail>(), aliases = new Map<string, QueryColumnDetail>();
	for (const column of details) {
		const key = column.name.toLowerCase(), alias = column.nameEn?.toLowerCase();
		if (!names.has(key)) { names.set(key, column); }
		if (alias !== undefined && !aliases.has(alias)) { aliases.set(alias, column); }
	}
	return { names, aliases };
});

const byPosition = createWeakCache((details: Details) => {
	const index = new Map<number, QueryColumnDetail>();
	for (const column of details) {
		const key = column.position;
		if (key !== undefined && !index.has(key)) { index.set(key, column); }
	}
	return index;
});

export function findColumnDetail(columns: QueryColumns | undefined, name: string, canonicalOnly = false): QueryColumnDetail | undefined {
	const details = columns?.details;
	if (!details) { return undefined; }
	const index = byName.getOrCompute(details);
	return index.names.get(name) ?? (canonicalOnly ? undefined : index.aliases.get(name));
}

export function columnAt(columns: QueryColumns, position: number): QueryColumnDetail | undefined {
	const { details } = columns;
	return details && byPosition.getOrCompute(details).get(position);
}
